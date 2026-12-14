// AudioWorklet runtime of the synthesis layer: the hybrid voice (xs.hybrid@1, the one synthesis engine
// since D-049) and the store that shares wavetables and sample data between voices.
//
// The processor source is inlined here and loaded from a Blob URL, so the portable single-file lab
// needs no separate module file (proposal §12). If a browser cannot load it, `loadWorklets` rejects
// with an explicit "unavailable" error and the instrument reports that state; there is no silent
// fallback to a different sound.
//
// Lifetime: each voice node has one input fed by the voice's ConstantSourceNode "lifetime" source,
// which the shared shell starts and stops like any oscillator. Once that input has been seen and then
// disappears (source ended or disconnected), the processor returns false and is released.

import {createHybridKernel} from './hybrid/kernel.mjs';

export const WORKLET_PROCESSORS = Object.freeze(['xs-store', 'xs-hybrid-voice', 'xs-silence', 'xs-hybrid-pool']);

// XenSound Studio hybrid voice (xs.hybrid@1). The kernel is the same function the PCM harness runs
// (hybrid/render.mjs), embedded by source; tables arrive once per context through the store
// ('xs-table:' + id) and are shared by every voice. Parameters: `frequency` f0(t) (a-rate, D-009),
// `detune` acoustic cents, `cutoff` expression cents, `index` expression factor, `gate` (1 held,
// < 0.5 from the musical release on). processorOptions: {cfg} from hybrid/definition.mjs voiceConfig,
// tables, and for offline renders `offline` (a voice whose kernel starts after its onset frame is
// reported as an error: the render would otherwise be silently wrong) and `announce` (post {ready}
// from the constructor, so a chunked render can wait for its voices before it resumes, Stage 1 1.1).
const HYBRID_WORKLET = String.raw`
const HK = (${createHybridKernel.toString()})();
// A voice configuration with its shared tempo table resolved from the store (G-2.3), or null while
// the table has not arrived.
function withClock(cfg) {
  if (!cfg.clock || !cfg.clock.table) return cfg;
  const clock = store.get('xs-tempo:' + cfg.clock.table);
  return clock ? {...cfg, clock: {t: clock.t, b: clock.b, origin: cfg.clock.origin, bpm: cfg.clock.bpm}} : null;
}
class HybridVoice extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name: 'frequency', defaultValue: 440, minValue: 0, maxValue: 1e6, automationRate: 'a-rate'},
      {name: 'detune', defaultValue: 0, minValue: -4800, maxValue: 4800, automationRate: 'a-rate'},
      {name: 'cutoff', defaultValue: 0, minValue: -9600, maxValue: 9600, automationRate: 'k-rate'},
      {name: 'index', defaultValue: 1, minValue: -1, maxValue: 9, automationRate: 'k-rate'},
      {name: 'gate', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'a-rate'}];
  }
  constructor(options) {
    super();
    const o = options.processorOptions;
    this.cfg = o.cfg;
    this.ids = o.tables;
    this.offline = !!o.offline;
    this.life = new Lifetime();
    this.voice = null;
    this.failed = false;
    this.params = {freq: null, detune: null, cutoff: null, index: null, gate: null};
    if (o.announce) this.port.postMessage({ready: true});
  }
  process(inputs, outputs, parameters) {
    if (!this.life.alive(inputs)) return false;
    const out = outputs[0], L = out[0], R = out.length > 1 ? out[1] : null;
    if (this.failed) { L.fill(0); if (R) R.fill(0); return true; }
    if (!this.voice) {
      const tables = new Map();
      for (const id of this.ids) { const t = store.get('xs-table:' + id); if (!t) { L.fill(0); if (R) R.fill(0); return true; } tables.set(id, t); }
      const cfg = withClock(this.cfg);
      if (!cfg) { L.fill(0); if (R) R.fill(0); return true; }
      try { this.voice = new HK.Voice(cfg, tables, sampleRate); }
      catch (error) { this.failed = true; this.port.postMessage({error: String(error && error.message || error)}); L.fill(0); if (R) R.fill(0); return true; }
      if (this.offline && currentFrame > this.cfg.startFrame)
        this.port.postMessage({error: 'it started ' + ((currentFrame - this.cfg.startFrame) * 1000 / sampleRate).toFixed(1) +
          ' ms after its onset in an offline render (its audio processor was not ready in time)'});
    }
    const P = this.params;
    P.freq = parameters.frequency; P.detune = parameters.detune; P.cutoff = parameters.cutoff; P.index = parameters.index; P.gate = parameters.gate;
    const alive = this.voice.process(L, R, L.length, currentFrame, P);
    return alive;
  }
}
registerProcessor('xs-hybrid-voice', HybridVoice);

// Voice pool (audit G-5.1): many hybrid voices in one node, summed into its stereo output. Voices
// arrive by message ({op: 'add'}) with sample frames for start, release (gate) and stop, and the same
// nominal trajectory law as the per-node path's frequency AudioParam (exponential between knots, D-009).
// The shell's 60 ms fade arrives as {op: 'fade'} (the same raised-cosine curve), cancellation as
// {op: 'kill'}. Ended voices are posted back ({ended: [ids]}); a voice that arrived after its start
// frame is reported ({late}).
const POOL_FADE = Float32Array.from({length: 129}, (_, i) => (1 + Math.cos((Math.PI * i) / 128)) / 2);
class HybridPool extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.voices = new Map(); this.closed = false;
    this.L = new Float32Array(128); this.R = new Float32Array(128);
    // Voices given at construction are exact in every context (offline renders deliver port messages
    // late); a sealed pool takes no more voices and ends when its last voice has ended.
    const o = (options && options.processorOptions) || {};
    this.sealed = !!o.sealed;
    for (const m of o.voices || []) this.handle(m);
    if (o.announce) this.port.postMessage({ready: true});
    this.port.onmessage = e => { for (const m of e.data) this.handle(m); };
  }
  handle(m) {
    if (m.op === 'add') {
      if (currentFrame > m.startFrame + 128) this.port.postMessage({late: m.id, frames: currentFrame - m.startFrame});
      this.voices.set(m.id, {m, voice: null, failed: false, seg: 0, fade: -1, fadeLen: 0, end: m.endFrame,
        P: {freq: new Float32Array(m.points.length ? 128 : 1), detune: new Float32Array([0]), cutoff: new Float32Array([0]),
          index: new Float32Array([1]), gate: new Float32Array(1)}});
      if (!m.points.length) this.voices.get(m.id).P.freq[0] = m.hz;
    } else if (m.op === 'fade') {
      const v = this.voices.get(m.id);
      if (v && (v.fade < 0 || m.frame < v.fade)) { v.fade = m.frame; v.fadeLen = m.length; v.end = Math.min(v.end, m.end); }
    } else if (m.op === 'kill') this.voices.delete(m.id);
    else if (m.op === 'close') this.closed = true;
  }
  // Nominal frequency for frames f0 .. f0 + n - 1 (exponential segments between knots, held after).
  trajectory(v, f0, n) {
    const m = v.m, out = v.P.freq, sr = sampleRate;
    for (let j = 0; j < n; j++) {
      const t = (f0 + j) / sr - m.at;
      let k = v.seg;
      while (k < m.points.length && t > m.points[k].offsetSeconds) k++;
      v.seg = k;
      if (t <= 0 || k === 0 && m.points.length === 0) { out[j] = m.hz; continue; }
      if (k >= m.points.length) { out[j] = m.points[m.points.length - 1].hz; continue; }
      const t0 = k ? m.points[k - 1].offsetSeconds : 0, h0 = k ? m.points[k - 1].hz : m.hz, p = m.points[k], span = p.offsetSeconds - t0;
      out[j] = span > 0 ? h0 * Math.pow(p.hz / h0, (t - t0) / span) : p.hz;
    }
  }
  process(inputs, outputs) {
    if (this.closed) return false;
    const out = outputs[0], L = out[0], R = out[1] || out[0], n = L.length, f0 = currentFrame;
    let ended = null;
    const finish = id => { this.voices.delete(id); (ended = ended || []).push(id); };
    for (const [id, v] of this.voices) {
      if (f0 >= v.end) { finish(id); continue; }
      if (f0 + n <= v.m.startFrame) continue;   // not started: the kernel would only write zeros
      if (!v.voice) {
        const tables = new Map();
        let ready = true;
        for (const tid of v.m.tables) { const t = store.get('xs-table:' + tid); if (!t) { ready = false; break; } tables.set(tid, t); }
        const cfg = ready ? withClock(v.m.cfg) : null;
        if (!cfg) continue;
        try { v.voice = new HK.Voice(cfg, tables, sampleRate); }
        catch (error) { this.port.postMessage({error: String(error && error.message || error), id}); finish(id); continue; }
      }
      const P = v.P;
      if (v.m.points.length) this.trajectory(v, f0, n);
      // Gate: 1 until the musical release frame, then 0 (setValueAtTime semantics).
      if (f0 + n <= v.m.releaseFrame) { if (P.gate.length !== 1) P.gate = new Float32Array(1); P.gate[0] = 1; }
      else if (f0 >= v.m.releaseFrame) { if (P.gate.length !== 1) P.gate = new Float32Array(1); P.gate[0] = 0; }
      else { if (P.gate.length !== n) P.gate = new Float32Array(n); for (let j = 0; j < n; j++) P.gate[j] = f0 + j < v.m.releaseFrame ? 1 : 0; }
      const q = this.L, r = this.R;
      const alive = v.voice.process(q, r, n, f0, P);
      // The shell's fade: setValueCurveAtTime(curve, fade, length) on the voice gain.
      if (v.fade >= 0 && f0 + n > v.fade) {
        for (let j = 0; j < n; j++) {
          const x = (f0 + j - v.fade) / v.fadeLen;
          if (x < 0) continue;
          let g = 0;
          if (x < 1) { const k = x * 128, i = Math.floor(k); g = POOL_FADE[i] + (POOL_FADE[i + 1] - POOL_FADE[i]) * (k - i); }
          q[j] *= g; r[j] *= g;
        }
      }
      if (v.m.stereo) for (let j = 0; j < n; j++) { L[j] += q[j]; R[j] += r[j]; }
      else for (let j = 0; j < n; j++) { L[j] += q[j]; R[j] += q[j]; }
      if (!alive) finish(id);
    }
    if (ended) this.port.postMessage({ended});
    return !(this.sealed && this.voices.size === 0);
  }
}
registerProcessor('xs-hybrid-pool', HybridPool);
`;

