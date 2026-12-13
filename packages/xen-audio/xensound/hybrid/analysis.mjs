// XenSound Studio — measurement methods (pure; Node, browser main thread or tests).
//
// frequencyByPhase  Phase-slope estimation: complex demodulation at the expected frequency over
//                   Hann windows spanning ≥ 8 cycles, unwrapped phase regressed on time. Resolution
//                   is independent of FFT bin width (the brief's 0.1-cent accuracy gate).
// outOfModel        Out-of-model energy of a stationary harmonic tone. Spectral mask: 4-term
//                   Blackman–Harris window (−92 dB side lobes), every bin within ±6 bins of a modeled
//                   harmonic k·f0 < fs/2 counts as modeled; bins 0–5 (DC) are excluded; everything else
//                   is out-of-model (aliases, interpolation images, noise). Result in dBc; a silent
//                   region (all modeled lines above Nyquist) reports −∞ with silent: true.
// loudness          ITU-R BS.1770-4 integrated loudness (K-weighting, 400 ms blocks, 75 % overlap,
//                   absolute gate −70 LUFS, relative gate −10 LU). K-weighting is realised with the
//                   RBJ-form shelf (1500 Hz, +4 dB, Q 1/√2) and high-pass (38 Hz, Q 0.5) used by
//                   pyloudnorm, within 0.1 dB of the standard's 48 kHz coefficients.
// truePeak          BS.1770-4 Annex 2 style: 4× oversampling by a windowed-sinc interpolator (48 taps
//                   per phase, Kaiser β 8), maximum absolute value, in dBTP.
import {fft} from './tables.mjs';

export const db = x => 20 * Math.log10(x);
export const cents = (a, b) => 1200 * Math.log2(a / b);

export function frequencyByPhase(pcm, sampleRate, expected, {start = 0, end = pcm.length / sampleRate, cycles = 8} = {}) {
  const a = Math.floor(start * sampleRate), b = Math.floor(end * sampleRate);
  const len = Math.min(b - a, Math.max(256, Math.ceil(cycles * sampleRate / expected)));
  const hop = Math.max(1, Math.floor(len / 2));
  const w = Float64Array.from({length: len}, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / len));
  const times = [], phases = [];
  for (let s = a; s + len <= b; s += hop) {
    let re = 0, im = 0;
    for (let i = 0; i < len; i++) {
      const n = s + i, ph = -2 * Math.PI * expected * n / sampleRate;
      re += w[i] * pcm[n] * Math.cos(ph); im += w[i] * pcm[n] * Math.sin(ph);
    }
    times.push((s + len / 2) / sampleRate); phases.push(Math.atan2(im, re));
  }
  if (times.length < 3) throw new RangeError('frequencyByPhase: the region is too short.');
  for (let i = 1; i < phases.length; i++) {
    let d = phases[i] - phases[i - 1];
    d -= 2 * Math.PI * Math.round(d / (2 * Math.PI));
    phases[i] = phases[i - 1] + d;
  }
  const n = times.length, mt = times.reduce((s, x) => s + x, 0) / n, mp = phases.reduce((s, x) => s + x, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (times[i] - mt) * (phases[i] - mp); den += (times[i] - mt) ** 2; }
  return expected + num / den / (2 * Math.PI);
}

/** Power spectrum of pcm[start .. start + n) with a 4-term Blackman–Harris window (n a power of two). */
export function powerSpectrum(pcm, start, n) {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = 2 * Math.PI * i / (n - 1);
    const w = 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x);
    re[i] = (pcm[start + i] ?? 0) * w;
  }
  fft(re, im);
  const out = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) out[k] = re[k] * re[k] + im[k] * im[k];
  return out;
}

