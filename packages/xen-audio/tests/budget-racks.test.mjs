// Audit 2026-12-13, Phases 0–2 (docs/audit-2026-12-13/G-tasks.md) on a recording fake graph:
// incremental OVE accounting with a breakdown by owner (G-1.6, G-0.2), the rack preflight keyed like
// the rack itself (G-1.3), racks retired on cancel (G-1.2), the shared reverb impulse cache (G-2.1)
// and the live load meter (G-0.1). The hybrid definition is real; its engine is a one-oscillator
// stand-in that keeps the real effects-rack hooks (insertFx / pendingFxCost), since AudioWorklet does
// not exist in Node.
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {createXenAudioEngine} from '../index.mjs';
import {instantiate} from '../sound/index.mjs';
import {registerDefinition, registerEngine, findEngine} from '../sound/registry.mjs';
import {HYBRID} from '../xensound/hybrid/definition.mjs';
import {insertFx, pendingFxCost, fxCost} from '../xensound/hybrid/fx.mjs';

registerDefinition(HYBRID);
const VOICE_COST = 4;
if (!findEngine(HYBRID.engine)) registerEngine(Object.freeze({engineId: HYBRID.engine, engineVersion: 1,
  costPerVoice: () => VOICE_COST, tailSeconds: () => 0.1,
  build({context, destination, at, release}) {
    const o = context.createOscillator();
    o.connect(destination); o.start(at);
    if (release !== null) o.stop(release + 0.1);
    return {sources: [o], nodes: [o], release: t => t + 0.1, retune() {}};
  },
  insert: insertFx, insertCost: pendingFxCost}));

function fixture({budget = 512, stats} = {}) {
  const listeners = new Set(), nodes = [], sources = [], buffers = [];
  const param = () => ({value: 0, events: [],
    setValueAtTime(v, t) { this.events.push(['set', v, t]); }, linearRampToValueAtTime(v, t) { this.events.push(['lin', v, t]); },
    exponentialRampToValueAtTime(v, t) { this.events.push(['exp', v, t]); }, setValueCurveAtTime(c, t) { this.events.push(['curve', t]); },
    cancelScheduledValues(t) { this.events.push(['cancel', t]); }, setTargetAtTime(v, t) { this.events.push(['target', v, t]); }});
  const node = (kind, extra = {}) => {
    const n = Object.assign({kind, disconnected: false, connect() {}, disconnect() { this.disconnected = true; }}, extra);
    nodes.push(n);
    return n;
  };
  const source = (kind, extra = {}) => {
    const s = node(kind, {stops: [], listeners: [], start() {}, stop(t) { this.stops.push(t); },
      addEventListener(n, f) { this.listeners.push(f); }, end() { this.onended?.(); for (const f of this.listeners) f(); }, ...extra});
    sources.push(s);
    return s;
  };
  const ctx = {state: 'running', currentTime: 10, sampleRate: 8000, destination: {},
    ...(stats ? {get playbackStats() { return stats; }} : {}),
    addEventListener(n, f) { listeners.add(f); }, removeEventListener(n, f) { listeners.delete(f); },
    resume: () => Promise.resolve(), close() { this.state = 'closed'; return Promise.resolve(); },
    createGain: () => node('gain', {gain: param()}),
    createWaveShaper: () => node('shaper'),
    createOscillator: () => source('osc', {frequency: param(), detune: param()}),
    createConstantSource: () => source('timer', {offset: param()}),
    createConvolver: () => node('convolver', {buffer: null}),
    createChannelSplitter: () => node('split'), createChannelMerger: () => node('merge'),
    createDelay: () => node('delay', {delayTime: param()}),
    createBiquadFilter: () => node('biquad', {frequency: param(), Q: param(), gain: param()}),
    createBuffer(channels, length, sampleRate) {
      const data = [new Float32Array(length), new Float32Array(length)];
      const b = {length, sampleRate, getChannelData: c => data[c]};
      buffers.push(b);
      return b;
    }};
  const errors = [];
  const audio = createXenAudioEngine({createContext: () => ctx, budget, outputLimiter: false, onError: e => errors.push(e)});
  return {audio, ctx, nodes, sources, buffers, errors};
}

