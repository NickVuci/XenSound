// XenSound Studio — wavetables for xs.hybrid@1. Pure (no Web Audio); runs on the main thread, never
// in the audio callback.
//
// Every bundled table is original material generated here from a documented recipe (harmonic
// amplitudes and phases, or a closed-form cycle). Nothing is sampled from other instruments or
// products. Catalogue IDs are stable: a patch that names `vowels` always means this recipe.
//
// Band limiting. A table is a list of frames; each frame is stored at ten mip levels l = 0..9 holding
// harmonics 1..H_l with H_l = 512 >> l, rendered by inverse FFT at 8× oversampling (size max(256, 8 H)).
// The kernel chooses the richest level whose harmonics all lie below Nyquist and crossfades with the
// next poorer level so the top partial fades in below 0.4 fs (kernel.mjs mipChoice).
// Frames are normalised to the RMS of a unit sine (1/√2) so that morphing keeps a steady loudness.

export const MIP_HARMONICS = Object.freeze([512, 256, 128, 64, 32, 16, 8, 4, 2, 1]);
export const MAX_HARMONIC = 512;
// 8× oversampling. The kernel reads with 4-point (third-order) Lagrange interpolation, whose images
// fall as (h/N)⁴ in amplitude: ≤ −72 dB below each harmonic even for flat spectra at the top of a level.
const LEVEL_SIZES = MIP_HARMONICS.map(h => Math.max(256, (h <= 128 ? 16 : 8) * h));
const LEVEL_OFFSETS = [];
// Each level is stored as [x(N−1), x(0) … x(N−1), x(0), x(1)]; `offset` points at x(0).
{ let o = 0; for (const n of LEVEL_SIZES) { LEVEL_OFFSETS.push(o + 1); o += n + 3; } }
export const FRAME_STRIDE = LEVEL_SIZES.reduce((s, n) => s + n + 3, 0);
export const CYCLE_LIMITS = Object.freeze({frames: 8, sizes: Object.freeze([256, 512, 1024, 2048]), totalSamples: 8192, wavBytes: 1 << 20, wavFrames: 1 << 16});
const TWO_PI = 2 * Math.PI;
const freeze = Object.freeze;

