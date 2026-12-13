// B.05.3–B.05.5 AudioWorklet runtime (decision D-005: worklets only where native nodes cannot express
// the method, gated by portable-release evidence, research Q3).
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

export const WORKLET_PROCESSORS = Object.freeze(['xs-additive-bank', 'xs-pm-operators', 'xs-sampler', 'xs-store', 'xs-hybrid-voice']);

// XenSound Studio hybrid voice (xs.hybrid@1). The kernel is the same function the PCM harness runs
// (hybrid/render.mjs), embedded by source; tables arrive once per context through the store
// ('xs-table:' + id) and are shared by every voice. Parameters: `frequency` f0(t) (a-rate, D-009),
// `detune` acoustic cents, `cutoff` expression cents, `index` expression factor, `gate` (1 held,
// < 0.5 from the musical release on). processorOptions: {cfg} from hybrid/definition.mjs voiceConfig.
const HYBRID_WORKLET = String.raw`
const HK = (${createHybridKernel.toString()})();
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
    this.cfg = options.processorOptions.cfg;
    this.ids = options.processorOptions.tables;
    this.life = new Lifetime();
    this.voice = null;
    this.failed = false;
    this.params = {freq: null, detune: null, cutoff: null, index: null, gate: null};
  }
  process(inputs, outputs, parameters) {
    if (!this.life.alive(inputs)) return false;
    const out = outputs[0], L = out[0], R = out.length > 1 ? out[1] : null;
    if (this.failed) { L.fill(0); if (R) R.fill(0); return true; }
    if (!this.voice) {
      const tables = new Map();
      for (const id of this.ids) { const t = store.get('xs-table:' + id); if (!t) { L.fill(0); if (R) R.fill(0); return true; } tables.set(id, t); }
      try { this.voice = new HK.Voice(this.cfg, tables, sampleRate); }
      catch (error) { this.failed = true; this.port.postMessage({error: String(error && error.message || error)}); L.fill(0); if (R) R.fill(0); return true; }
    }
    const P = this.params;
    P.freq = parameters.frequency; P.detune = parameters.detune; P.cutoff = parameters.cutoff; P.index = parameters.index; P.gate = parameters.gate;
    const alive = this.voice.process(L, R, L.length, currentFrame, P);
    return alive;
  }
}
registerProcessor('xs-hybrid-voice', HybridVoice);
`;

