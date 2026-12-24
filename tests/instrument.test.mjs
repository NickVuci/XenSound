// B.05.2 instrument voice shell on a recording fake graph: atomic validation, capacity and OVE
// budget, cancellation/revision/interruption parity with Hz voices, held voices, rollback.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createXenAudioEngine} from '../src/engine.mjs';
import {instantiate, editInstance} from '../src/instruments/index.mjs';
import './support/subtractive-engine.mjs';
import {LEGACY_TEST_PRESETS} from './support/legacy-test-presets.mjs';
const getPreset = id => LEGACY_TEST_PRESETS.find(p => p.presetId === id) ?? (() => { throw new RangeError('Unknown preset ' + id); })();

function fixture({maxVoices = 64, budget = 512, state = 'running'} = {}) {
  let failOn = null, resume;
  const listeners = new Set(), nodes = [], sources = [], errors = [];
  const param = name => ({name, value: 0, events: [],
    setValueAtTime(v, t) { this.events.push(['set', v, t]); },
    linearRampToValueAtTime(v, t) { this.events.push(['lin', v, t]); },
    exponentialRampToValueAtTime(v, t) { this.events.push(['exp', v, t]); },
    setValueCurveAtTime(c, t, d) { this.events.push(['curve', c.length, t, d]); },
    cancelScheduledValues(t) { this.events.push(['cancel', t]); },
    setTargetAtTime(v, t, k) { this.events.push(['target', v, t, k]); }});
  const node = (kind, extra = {}) => {
    if (failOn === kind) throw Error('graph failed: ' + kind);
    const n = Object.assign({kind, disconnected: false, connections: [], connect(x) { this.connections.push(x); }, disconnect() { this.disconnected = true; }}, extra);
    nodes.push(n);
    return n;
  };
  const source = (kind, extra) => {
    const s = node(kind, {started: null, stops: [], start(t) { this.started = t; }, stop(t) { this.stops.push(t); }, end() { this.onended?.(); }, ...extra});
    sources.push(s);
    return s;
  };
  const ctx = {state, currentTime: 10, sampleRate: 48000, destination: {},
    addEventListener(n, f) { listeners.add(f); }, removeEventListener(n, f) { listeners.delete(f); },
    resume() { return new Promise(r => { resume = r; }); }, close() { this.state = 'closed'; return Promise.resolve(); },
    createGain() { return node('gain', {gain: param('gain')}); },
    createWaveShaper() { return node('shaper'); },
    createOscillator() { return source('osc', {type: 'sine', frequency: param('frequency'), detune: param('detune'), setPeriodicWave(w) { this.wave = w; }}); },
    createBiquadFilter() { return node('biquad', {type: 'lowpass', frequency: param('frequency'), Q: param('Q'), detune: param('detune'), gain: param('gain')}); },
    createBufferSource() { return source('buffer', {loop: false, buffer: null}); },
    createPeriodicWave(real, imag) { return {real, imag}; },
    createBuffer(ch, length, sampleRate) { const data = new Float32Array(length); return {length, sampleRate, getChannelData: () => data}; }
  };
  const audio = createXenAudioEngine({createContext: () => ctx, maxVoices, budget, onError: e => errors.push(e)});
  return {audio, ctx, nodes, sources, errors, failOn(kind) { failOn = kind; },
    transition(s) { ctx.state = s; for (const f of listeners) f(); },
    resume() { this.transition('running'); resume(); }};
}
const inst = (id = 'xs.brass') => instantiate(getPreset(id), {instanceId: 'i-' + id});
const ev = (id, extra = {}) => ({voiceId: id, onsetAudioSeconds: 11, releaseAudioSeconds: 12, frequencyHz: 220, instrument: inst(), dynamic: 0.14, ...extra});
const group = {groupId: 'transport'};

test('batch validation is atomic: invalid instrument, dynamic, expression or curve creates no nodes', async () => {
  const f = fixture(); await f.audio.prepare();
  const before = f.nodes.length;
  const broken = JSON.parse(JSON.stringify(inst()));
  broken.values['filter.cutoff'] = 5;
  for (const bad of [{instrument: broken}, {dynamic: 1.5}, {dynamic: undefined}, {expression: {automation: {}}},
    {expression: {overrides: {'amp.release': -1}}}, {frequencyHz: 20000}, {seed: 3}])
    assert.throws(() => f.audio.scheduleInstrumentVoices([ev('ok'), ev('bad', bad)], group));
  assert.equal(f.nodes.length, before);
  assert.equal(f.audio.getStatus().activeVoices, 0);
});