const reverb = {'fx.reverb.mix': 0.3, 'fx.reverb.size': 1, 'fx.reverb.preDelay': 0};
const RACK = fxCost({...HYBRID.defaults ?? {}, ...reverb, 'fx.reverb.damping': 0.5});
const make = (id, values = reverb) => instantiate({definition: {id: 'xs.hybrid', version: 1}, values}, {instanceId: id});
const ev = (id, instrument, extra = {}) => ({voiceId: id, onsetAudioSeconds: 11, releaseAudioSeconds: 12, frequencyHz: 220,
  instrument, dynamic: 0.14, ...extra});
const oscs = f => f.sources.filter(s => s.kind === 'osc');
const endAll = f => { for (const s of oscs(f)) s.end(); };

test('budget breakdown by owner sums to budgetUsed and returns to exactly 0 (G-0.2, G-1.6)', async () => {
  const f = fixture(); await f.audio.prepare();
  const a = make('a');
  f.audio.scheduleInstrumentVoices([ev('1', a), ev('2', a), ev('3', make('plain', {}))], {groupId: 't'});
  const release = f.audio.reserveAudioCost(2.5);
  const s = f.audio.getStatus();
  assert.equal(s.budgetBreakdown.voices, 3 * VOICE_COST);
  assert.equal(s.budgetBreakdown.racks, RACK, 'one rack for the instance, none for the dry instrument');
  assert.equal(s.budgetBreakdown.mixer, 2.5);
  assert.equal(s.budgetUsed, s.budgetBreakdown.voices + s.budgetBreakdown.racks + s.budgetBreakdown.mixer);
  release(); f.audio.stopAll(); endAll(f);
  assert.deepEqual(f.audio.getStatus().budgetBreakdown, {voices: 0, racks: 0, mixer: 0});
  assert.equal(f.audio.getStatus().budgetUsed, 0);
});