// ---- FFT (iterative radix-2, in place) ----------------------------------------------------------------
export function fft(re, im, inverse = false) {
  const n = re.length;
  if (n & (n - 1)) throw new RangeError('FFT size must be a power of two.');
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/**
 * A frame spectrum: amp[h], phase[h] for h = 1..512 meaning Σ amp[h] · sin(2π h φ + phase[h]).
 * Returns the cycle sampled at `size` points with harmonics 1..limit.
 */
function renderCycle(spec, size, limit) {
  const re = new Float64Array(size), im = new Float64Array(size);
  const top = Math.min(limit, size / 2 - 1, MAX_HARMONIC);
  for (let h = 1; h <= top; h++) {
    const a = spec.amp[h];
    if (!a) continue;
    re[h] = a * Math.cos(spec.phase[h]); im[h] = a * Math.sin(spec.phase[h]);
  }
  fft(re, im, true);
  return im;   // Im Σ c_h e^{2πihn/N} = Σ a_h sin(2πhn/N + θ_h)
}

const emptySpectrum = () => ({amp: new Float64Array(MAX_HARMONIC + 1), phase: new Float64Array(MAX_HARMONIC + 1)});

/** Harmonic spectrum of one cycle sampled at a power-of-two size (DC removed). */
export function cycleSpectrum(samples) {
  const n = samples.length, re = Float64Array.from(samples), im = new Float64Array(n);
  fft(re, im);
  const spec = emptySpectrum();
  for (let h = 1; h <= Math.min(MAX_HARMONIC, n / 2 - 1); h++) {
    // x = Σ (2|X_h|/N) cos(ω + arg X_h) = Σ a_h sin(ω + arg X_h + π/2)
    spec.amp[h] = 2 * Math.hypot(re[h], im[h]) / n;
    spec.phase[h] = Math.atan2(im[h], re[h]) + Math.PI / 2;
  }
  return spec;
}

function spectrumRms(spec) {
  let s = 0;
  for (let h = 1; h <= MAX_HARMONIC; h++) s += spec.amp[h] * spec.amp[h] / 2;
  return Math.sqrt(s);
}

/** Build the mip-mapped table from frame spectra. */
export function buildTable(id, spectra) {
  if (!spectra.length || spectra.length > 64) throw new RangeError('A wavetable needs 1–64 frames.');
  const data = new Float32Array(FRAME_STRIDE * spectra.length);
  spectra.forEach((spec, f) => {
    const rms = spectrumRms(spec), scale = rms > 1e-9 ? Math.SQRT1_2 / rms : 0;
    MIP_HARMONICS.forEach((H, l) => {
      const size = LEVEL_SIZES[l], cycle = renderCycle(spec, size, H), off = f * FRAME_STRIDE + LEVEL_OFFSETS[l];
      for (let i = 0; i < size; i++) data[off + i] = cycle[i] * scale;
      data[off - 1] = data[off + size - 1];   // guard samples for 4-point interpolation
      data[off + size] = data[off]; data[off + size + 1] = data[off + 1];
    });
  });
  return {id, data, frames: spectra.length, frameStride: FRAME_STRIDE,
    levels: MIP_HARMONICS.map((harmonics, l) => ({harmonics, size: LEVEL_SIZES[l], offset: LEVEL_OFFSETS[l]}))};
}

// ---- Recipes -------------------------------------------------------------------------------------------
function seeded(seed) {
  let x = 0x811c9dc5;
  for (const ch of seed) { x ^= ch.charCodeAt(0); x = Math.imul(x, 0x01000193); }
  x >>>= 0; if (!x) x = 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
}
function harmonics(fn, count = MAX_HARMONIC) {
  const spec = emptySpectrum();
  for (let h = 1; h <= count; h++) {
    const v = fn(h);
    if (Array.isArray(v)) { spec.amp[h] = Math.abs(v[0]); spec.phase[h] = v[1] + (v[0] < 0 ? Math.PI : 0); }
    else { spec.amp[h] = Math.abs(v); spec.phase[h] = v < 0 ? Math.PI : 0; }
  }
  return spec;
}
/** Spectrum of a closed-form cycle f(φ), φ ∈ [0, 1), sampled at 16384 points. */
function fromCycle(f) {
  const n = 16384, x = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) { x[i] = f(i / n); mean += x[i] / n; }
  for (let i = 0; i < n; i++) x[i] -= mean;
  return cycleSpectrum(x);
}
const lerp = (a, b, u) => a + (b - a) * u;
const frameU = (i, n) => n === 1 ? 0 : i / (n - 1);
// Formant envelope: sum of resonances (Hz, bandwidth Hz, gain) evaluated at f.
const formant = (f, list) => list.reduce((s, [fc, bw, g]) => s + g / (1 + ((f - fc) / bw) ** 2), 0.015);
const VOWELS = {
  a: [[730, 90, 1], [1090, 110, 0.5], [2440, 160, 0.25]], e: [[530, 70, 1], [1840, 100, 0.45], [2480, 150, 0.3]],
  i: [[270, 60, 1], [2290, 100, 0.35], [3010, 150, 0.3]], o: [[570, 80, 1], [840, 90, 0.55], [2410, 150, 0.12]],
  u: [[300, 60, 1], [870, 90, 0.3], [2240, 150, 0.08]]
};
const VOICE_HZ = 130;   // the voice the formant positions describe (they move with pitch, as a waveform does)
const voiceSpectrum = (formants, tilt = 0.5, top = 70) =>
  harmonics(h => h > top ? 0 : formant(h * VOICE_HZ, formants) / h ** tilt);
const mixFormants = (a, b, u) => a.map((f, i) => f.map((x, j) => lerp(x, b[i][j], u)));

const saw = h => 2 / (Math.PI * h) * (h % 2 ? 1 : -1);
const square = h => h % 2 ? 4 / (Math.PI * h) : 0;
const triangle = h => h % 2 ? 8 / (Math.PI * h) ** 2 * ((h - 1) / 2 % 2 ? -1 : 1) : 0;

