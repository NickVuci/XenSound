// B.05.3 spectra: pure, deterministic construction of partial lists (methods S1–S7, research §3.3).
// No DOM, no Web Audio. A spectrum is independent of musical tuning: every partial is a ratio to the
// event's nominal pitch (D-009). Tuning-derived spectra (S4, S5, S6) are explicit derivations frozen
// at construction (D-010): they record what they were derived from and never follow later changes
// of a tuning or reference unless `rederive` is called explicitly.
//
// Spectrum = frozen {
//   format: 'xs-spectrum-1', method, parameters, normalization,
//   partials: [{ratio, amplitude, phase, decay, provenance}],   // sorted by ratio, ratios distinct
//   derivation: null | {method, source, sourceKey, parameters}  // D-010 frozen snapshot
// }
// provenance: {kind: 'exact', key, text}   exact symbolic value (xen-math interval-value key)
//           | {kind: 'numerical', formula}  evaluated real number (stretch, optimisation)
//           | {kind: 'model', model, ...}   physical model parameter (stiff string, free bar)
//           | {kind: 'measured', source}    measured ratio with a cited source
//           | {kind: 'user'}                entered by hand
import * as X from '../../xen-math/index.mjs';

const freeze = Object.freeze;
export const SPECTRUM_FORMAT = 'xs-spectrum-1';
export const SPECTRUM_LIMITS = freeze({partials: 256, ratioMin: 1 / 64, ratioMax: 1024, decayMax: 60, distinct: 1e-9,
  harmonicMax: 1024, optimiseIterations: 2000});
export const NORMALIZATIONS = freeze(['none', 'sum', 'peak', 'rms', 'first']);
const TWO_PI = 2 * Math.PI;

const R = (n, d = 1) => X.BigRational.from(BigInt(n), BigInt(d));
const exactRatio = (n, d = 1) => X.normalizeIntervalValue(X.makeRationalExpr(R(n, d)));

function fail(message) { throw new RangeError('Spectrum: ' + message); }

function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { for (const x of Object.values(v)) deepFreeze(x); freeze(v); }
  return v;
}

function exactProvenance(value) {
  const key = X.intervalValueKey(value);
  return {kind: 'exact', key, text: describeKey(key)};
}

/** Human-readable form of an interval-value key such as "2:1/1;5:1/4" -> "2 · 5^(1/4)". */
export function describeKey(key) {
  if (key === '') return '1';
  return key.split(';').map(term => {
    const [prime, exponent] = term.split(':');
    return exponent === '1/1' ? prime : prime + '^(' + exponent.replace(/\/1$/, '') + ')';
  }).join(' · ');
}

function checkPartial(p, i) {
  const where = 'partial ' + (i + 1) + ': ';
  if (!p || typeof p !== 'object') fail(where + 'must be an object.');
  const {ratio, amplitude} = p, phase = p.phase ?? 0, decay = p.decay ?? 0;
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < SPECTRUM_LIMITS.ratioMin || ratio > SPECTRUM_LIMITS.ratioMax)
    fail(where + 'ratio must be a finite number in [1/64, 1024].');
  if (typeof amplitude !== 'number' || !Number.isFinite(amplitude) || amplitude < 0 || amplitude > 1)
    fail(where + 'amplitude must be a finite number in [0, 1].');
  if (typeof phase !== 'number' || !Number.isFinite(phase)) fail(where + 'phase must be finite (radians).');
  if (typeof decay !== 'number' || !Number.isFinite(decay) || decay < 0 || decay > SPECTRUM_LIMITS.decayMax)
    fail(where + 'decay must be 0 (none) or a time constant up to 60 s.');
  const provenance = p.provenance ?? {kind: 'user'};
  if (!provenance || typeof provenance.kind !== 'string') fail(where + 'invalid provenance.');
  if (provenance.kind === 'exact') {
    // Exact provenance must agree with the evaluated ratio (to binary64 evaluation accuracy).
    const value = X.parseIntervalValueKey(provenance.key), evaluated = X.evaluateIntervalValueRatio(value);
    if (Math.abs(Math.log(evaluated / ratio)) > 1e-12) fail(where + 'ratio disagrees with its exact provenance ' + provenance.key + '.');
  }
  // Phase is canonicalised to [0, 2π) so equal waveforms compare equal.
  const canonicalPhase = ((phase % TWO_PI) + TWO_PI) % TWO_PI;
  return {ratio, amplitude, phase: canonicalPhase === TWO_PI ? 0 : canonicalPhase, decay, provenance: {...provenance}};
}