export const WORKLET_SOURCE = String.raw`
const store = globalThis.__xsStore ??= new Map();

class Lifetime {
  constructor() { this.seen = false; }
  alive(inputs) {
    const live = inputs[0] && inputs[0].length > 0;
    if (live) this.seen = true;
    return live || !this.seen;
  }
}

// Store: wavetables and sample data are posted once per context and shared by every hybrid voice.
class Store extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = e => {
      const {id, data} = e.data;
      if (e.data.delete) { store.delete(id); return; }
      store.set(id, data);
      this.port.postMessage({stored: id, length: data.length});
    };
  }
  process() { return true; }
}
registerProcessor('xs-store', Store);

// Silence meter (audit G-4.2): posts {silent} once its input has stayed below threshold (absolute
// sample value) for the given seconds, then ends. An input with no active connections counts as silent.
class Silence extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions;
    this.need = Math.ceil(o.seconds * sampleRate); this.limit = o.threshold; this.quiet = 0; this.done = false;
    this.port.onmessage = () => { this.done = true; };
  }
  process(inputs) {
    if (this.done) return false;
    const channels = inputs[0] || [];
    let loud = false;
    for (const x of channels) { for (let i = 0; i < x.length; i++) if (!(Math.abs(x[i]) < this.limit)) { loud = true; break; } if (loud) break; }
    if (loud) { this.quiet = 0; return true; }
    this.quiet += channels.length ? channels[0].length : 128;
    if (this.quiet < this.need) return true;
    this.done = true;
    this.port.postMessage({silent: currentTime});
    return false;
  }
}
registerProcessor('xs-silence', Silence);
` + HYBRID_WORKLET;

