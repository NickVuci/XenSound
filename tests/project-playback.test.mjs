import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createXenTransport} from 'xencore/transport';
import {createConstantTempoMap} from 'xencore/rhythm';
import {createNote, createProject, toAudioEvents} from 'xencore/music';
import {getPreset, instantiate} from '../src/instruments.mjs';
import {bankEntry, generateReferenceTone, generatedManifest} from '../src/synthesis.mjs';
import {emptySound} from 'xencore/project';
import {createTrackMix, soundPlayback} from '../src/project.mjs';
import {resolveSound} from '../src/project/playback.mjs';

const project = createProject([
  createNote({id: 'plain', start: 0, duration: 0.2, pitch: 9300}),
  createNote({id: 'assigned', start: 0, duration: 0.3, pitch: 9600, amplitude: 0.2})
]);
const pad = instantiate(bankEntry('xs.soft-pad').preset, {instanceId: 'pad'});
const future = {instanceId: 'future', name: 'Future', definition: {id: 'xs.future', version: 2}, values: {}};
const sound = {...emptySound(), instruments: {pad, future}, events: {assigned: {instrument: 'pad'}}};
const tempoMap = createConstantTempoMap(60, {beat: -1, seconds: 0});

test('decorate using immutable musical events, realised expression, and a visible unknown-definition fallback', () => {
  const input = toAudioEvents(project, {fromSeconds: 0.1}), untouched = structuredClone(input);
  const selected = {...sound, defaultInstrument: 'pad', events: {assigned: {instrument: 'future', expression: {
    automation: {
      'pitch.offset': {timeBase: 'rhythmic', knots: [{t: -1, v: 0}, {t: 0, v: 100}]},
      'amp.level': {timeBase: 'absolute', knots: [{t: 0, v: 0}, {t: 0.25, v: -4}]},
      'fm.index': {timeBase: 'event', knots: [{t: 0, v: 2}]}
    }
  }}}};
  const {events, report} = resolveSound(input, selected, {project, fromSeconds: 0.1, tempoMap});
  assert.deepEqual(input, untouched);
  assert.equal(events[0].voiceId, 'assigned');
  assert.equal(events[0].instrument, pad);
  assert.equal(events[0].dynamic, 0.2);
  assert.equal(events[0].expressionElapsed, 0.1);
  assert.deepEqual(events[0].expression.automation['pitch.offset'].knots, [{t: 0, v: 0}, {t: 1, v: 100}]);
  assert.deepEqual(events[0].expression.automation['amp.level'].knots, [{t: 0, v: 0}, {t: 0.25, v: -4}]);
  assert.deepEqual(events[0].expression.automation['fm.index'].knots, [{t: 0, v: 2}]);   // a hybrid target
  assert.deepEqual(report.unavailableInstruments[0].eventIds, ['assigned']);
  // The plain oscillator takes no expression: every lane is dropped (and listed by the loss report).
  const sine = instantiate(getPreset('xs.reference-sine'), {instanceId: 'sine'});
  const plainSine = resolveSound(input, {...selected, instruments: {...selected.instruments, sine}, defaultInstrument: 'sine'}, {project, fromSeconds: 0.1, tempoMap});
  assert.equal(plainSine.events[0].instrument, sine);
  assert.equal(plainSine.events[0].expression, undefined);
  assert.equal(resolveSound(input, null).events, input);
});

function fixture(getSound, prepareInstruments = async () => {}) {
  let clock = 0, tick, revision = 0;
  const windows = [], changes = [];
  const audio = {
    prepare: async () => {}, prepareInstruments, cancelGroup() { revision++; },
    getInstrumentInfo: () => ({tailSeconds: 1.4}),
    scheduleVoiceWindow(frequency, instruments) { windows.push({frequency, instruments}); return [...frequency, ...instruments]; },
    groupRevision: () => revision, currentTime: () => clock, audibleTime: () => clock,
    getStatus: () => ({state: 'running', clockRevision: 1}), scheduleFrequencyVoices: assert.fail
  };
  const transport = createXenTransport({audio, prepareRun: soundPlayback(audio, () => ({sound: getSound(), project: {tempoMap}})),
    onChange: change => changes.push(change), setTimer: fn => { tick = fn; return 1; }, clearTimer: () => { tick = null; }});
  return {transport, windows, changes, advance(time) { clock = time; tick?.(); }};
}