export const MASK_BINS = 6;
export function outOfModel(pcm, sampleRate, f0, {start = 0.25, n = 65536, ratios = null} = {}) {
  const power = powerSpectrum(pcm, Math.floor(start * sampleRate), n), bin = sampleRate / n;
  const modeled = new Uint8Array(power.length);
  const lines = ratios ? ratios.map(r => r * f0) : Array.from({length: Math.floor(0.5 * sampleRate / f0)}, (_, k) => (k + 1) * f0);
  for (const f of lines) {
    if (f >= sampleRate / 2) continue;
    const c = Math.round(f / bin);
    for (let k = Math.max(0, c - MASK_BINS); k <= Math.min(power.length - 1, c + MASK_BINS); k++) modeled[k] = 1;
  }
  let inside = 0, outside = 0;
  for (let k = MASK_BINS; k < power.length; k++) (modeled[k] ? (inside += power[k]) : (outside += power[k]));
  // A silent region (every modeled line above Nyquist, the taper closed) has no out-of-model energy.
  if (inside < 1e-20 && outside < 1e-20) return {dBc: -Infinity, modeled: inside, outOfModel: outside, silent: true};
  return {dBc: 10 * Math.log10(Math.max(outside, 1e-30) / Math.max(inside, 1e-30)), modeled: inside, outOfModel: outside, silent: false};
}

/** Largest sample-to-sample step, and the largest second difference (a click shows as a spike). */
export function discontinuity(pcm, a = 0, b = pcm.length) {
  let step = 0, curve = 0;
  for (let i = Math.max(2, a); i < b; i++) {
    step = Math.max(step, Math.abs(pcm[i] - pcm[i - 1]));
    curve = Math.max(curve, Math.abs(pcm[i] - 2 * pcm[i - 1] + pcm[i - 2]));
  }
  return {step, curve};
}

function biquad(x, [b0, b1, b2, a0, a1, a2]) {
  const y = new Float64Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}
function kWeight(x, fs) {
  let w0 = 2 * Math.PI * 1500 / fs, A = 10 ** (4 / 40), alpha = Math.sin(w0) / (2 * Math.SQRT1_2), c = Math.cos(w0), sa = 2 * Math.sqrt(A) * alpha;
  const shelf = [A * ((A + 1) + (A - 1) * c + sa), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - sa),
    (A + 1) - (A - 1) * c + sa, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - sa];
  w0 = 2 * Math.PI * 38 / fs; alpha = Math.sin(w0) / (2 * 0.5); c = Math.cos(w0);
  const hp = [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha];
  return biquad(biquad(x, shelf), hp);
}

/** Integrated loudness (LUFS) of one or two channels. Returns −Infinity when every block is gated. */
export function loudness(channels, fs) {
  const k = channels.map(ch => kWeight(ch, fs)), block = Math.round(0.4 * fs), hop = Math.round(0.1 * fs);
  const z = [];
  for (let s = 0; s + block <= k[0].length; s += hop) {
    let sum = 0;
    for (const ch of k) { let e = 0; for (let i = s; i < s + block; i++) e += ch[i] * ch[i]; sum += e / block; }
    z.push(sum);
  }
  const L = e => -0.691 + 10 * Math.log10(e);
  const abs = z.filter(e => L(e) > -70);
  if (!abs.length) return -Infinity;
  const rel = L(abs.reduce((s, e) => s + e, 0) / abs.length) - 10;
  const kept = abs.filter(e => L(e) > rel);
  return L(kept.reduce((s, e) => s + e, 0) / kept.length);
}

const TP_TAPS = 48, TP = (() => {
  const bessel = x => { let s = 1, t = 1; for (let k = 1; k < 30; k++) { t *= (x / 2) / k; s += t * t; } return s; };
  const n = TP_TAPS * 4, out = [0, 1, 2, 3].map(() => new Float64Array(TP_TAPS)), mid = (n - 1) / 2, i0 = bessel(8);
  for (let i = 0; i < n; i++) {
    const x = (i - mid) / 4, sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    out[i % 4][Math.floor(i / 4)] = sinc * bessel(8 * Math.sqrt(1 - ((i - mid) / mid) ** 2)) / i0;
  }
  return out;
})();
/** True peak in dBTP over the given channels. */
export function truePeak(channels) {
  let peak = 0;
  for (const ch of channels) for (let i = TP_TAPS; i < ch.length; i++) {
    for (let p = 0; p < 4; p++) {
      const h = TP[p];
      let s = 0;
      for (let t = 0; t < TP_TAPS; t++) s += h[t] * ch[i - t];
      if (Math.abs(s) > peak) peak = Math.abs(s);
    }
    if (Math.abs(ch[i]) > peak) peak = Math.abs(ch[i]);
  }
  return db(Math.max(peak, 1e-12));
}

export const rms = (pcm, a = 0, b = pcm.length) => { let s = 0; for (let i = a; i < b; i++) s += pcm[i] * pcm[i]; return Math.sqrt(s / Math.max(1, b - a)); };
