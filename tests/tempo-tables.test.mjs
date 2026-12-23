// Shared tempo tables (G-2.3) do not accumulate on the audio thread (Stage 1, 1.2): the same knots give
// the same table, tables no voice uses are deleted once newer ones have been prepared, a table in use
// is kept until its last voice ends, and a voice whose table is not on the audio thread carries the
// knots it can reach instead. The engine here is a stand-in that records the tempo hooks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createXenAudioEngine} from '../src/engine.mjs';
import {instantiate} from '../src/instruments/index.mjs';
import {registerDefinition, registerEngine, findEngine} from '../src/instruments/registry.mjs';
import {HYBRID} from '../src/synthesis/hybrid/definition.mjs';
import {voiceClock} from '../src/synthesis/hybrid/engine.mjs';

registerDefinition(HYBRID);
const calls = [];
if (!findEngine(HYBRID.engine)) registerEngine(Object.freeze({engineId: HYBRID.engine, engineVersion: 1,
  costPerVoice: () => 1, tailSeconds: () => 0.1,
  build({context, destination, at, release}) {
    const o = context.createOscillator();
    o.connect(destination); o.start(at);
    if (release !== null) o.stop(release + 0.1);
    return {sources: [o], nodes: [o], release: t => t + 0.1, retune() {}};
  },
  async prepareTempo({table}) { calls.push(['prepare', table.tempoTable]); },
  releaseTempo({table}) { calls.push(['release', table.tempoTable]); }}));

function fixture() {
  const sources = [];
  const param = () => ({value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
    setValueCurveAtTime() {}, cancelScheduledValues() {}, setTargetAtTime() {}});
  const node = extra => Object.assign({connect() {}, disconnect() {}}, extra);
  const ctx = {state: 'running', currentTime: 10, sampleRate: 8000, destination: {},
    addEventListener() {}, removeEventListener() {}, resume: () => Promise.resolve(), close() { this.state = 'closed'; return Promise.resolve(); },
    createGain: () => node({gain: param()}), createWaveShaper: () => node({}),
    createOscillator() {
      const s = node({frequency: param(), detune: param(), start() {}, stop() {}, end() { this.onended?.(); }});
      sources.push(s);
      return s;
    },
    createConstantSource: () => node({offset: param(), start() {}, stop() {}, addEventListener() {}})};
  const audio = createXenAudioEngine({createContext: () => ctx, outputLimiter: false});
  return {audio, sources};
}

// Knots of a ramp from `bpm` upwards, `n` knots 0.5 s apart.
const ramp = (bpm, n = 20) => {
  const t = [], b = [];
  for (let k = 0, beat = 0; k < n; k++) { t.push(k * 0.5); b.push(beat); beat += 0.5 * (bpm + k) / 60; }
  return {t, b};
};
const released = () => calls.filter(c => c[0] === 'release').map(c => c[1]);

test('the same knots give the same table; different knots a different one', async () => {
  calls.length = 0;
  const {audio} = fixture(); await audio.prepare();
  const a = await audio.prepareTempoTable(ramp(90)), again = await audio.prepareTempoTable(ramp(90));
  const b = await audio.prepareTempoTable(ramp(91));
  assert.equal(again, a);
  assert.notEqual(b.tempoTable, a.tempoTable);
  assert.deepEqual(calls.filter(c => c[0] === 'prepare').map(c => c[1]), [a.tempoTable, a.tempoTable, b.tempoTable]);
  // Content ids do not depend on the engine instance.
  const other = fixture(); await other.audio.prepare();
  assert.equal((await other.audio.prepareTempoTable(ramp(90))).tempoTable, a.tempoTable);
});

test('unused tables beyond the four most recent are deleted, oldest first', async () => {
  calls.length = 0;
  const {audio} = fixture(); await audio.prepare();
  const tables = [];
  for (let i = 0; i < 6; i++) tables.push(await audio.prepareTempoTable(ramp(100 + i)));
  assert.deepEqual(released(), [tables[0].tempoTable, tables[1].tempoTable]);
  // Preparing a recent table again keeps it: the next eviction takes the oldest other one.
  await audio.prepareTempoTable(ramp(102));
  await audio.prepareTempoTable(ramp(110));
  assert.deepEqual(released(), [tables[0].tempoTable, tables[1].tempoTable, tables[3].tempoTable]);
});

test('a table in use is kept until its last voice ends, then deleted when it is the oldest', async () => {
  calls.length = 0;
  const {audio, sources} = fixture(); await audio.prepare();
  const inst = instantiate({definition: {id: 'xs.hybrid', version: 1}, values: {}}, {instanceId: 'p'});
  const a = await audio.prepareTempoTable(ramp(80));
  audio.scheduleInstrumentVoices([{voiceId: 'v', onsetAudioSeconds: 11, releaseAudioSeconds: 12, frequencyHz: 220, instrument: inst,
    dynamic: 0.1, timing: {age: 0, projectSeconds: 1, beats: a, until: 5}}], {groupId: 't'});
  const others = [];
  for (let i = 0; i < 5; i++) others.push(await audio.prepareTempoTable(ramp(120 + i)));
  assert.deepEqual(released(), [others[0].tempoTable, others[1].tempoTable], 'the table in use is skipped');
  for (const s of sources) s.end();   // the voice ends: four tables remain, nothing more to delete
  assert.deepEqual(released(), [others[0].tempoTable, others[1].tempoTable]);
  await audio.prepareTempoTable(ramp(130));
  assert.equal(released().at(-1), a.tempoTable, 'now unused and the oldest');
  // Preparing it again posts it again, under the same id.
  const back = await audio.prepareTempoTable(ramp(80));
  assert.equal(back.tempoTable, a.tempoTable);
  assert.equal(calls.filter(c => c[0] === 'prepare' && c[1] === a.tempoTable).length, 2);
});

test('a voice whose table is not on the audio thread carries the knots it can reach', () => {
  const knots = ramp(100, 40);
  const table = {tempoTable: 'tempo-x', t: knots.t, b: knots.b};
  const timing = {age: 0, projectSeconds: 3.2, beats: table, until: 7.1, bpm: 100};
  assert.deepEqual(voiceClock(timing), {table: 'tempo-x', origin: 3.2, bpm: 100});
  const own = voiceClock(timing, {resident: false});
  // The window the shared-table check in render-racks.mjs inlines: the last knot at or before the
  // onset to the first knot after `until`.
  const lo = knots.t.findLastIndex(t => t <= 3.2), hi = knots.t.findLastIndex(t => t <= 7.1) + 1;
  assert.deepEqual(own.b, knots.b.slice(lo, hi + 1));
  assert.deepEqual(own.t, knots.t.slice(lo, hi + 1).map(t => t - 3.2));
  assert.equal(own.bpm, 100);
});