/**
 * Validate and canonicalise a spectrum. Partials are sorted by ratio; equal ratios (within 1e-9
 * relative) are rejected rather than merged, because merging would need a phase convention. Throws on
 * any invalid field; never clamps.
 */
export function validateSpectrum(spectrum) {
  if (!spectrum || typeof spectrum !== 'object') fail('must be an object.');
  if (spectrum.format !== undefined && spectrum.format !== SPECTRUM_FORMAT) fail('unknown format ' + spectrum.format + '.');
  const list = spectrum.partials;
  if (!Array.isArray(list) || list.length < 1 || list.length > SPECTRUM_LIMITS.partials)
    fail('needs 1–' + SPECTRUM_LIMITS.partials + ' partials.');
  const partials = list.map(checkPartial).sort((a, b) => a.ratio - b.ratio);
  for (let i = 1; i < partials.length; i++)
    if (partials[i].ratio / partials[i - 1].ratio - 1 < SPECTRUM_LIMITS.distinct) fail('duplicate partial ratio ' + partials[i].ratio + '.');
  if (!partials.some(p => p.amplitude > 0)) fail('at least one partial must have nonzero amplitude.');
  const normalization = spectrum.normalization ?? 'none';
  if (!NORMALIZATIONS.includes(normalization)) fail('unknown normalization ' + normalization + '.');
  return deepFreeze({format: SPECTRUM_FORMAT, method: String(spectrum.method ?? 'user'), parameters: structuredClone(spectrum.parameters ?? {}),
    normalization, partials, derivation: spectrum.derivation ? structuredClone(spectrum.derivation) : null});
}

/** Deterministic amplitude normalisation. `sum`: Σa = 1; `peak`: max a = 1; `rms`: Σa² = 1; `first`: lowest partial = 1. */
export function normalize(spectrum, mode) {
  const s = validateSpectrum(spectrum);
  if (!NORMALIZATIONS.includes(mode)) fail('unknown normalization ' + mode + '.');
  const a = s.partials.map(p => p.amplitude);
  const k = mode === 'none' ? 1 : mode === 'sum' ? 1 / a.reduce((x, y) => x + y, 0) : mode === 'peak' ? 1 / Math.max(...a)
    : mode === 'rms' ? 1 / Math.sqrt(a.reduce((x, y) => x + y * y, 0)) : (a[0] > 0 ? 1 / a[0] : fail('first partial is silent.'));
  // A factor above 1 may push an amplitude above 1; the partial amplitude range then decides (rejection, no clamp).
  return validateSpectrum({...s, normalization: mode, partials: s.partials.map(p => ({...p, amplitude: p.amplitude * k}))});
}

/** Amplitude law for generated series: a(n) = n^-rolloff, or explicit list. */
function amplitudeOf(n, index, {rolloff = 1, amplitudes} = {}) {
  if (amplitudes) {
    const a = amplitudes[index];
    if (a === undefined) fail('amplitudes list is shorter than the partial list.');
    return a;
  }
  if (!Number.isFinite(rolloff) || rolloff < 0 || rolloff > 8) fail('rolloff must lie in [0, 8].');
  return n ** -rolloff;
}

function countCheck(count) {
  if (!Number.isSafeInteger(count) || count < 1 || count > SPECTRUM_LIMITS.partials) fail('partial count must be 1–256.');
}

function build(method, parameters, partials, extra = {}) {
  const raw = {format: SPECTRUM_FORMAT, method, parameters, normalization: 'none', partials, derivation: extra.derivation ?? null};
  const s = validateSpectrum(raw);
  return extra.normalization && extra.normalization !== 'none' ? normalize(s, extra.normalization) : s;
}