test('the rejection names the rack share and carries the breakdown (G-0.2)', async () => {
  const f = fixture({budget: RACK + VOICE_COST + 1}); await f.audio.prepare();
  const nodesBefore = f.nodes.length;
  let error;
  try { f.audio.scheduleInstrumentVoices([ev('1', make('a')), ev('2', make('b'))], {groupId: 't'}); } catch (e) { error = e; }
  assert.match(error?.message ?? '', /Audio cost budget exceeded: needs [\d.]+ OVE, budget is [\d.]+ OVE \(voices 8, racks [\d.]+, mixer 0\)\./);
  assert.deepEqual(error.budgetBreakdown, {voices: 2 * VOICE_COST, racks: 2 * RACK, mixer: 0});
  assert.equal(f.nodes.length, nodesBefore, 'nothing was built');
  assert.throws(() => f.audio.reserveAudioCost(1e6), /^RangeError: Mixer needs [\d.]+ OVE, budget is [\d.]+ OVE \(voices/);
  assert.throws(() => f.audio.reserveAudioCost(1, 'voices'), /owner/);
});

test('a voice routed to a second destination is charged its own rack in the preflight (G-1.3)', async () => {
  const f = fixture({budget: 2 * RACK + 2 * VOICE_COST - 1}); await f.audio.prepare();
  const buses = {x: f.ctx.createGain(), y: f.ctx.createGain()};
  f.audio.setVoiceRouter(id => buses[id]);
  const a = make('a');
  f.audio.scheduleInstrumentVoices([ev('1', a, {busId: 'x'})], {groupId: 't'});
  const nodesBefore = f.nodes.length;
  // Same instance, same settings, other bus: a second rack, which no longer fits.
  assert.throws(() => f.audio.scheduleInstrumentVoices([ev('2', a, {busId: 'y'})], {groupId: 't'}), /Audio cost budget exceeded/);
  assert.equal(f.nodes.length, nodesBefore, 'rejected by the atomic preflight, not inside the window');
  // Same bus: the rack exists, only the voice is charged.
  f.audio.scheduleInstrumentVoices([ev('3', a, {busId: 'x'})], {groupId: 't'});
  assert.equal(f.audio.getStatus().budgetBreakdown.racks, RACK);
});

test('cancelGroup and cancelRevision retire racks only their voices used, with the 60 ms fade (G-1.2)', async () => {
  const f = fixture(); await f.audio.prepare();
  const a = make('a'), b = make('b');
  f.audio.scheduleInstrumentVoices([ev('1', a)], {groupId: 'transport'});
  f.audio.scheduleInstrumentVoices([ev('2', b)], {groupId: 'transport'});
  f.audio.startInstrumentVoice(220, b, {groupId: 'live'});   // b's rack is shared with a held note
  assert.equal(f.audio.getStatus().budgetBreakdown.racks, 2 * RACK);
  f.audio.cancelGroup('transport');
  assert.equal(f.audio.getStatus().budgetBreakdown.racks, RACK, 'a\'s rack released at once; b\'s rack still feeds the live note');
  const faded = f.nodes.filter(n => n.kind === 'gain' && n.gain.events.some(e => e[0] === 'lin' && e[1] === 0 && Math.abs(e[2] - 10.06) < 1e-9));
  assert.ok(faded.length >= 1, 'the retired rack fades over 60 ms');
  // A seek reschedules: a new rack is built for the new revision while the old voices fade.
  const rev = f.audio.groupRevision('transport');
  f.audio.scheduleInstrumentVoices([ev('4', a)], {groupId: 'transport', revision: rev});
  assert.equal(f.audio.getStatus().budgetBreakdown.racks, 2 * RACK);
  f.audio.cancelRevision('transport', rev - 1);
  assert.equal(f.audio.getStatus().budgetBreakdown.racks, 2 * RACK, 'a rack used by the current revision stays');
  f.audio.cancelRevision('transport', rev);
  assert.equal(f.audio.getStatus().budgetBreakdown.racks, RACK);
  assert.deepEqual(f.errors, []);
});

test('repeated seeks never hold more rack cost than one play (G-1.2)', async () => {
  const f = fixture(); await f.audio.prepare();
  const instruments = Array.from({length: 6}, (_, i) => make('i' + i));
  let peak = 0;
  for (let seek = 0; seek < 20; seek++) {
    // A new destination per run (XenStudio builds a mixer per run) makes new racks each time.
    const bus = f.ctx.createGain();
    f.audio.setVoiceRouter(() => bus);
    f.audio.scheduleInstrumentVoices(instruments.map((inst, i) => ev(seek + ':' + i, inst, {busId: 'm'})), {groupId: 'transport'});
    peak = Math.max(peak, f.audio.getStatus().budgetUsed);
    f.audio.cancelGroup('transport');
  }
  assert.equal(peak, 6 * (RACK + VOICE_COST));
  assert.equal(f.audio.getStatus().budgetBreakdown.racks, 0);
});

test('reverb impulses are built once per context and settings and shared by racks (G-2.1)', async () => {
  const f = fixture(); await f.audio.prepare();
  f.audio.scheduleInstrumentVoices(['a', 'b', 'c'].map(id => ev(id, make(id))), {groupId: 't'});
  f.audio.scheduleInstrumentVoices([ev('d', make('d', {...reverb, 'fx.reverb.size': 2}))], {groupId: 't'});
  const convolvers = f.nodes.filter(n => n.kind === 'convolver');
  assert.equal(convolvers.length, 4);
  assert.equal(new Set(convolvers.map(c => c.buffer)).size, 2, 'two distinct settings, two impulses');
  assert.equal(f.buffers.length, 2);
  // Rebuilding after Stop reuses the cached impulse.
  f.audio.stopAll();
  f.audio.scheduleInstrumentVoices([ev('e', make('a'))], {groupId: 't'});
  assert.equal(f.buffers.length, 2);
  assert.equal(f.nodes.filter(n => n.kind === 'convolver').at(-1).buffer, convolvers[0].buffer);
});

test('load meter: underruns per minute and clock ratio from playbackStats, unsupported without it (G-0.1)', async () => {
  let wall = 1000;
  const performance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  Object.defineProperty(globalThis, 'performance', {value: {now: () => wall}, configurable: true, writable: true});
  mock.timers.enable({apis: ['setInterval']});
  try {
    const stats = {underrunEvents: 0, underrunDuration: 0};
    const f = fixture({stats}); await f.audio.prepare();
    assert.deepEqual(f.audio.getStatus().load, {supported: true, underrunsPerMinute: null, clockRatio: null, seconds: 0});
    for (let i = 1; i <= 20; i++) {
      wall += 500; f.ctx.currentTime += i > 16 ? 0.4 : 0.5;   // the audio clock falls behind for the last 2 s
      if (i === 18) stats.underrunEvents = 3;
      mock.timers.tick(500);
    }
    const load = f.audio.getStatus().load;
    assert.equal(load.supported, true);
    assert.ok(Math.abs(load.seconds - 9.5) < 1e-9);
    assert.ok(Math.abs(load.underrunsPerMinute - 3 * 60 / 9.5) < 1e-9);
    assert.ok(Math.abs(load.clockRatio - 0.8) < 1e-9);
    const g = fixture(); await g.audio.prepare();
    mock.timers.tick(1000);
    assert.equal(g.audio.getStatus().load.supported, false);
    assert.equal(g.audio.getStatus().load.underrunsPerMinute, null);
    await f.audio.dispose(); await g.audio.dispose();
  } finally {
    mock.timers.reset();
    if (performance) Object.defineProperty(globalThis, 'performance', performance);
  }
});

// ---- G-1.4: synced delays follow the tempo map ------------------------------------------------
const echo = {'fx.delay.mix': 0.3, 'fx.delay.sync': '1/2', 'fx.delay.feedback': 0.3};
// A linear tempo ramp, 80 bpm + 4 bpm per second, as a beat clock sampled every 0.1 s (XenStudio's beatClock).
const beatsAt = t => (80 * t + 2 * t * t) / 60;
const clock = (from, seconds) => { const t = Array.from({length: seconds * 10 + 1}, (_, i) => from + i / 10); return {t, b: t.map(beatsAt)}; };
// Project time = audio time here: a voice at audio onset x has projectSeconds x and age 0.
const timed = (id, instrument, onset) => ev(id, instrument, {onsetAudioSeconds: onset, releaseAudioSeconds: onset + 0.5,
  timing: {age: 0, projectSeconds: onset, beats: clock(onset, 10)}});
function curveAt(events, t) {   // a set followed by linear ramps
  let [, v, t0] = events.find(e => e[0] === 'set');
  for (const [kind, value, time] of events) {
    if (kind !== 'lin' || time <= t0) continue;
    if (t <= time) return v + (value - v) * (t - t0) / (time - t0);
    v = value; t0 = time;
  }
  return v;
}
const delayEvents = f => f.nodes.filter(n => n.kind === 'delay').map(n => n.delayTime.events);

test('synced delay time follows the tempo ramp (G-1.4)', async () => {
  const f = fixture(); await f.audio.prepare();
  f.audio.scheduleInstrumentVoices([timed('a', make('a', echo), 11)], {groupId: 't'});
  const [left, right] = delayEvents(f);
  assert.deepEqual(left, right);
  assert.deepEqual(left[0].slice(0, 1), ['set']);
  for (const t of [11.05, 14.55, 20.95]) {
    const bpm = 80 + 4 * t;   // the clock's segment tempo at its middle (exact for a linear ramp)
    assert.ok(Math.abs(curveAt(left, t) - 0.5 * 60 / bpm) < 1e-12, t + ': ' + curveAt(left, t) + ' vs ' + 30 / bpm);
  }
  assert.ok(curveAt(left, 21.5) < curveAt(left, 11.5), 'faster tempo, shorter echo');
});

test('the delay curve is the same whenever the rack is built: export and playback agree (G-1.4)', async () => {
  // Upfront export: the rack exists from t = 10 for the whole song. Chunked export and playback: the
  // rack is built (again) later, when a voice is scheduled at t = 13.
  const early = fixture(); await early.audio.prepare();
  early.audio.scheduleInstrumentVoices([timed('a', make('a', echo), 11), timed('b', make('a', echo), 14)], {groupId: 't'});
  const late = fixture(); await late.audio.prepare();
  late.ctx.currentTime = 13;
  late.audio.scheduleInstrumentVoices([timed('b', make('a', echo), 14)], {groupId: 't'});
  const [a] = delayEvents(early), [b] = delayEvents(late);
  // From the middle of the late voice's first clock segment on (before it, that voice is not sounding
  // yet and the late rack holds its first value). The clocks share knots here, so the curves are equal.
  for (let t = 14.05; t <= 24; t += 0.037) assert.ok(Math.abs(curveAt(a, t) - curveAt(b, t)) < 1e-12, 'at ' + t);
  // The later voice extended the early rack's curve beyond its first voice's clock.
  assert.ok(Math.abs(curveAt(a, 23.5) - 30 / (80 + 4 * 23.5)) < 1e-3);
});

test('a voice without a beat clock keeps a fixed delay time (fallback tempo)', async () => {
  const f = fixture(); await f.audio.prepare();
  f.audio.scheduleInstrumentVoices([ev('a', make('a', echo), {timing: {age: 0, projectSeconds: 11, bpm: 90}})], {groupId: 't'});
  const [events] = delayEvents(f);
  assert.deepEqual(events, []);
  assert.equal(f.nodes.find(n => n.kind === 'delay').delayTime.value, 30 / 90);
});