/** Catalogue: stable ID → {name, category, description, frames, frame(i, n) → spectrum}. */
export const WAVETABLES = freeze({
  classic: {name: 'Classic', category: 'Classic', frames: 4, description: 'Sine, triangle, sawtooth and square (frames 0–3), ideal Fourier series.',
    frame: i => harmonics([h => h === 1 ? 1 : 0, triangle, saw, square][i])},
  pulse: {name: 'Pulse width', category: 'Classic', frames: 8, description: 'Pulse waves narrowing from 50 % to 6 % duty.',
    frame: (i, n) => { const w = lerp(0.5, 0.06, frameU(i, n)); return harmonics(h => [2 / (Math.PI * h) * Math.sin(Math.PI * h * w), Math.PI / 2 - Math.PI * h * w]); }},
  sync: {name: 'Sync sweep', category: 'Classic', frames: 8, description: 'Hard-synced sawtooth cycles, slave ratio 1 → 4.',
    frame: (i, n) => { const r = lerp(1, 4, frameU(i, n)); return fromCycle(p => 2 * ((r * p) % 1) - 1); }},
  softsquare: {name: 'Soft square', category: 'Classic', frames: 6, description: 'Square waves with progressively rounded edges (odd harmonics, steepening roll-off).',
    frame: (i, n) => { const k = lerp(0, 0.12, frameU(i, n)); return harmonics(h => h % 2 ? 4 / (Math.PI * h) * Math.exp(-k * h) : 0); }},
  vowels: {name: 'Vowels', category: 'Vocal', frames: 5, description: 'Sung a, e, i, o, u: harmonic series through three-formant envelopes for a 130 Hz voice.',
    frame: i => voiceSpectrum(VOWELS['aeiou'[i]])},
  choir: {name: 'Choir', category: 'Vocal', frames: 6, description: 'Soft "oo" opening to "ah", with a gentler high roll-off.',
    frame: (i, n) => voiceSpectrum(mixFormants(VOWELS.u, VOWELS.a, frameU(i, n)), 0.9, 40)},
  formant: {name: 'Formant sweep', category: 'Vocal', frames: 8, description: 'One resonance moving from harmonic 2 to 40 over a 1/√n base.',
    frame: (i, n) => { const c = 2 * 20 ** frameU(i, n); return harmonics(h => h > 96 ? 0 : (0.15 + 1 / (1 + ((h - c) / (0.25 * c + 0.5)) ** 2)) / Math.sqrt(h)); }},
  metal: {name: 'Metal', category: 'Metallic', frames: 6, description: 'Sparse seeded harmonic clusters with strong upper partials.',
    frame: i => { const r = seeded('xs-metal-' + i), set = new Map([[1, 0.8]]);
      for (let k = 0; k < 9; k++) set.set(2 + Math.floor(r() * (12 + 10 * i)), 0.25 + 0.75 * r());
      return harmonics(h => set.get(h) ?? 0); }},
  glass: {name: 'Glass', category: 'Metallic', frames: 6, description: 'Fundamental with a narrow high cluster that climbs from harmonic 6 to 48.',
    frame: (i, n) => { const c = 6 * 8 ** frameU(i, n); return harmonics(h => h > 128 ? 0 : (h === 1 ? 0.7 : 0) + 0.9 * Math.exp(-(((h - c) / (0.12 * c + 0.6)) ** 2))); }},
  ring: {name: 'Ring', category: 'Metallic', frames: 6, description: 'Products of two harmonic cosines (sum and difference partials), b = 3 → 13.',
    frame: (i, n) => { const b = Math.round(lerp(3, 13, frameU(i, n))); return fromCycle(p => Math.sin(TWO_PI * p) * Math.cos(TWO_PI * b * p) + 0.35 * Math.sin(TWO_PI * p)); }},
  evolve: {name: 'Evolve', category: 'Evolving', frames: 8, description: 'Dark to bright: spectral slope from −15 to −3 dB per octave, alternating emphasis.',
    frame: (i, n) => { const u = frameU(i, n), slope = lerp(15, 3, u) / 6.0206; return harmonics(h => h > 200 ? 0 : h ** -slope * (1 + 0.35 * Math.cos(Math.PI * h * u * 0.5))); }},
  walk: {name: 'Harmonic walk', category: 'Evolving', frames: 8, description: 'Fundamental with a three-harmonic band that walks from harmonic 2 to 16.',
    frame: (i, n) => { const c = lerp(2, 16, frameU(i, n)); return harmonics(h => h === 1 ? 1 : h > 40 ? 0 : 0.6 * Math.exp(-(((h - c) / 1.2) ** 2))); }},
  organ: {name: 'Registrations', category: 'Evolving', frames: 8, description: 'Drawbar-style registrations on harmonics 1–8, from flute to full.',
    frame: i => { const regs = [[1], [1, .5], [1, 0, .5], [1, .6, .4, .3], [1, .7, .5, .5, 0, .3], [1, .8, .6, .6, .3, .4, 0, .3], [.8, .8, .7, .7, .5, .5, .3, .5], [.7, .9, .8, .8, .7, .6, .5, .7]][i];
      return harmonics(h => regs[h - 1] ?? 0); }},
  reed: {name: 'Reed', category: 'Evolving', frames: 6, description: 'Odd-harmonic reed spectrum gaining even harmonics frame by frame.',
    frame: (i, n) => { const e = frameU(i, n) * 0.8; return harmonics(h => h > 80 ? 0 : (h % 2 ? 1 : e) / h ** 0.9 * Math.exp(-h / 40)); }},
  brass: {name: 'Brass', category: 'Evolving', frames: 8, description: 'Brightening brass-like spectra: emphasis on harmonics 3–8, slope −14 → −4 dB/oct.',
    frame: (i, n) => { const u = frameU(i, n), s = lerp(14, 4, u) / 6.0206; return harmonics(h => h > 160 ? 0 : h ** -s * (1 + 0.8 * u * Math.exp(-(((h - 5) / 3) ** 2)))); }},
  strings: {name: 'Bowed', category: 'Evolving', frames: 6, description: 'Sawtooth series through fixed body resonances (seeded), brightening.',
    frame: (i, n) => { const r = seeded('xs-strings'), body = Array.from({length: 6}, () => [300 + 3000 * r(), 120 + 300 * r(), 0.5 + r()]);
      const u = frameU(i, n); return harmonics(h => h > 120 ? 0 : saw(h) * (0.4 + formant(h * 196, body)) * Math.exp(-h * lerp(0.08, 0.02, u))); }},
  bass: {name: 'Round bass', category: 'Classic', frames: 6, description: 'Fundamental-heavy bass cycles that grow toward a soft sawtooth.',
    frame: (i, n) => { const u = frameU(i, n); return harmonics(h => h === 1 ? 1 : saw(h) * u * Math.exp(-h * lerp(0.6, 0.05, u))); }},
  digital: {name: 'Stepped', category: 'Evolving', frames: 8, description: 'A sine quantised to 16 → 2 levels (band-limited here, not aliased).',
    frame: (i, n) => { const q = Math.round(lerp(16, 2, frameU(i, n))); return fromCycle(p => Math.round(Math.sin(TWO_PI * p) * q / 2) / (q / 2)); }},
  fold: {name: 'Fold', category: 'Evolving', frames: 8, description: 'Sine wave-folded with growing drive: sin(g · sin 2πφ), g = 1 → 9.',
    frame: (i, n) => { const g = lerp(1, 9, frameU(i, n)); return fromCycle(p => Math.sin(g * Math.sin(TWO_PI * p))); }}
});
export const WAVETABLE_IDS = freeze(Object.keys(WAVETABLES));