// ---- S1: harmonic --------------------------------------------------------------------------
/** S1. r_n = n, n = 1..count; exact integer provenance. */
export function harmonicSpectrum(count, options = {}) {
  countCheck(count);
  const partials = Array.from({length: count}, (_, i) => {
    const n = i + 1;
    return {ratio: n, amplitude: amplitudeOf(n, i, options), phase: options.phase?.(n, i) ?? 0, provenance: exactProvenance(exactRatio(n))};
  });
  return build('S1', {count, rolloff: options.amplitudes ? null : options.rolloff ?? 1}, partials, options);
}

// ---- S2: selected harmonics ----------------------------------------------------------------
/** S2. A chosen set of harmonic numbers, e.g. odd only ({select: 'odd', count}) or an explicit list. */
export function selectedHarmonicSpectrum({select = 'odd', count = 8, harmonics} = {}, options = {}) {
  let list;
  if (harmonics) list = harmonics;
  else if (select === 'odd') list = Array.from({length: count}, (_, i) => 2 * i + 1);
  else if (select === 'even') list = [1, ...Array.from({length: count - 1}, (_, i) => 2 * (i + 1))];
  else fail('select must be odd, even, or an explicit harmonics list.');
  if (!Array.isArray(list) || !list.length || list.length > SPECTRUM_LIMITS.partials ||
      !list.every(n => Number.isSafeInteger(n) && n >= 1 && n <= SPECTRUM_LIMITS.harmonicMax))
    fail('harmonic numbers must be integers in [1, 1024].');
  const partials = list.map((n, i) => ({ratio: n, amplitude: amplitudeOf(n, i, options), phase: 0, provenance: exactProvenance(exactRatio(n))}));
  return build('S2', {harmonics: [...list].sort((a, b) => a - b), rolloff: options.amplitudes ? null : options.rolloff ?? 1}, partials, options);
}

// ---- S3: stretched / compressed ------------------------------------------------------------
/**
 * S3. r_n = n^β. Specify β directly, or a pseudo-octave P (r_2 = P, β = log2 P). β = 1 is the
 * harmonic series exactly (integer provenance is kept). Otherwise provenance is numerical.
 */
export function stretchedSpectrum(count, {beta, pseudoOctave} = {}, options = {}) {
  countCheck(count);
  if ((beta === undefined) === (pseudoOctave === undefined)) fail('give exactly one of beta or pseudoOctave.');
  const b = beta ?? Math.log2(pseudoOctave);
  if (!Number.isFinite(b) || b < 0.25 || b > 4) fail('stretch exponent must lie in [0.25, 4].');
  const partials = Array.from({length: count}, (_, i) => {
    const n = i + 1;
    return {ratio: n ** b, amplitude: amplitudeOf(n, i, options), phase: 0,
      provenance: b === 1 ? exactProvenance(exactRatio(n)) : {kind: 'numerical', formula: n + '^' + b}};
  });
  return build('S3', {count, beta: b, pseudoOctave: pseudoOctave ?? 2 ** b, rolloff: options.amplitudes ? null : options.rolloff ?? 1}, partials, options);
}

// ---- Tunings for S4 ------------------------------------------------------------------------
/**
 * A tuning description (plain data, so it can be frozen into a derivation):
 *  {kind: 'ed', divisions: N, period: 'p/q'}            N equal divisions of a rational period (EDO, EDT, ...)
 *  {kind: 'ratios', ratios: ['p/q', ...], period: 'p/q'} a periodic scale of exact ratios
 *  {kind: 'keys', keys: ['2:1/1;5:1/4', ...], period?: key} exact interval-value keys (temperaments)
 * The tuning's pitches are the union of all period transpositions of its degrees (with the unison).
 */
export function tuningKey(tuning) {
  return JSON.stringify(canonicalTuning(tuning));
}

function parseRatio(text) {
  if (typeof text !== 'string' || !/^\d+(\/\d+)?$/.test(text)) fail('ratios are written as "p/q" strings: ' + text);
  const [n, d = '1'] = text.split('/');
  if (BigInt(n) <= 0n || BigInt(d) <= 0n) fail('ratio must be positive: ' + text);
  return exactRatio(n, d);
}