/**
 * Load the processors into a context once (cached per context through the shell's resources).
 * Rejects with an explicit unavailable error when AudioWorklet or module loading (Blob and data:
 * URLs) is not supported (insecure context, browser policy).
 */
const ready = new WeakSet();
/** True once the processors are registered in this context (prepareInstruments has completed). */
export const workletsReady = resources => ready.has(resources.raw);

/** Throw an explicit error when a worklet voice is scheduled before its runtime is prepared. */
export function requireWorklets(resources) {
  if (!workletsReady(resources))
    throw new Error('XenSound worklet runtime is not ready in this context: await prepareInstruments() first (or it is unavailable here).');
}

export function loadWorklets(resources) {
  return resources.cache('xs-worklets', async () => {
    const raw = resources.raw;
    if (!raw?.audioWorklet || typeof globalThis.AudioWorkletNode !== 'function')
      throw new Error('XenSound worklet runtime unavailable: AudioWorklet is not supported here (needs a secure context).');
    // Module URL: a Blob URL, or a data: URL. Pages opened from file:// have an opaque origin, where
    // Chromium refuses Blob-URL worklet modules but accepts data: URLs; secure origins accept both
    // (some CSPs forbid one of them). The same processor source is loaded either way; if neither
    // loads, the runtime is unavailable and the error says so (never a substitute runtime).
    const blob = () => URL.createObjectURL(new Blob([WORKLET_SOURCE], {type: 'text/javascript'}));
    const data = () => 'data:text/javascript;charset=utf-8,' + encodeURIComponent(WORKLET_SOURCE);
    const opaque = globalThis.location?.origin === 'null' || globalThis.location?.protocol === 'file:';
    const failures = [];
    for (const make of opaque ? [data, blob] : [blob, data]) {
      const url = make();
      try { await raw.audioWorklet.addModule(url); failures.length = 0; break; }
      catch (error) { failures.push((make === blob ? 'Blob URL: ' : 'data: URL: ') + (error?.message ?? error)); }
      finally { if (make === blob) URL.revokeObjectURL(url); }
    }
    if (failures.length) throw new Error('XenSound worklet runtime unavailable: ' + failures.join('; '));
    ready.add(raw);
    return true;
  });
}