const recipeCache = new Map();
/** Frame spectra of a catalogue table (cached; deterministic). */
export function tableSpectra(id) {
  const t = WAVETABLES[id];
  if (!t) throw new RangeError('Unknown wavetable ' + id + '.');
  if (!recipeCache.has(id)) recipeCache.set(id, Array.from({length: t.frames}, (_, i) => t.frame(i, t.frames)));
  return recipeCache.get(id);
}
const tableCache = new Map();
/** Built (mip-mapped) catalogue table, cached per process. */
export function catalogueTable(id) {
  if (!tableCache.has(id)) tableCache.set(id, buildTable(id, tableSpectra(id)));
  return tableCache.get(id);
}

// ---- Custom single-cycle frames (inside the patch) -----------------------------------------------------
export const CYCLE_FORMAT = 'xs-cycle-1';
const QUANTUM = 1e-4;
function deepFreeze(v) { if (v && typeof v === 'object') { Object.values(v).forEach(deepFreeze); freeze(v); } return v; }

/**
 * Validate a custom cycle: {format, name, frames: [[samples]]}, 1–8 frames of 256, 512, 1024 or 2048
 * finite samples in [−1, 1], at most 8192 in total. Samples are canonicalised to 1e-4 steps so a
 * written patch round-trips exactly. `null` (no custom cycle) is valid.
 */