test('one mixed scheduling window, playhead stops at musical end while the release rings', async () => {
  const {transport, windows, advance} = fixture(() => sound);
  assert.equal(await transport.play(project), true);
  assert.equal(windows.length, 1);
  assert.deepEqual(windows[0].frequency.map(event => event.voiceId), ['plain']);
  assert.deepEqual(windows[0].instruments.map(event => event.voiceId), ['assigned']);
  advance(0.5);
  assert.equal(transport.snapshot().position, 0.3);
  assert.equal(transport.snapshot().state, 'playing');
  advance(1.74);
  assert.equal(transport.snapshot().state, 'playing');
  advance(1.76);
  assert.equal(transport.snapshot().state, 'finished');
});

test('an unresolved asset refuses playback before the anchor and Stop invalidates pending preparation', async () => {
  const tone = generateReferenceTone();
  const manifest = await generatedManifest('xs.reference-tone', tone, 'Reference');
  const sampler = instantiate(bankEntry('xs.sample-reference').preset, {instanceId: 'sample'});
  const missing = {...emptySound(), defaultInstrument: 'sample', instruments: {sample: sampler}, assets: {[manifest.assetId]: manifest}};
  const broken = fixture(() => missing, assert.fail);
  assert.equal(await broken.transport.play(project), false);
  assert.equal(broken.transport.snapshot().state, 'idle');
  assert.match(broken.changes.at(-1).error.message, /xs\.reference-tone/);
  assert.equal(broken.windows.length, 0);

  let release;
  const pending = fixture(() => sound, () => new Promise(resolve => { release = resolve; }));
  const play = pending.transport.play(project);
  await Promise.resolve();
  pending.transport.stop();
  release();
  assert.equal(await play, false);
  assert.equal(pending.transport.snapshot().state, 'idle');
  assert.equal(pending.windows.length, 0);
});

test('track faders follow live notes and keep metronome, bus inputs and export independent', async () => {
  const mix = createTrackMix();
  const context = {currentTime: 1, createGain() {
    return {context, connect() {}, gain: {setTargetAtTime(value) { this.value = value; }}};
  }};
  const output = {context}, bus = {context};
  const audio = {
    prepareInstruments() {},
    getInstrumentInfo: () => ({tailSeconds: 0}),
    scheduleVoiceWindow: (plain, assigned, options) => options.voiceInput
  };
  const tracks = [{id: 'a'}, {id: 'b', events: ['assigned']}];
  const run = await soundPlayback(audio, () => ({project, sound, tracks}), {trackMix: mix})(
    toAudioEvents(project), {project, fromSeconds: 0, musicalEnd: .3, isCurrent: () => true});
  const input = run.schedule(run.events, {});
  const a = input('plain', output), b = input('assigned', output), wet = input('assigned', bus);
  assert.equal(input('click', output), output);
  assert.notEqual(b, wet);
  mix.set('b', {volume: 35});
  const snapshot = mix.snapshot();
  mix.set('b', {muted: true});
  assert.equal(snapshot.level('b'), .35);
  assert.equal(a.gain.value, 1);
  assert.equal(b.gain.value, 0);
  assert.equal(wet.gain.value, 0);
  mix.set('b', {muted: false});
  assert.equal(b.gain.value, .35);
  run.dispose({fade: true});
  mix.set('b', {volume: 70});
  assert.equal(b.gain.value, .35);
  mix.retain(new Set(['a']));
  assert.equal(mix.level('b'), 1);
});

