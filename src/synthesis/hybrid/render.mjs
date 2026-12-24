// XenSound Studio — host-independent PCM harness for xs.hybrid@1 (Node or browser main thread).
//
// Runs the same kernel as the AudioWorklet with the same parameter laws the engine schedules:
// `frequency` follows the nominal trajectory with exponential (log-linear) segments evaluated at
// each sample time, exactly as AudioParam.exponentialRampToValueAtTime does; `gate` drops to 0 at
// the release sample. Used by unit tests, calibration and measurements; it never touches Web Audio.
import {createHybridKernel} from './kernel.mjs';
import {voiceConfig, hybridTables} from './definition.mjs';

const K = createHybridKernel();
export const HYBRID_KERNEL = K;

/** Nominal frequency at seconds t after the onset: {hz, points:[{offsetSeconds, hz}]} (held after the last point). */
export function curveAt(hz, points, t) {
  let t0 = 0, h0 = hz;
  for (const p of points ?? []) {
    if (t < p.offsetSeconds) return h0 * (p.hz / h0) ** ((t - t0) / (p.offsetSeconds - t0));
    t0 = p.offsetSeconds; h0 = p.hz;
  }
  return h0;
}

/**
 * Render notes through the kernel.
 * notes: [{hz, points?, onset (s), release (s) | null, dynamic?, seed?, age?, projectSeconds?, clock?,
 *          detune?: t => cents, cutoff?: t => cents, index?: t => factor}]
 * Returns {left, right, sampleRate, voices: [{nanResets}]}.
 */
export function renderHybrid(values, notes, {sampleRate = 48000, seconds, quantum = 128, tables} = {}) {
  const frames = Math.ceil(seconds * sampleRate);
  const left = new Float32Array(frames), right = new Float32Array(frames);
  const store = tables ?? new Map(hybridTables(values).map(t => [t.id, t]));
  const qL = new Float32Array(quantum), qR = new Float32Array(quantum);
  const freq = new Float32Array(quantum), gate = new Float32Array(quantum), det = new Float32Array(quantum), cut = new Float32Array(quantum), idx = new Float32Array(quantum);
  const one = new Float32Array([1]), zero = new Float32Array([0]);
  const voices = notes.map(n => {
    const startFrame = Math.round(n.onset * sampleRate);
    const cfg = voiceConfig(values, {startFrame, startAge: n.age ?? 0, dynamic: n.dynamic ?? 0.14, hz: n.hz,
      projectSeconds: n.projectSeconds ?? 0, clock: n.clock ?? null, seed: n.seed ?? 'voice'});
    return {n, startFrame, voice: new K.Voice(cfg, store, sampleRate), alive: true};
  });
  for (let f0 = 0; f0 < frames; f0 += quantum) {
    const len = Math.min(quantum, frames - f0);
    for (const v of voices) {
      if (!v.alive || f0 + len <= v.startFrame) continue;
      const {n} = v;
      for (let i = 0; i < len; i++) {
        const t = (f0 + i) / sampleRate, rel = t - n.onset;
        // Before the onset the parameter holds its first value (setValueAtTime at the onset).
        freq[i] = curveAt(n.hz, n.points, Math.max(0, rel));
        gate[i] = n.release !== null && n.release !== undefined && t >= n.release ? 0 : 1;
        det[i] = n.detune ? n.detune(rel) : 0; cut[i] = n.cutoff ? n.cutoff(rel) : 0; idx[i] = n.index ? n.index(rel) : 1;
      }
      const P = {freq: freq.subarray(0, len), gate: gate.subarray(0, len), detune: n.detune ? det.subarray(0, len) : zero,
        cutoff: n.cutoff ? cut.subarray(0, len) : zero, index: n.index ? idx.subarray(0, len) : one};
      v.alive = v.voice.process(qL, qR, len, f0, P);
      for (let i = 0; i < len; i++) { left[f0 + i] += qL[i]; right[f0 + i] += qR[i]; }
    }
  }
  return {left, right, sampleRate, voices: voices.map(v => ({nanResets: v.voice.nanResets, alive: v.alive}))};
}
