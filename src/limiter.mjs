// Output limiter: a linked-stereo peak limiter between the mix bus and the output protector.
//
// Why: the protector (engine.mjs outputCurve) is a static soft clipper. It is transparent up to 0.6 and
// bends towards 0.95 above that, so a dense chord at an ordinary level was being distorted, and its
// harmonics alias because the shaper is not oversampled. The limiter turns the level down smoothly
// instead, so the protector only catches what the limiter cannot (its attack overshoot).
//
// Properties the rest of the engine relies on:
// - A short look-ahead (default 3 ms) so the gain is already down when a peak arrives: no overshoot
//   into the protector and no flattened crests. The delay is reported (limiterLatencySeconds) and the
//   shell adds it to outputLatency() and audibleTime(); scheduling on the audio clock is unchanged.
// - Transparent below the threshold: the gain is exactly 1, so a signal that never reaches the
//   threshold leaves the limiter as a pure delay of limiterLatencyFrames, sample for sample.
// - Explicit fallback: where AudioWorklet is unavailable the chain stays protector-only and
//   getStatus().outputStage says 'protector'. Nothing else changes.
//
// Levels are in signal units at the engine's mix input (the protector's curve domain: identity up to
// 0.6, ceiling 0.95). Times are seconds.

export const LIMITER_DEFAULTS = Object.freeze({threshold: 0.6, lookahead: 0.003, hold: 0.04, release: 0.25});
export const LIMITER_PROCESSOR = 'xen-output-limiter';

export function checkLimiterOptions(options) {
  if (options === false) return null;
  const o = {...LIMITER_DEFAULTS, ...(options === true || options === undefined ? {} : options)};
  const ok = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  if (!ok(o.threshold, 0.01, 0.95)) throw new RangeError('Limiter threshold must be within [0.01, 0.95].');
  if (!ok(o.lookahead, 0, 0.01)) throw new RangeError('Limiter look-ahead must be within [0, 0.01] s.');
  if (!ok(o.hold, 0, 0.5)) throw new RangeError('Limiter hold must be within [0, 0.5] s.');
  if (!ok(o.release, 0.01, 5)) throw new RangeError('Limiter release must be within [0.01, 5] s.');
  return Object.freeze(o);
}

/** The limiter's delay in frames at `sampleRate` (look-ahead + 1). */
export const limiterLatencyFrames = (options, sampleRate) => Math.max(0, Math.round(options.lookahead * sampleRate)) + 1;