export function validateCycle(c, path = 'cycle') {
  if (c === null) return null;
  const fail = m => { throw new RangeError(path + ': ' + m); };
  if (!c || typeof c !== 'object' || Array.isArray(c)) fail('must be an object or null.');
  for (const k of Object.keys(c)) if (!['format', 'name', 'frames'].includes(k)) fail('unknown field ' + k + '.');
  if (c.format !== CYCLE_FORMAT) fail('format must be ' + CYCLE_FORMAT + '.');
  if (typeof c.name !== 'string' || c.name.length > 80) fail('name must be text up to 80 characters.');
  if (!Array.isArray(c.frames) || c.frames.length < 1 || c.frames.length > CYCLE_LIMITS.frames) fail('1–8 frames required.');
  let total = 0;
  const size = c.frames[0]?.length;
  if (!CYCLE_LIMITS.sizes.includes(size)) fail('frame size must be 256, 512, 1024 or 2048 samples.');
  const frames = c.frames.map((f, i) => {
    if (!Array.isArray(f) || f.length !== size) fail('frame ' + (i + 1) + ' must have ' + size + ' samples like the first.');
    total += f.length;
    return f.map(v => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < -1 || v > 1) fail('samples must be finite numbers in [−1, 1].');
      const q = Math.round(v / QUANTUM) * QUANTUM;
      return Object.is(q, -0) ? 0 : Number(q.toFixed(4));
    });
  });
  if (total > CYCLE_LIMITS.totalSamples) fail('at most 8192 samples in total.');
  return deepFreeze({format: CYCLE_FORMAT, name: c.name, frames});
}

/** Stable content key (FNV-1a over the canonical samples) used as the custom table's ID. */
export function cycleKey(c) {
  let h = 0x811c9dc5;
  const text = JSON.stringify(c.frames);
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return 'custom:' + (h >>> 0).toString(16).padStart(8, '0') + ':' + c.frames.length + 'x' + c.frames[0].length;
}

export function customTable(c) {
  const id = cycleKey(c);
  if (!tableCache.has(id)) {
    if (tableCache.size > 256) for (const k of tableCache.keys()) if (k.startsWith('custom:')) { tableCache.delete(k); break; }
    tableCache.set(id, buildTable(id, c.frames.map(f => cycleSpectrum(f))));
  }
  return tableCache.get(id);
}

/** A custom cycle drawn from a catalogue frame (an editable starting point). */
export function cycleFromTable(id, position = 0, size = 512) {
  const spectra = tableSpectra(id), fp = position * (spectra.length - 1), i = Math.round(fp);
  const cycle = renderCycle(spectra[i], size, size / 2 - 1);
  const peak = Math.max(1e-9, ...cycle.map(Math.abs));
  return validateCycle({format: CYCLE_FORMAT, name: WAVETABLES[id].name + ' ' + (i + 1), frames: [Array.from(cycle, v => v / peak)]});
}

/** Display data: one band-limited cycle (points) and harmonic magnitudes (first 64) at a position. */
export function framePreview(source, position = 0, points = 256) {
  const spectra = typeof source === 'string' ? tableSpectra(source) : source.frames.map(f => cycleSpectrum(f));
  const fp = Math.max(0, Math.min(1, position)) * (spectra.length - 1), i = Math.floor(fp), u = fp - i, j = Math.min(i + 1, spectra.length - 1);
  const a = renderCycle(spectra[i], 2048, 255), b = renderCycle(spectra[j], 2048, 255);
  const ra = spectrumRms(spectra[i]) || 1, rb = spectrumRms(spectra[j]) || 1;
  const wave = Array.from({length: points}, (_, k) => {
    const n = Math.floor(k * 2048 / points);
    return Math.SQRT1_2 * ((1 - u) * a[n] / ra + u * b[n] / rb);
  });
  const mags = Array.from({length: 64}, (_, k) => Math.SQRT1_2 * ((1 - u) * spectra[i].amp[k + 1] / ra + u * spectra[j].amp[k + 1] / rb));
  return {wave, harmonics: mags};
}