function canonicalTuning(tuning) {
  if (!tuning || typeof tuning !== 'object') fail('tuning must be an object.');
  if (tuning.kind === 'ed') {
    if (!Number.isSafeInteger(tuning.divisions) || tuning.divisions < 1 || tuning.divisions > 10000) fail('divisions must be 1–10000.');
    parseRatio(tuning.period ?? '2/1');
    return {kind: 'ed', divisions: tuning.divisions, period: tuning.period ?? '2/1'};
  }
  if (tuning.kind === 'ratios') {
    if (!Array.isArray(tuning.ratios) || !tuning.ratios.length || tuning.ratios.length > 4096) fail('ratios list must have 1–4096 entries.');
    tuning.ratios.forEach(parseRatio); parseRatio(tuning.period ?? '2/1');
    return {kind: 'ratios', ratios: [...tuning.ratios], period: tuning.period ?? '2/1'};
  }
  if (tuning.kind === 'keys') {
    if (!Array.isArray(tuning.keys) || !tuning.keys.length || tuning.keys.length > 4096) fail('keys list must have 1–4096 entries.');
    tuning.keys.forEach(k => X.parseIntervalValueKey(k));
    if (tuning.period !== undefined) X.parseIntervalValueKey(tuning.period);
    return {kind: 'keys', keys: [...tuning.keys], period: tuning.period ?? null, label: tuning.label ?? null};
  }
  fail('unknown tuning kind ' + tuning.kind + '.');
}

/** Exact degrees within one period (sorted by size, unison included) and the exact period. */
function tuningDegrees(t) {
  if (t.kind === 'ed') {
    const [n, d = '1'] = t.period.split('/'), period = R(n, d);
    const degrees = Array.from({length: t.divisions}, (_, k) => X.normalizeIntervalValue(X.makeEdStepExpr(BigInt(k), BigInt(t.divisions), period)));
    return {degrees, period: parseRatio(t.period)};
  }
  const values = t.kind === 'ratios' ? t.ratios.map(parseRatio) : t.keys.map(k => X.parseIntervalValueKey(k));
  const period = t.kind === 'ratios' ? parseRatio(t.period) : t.period ? X.parseIntervalValueKey(t.period) : null;
  const one = exactRatio(1);
  const unique = new Map([[X.intervalValueKey(one), one]]);
  for (const v of values) unique.set(X.intervalValueKey(v), v);
  return {degrees: [...unique.values()].sort(X.compareIntervalValues), period};
}

/**
 * The exact tuning pitch nearest (in log frequency, i.e. cents) to a target ratio. Ties choose the
 * lower pitch. For periodic tunings every period transposition is searched; for aperiodic key lists
 * only the listed values are candidates.
 */
export function nearestTuningPitch(tuning, target) {
  const t = canonicalTuning(tuning), {degrees, period} = tuningDegrees(t);
  const logT = Math.log(target);
  const candidates = [];
  if (period) {
    const lp = Math.log(X.evaluateIntervalValueRatio(period)), k0 = Math.floor(logT / lp);
    for (const k of [k0 - 1, k0, k0 + 1])
      for (const d of degrees) candidates.push(X.composeIntervalValues(d, X.powerIntervalValue(period, R(k))));
  } else candidates.push(...degrees);
  let best = null, bestDistance = Infinity;
  for (const c of candidates) {
    const r = X.evaluateIntervalValueRatio(c), distance = Math.abs(Math.log(r) - logT);
    if (distance < bestDistance - 1e-15 || (Math.abs(distance - bestDistance) <= 1e-15 && r < X.evaluateIntervalValueRatio(best))) {
      best = c; bestDistance = distance;
    }
  }
  return best;
}

// ---- S4: spectral mapping to a tuning -------------------------------------------------------
/**
 * S4 (Sethares 1993; Pierce 1966). Each harmonic n (1..count, or a given list) is replaced by the
 * tuning pitch nearest to n in cents. Duplicate mappings (two harmonics landing on one pitch) keep
 * the lower harmonic and record the dropped ones, so the result never silently changes a partial.
 * Frozen derivation (D-010): the tuning description is copied into `derivation`.
 */