test('voice timing (D-037) is optional, validated atomically, and ignored by engines that do not use it', async () => {
  const f = fixture(); await f.audio.prepare();
  const before = f.nodes.length;
  for (const timing of [{age: -1, projectSeconds: 0}, {age: 0}, {age: 0, projectSeconds: 0, bpm: 0},
    {age: 0, projectSeconds: 0, beats: {t: [0, 0], b: [0, 1]}}, {age: 0, projectSeconds: 0, beats: {t: [0, 1], b: [1, 0]}},
    {age: 0, projectSeconds: 0, beats: {t: Array.from({length: 1025}, (_, i) => i), b: Array.from({length: 1025}, (_, i) => i)}}])
    assert.throws(() => f.audio.scheduleInstrumentVoices([ev('ok'), ev('bad', {timing})], group), /timing/);
  assert.equal(f.nodes.length, before);
  const plain = fixture(); await plain.audio.prepare();
  plain.audio.scheduleInstrumentVoices([ev('a')], group);
  f.audio.scheduleInstrumentVoices([ev('a', {timing: {age: 0.5, projectSeconds: 3, bpm: 90, beats: {t: [3, 4], b: [4.5, 6]}}})], group);
  const added = f.nodes.slice(before).map(n => n.kind);
  assert.ok(added.length > 0);
  assert.deepEqual(added, plain.nodes.slice(-added.length).map(n => n.kind), 'the same graph with and without timing');
});

test('capacity and OVE budget are preflighted for the whole batch; ended voices free budget', async () => {
  const f = fixture({budget: 11});
  await f.audio.prepare();
  const cost = f.audio.getInstrumentInfo(inst()).costPerVoice;   // brass: 0.5 + 2 x 1.2 oscillators + 2.5 filter
  assert.equal(cost, 5.4);
  assert.throws(() => f.audio.scheduleInstrumentVoices([ev('a'), ev('b'), ev('c')], group), /budget/);
  assert.equal(f.audio.getStatus().activeVoices, 0);
  f.audio.scheduleInstrumentVoices([ev('a'), ev('b')], group);
  assert.deepEqual([f.audio.getStatus().activeVoices, f.audio.getStatus().budgetUsed], [2, 10.8]);
  assert.throws(() => f.audio.scheduleInstrumentVoices([ev('c')], group), /budget/);
  for (const s of f.sources.filter(s => s.kind === 'osc').slice(0, 2)) s.end();   // voice a ends
  assert.equal(f.audio.getStatus().budgetUsed, 5.4);
  f.audio.scheduleInstrumentVoices([ev('c')], group);
  const g = fixture({maxVoices: 1}); await g.audio.prepare();
  assert.throws(() => g.audio.scheduleInstrumentVoices([ev('a'), ev('b')], group), /capacity/);
});

test('scheduled voice: graph, pitch trajectory, envelopes, filter tracking and stop time', async () => {
  const f = fixture(); await f.audio.prepare();
  const instrument = inst('xs.brass');
  f.audio.scheduleInstrumentVoices([ev('a', {frequencyHz: undefined, instrument,
    pitchCurve: [{offsetSeconds: 0, hz: 220}, {offsetSeconds: 0.5, hz: 330}]})], group);
  const oscs = f.sources.filter(s => s.kind === 'osc');
  assert.equal(oscs.length, 2);
  assert.deepEqual(oscs[0].frequency.events, [['set', 220, 11], ['exp', 330, 11.5]]);
  assert.equal(oscs[1].detune.value, 5);
  const stop = 12 + instrument.values['amp.release'] + 0.01;
  for (const s of oscs) { assert.equal(s.started, 11); assert.deepEqual(s.stops, [stop]); }
  const biquad = f.nodes.find(n => n.kind === 'biquad');
  // cutoff * (f0 / reference)^keyTrack with keyTrack 1: 700 * 220/220, then 700 * 330/220.
  assert.deepEqual(biquad.frequency.events, [['set', 700, 11], ['exp', 1050, 11.5]]);
  assert.ok(biquad.detune.events.length > 2);
  const gains = f.nodes.filter(n => n.kind === 'gain');
  const amp = gains.find(n => n.gain.events.some(e => e[0] === 'lin' && Math.abs(e[1] - 0.14 * instrument.values['output.level']) < 1e-12));
  assert.ok(amp, 'amplitude envelope reaches dynamic x level');
  const rel = gains.find(n => n.gain.events.length && n.gain.events[0][0] === 'set' && n.gain.events[0][1] === 1);
  assert.deepEqual(rel.gain.events.at(-1), ['lin', 0, 12 + instrument.values['amp.release']]);
});