export const WORKLET_SOURCE = String.raw`
const TABLE_BITS = 12, TABLE_SIZE = 1 << TABLE_BITS, TWO_PI = 2 * Math.PI;
const SINE = new Float64Array(TABLE_SIZE + 1);
for (let i = 0; i <= TABLE_SIZE; i++) SINE[i] = Math.sin(TWO_PI * i / TABLE_SIZE);
// Phase in cycles [0, 1). Linear interpolation of a 4096-point table: error below 3e-7 (−130 dB).
function sine(phase) {
  const x = phase * TABLE_SIZE, i = x | 0, f = x - i;
  return SINE[i] + (SINE[i + 1] - SINE[i]) * f;
}
function taper(f, a, b) {
  if (f <= a) return 1;
  if (f >= b) return 0;
  return (1 + Math.cos(Math.PI * (f - a) / (b - a))) / 2;
}
const store = globalThis.__xsStore ??= new Map();

class Lifetime {
  constructor() { this.seen = false; }
  alive(inputs) {
    const live = inputs[0] && inputs[0].length > 0;
    if (live) this.seen = true;
    return live || !this.seen;
  }
}

// Additive sine bank: y = Σ a_k · g(f0·r_k) · e^(−t/τ_k) · sin(2π φ_k), φ_k' = f0(t)·r_k·2^(detune/1200)/fs.
class AdditiveBank extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name: 'frequency', defaultValue: 440, minValue: 0, maxValue: 1e6, automationRate: 'a-rate'},
      {name: 'detune', defaultValue: 0, minValue: -4800, maxValue: 4800, automationRate: 'a-rate'}];
  }
  constructor(options) {
    super();
    const o = options.processorOptions;
    this.n = o.ratios.length;
    this.ratios = Float64Array.from(o.ratios);
    this.amps = Float64Array.from(o.amps);
    this.phases = Float64Array.from(o.phases, p => ((p / TWO_PI) % 1 + 1) % 1);
    this.decay = Float64Array.from(o.decays, d => d > 0 ? Math.exp(-1 / (d * sampleRate)) : 1);
    this.level = new Float64Array(this.n).fill(1);
    this.start = o.startFrame;
    this.a = o.taperStart * sampleRate;
    this.b = o.taperEnd * sampleRate;
    this.life = new Lifetime();
    this.f0 = new Float64Array(128);
  }
  // Partial-outer loops accumulate into the output; when frequency and detune are constant over the
  // render quantum the increment and taper are computed once per partial per quantum (exact: they are
  // constant), otherwise per sample. A partial above the taper end still advances its phase, so it
  // re-enters continuously if a glide brings it back below.
  process(inputs, outputs, parameters) {
    if (!this.life.alive(inputs)) return false;
    const out = outputs[0][0], N = out.length, freq = parameters.frequency, det = parameters.detune;
    out.fill(0);
    const s0 = Math.max(0, Math.min(N, this.start - currentFrame));
    if (s0 >= N) return true;
    const inv = 1 / sampleRate, a = this.a, b = this.b, count = N - s0;
    if (freq.length === 1 && det.length === 1) {
      const f0 = freq[0] * (det[0] === 0 ? 1 : Math.pow(2, det[0] / 1200));
      for (let k = 0; k < this.n; k++) {
        const f = f0 * this.ratios[k], inc = f * inv, g = this.amps[k] * taper(f, a, b), dk = this.decay[k];
        let p = this.phases[k], lv = this.level[k];
        if (g > 0) {
          for (let i = s0; i < N; i++) {
            out[i] += g * lv * sine(p);
            p += inc; if (p >= 1) p -= Math.floor(p);
            lv *= dk;
          }
        } else {
          p += inc * count; p -= Math.floor(p);
          if (dk !== 1) lv *= Math.pow(dk, count);
        }
        this.phases[k] = p; this.level[k] = lv;
      }
      return true;
    }
    const f0 = this.f0;
    for (let i = s0; i < N; i++) {
      const d = det.length === 1 ? det[0] : det[i];
      f0[i] = (freq.length === 1 ? freq[0] : freq[i]) * (d === 0 ? 1 : Math.pow(2, d / 1200));
    }
    for (let k = 0; k < this.n; k++) {
      const r = this.ratios[k], amp = this.amps[k], dk = this.decay[k];
      let p = this.phases[k], lv = this.level[k];
      for (let i = s0; i < N; i++) {
        const f = f0[i] * r;
        if (f < b) out[i] += amp * (f <= a ? 1 : taper(f, a, b)) * lv * sine(p);
        p += f * inv; if (p >= 1) p -= Math.floor(p);
        lv *= dk;
      }
      this.phases[k] = p; this.level[k] = lv;
    }
    return true;
  }
}
registerProcessor('xs-additive-bank', AdditiveBank);

// Phase-modulation operators (DX-style). Operators are evaluated in the given order each sample:
// phase argument 2π φ_k + Σ_j I_j·index·(y_j + bias_j)
//       + feedback_k · (y_k[n−1] + y_k[n−2]) / 2.
// Carriers sum to the output with their levels. φ_k' = (f0·r_k + offsetHz_k)/fs.
class PmOperators extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name: 'frequency', defaultValue: 440, minValue: 0, maxValue: 1e6, automationRate: 'a-rate'},
      {name: 'detune', defaultValue: 0, minValue: -4800, maxValue: 4800, automationRate: 'a-rate'},
      {name: 'index', defaultValue: 1, minValue: 0, maxValue: 64, automationRate: 'a-rate'}];
  }
  constructor(options) {
    super();
    const o = options.processorOptions;
    this.ops = o.operators.map(op => ({ratio: op.ratio, offset: op.offsetHz, index: op.index, level: op.level,
      bias: op.bias, feedback: op.feedback, carrier: op.carrier, phase: 0, y1: 0, y2: 0,
      decay: op.decay > 0 ? Math.exp(-1 / (op.decay * sampleRate)) : 1, env: 1}));
    this.matrix = o.matrix;          // matrix[k] = list of modulator indices j feeding operator k
    this.order = o.order;
    this.start = o.startFrame;
    this.a = o.taperStart * sampleRate;
    this.b = o.taperEnd * sampleRate;
    this.out = new Float64Array(this.ops.length);
    this.life = new Lifetime();
  }
  process(inputs, outputs, parameters) {
    if (!this.life.alive(inputs)) return false;
    const out = outputs[0][0], freq = parameters.frequency, det = parameters.detune, idx = parameters.index;
    const ops = this.ops, order = this.order, matrix = this.matrix, outs = this.out, inv = 1 / sampleRate, a = this.a, b = this.b;
    for (let i = 0; i < out.length; i++) {
      if (currentFrame + i < this.start) { out[i] = 0; continue; }
      const d = det.length === 1 ? det[0] : det[i];
      const f0 = (freq.length === 1 ? freq[0] : freq[i]) * (d === 0 ? 1 : Math.pow(2, d / 1200));
      const scale = idx.length === 1 ? idx[0] : idx[i];
      let y = 0;
      for (let o = 0; o < order.length; o++) {
        const k = order[o], op = ops[k], mods = matrix[k];
        let arg = op.feedback * (op.y1 + op.y2) / 2;
        // A modulator's DC bias adds to its output before the index: in PM this is a constant phase
        // shift of the target (no frequency change); compare FM, where it shifts the frequency.
        for (let m = 0; m < mods.length; m++) { const j = mods[m]; arg += ops[j].index * scale * (outs[j] + ops[j].bias); }
        let p = op.phase + arg / TWO_PI;
        p -= Math.floor(p);
        const v = sine(p) * op.env;
        op.y2 = op.y1; op.y1 = v;
        outs[k] = v;
        const f = f0 * op.ratio + op.offset;
        if (op.carrier) { const af = f < 0 ? -f : f; if (af < b) y += op.level * (af <= a ? 1 : taper(af, a, b)) * v; }
        let q = op.phase + f * inv;
        q -= Math.floor(q);
        op.phase = q;
        op.env *= op.decay;
      }
      out[i] = y;
    }
    return true;
  }
}
registerProcessor('xs-pm-operators', PmOperators);

// Per-sample sampler: position advances by playbackRate = f0(t)·2^(detune/1200)/referenceHz ·
// (bufferRate/fs) every sample (continuous glides, no render-quantum staircase). Cubic Hermite
// (Catmull–Rom) interpolation. Optional sustain loop [loopStart, loopEnd) in source frames.
class Sampler extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name: 'frequency', defaultValue: 440, minValue: 0, maxValue: 1e6, automationRate: 'a-rate'},
      {name: 'detune', defaultValue: 0, minValue: -4800, maxValue: 4800, automationRate: 'a-rate'}];
  }
  constructor(options) {
    super();
    const o = options.processorOptions;
    this.id = o.bufferId;
    this.ref = o.referenceHz;
    this.rate = o.bufferRate / sampleRate;
    this.loop = o.loop;
    this.loopStart = o.loopStart;
    this.loopEnd = o.loopEnd;
    this.pos = o.offsetFrames;
    this.start = o.startFrame;
    this.life = new Lifetime();
  }
  process(inputs, outputs, parameters) {
    if (!this.life.alive(inputs)) return false;
    const data = store.get(this.id), out = outputs[0][0];
    if (!data) { out.fill(0); return true; }
    const freq = parameters.frequency, det = parameters.detune, n = data.length;
    const loop = this.loop, ls = this.loopStart, le = this.loopEnd, span = le - ls, step = this.rate / this.ref;
    const at = k => {
      if (loop && k >= le) k = ls + (k - le) % span;
      return k < 0 ? data[0] : k >= n ? 0 : data[k];
    };
    for (let i = 0; i < out.length; i++) {
      if (currentFrame + i < this.start) { out[i] = 0; continue; }
      const d = det.length === 1 ? det[0] : det[i];
      const f0 = (freq.length === 1 ? freq[0] : freq[i]) * (d === 0 ? 1 : Math.pow(2, d / 1200));
      const p = this.pos, j = Math.floor(p), t = p - j;
      if (j >= n - 1 && !loop) { out[i] = 0; continue; }
      const y0 = at(j - 1), y1 = at(j), y2 = at(j + 1), y3 = at(j + 2);
      out[i] = y1 + 0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0)));
      let next = p + f0 * step;
      if (loop && next >= le) next = ls + (next - le) % span;
      this.pos = next;
    }
    return true;
  }
}
registerProcessor('xs-sampler', Sampler);

// Buffer store: sample data is posted once per context and shared by every sampler voice.
class Store extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = e => {
      const {id, data} = e.data;
      store.set(id, data);
      this.port.postMessage({stored: id, length: data.length});
    };
  }
  process() { return true; }
}
registerProcessor('xs-store', Store);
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

/**
 * Report a worklet voice's failure through the engine's onError instead of letting it play silence:
 * an exception in the processor (processorerror) or an error the processor posts ({error}).
 */
export function watchWorkletNode(node, resources, label) {
  const report = message => resources.reportError?.(new Error('XenSound ' + label + ' failed: ' + message));
  node.onprocessorerror = event => report(event?.message || 'the audio processor stopped with an error');
  node.port.onmessage = e => { if (e.data && e.data.error) report(String(e.data.error)); };
  return node;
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