test('the cost forecast is made before any voice is scheduled, and says when it exceeds the budget (G-0.3)', async () => {
  const notes = Array.from({length: 12}, (_, i) => createNote({id: 'n' + i, start: 0.1 * i, duration: 1, pitch: 9000 + 50 * i}));
  const dense = createProject(notes);
  const padSound = {...emptySound(), defaultInstrument: 'pad', instruments: {pad}};
  const order = [];
  let budget = 1e6;
  const audio = {
    prepareInstruments: async () => {}, getInstrumentInfo: () => ({tailSeconds: 1}),
    getStatus: () => ({state: 'running', budget, budgetBreakdown: {voices: 0, racks: 0, mixer: 3}}),
    scheduleVoiceWindow(frequency, instruments) { order.push('schedule'); return [...frequency, ...instruments]; }
  };
  const forecasts = [];
  const prepare = soundPlayback(audio, () => ({project: dense, sound: padSound}),
    {onForecast: (forecast, context) => { order.push('forecast'); forecasts.push({forecast, context}); }});
  const run = await prepare(toAudioEvents(dense), {project: dense, fromSeconds: 0, musicalEnd: 2.1, isCurrent: () => true});
  run.schedule(run.events, {});
  assert.deepEqual(order, ['forecast', 'schedule']);
  const {forecast} = forecasts[0];
  assert.equal(run.forecast, forecast);
  assert.equal(forecast.mixer, 3);
  assert.equal(forecast.exceeds, false);
  assert.equal(forecast.peak.activeVoices, 12);
  assert.equal(forecast.over, null);
  // The same run against a budget below its peak: the forecast says where, how much and why.
  budget = Math.floor(forecast.peak.ove) - 1;
  const tight = await prepare(toAudioEvents(dense), {project: dense, fromSeconds: 0.5, musicalEnd: 2.1, isCurrent: () => true});
  assert.equal(tight.forecast.exceeds, true);
  assert.ok(tight.forecast.over.ove > budget);
  assert.equal(tight.forecast.budget, budget);
  assert.equal(tight.forecast.policy, 'stop');
  assert.ok(tight.forecast.over.at >= 0 && tight.forecast.over.at <= tight.forecast.peak.at);
  assert.ok(tight.forecast.over.activeVoices > 0 && tight.forecast.over.rackShare >= 0);
  assert.deepEqual(forecasts[1].context, {fromSeconds: 0.5});
});

test('a muted track schedules no voices and adds nothing to the forecast; voices share one tempo table (XenSound G-2.2, G-2.3)', async () => {
  const mix = createTrackMix();
  const scheduled = [], tables = [];
  const audio = {
    prepareInstruments: async () => {}, getInstrumentInfo: () => ({tailSeconds: 0}),
    async prepareTempoTable(clock) { const handle = {tempoTable: 'tempo-1', ...clock}; tables.push(handle); return handle; },
    getStatus: () => ({state: 'running', budget: 512, budgetBreakdown: {voices: 0, racks: 0, mixer: 0}}),
    scheduleVoiceWindow(frequency, instruments) { scheduled.push(...frequency, ...instruments); return [...frequency, ...instruments]; }
  };
  const padSound = {...emptySound(), defaultInstrument: 'pad', instruments: {pad}};
  const tracks = [{id: 'a', events: ['plain']}, {id: 'b', events: ['assigned']}];
  mix.set('b', {muted: true});
  const run = await soundPlayback(audio, () => ({project, sound: padSound, tracks}), {trackMix: mix})(
    toAudioEvents(project), {project, fromSeconds: 0, musicalEnd: .3, isCurrent: () => true});
  const tokens = run.schedule(run.events, {});
  assert.deepEqual(scheduled.map(event => event.voiceId), ['plain']);
  assert.deepEqual(tokens.filter(token => token.culled).map(token => token.voiceId), ['assigned']);
  assert.equal(tokens.length, 2, 'one token per event, so the transport keeps going');
  assert.equal(run.forecast.peak.activeVoices, 1, 'the muted note is not in the forecast');
  // One tempo table for the run, referenced by every hybrid voice with the span its clock must cover.
  assert.equal(tables.length, 1);
  assert.ok(tables[0].t.at(-1) >= 0.3 + 30 - 1e-9);
  for (const event of run.events) {
    assert.equal(event.timing.beats, tables[0]);
    assert.equal(event.timing.until, event.timing.projectSeconds + (event.voiceId === 'plain' ? 0.2 : 0.3) + 30);
  }
});