test('cancellation parity: Stop fades sounding voices over 60 ms and silences future voices', async () => {
  const f = fixture(); await f.audio.prepare();
  const [a] = f.audio.scheduleInstrumentVoices([ev('a', {onsetAudioSeconds: 9, releaseAudioSeconds: 12})], group);
  f.audio.scheduleInstrumentVoices([ev('b', {onsetAudioSeconds: 11})], {groupId: 'other'});
  const gates = f.nodes.filter(n => n.kind === 'gain' && n.gain.events.length === 0 && n.connections.length === 1);
  assert.ok(gates.length >= 2);
  f.audio.cancelGroup('transport');
  const oscA = f.sources.filter(s => s.kind === 'osc').slice(0, 2);
  for (const s of oscA) assert.equal(s.stops.at(-1), 10 + 0.06 + 0.01);
  f.audio.stopAll();
  const oscB = f.sources.filter(s => s.kind === 'osc').slice(2);
  for (const s of oscB) assert.equal(s.stops.at(-1), 10, 'future voice never starts');
  assert.ok(oscB.every(source => source.disconnected), 'future sources are retired without waiting for ended');
  assert.equal(f.audio.getStatus().activeVoices, 1, 'the sounding voice still has its cancellation fade');
  a.cancel();
  assert.deepEqual(f.audio.scheduleInstrumentVoices([ev('c')], {...group, revision: 0}), []);
});

test('revision parity: cancelRevision silences only matching instrument voices; stale revisions schedule nothing', async () => {
  const f = fixture(); await f.audio.prepare();
  const r0 = f.audio.groupRevision('transport');
  f.audio.scheduleInstrumentVoices([ev('old')], {...group, revision: r0});
  f.audio.cancelGroup('transport');
  const r1 = f.audio.groupRevision('transport');
  assert.notEqual(r1, r0);
  assert.deepEqual(f.audio.scheduleInstrumentVoices([ev('stale')], {...group, revision: r0}), []);
  const before = f.sources.length;
  const [fresh] = f.audio.scheduleInstrumentVoices([ev('new')], {...group, revision: r1});
  assert.ok(fresh && f.sources.length > before);
  const freshSources = f.sources.slice(before);
  const stopsBefore = freshSources.map(s => s.stops.length);
  f.audio.cancelRevision('transport', r0);
  assert.deepEqual(freshSources.map(s => s.stops.length), stopsBefore, 'current revision untouched');
  f.audio.cancelRevision('transport', r1);
  assert.ok(freshSources.every((s, i) => s.stops.length === stopsBefore[i] + 1 && s.stops.at(-1) === 10), 'future voice of the cancelled revision never starts');
});

test('interruption destroys instrument voices and their graphs', async () => {
  const f = fixture(); await f.audio.prepare();
  f.audio.scheduleInstrumentVoices([ev('a'), ev('n', {instrument: instantiate(getPreset('xs.reed'), {instanceId: 'r'})})], group);
  assert.equal(f.audio.getStatus().activeVoices, 2);
  f.transition('interrupted');
  assert.equal(f.audio.getStatus().activeVoices, 0);
  assert.equal(f.audio.getStatus().budgetUsed, 0);
  assert.ok(f.sources.every(s => s.disconnected));
  assert.ok(f.sources.some(s => s.kind === 'buffer' && s.loop), 'reed noise uses a looped seeded buffer');
});

test('failed node creation mid-batch rolls back every voice of the batch', async () => {
  const f = fixture(); await f.audio.prepare();
  const outputNodes = f.nodes.length;
  const filterless = editInstance(inst(), {'filter.type': 'off'});
  f.failOn('biquad');
  assert.throws(() => f.audio.scheduleInstrumentVoices([ev('a', {instrument: filterless}), ev('b')], group), /graph failed/);
  assert.equal(f.audio.getStatus().activeVoices, 0);
  assert.ok(f.nodes.length > outputNodes);
  assert.ok(f.nodes.slice(outputNodes).every(n => n.disconnected), 'created nodes are disconnected');
  assert.ok(f.sources.every(s => s.stops.length), 'started sources are stopped');
});