export function mappedSpectrum(tuning, count, options = {}) {
  countCheck(count);
  const source = canonicalTuning(tuning);
  const harmonics = options.harmonics ?? Array.from({length: count}, (_, i) => i + 1);
  const seen = new Map(), partials = [], dropped = [];
  harmonics.forEach((n, i) => {
    const exact = nearestTuningPitch(source, n), key = X.intervalValueKey(exact);
    if (seen.has(key)) { dropped.push({harmonic: n, mergedInto: seen.get(key)}); return; }
    seen.set(key, n);
    partials.push({ratio: X.evaluateIntervalValueRatio(exact), amplitude: amplitudeOf(n, i, options), phase: 0,
      provenance: {...exactProvenance(exact), harmonic: n}});
  });
  return build('S4', {count, harmonics, rolloff: options.amplitudes ? null : options.rolloff ?? 1, dropped},
    partials, {...options, derivation: {method: 'S4', source, sourceKey: tuningKey(source),
      parameters: {count, harmonics, amplitudes: harmonics.map((n, i) => amplitudeOf(n, i, options))}}});
}

// ---- S5: tempered harmonic series ----------------------------------------------------------
/**
 * S5. A regular temperament given as an exact prime subgroup, an integer mapping matrix and exact
 * generator tunings (xen-math B.03.2d API). Each harmonic n is mapped and realised exactly:
 * r_n = Π g_j^(M·monzo(n))_j. Harmonics outside the subgroup are rejected explicitly, never
 * approximated (B.05.3 brief §3). Description (plain data, frozen into the derivation):
 *   {primes: ['2','3','5'], mapping: [['1','1','0'], ['0','1','4']], generators: ['2:1/1', '5:1/4'], label}
 */
export function temperedSpectrum(temperament, count, options = {}) {
  countCheck(count);
  const source = canonicalTemperament(temperament);
  const subgroup = X.createPrimeTemperamentSubgroup(source.primes.map(BigInt));
  const mapping = X.createRegularTemperamentMapping(subgroup, source.mapping.map(row => row.map(BigInt)));
  const tuning = X.createTemperamentGeneratorTuning(mapping, source.generators.map(k => X.parseIntervalValueKey(k)));
  const harmonics = options.harmonics ?? Array.from({length: count}, (_, i) => i + 1);
  const outside = harmonics.filter(n => X.subgroupCoordinates(subgroup, exactRatio(n)) === null);
  if (outside.length) fail('harmonics ' + outside.join(', ') + ' lie outside the ' + source.primes.join('.') + ' subgroup; choose harmonics inside it.');
  const seen = new Map(), partials = [], dropped = [];
  harmonics.forEach((n, i) => {
    const realized = X.realizeTemperamentInterval(tuning, exactRatio(n)), key = X.intervalValueKey(realized.interval);
    if (seen.has(key)) { dropped.push({harmonic: n, mergedInto: seen.get(key)}); return; }
    seen.set(key, n);
    partials.push({ratio: X.evaluateIntervalValueRatio(realized.interval), amplitude: amplitudeOf(n, i, options), phase: 0,
      provenance: {...exactProvenance(realized.interval), harmonic: n, generatorCoordinates: realized.generatorCoordinates.map(String)}});
  });
  return build('S5', {count, harmonics, dropped, rolloff: options.amplitudes ? null : options.rolloff ?? 1},
    partials, {...options, derivation: {method: 'S5', source, sourceKey: JSON.stringify(source),
      parameters: {count, harmonics, amplitudes: harmonics.map((n, i) => amplitudeOf(n, i, options))}}});
}

function canonicalTemperament(t) {
  if (!t || !Array.isArray(t.primes) || !Array.isArray(t.mapping) || !Array.isArray(t.generators)) fail('temperament needs primes, mapping and generators.');
  const str = x => String(x);
  return {primes: t.primes.map(str), mapping: t.mapping.map(row => row.map(str)), generators: t.generators.map(str), label: t.label ?? null};
}

/** Exact generator helpers for temperament descriptions. */
export const generatorKey = {
  ratio: (n, d = 1) => X.intervalValueKey(exactRatio(n, d)),
  /** (n/d)^(p/q), e.g. root(5, 1, 1, 4) = 5^(1/4) for quarter-comma meantone. */
  root: (n, d, p, q) => X.intervalValueKey(X.powerIntervalValue(exactRatio(n, d), R(p, q))),
  ed: (steps, divisions, period = '2/1') => {
    const [n, d = '1'] = period.split('/');
    return X.intervalValueKey(X.normalizeIntervalValue(X.makeEdStepExpr(BigInt(steps), BigInt(divisions), R(n, d))));
  }
};