// `scale` converts the protector's curve domain to the node's input: the node sits after the shell's
// input gain, and the protector reads its input × 4, so scale is 0.25 whatever the headroom gain.
export const LIMITER_SOURCE = String.raw`
class XenOutputLimiter extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const p = options.processorOptions;
    this.threshold = p.threshold * p.scale;
    this.release = Math.exp(-1 / (p.release * sampleRate));
    this.holdFrames = Math.round(p.hold * sampleRate);
    // Look-ahead of L frames: the signal is delayed by L; the gain is the minimum required gain over
    // the next L + 1 input frames, released exponentially, then averaged over L + 1 frames, so it
    // reaches every peak's required gain exactly when that peak leaves the delay (no overshoot).
    const L = this.L = Math.max(0, Math.round(p.lookahead * sampleRate)), N = this.N = L + 1;
    this.delayL = new Float32Array(N); this.delayR = new Float32Array(N); this.dp = 0;
    this.qv = new Float64Array(N + 1); this.qi = new Float64Array(N + 1); this.qh = 0; this.qt = 0; this.qn = 0;
    this.box = new Float64Array(N).fill(1); this.bp = 0; this.sum = N; this.below = 0;
    this.env = 1; this.held = 0; this.frame = 0;
  }
  process(inputs, outputs) {
    const input = inputs[0], out = outputs[0], oL = out[0], oR = out[1];
    const L = input[0], R = input[1] || L, n = oL.length;
    const t = this.threshold, rel = this.release, hold = this.holdFrames, N = this.N;
    const dL = this.delayL, dR = this.delayR, qv = this.qv, qi = this.qi, Q = N + 1, box = this.box;
    let dp = this.dp, qh = this.qh, qt = this.qt, qn = this.qn, bp = this.bp, sum = this.sum, below = this.below;
    let env = this.env, held = this.held, f = this.frame;
    for (let i = 0; i < n; i++, f++) {
      const l = L ? L[i] : 0, r = L ? R[i] : 0;
      const a = l < 0 ? -l : l, b = r < 0 ? -r : r, m = a > b ? a : b;
      const target = m > t ? t / m : 1;
      // Sliding minimum of the targets over the last N frames (monotonic queue).
      while (qn && qv[(qt + Q - 1) % Q] >= target) { qt = (qt + Q - 1) % Q; qn--; }
      qv[qt] = target; qi[qt] = f; qt = (qt + 1) % Q; qn++;
      while (qi[qh] <= f - N) { qh = (qh + 1) % Q; qn--; }
      const need = qv[qh];
      // Instant down, hold, then exponential release towards the requirement; within 0.0009 dB of
      // unity the gain snaps to exactly 1 (an inaudible step) so the limiter becomes transparent again.
      if (need <= env) { env = need; held = hold; }
      else if (held > 0) held--;
      else { env = need + (env - need) * rel; if (need === 1 && env > 0.9999) env = 1; }
      // Box average over N frames; exactly 1 whenever every frame in the window is 1.
      const old = box[bp];
      if (old !== 1) below--;
      if (env !== 1) below++;
      box[bp] = env; bp = (bp + 1) % N;
      sum += env - old;
      let g;
      if (below === 0) { g = 1; sum = N; } else g = sum / N;
      // Delay line: read the frame written N - 1 frames ago, then write the new one.
      const rp = dp, yl = dL[rp], yr = dR[rp];
      dL[dp] = l; dR[dp] = r; dp = (dp + 1) % N;
      if (g === 1) { oL[i] = yl; if (oR) oR[i] = yr; }
      else { oL[i] = yl * g; if (oR) oR[i] = yr * g; }
    }
    this.dp = dp; this.qh = qh; this.qt = qt; this.qn = qn; this.bp = bp; this.sum = sum; this.below = below;
    this.env = env; this.held = held; this.frame = f;
    return true;
  }
}
registerProcessor('${LIMITER_PROCESSOR}', XenOutputLimiter);
`;

const loaded = new WeakMap();   // raw context -> Promise<boolean>

/** Register the limiter processor in a context once. Resolves false (never rejects) when unavailable. */
export function loadLimiter(raw) {
  if (!raw?.audioWorklet || typeof globalThis.AudioWorkletNode !== 'function') return Promise.resolve(false);
  let p = loaded.get(raw);
  if (!p) {
    p = (async () => {
      const blob = () => URL.createObjectURL(new Blob([LIMITER_SOURCE], {type: 'text/javascript'}));
      const data = () => 'data:text/javascript;charset=utf-8,' + encodeURIComponent(LIMITER_SOURCE);
      // file:// pages have an opaque origin where Chromium refuses Blob-URL modules (see worklets.mjs).
      const opaque = globalThis.location?.origin === 'null' || globalThis.location?.protocol === 'file:';
      for (const make of opaque ? [data, blob] : [blob, data]) {
        const url = make();
        try { await raw.audioWorklet.addModule(url); return true; }
        catch { /* try the other URL form */ }
        finally { if (make === blob) URL.revokeObjectURL(url); }
      }
      return false;
    })();
    loaded.set(raw, p);
  }
  return p;
}

/** A limiter node for `raw`, or null if it cannot be built. Two channels, linked detection. */
export function createLimiterNode(raw, options, scale) {
  try {
    return new AudioWorkletNode(raw, LIMITER_PROCESSOR, {numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
      processorOptions: {threshold: options.threshold, lookahead: options.lookahead, hold: options.hold, release: options.release, scale}});
  } catch { return null; }
}
