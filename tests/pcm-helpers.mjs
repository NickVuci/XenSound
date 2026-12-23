// Browser-side PCM measurement helpers (plain ES module, loaded into the test page).
export const SR = 48000;

import {offlineAdapter} from '../src/offline-context.mjs';
import {limiterLatencyFrames, checkLimiterOptions} from '../src/limiter.mjs';
export {offlineAdapter};

// The engine renders through its whole output chain, the look-ahead limiter included. The limiter is
// a pure delay below its threshold, so the context renders `delay` extra frames and render() returns
// the PCM from `delay` on: every time and level assertion applies to the real output, aligned.
export async function offline(createXenAudioEngine, seconds, {clock, ...options} = {}) {
  const limiter = checkLimiterOptions(options.outputLimiter);
  const delay = limiter && typeof AudioWorkletNode === 'function' ? limiterLatencyFrames(limiter, SR) : 0;
  const length = Math.ceil(SR * seconds);
  const ctx = new OfflineAudioContext(1, length + delay, SR);
  const errors = [], adapter = offlineAdapter(ctx);
  // Control scheduling time before rendering in browsers without OfflineAudioContext.suspend().
  if (clock) Object.defineProperty(adapter, 'currentTime', {get: clock});
  const engine = createXenAudioEngine({createContext: () => adapter, onError: e => errors.push(String(e)), maxVoices: 4096, budget: 1e6, ...options});
  await engine.prepare();
  const shift = engine.getStatus().outputStage === 'limiter' ? delay : 0;
  return {engine, ctx, errors, async render() {
    const pcm = (await ctx.startRendering()).getChannelData(0).slice(shift, shift + length);
    if (errors.length) throw Error(errors.join('; '));
    if (!pcm.every(Number.isFinite)) throw Error('nonfinite PCM');
    return pcm;
  }};
}

export const peak = (pcm, a = 0, b = pcm.length / SR) => {
  let p = 0;
  for (let i = Math.floor(a * SR); i < Math.min(pcm.length, Math.floor(b * SR)); i++) p = Math.max(p, Math.abs(pcm[i]));
  return p;
};
export const rms = (pcm, a, b) => {
  let s = 0, n = 0;
  for (let i = Math.floor(a * SR); i < Math.floor(b * SR); i++) { s += pcm[i] * pcm[i]; n++; }
  return Math.sqrt(s / n);
};
export const maxStep = (pcm, a, b) => {
  let m = 0;
  for (let i = Math.max(1, Math.floor(a * SR)); i < Math.floor(b * SR); i++) m = Math.max(m, Math.abs(pcm[i] - pcm[i - 1]));
  return m;
};
export const cents = (a, b) => 1200 * Math.log2(a / b);
export const db = x => 20 * Math.log10(x);

/** Power spectrum, 4-term Blackman-Harris window, radix-2 FFT. */
export function spectrum(pcm, start, n) {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = 2 * Math.PI * i / (n - 1);
    re[i] = pcm[start + i] * (0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x));
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  const power = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) power[k] = re[k] * re[k] + im[k] * im[k];
  return power;
}

/** Parabolic-interpolated peak frequency within [loHz, hiHz]. */
export function peakHz(power, n, loHz = 0, hiHz = SR / 2) {
  let k = Math.max(1, Math.ceil(loHz * n / SR));
  const end = Math.min(power.length - 2, Math.floor(hiHz * n / SR));
  for (let i = k + 1; i <= end; i++) if (power[i] > power[k]) k = i;
  const a = Math.log(power[k - 1] + 1e-30), b = Math.log(power[k]), c = Math.log(power[k + 1] + 1e-30);
  return (k + 0.5 * (a - c) / (a - 2 * b + c)) * SR / n;
}

/** Energy within +/- 8 bins of hz (relative power of a partial). */
export function bandPower(power, n, hz) {
  const centre = Math.round(hz * n / SR);
  let s = 0;
  for (let k = Math.max(1, centre - 8); k <= Math.min(power.length - 1, centre + 8); k++) s += power[k];
  return s;
}

/** Energy farther than 8 bins from every harmonic of f0 below Nyquist, relative to total. */
export function aliasRatioDb(power, n, f0) {
  const bin = SR / n;
  let total = 0, alias = 0;
  for (let k = 1; k < power.length; k++) {
    total += power[k];
    const h = Math.round(k * bin / f0);
    if (!(h >= 1 && Math.abs(k - h * f0 / bin) <= 8)) alias += power[k];
  }
  return 10 * Math.log10(alias / total + 1e-30);
}

/** RBJ biquad magnitude with linear Q (Web Audio formulas after the engine's Q conversion). */
export function biquadMagnitude(type, f0, q, f) {
  const w0 = 2 * Math.PI * f0 / SR, c = Math.cos(w0), alpha = Math.sin(w0) / (2 * q);
  let b;
  if (type === 'lowpass') b = [(1 - c) / 2, 1 - c, (1 - c) / 2];
  else if (type === 'highpass') b = [(1 + c) / 2, -(1 + c), (1 + c) / 2];
  else if (type === 'bandpass') b = [alpha, 0, -alpha];
  else if (type === 'notch') b = [1, -2 * c, 1];
  const a = [1 + alpha, -2 * c, 1 - alpha], w = 2 * Math.PI * f / SR;
  const ev = k => [k[0] + k[1] * Math.cos(w) + k[2] * Math.cos(2 * w), -(k[1] * Math.sin(w) + k[2] * Math.sin(2 * w))];
  const [nr, ni] = ev(b), [dr, di] = ev(a);
  return Math.hypot(nr, ni) / Math.hypot(dr, di);
}

/** Small deterministic PRNG for randomized fixtures. */
export function prng(seed) {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
}