// ---- Bounded single-cycle WAV import (local file; no network) -----------------------------------------
/** Decode RIFF/WAVE PCM (8/16/24/32-bit integer or 32-bit float, mono or stereo) to mono samples. */
export function decodeWav(bytes) {
  const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  if (buf.byteLength > CYCLE_LIMITS.wavBytes) throw new RangeError('The WAV file is larger than 1 MiB.');
  const v = new DataView(buf), tag = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (buf.byteLength < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new RangeError('Not a RIFF/WAVE file.');
  let fmt = null, data = null;
  for (let o = 12; o + 8 <= buf.byteLength;) {
    const id = tag(o), size = v.getUint32(o + 4, true), body = o + 8;
    if (body + size > buf.byteLength) throw new RangeError('Truncated WAV chunk ' + id + '.');
    if (id === 'fmt ') {
      let format = v.getUint16(body, true);
      if (format === 0xfffe && size >= 26) format = v.getUint16(body + 24, true);
      fmt = {format, channels: v.getUint16(body + 2, true), rate: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true)};
    } else if (id === 'data') data = {offset: body, size};
    o = body + size + (size & 1);
  }
  if (!fmt || !data) throw new RangeError('The WAV file has no fmt or data chunk.');
  if (fmt.channels < 1 || fmt.channels > 2) throw new RangeError('Only mono or stereo WAV files are supported.');
  const ok = (fmt.format === 1 && [8, 16, 24, 32].includes(fmt.bits)) || (fmt.format === 3 && fmt.bits === 32);
  if (!ok) throw new RangeError('Unsupported WAV encoding (use PCM 8/16/24/32-bit or 32-bit float).');
  const bytesPer = fmt.bits / 8, frameBytes = bytesPer * fmt.channels, frames = Math.floor(data.size / frameBytes);
  if (frames < 16) throw new RangeError('The WAV file is too short for a cycle.');
  if (frames > CYCLE_LIMITS.wavFrames) throw new RangeError('The WAV file has more than 65536 frames.');
  const read = o => {
    if (fmt.format === 3) return v.getFloat32(o, true);
    switch (fmt.bits) {
      case 8: return (v.getUint8(o) - 128) / 128;
      case 16: return v.getInt16(o, true) / 32768;
      case 24: { const x = v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getInt8(o + 2) << 16); return x / 8388608; }
      default: return v.getInt32(o, true) / 2147483648;
    }
  };
  const out = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < fmt.channels; c++) s += read(data.offset + i * frameBytes + c * bytesPer);
    const x = s / fmt.channels;
    if (!Number.isFinite(x)) throw new RangeError('The WAV file contains non-finite samples.');
    out[i] = x;
  }
  return {samples: out, sampleRate: fmt.rate};
}

/**
 * Turn decoded samples into a custom cycle: the file is `cycles` equal single cycles (1–8 frames),
 * each resampled periodically (Catmull–Rom) to `size` points, DC removed and peak-normalised to ≤ 1.
 */
export function cycleFromSamples(samples, {cycles = 1, size = 2048, name = 'Imported cycle'} = {}) {
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > CYCLE_LIMITS.frames) throw new RangeError('Frames must be 1–8.');
  if (!CYCLE_LIMITS.sizes.includes(size) || size * cycles > CYCLE_LIMITS.totalSamples) throw new RangeError('Invalid cycle size.');
  const len = Math.floor(samples.length / cycles);
  if (len < 8) throw new RangeError('Each cycle needs at least 8 samples.');
  const frames = [];
  let peak = 0;
  for (let c = 0; c < cycles; c++) {
    const at = k => samples[c * len + ((k % len) + len) % len];
    const f = Array.from({length: size}, (_, i) => {
      const x = i * len / size, j = Math.floor(x), t = x - j, y0 = at(j - 1), y1 = at(j), y2 = at(j + 1), y3 = at(j + 2);
      return y1 + 0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0)));
    });
    const mean = f.reduce((s, x) => s + x, 0) / size;
    for (let i = 0; i < size; i++) { f[i] -= mean; peak = Math.max(peak, Math.abs(f[i])); }
    frames.push(f);
  }
  const scale = peak > 1 ? 1 / peak : peak > 0 ? 1 : 0;
  return validateCycle({format: CYCLE_FORMAT, name: String(name).slice(0, 80), frames: frames.map(f => f.map(x => Math.max(-1, Math.min(1, x * scale))))});
}
