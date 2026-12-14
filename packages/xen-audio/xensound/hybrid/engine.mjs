// XenSound Studio — the xs-hybrid@1 engine: one AudioWorkletNode per voice running the hybrid kernel.
//
// prepare  loads the worklet runtime and posts every wavetable the patch needs (catalogue tables and
//          custom cycles are built here on the main thread, never on the audio thread) to the shared
//          store once per context.
// build    schedules f0(t) on the `frequency` a-rate parameter with the same exponential law as every
//          other engine (D-009), drops `gate` at the musical release, and starts/stops the lifetime
//          source. The voice's timing (age since its musical onset, project time at that onset and the
//          project beat clock) reaches the kernel, so a seek restores envelopes, LFO and sample-and-hold
//          positions instead of replaying the attack (D-037).
// Effects are per instrument instance (hybrid/fx.mjs), not per voice.
import {loadWorklets, requireWorklets, storeValue, deleteValue, watchWorkletNode, announces, expectReady, processorsSettled} from '../worklets.mjs';
import {scheduleTrajectory} from '../trajectory.mjs';
import {hybridCost, hybridTables, hybridTableIds, hybridTail, voiceConfig, requireSampleAssets} from './definition.mjs';
import {insertFx, pendingFxCost, fxSections, clockKnots} from './fx.mjs';

export const HYBRID_STOP_MARGIN = 0.01;
export const HYBRID_RETUNE_TIME_CONSTANT = 0.008;

const stored = new WeakMap();   // raw context -> Set of table ids the store holds

async function prepareHybrid({resources, values}) {
  await loadWorklets(resources);
  const done = stored.get(resources.raw) ?? new Set();
  stored.set(resources.raw, done);
  for (const table of hybridTables(values)) {
    if (done.has(table.id)) continue;
    await storeValue(resources, 'xs-table:' + table.id, table);
    done.add(table.id);
  }
}

const tempoStored = new WeakMap();   // raw context -> Set of tempo table ids the store holds
async function prepareTempo({resources, table}) {
  await loadWorklets(resources);
  await storeValue(resources, 'xs-tempo:' + table.tempoTable, {t: Float64Array.from(table.t), b: Float64Array.from(table.b)});
  if (!tempoStored.has(resources.raw)) tempoStored.set(resources.raw, new Set());
  tempoStored.get(resources.raw).add(table.tempoTable);
}
/** The shell's eviction hook: delete a tempo table no voice uses from this context's store. */
function releaseTempo({resources, table}) {
  if (tempoStored.get(resources.raw)?.delete(table.tempoTable)) deleteValue(resources, 'xs-tempo:' + table.tempoTable);
}
/** True unless the voice references a shared tempo table this context's store does not hold. */
const tempoResident = (resources, timing) => !timing?.beats?.tempoTable || !!tempoStored.get(resources.raw)?.has(timing.beats.tempoTable);

function requireTables(resources, ids) {
  const done = stored.get(resources.raw);
  const missing = ids.filter(id => !done?.has(id));
  if (missing.length) throw new Error('XenSound hybrid tables are not loaded in this context (' + missing.join(', ') + '): await prepareInstruments() first.');
}

// A voice sounds (and holds its cost) until its musical release plus amp.release, a stop margin and
// two render quanta for the kernel's release ramp.
const hybridStopTail = (values, sampleRate) => values['amp.release'] + HYBRID_STOP_MARGIN + 256 / sampleRate;
/** Audio time a scheduled voice stops (its lifetime source ends): what cost prediction (G-0.3) holds it to. */
export const hybridVoiceEnd = (values, at, release, sampleRate) => Math.max(at, release) + hybridStopTail(values, sampleRate);

/**
 * Kernel clock from the shell's timing: project beat knots re-expressed against the voice's age. A
 * shared tempo table (G-2.3) held by the context's store is referenced by id (`resident`); otherwise
 * (not prepared in this context, or evicted) the voice carries the knots it can reach, which sound the same.
 */
export function voiceClock(timing, {resident = true} = {}) {
  const beats = timing?.beats;
  if (!beats || !beats.t.length) return {t: [], b: [], bpm: timing?.bpm ?? 120};
  const origin = timing.projectSeconds, bpm = timing.bpm ?? 120;
  if (beats.tempoTable && resident) return {table: beats.tempoTable, origin, bpm};
  const k = clockKnots(timing);
  return {t: k.t.slice(k.lo, k.hi + 1).map(s => s - origin), b: Array.from(k.b.slice(k.lo, k.hi + 1)), bpm};
}