/** D-010: true when a derived spectrum's frozen source differs from `source` (no implicit change). */
export function isDerivationStale(spectrum, source) {
  const d = spectrum.derivation;
  if (!d) return false;
  const key = d.method === 'S4' ? tuningKey(source) : JSON.stringify(canonicalTemperament(source));
  return key !== d.sourceKey;
}

/** D-010 explicit live link: repeat the same derivation against a new source, with the recorded amplitudes. */
export function rederive(spectrum, source) {
  const d = spectrum.derivation;
  if (!d) fail('spectrum has no derivation to repeat.');
  const options = {harmonics: d.parameters.harmonics, amplitudes: d.parameters.amplitudes, normalization: spectrum.normalization};
  return d.method === 'S4' ? mappedSpectrum(source, d.parameters.count, options) : temperedSpectrum(source, d.parameters.count, options);
}

// ---- S7: physical models and measured spectra ----------------------------------------------
/** Free–free uniform bar (Euler–Bernoulli): mode ratios (β_n L)^2 relative to the first mode. */
export const FREE_BAR_BETA_L = freeze([4.730040744862704, 7.853204624095838, 10.995607838001671, 14.137165491257464,
  17.27875965739948]);

export function freeBarSpectrum(count = 5, options = {}) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 64) fail('free bar count must be 1–64.');
  const beta = n => n <= FREE_BAR_BETA_L.length ? FREE_BAR_BETA_L[n - 1] : (2 * n + 1) * Math.PI / 2;   // asymptotic beyond table
  const b1 = beta(1) ** 2;
  const partials = Array.from({length: count}, (_, i) => ({ratio: beta(i + 1) ** 2 / b1, amplitude: amplitudeOf(i + 1, i, options), phase: 0,
    decay: options.decay ? options.decay(i + 1) : 0,
    provenance: {kind: 'model', model: 'free-free Euler–Bernoulli bar', mode: i + 1, asymptotic: i + 1 > FREE_BAR_BETA_L.length}}));
  return build('S7', {model: 'free-bar', count}, partials, options);
}

/** Stiff string (Fletcher 1964): r_n = n·sqrt(1 + B n²) / sqrt(1 + B). */
export function stiffStringSpectrum(count, inharmonicity, options = {}) {
  countCheck(count);
  if (!Number.isFinite(inharmonicity) || inharmonicity < 0 || inharmonicity > 0.1) fail('inharmonicity B must lie in [0, 0.1].');
  const B = inharmonicity, norm = Math.sqrt(1 + B);
  const partials = Array.from({length: count}, (_, i) => {
    const n = i + 1;
    return {ratio: n * Math.sqrt(1 + B * n * n) / norm, amplitude: amplitudeOf(n, i, options), phase: 0,
      decay: options.decay ? options.decay(n) : 0, provenance: {kind: 'model', model: 'stiff string (Fletcher 1964)', B, mode: n}};
  });
  return build('S7', {model: 'stiff-string', count, B}, partials, options);
}

/** Measured partial list with a cited source (ratios relative to the measured fundamental). */
export function measuredSpectrum(list, source) {
  if (typeof source !== 'string' || !source) fail('a measured spectrum must cite its source.');
  if (!Array.isArray(list)) fail('measured partials must be a list.');
  return build('S7', {model: 'measured', source}, list.map(p => ({...p, provenance: {kind: 'measured', source}})));
}

// ---- S6: optimisation is in optimise.mjs (it needs the dissonance model) ---------------------

/** Frequencies of a spectrum at nominal f0 (Hz). */
export const partialFrequencies = (spectrum, f0) => spectrum.partials.map(p => ({hz: f0 * p.ratio, amplitude: p.amplitude}));

/** Time-domain oracle: the static waveform of a spectrum at f0 (no envelope), sample i at rate sr. */
export function spectrumSample(spectrum, f0, t) {
  let y = 0;
  for (const p of spectrum.partials) y += p.amplitude * Math.sin(TWO_PI * f0 * p.ratio * t + p.phase);
  return y;
}

export {exactRatio as _exactRatio};