// Readiness of processors in offline renders (Stage 1, 1.1). AudioWorklet processors are constructed
// asynchronously on the audio thread. A chunked offline render creates a window's voices while it is
// suspended and then resumes, rendering far faster than real time: a voice whose processor is not
// constructed in time starts late. Processors created with `announce` post {ready} from their
// constructor; processorsSettled() resolves once every announced processor of the context has.
const unannounced = new WeakMap();   // raw context -> Set of pending promises
const unheard = new WeakSet();       // raw contexts where an announcement timed out: stop announcing
/** True when processors created now in this (offline) context should announce their construction. */
export const announces = resources => !unheard.has(resources.raw);
/** Register a processor that will announce itself; returns ready(), to call on {ready} or failure. */
export function expectReady(resources) {
  let set = unannounced.get(resources.raw);
  if (!set) unannounced.set(resources.raw, set = new Set());
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  set.add(pending);
  let done = false;
  return () => { if (done) return; done = true; set.delete(pending); resolve(); };
}
/**
 * Resolves true once every announced processor of the context is constructed, or false after
 * timeoutMs. A browser that does not deliver the announcements while the render is suspended times
 * out once; that context then stops announcing, and late voices are still reported as errors.
 */
export async function processorsSettled(resources, timeoutMs = 2000) {
  const set = unannounced.get(resources.raw);
  if (!set || !set.size) return true;
  let timer;
  const timeout = new Promise(r => { timer = setTimeout(() => r(false), timeoutMs); });
  const settled = await Promise.race([Promise.all([...set]).then(() => true), timeout]);
  clearTimeout(timer);
  if (!settled) { unheard.add(resources.raw); set.clear(); }
  return settled;
}

/**
 * Report a worklet voice's failure through the engine's onError instead of letting it play silence:
 * an exception in the processor (processorerror) or an error the processor posts ({error}). With
 * `ready` (from expectReady), the processor's {ready} announcement, or a failure, settles it.
 */
export function watchWorkletNode(node, resources, label, {ready = null} = {}) {
  const report = message => resources.reportError?.(new Error('XenSound ' + label + ' failed: ' + message));
  node.onprocessorerror = event => { ready?.(); report(event?.message || 'the audio processor stopped with an error'); };
  node.port.onmessage = e => {
    if (e.data && e.data.ready) ready?.();
    if (e.data && e.data.error) report(String(e.data.error));
  };
  return node;
}

/** Delete a value from the worklet store; the next storeValue for `id` posts it again. */
export function deleteValue(resources, id) {
  resources.forget?.('xs-buffer:' + id);
  if (!workletsReady(resources)) return;
  const node = resources.cache('xs-store-node', () => new AudioWorkletNode(resources.raw, 'xs-store', {numberOfInputs: 0, numberOfOutputs: 1}));
  node.port.postMessage({id, delete: true});
}

/** Post sample data to the worklet store once per context; resolves when stored. */
export function storeBuffer(resources, id, data) {
  return storeValue(resources, id, Float32Array.from(data));
}

/**
 * Post a structured-clonable value to the worklet store under `id`, once per context; resolves with
 * the stored length (or undefined) when the processor has it. Sample data and hybrid wavetables use it.
 */
export function storeValue(resources, id, value) {
  return resources.cache('xs-buffer:' + id, async () => {
    await loadWorklets(resources);
    const node = resources.cache('xs-store-node', () => new AudioWorkletNode(resources.raw, 'xs-store', {numberOfInputs: 0, numberOfOutputs: 1}));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('XenSound sample store did not answer for ' + id + '.')), 10000);
      const listener = e => {
        if (e.data?.stored !== id) return;
        clearTimeout(timer);
        node.port.removeEventListener('message', listener);
        resolve(e.data.length);
      };
      node.port.addEventListener('message', listener);
      node.port.start();
      node.port.postMessage({id, data: value});
    });
  });
}