function buildHybrid(v) {
  const {context, destination, values, at, release, hz, points, dynamic = 0.14, seed = 'voice', resources, timing = null} = v;
  requireWorklets(resources);
  const ids = hybridTableIds(values);
  requireTables(resources, ids);
  const sr = context.sampleRate;
  const cfg = voiceConfig(values, {startFrame: Math.round(at * sr), startAge: timing?.age ?? 0, dynamic, hz,
    projectSeconds: timing?.projectSeconds ?? 0, clock: voiceClock(timing, {resident: tempoResident(resources, timing)}), seed});
  const nodes = [], sources = [];
  // Offline renders: a late start is an error, and the processor announces itself (Stage 1, 1.1).
  const offline = typeof context.whenFinished === 'function', announce = offline && announces(resources);
  try {
    const node = new AudioWorkletNode(resources.raw, 'xs-hybrid-voice', {numberOfInputs: 1, numberOfOutputs: 1,
      outputChannelCount: [cfg.stereo ? 2 : 1], processorOptions: {cfg, tables: ids, offline, announce}});
    watchWorkletNode(node, resources, 'hybrid voice', {ready: announce ? expectReady(resources) : null});
    nodes.push(node);
    const frequency = node.parameters.get('frequency'), gate = node.parameters.get('gate');
    scheduleTrajectory(frequency, hz, points, at, 1);
    gate.setValueAtTime(1, at);
    const tail = hybridStopTail(values, sr);
    let stopAt = null;
    if (release !== null) { gate.setValueAtTime(0, Math.max(at, release)); stopAt = hybridVoiceEnd(values, at, release, sr); }
    const life = context.createConstantSource();
    life.offset.value = 0;
    nodes.push(life);
    life.connect(node);
    node.connect(destination);
    sources.push(life);
    life.start(at);
    if (stopAt !== null) life.stop(stopAt);
    return {
      sources, nodes, stopAt,
      targets: {'pitch.offset': {unit: 'cents', params: [node.parameters.get('detune')]},
        'filter.cutoff': {unit: 'cents', params: [node.parameters.get('cutoff')]},
        'fm.index': {unit: 'factor', params: [node.parameters.get('index')]}},
      release(t) {
        const r = Math.max(t, at);
        gate.cancelScheduledValues(r);
        gate.setValueAtTime(0, r);
        const s = r + tail;
        life.stop(s);
        return s;
      },
      retune(next, now) { frequency.setTargetAtTime(next, now, HYBRID_RETUNE_TIME_CONSTANT); }
    };
  } catch (error) {
    for (const s of sources) { try { s.stop(); } catch {} }
    for (const n of nodes) { try { n.disconnect(); } catch {} }
    throw error;
  }
}

// ---- Voice pool (audit G-5.1) ----------------------------------------------------------------
// One xs-hybrid-pool node per destination node runs the pooled voices routed there. The voices of one
// scheduling call reach a new node through its constructor (a microtask after the call), which is
// sample-exact everywhere. Live, the pool then stays open and later voices arrive by message (well
// ahead of their start: the transport schedules 250 ms ahead); it closes after POOL_IDLE_MS without
// voices. Offline, port messages can arrive long after the render has moved on, so every scheduling
// call gets new, sealed pool nodes that end with their last voice.
const POOL_IDLE_MS = 2000;
const pools = new WeakMap();   // raw context -> Map(destination node -> pool)
const unopened = new Set();    // pools holding voices whose node is not created yet
/** The shell's commit hook: create the nodes of pools that received voices in this scheduling call. */
function commitPools() { for (const pool of [...unopened]) pool.open(); }
function poolFor(resources, context, destination) {
  if (!pools.has(resources.raw)) pools.set(resources.raw, new Map());
  const byDestination = pools.get(resources.raw);
  let pool = byDestination.get(destination);
  if (pool) return pool;
  const offline = typeof context.whenFinished === 'function';
  let node = null, next = 1, idle = null, closed = false;
  const pending = [], ended = new Map();   // id -> callback
  const deliver = list => node.port.postMessage(list);
  function open() {
    unopened.delete(pool);
    if (closed || node) return;
    const announce = offline && announces(resources);
    node = new AudioWorkletNode(resources.raw, 'xs-hybrid-pool', {numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
      processorOptions: {voices: pending.splice(0), sealed: offline, announce}});
    const ready = announce ? expectReady(resources) : null;
    // D-046; the handlers below replace the watcher's and still report every failure.
    watchWorkletNode(node, resources, 'voice pool', {ready});
    node.connect(destination);
    node.port.onmessage = e => {
      const d = e.data;
      if (d.ready) ready?.();
      if (d.error) resources.reportError?.(new Error('XenSound hybrid voice failed: ' + d.error));
      if (d.late) resources.reportError?.(new Error('XenSound voice pool: a voice arrived ' + Math.round(d.frames / context.sampleRate * 1000) + ' ms after its start.'));
      for (const id of d.ended ?? []) {
        const fn = ended.get(id);
        if (!fn) continue;
        ended.delete(id);
        try { fn(); } catch (error) { resources.reportError?.(error); }
      }
      pool.idleCheck();
    };
    node.onprocessorerror = () => { ready?.(); resources.reportError?.(new Error('XenSound voice pool stopped with an error.')); pool.close(); };
    // Sealed (offline) pools take no more voices: the next scheduling call opens a new one.
    if (offline && byDestination.get(destination) === pool) byDestination.delete(destination);
  }
  const unhook = resources.onStop?.(() => pool.close()) ?? (() => {});
  pool = {
    add(message, onEnded) {
      if (idle) { clearTimeout(idle); idle = null; }
      const id = next++;
      ended.set(id, onEnded);
      const m = {op: 'add', id, ...message};
      if (node) deliver([m]);
      else { if (!pending.length) { unopened.add(pool); queueMicrotask(open); } pending.push(m); }
      return id;
    },
    send(message) { if (node) deliver([message]); else { const i = pending.findIndex(m => m.id === message.id);
      if (message.op === 'kill' && i >= 0) pending.splice(i, 1); else pending.push(message); } },
    open,
    drop(id) { ended.delete(id); pool.idleCheck(); },
    idleCheck() {
      if (offline || ended.size || idle || typeof setTimeout !== 'function') return;
      idle = setTimeout(() => { idle = null; if (!ended.size) pool.close(); }, POOL_IDLE_MS);
    },
    close() {
      if (closed) return;
      closed = true;
      unhook(); unopened.delete(pool);
      if (byDestination.get(destination) === pool) byDestination.delete(destination);
      if (node) { node.port.postMessage([{op: 'close'}]); try { node.disconnect(); } catch {} }
      for (const fn of ended.values()) { try { fn(); } catch (error) { resources.reportError?.(error); } }
      ended.clear(); pending.length = 0;
    }};
  byDestination.set(destination, pool);
  return pool;
}