test('held voice: musical release uses the instrument tail; cancel uses the shared fade; retune glides', async () => {
  const f = fixture(); await f.audio.prepare();
  const instrument = inst('xs.strings');
  const h = f.audio.startInstrumentVoice(330, instrument, {groupId: 'draw', dynamic: 0.2});
  const oscs = f.sources.filter(s => s.kind === 'osc');
  assert.equal(oscs.length, 3);
  h.retuneHz(440);
  assert.deepEqual(oscs[0].frequency.events.at(-1), ['target', 440, 10, 0.008]);
  f.ctx.currentTime = 10.5;
  h.release();
  for (const s of oscs) assert.equal(s.stops.at(-1), 10.5 + instrument.values['amp.release'] + 0.01);
  h.retuneHz(500);
  assert.deepEqual(oscs[0].frequency.events.at(-1), ['target', 440, 10, 0.008], 'no retune after release');
  h.cancel();
  for (const s of oscs) assert.equal(s.stops.at(-1), 10.5 + 0.07);
  const p = fixture({state: 'suspended'});
  const pending = p.audio.startInstrumentVoice(220, instrument);
  pending.cancel();
  p.resume();
  await new Promise(r => setImmediate(r));
  assert.equal(p.sources.length, 0, 'cancelled before resume: never starts');
});

test('basic oscillator instrument takes the Hz voice path with identical automation', async () => {
  const f = fixture(), g = fixture();
  await f.audio.prepare(); await g.audio.prepare();
  const curve = [{offsetSeconds: 0, hz: 220}, {offsetSeconds: 0.4, hz: 261.1}];
  f.audio.scheduleFrequencyVoices([{voiceId: 'a', onsetAudioSeconds: 11, releaseAudioSeconds: 12, pitchCurve: curve, gain: 0.137}], group);
  g.audio.scheduleInstrumentVoices([ev('a', {frequencyHz: undefined, pitchCurve: curve, dynamic: 0.137,
    instrument: instantiate(getPreset('xs.reference-sine'), {instanceId: 'ref'})})], group);
  const record = x => x.nodes.map(n => [n.kind, n.type, n.gain?.events, n.gain?.value, n.frequency?.events, n.stops, n.started]);
  assert.deepEqual(record(g), record(f));
  assert.equal(g.audio.getStatus().budgetUsed, 1);
});

test('voices whose components all exceed the Nyquist exclusion limit are silent, not errors', async () => {
  const f = fixture(); await f.audio.prepare();
  const high = instantiate({definition: {id: 'xs.subtractive', version: 1}, values: {'osc1.ratio': 2}}, {instanceId: 'h'});
  const tokens = f.audio.scheduleInstrumentVoices([ev('a', {instrument: high, frequencyHz: 11000})], group);
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].silent, true);
  assert.equal(f.audio.getStatus().activeVoices, 0);
});

test('headroom gain scales the protector input only and is validated', async () => {
  const f = fixture();
  f.audio.setHeadroomGain(0.5);
  await f.audio.prepare();
  const input = f.nodes.find(n => n.kind === 'gain');
  assert.equal(input.gain.value, 0.125);
  assert.throws(() => f.audio.setHeadroomGain(0), /Headroom/);
  assert.throws(() => f.audio.setHeadroomGain(1.1), /Headroom/);
  const g = fixture(); await g.audio.prepare();
  assert.equal(g.nodes.find(n => n.kind === 'gain').gain.value, 0.25, 'default is unity headroom');
});

test('held basic-oscillator voices respect the OVE budget like every other instrument voice', async () => {
  const f = fixture({budget: 1}); await f.audio.prepare();
  const reference = instantiate(getPreset('xs.reference-sine'), {instanceId: 'ref'});
  f.audio.startInstrumentVoice(220, reference);
  assert.equal(f.audio.getStatus().budgetUsed, 1);
  f.audio.startInstrumentVoice(330, reference);
  assert.equal(f.audio.getStatus().activeVoices, 1, 'second held voice exceeds the budget and is not created');
  assert.match(String(f.errors.at(-1)), /budget/);
});

test('a mutable instance edited after first use is validated again; frozen instances are cached', async () => {
  const f = fixture(); await f.audio.prepare();
  const mutable = JSON.parse(JSON.stringify(inst()));
  f.audio.scheduleInstrumentVoices([ev('a', {instrument: mutable})], group);
  mutable.values['filter.cutoff'] = 5;   // below the parameter's range
  assert.throws(() => f.audio.scheduleInstrumentVoices([ev('b', {instrument: mutable})], group), /filter\.cutoff/);
  const frozen = inst();
  assert.equal(Object.isFrozen(frozen.values), true);
  f.audio.scheduleInstrumentVoices([ev('c', {instrument: frozen}), ev('d', {instrument: frozen})], group);
  assert.equal(f.audio.getStatus().activeVoices, 3);
});