/**
 * Pooled voice (G-5.1): the hybrid voice of buildHybrid, run inside the destination's pool node.
 * Returns {stopAt, fade(at, seconds, stopMargin), kill()}; onEnded runs once the voice has ended.
 */
function poolHybrid({context, destination, values, at, release, hz, points, dynamic = 0.14, seed = 'voice', resources, timing = null, onEnded}) {
  requireWorklets(resources);
  const ids = hybridTableIds(values);
  requireTables(resources, ids);
  const sr = context.sampleRate;
  const cfg = voiceConfig(values, {startFrame: Math.round(at * sr), startAge: timing?.age ?? 0, dynamic, hz,
    projectSeconds: timing?.projectSeconds ?? 0, clock: voiceClock(timing, {resident: tempoResident(resources, timing)}), seed});
  const stopAt = hybridVoiceEnd(values, at, release, sr);
  const frame = t => Math.ceil(t * sr - 1e-6);
  const pool = poolFor(resources, context, destination);
  let done = false;
  const id = pool.add({cfg, tables: ids, stereo: !!cfg.stereo, at, hz, points: (points ?? []).map(p => ({offsetSeconds: p.offsetSeconds, hz: p.hz})),
    startFrame: cfg.startFrame, releaseFrame: frame(Math.max(at, release)), endFrame: frame(stopAt)}, () => { if (!done) { done = true; onEnded(); } });
  return {stopAt,
    fade(t, seconds, margin) { pool.send({op: 'fade', id, frame: t * sr, length: seconds * sr, end: frame(t + seconds + margin)}); },
    kill() { if (done) return; done = true; pool.send({op: 'kill', id}); pool.drop(id); }};
}

export const HYBRID_ENGINE = Object.freeze({engineId: 'xs-hybrid', engineVersion: 1,
  targets: Object.freeze(['pitch.offset', 'filter.cutoff', 'fm.index']),
  costPerVoice: values => { requireSampleAssets(values); return hybridCost(values); },
  tailSeconds: values => hybridTail(values),
  prepare: prepareHybrid,
  prepareTempo,
  releaseTempo,
  build: buildHybrid,
  pool: poolHybrid,
  commit: commitPools,
  // Offline renders wait for their voices' processors before resuming (Stage 1, 1.1).
  settle: ({resources, timeoutMs}) => processorsSettled(resources, timeoutMs),
  insert: insertFx,
  insertCost: pendingFxCost,
  // Pure lifetimes for cost prediction (cost-timeline.mjs, G-0.3).
  voiceEnd: ({values, at, release, sampleRate}) => hybridVoiceEnd(values, at, release, sampleRate),
  insertSections: ({values, instanceId, destination, timing}) => fxSections(values, instanceId, destination, timing)});
