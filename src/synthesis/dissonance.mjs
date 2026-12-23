// B.05.3 sensory-roughness model (research §3.2; decision D-014). Pure and deterministic.
//
// Every value produced here is a MODEL PREDICTION of the Plomp–Levelt curve as parameterised by
// Sethares. It is not a measurement and not a perceptual finding: it does not predict consonance,
// tonal function or preference (research §3.1, T5–T7). Every result names its model variant.
//
// Pair term for partials (f1, a1), (f2, a2), f1 <= f2:
//   d = w(a1, a2) · [exp(−b1·s·(f2 − f1)) − exp(−b2·s·(f2 − f1))],  s = d* / (s1·f1 + s2)
//   b1 = 3.5, b2 = 5.75, d* = 0.24, s1 = 0.0207, s2 = 18.96 (Sethares 1993, JASA 94(3):1218–1228)
// Total dissonance sums the pair term over unordered pairs of all partials of the sounding tones
// (terms 'all': within-tone and across-tone, Sethares' D_F of the combined spectrum) or only pairs
// that take one partial from each tone (terms 'across'). Within-tone terms do not depend on the
// interval, so both choices place minima identically; they differ by a constant.

const freeze = Object.freeze;
export const PLOMP_LEVELT = freeze({b1: 3.5, b2: 5.75, dStar: 0.24, s1: 0.0207, s2: 18.96});

export const DISSONANCE_MODELS = freeze({
  'sethares1993-product': freeze({id: 'sethares1993-product', weight: (a, b) => a * b,
    label: 'Plomp–Levelt roughness, Sethares (1993) parameterisation, product amplitude weighting a1·a2',
    citation: 'Sethares, W. A. (1993). Local consonance and the relationship between timbre and scale. JASA 94(3), 1218–1228.'}),
  'sethares-min': freeze({id: 'sethares-min', weight: (a, b) => Math.min(a, b),
    label: 'Plomp–Levelt roughness, Sethares parameterisation, minimum amplitude weighting min(a1, a2)',
    citation: 'Sethares, W. A. (2005). Tuning, Timbre, Spectrum, Scale, 2nd ed. Springer (minimum weighting as used in the book and its code).'})
});

function model(id) {
  const m = DISSONANCE_MODELS[id];
  if (!m) throw new RangeError('Unknown dissonance model ' + id + '. Use ' + Object.keys(DISSONANCE_MODELS).join(' or ') + '.');
  return m;
}

/** Pair roughness of two partials (any order). */
export function pairDissonance(f1, a1, f2, a2, modelId = 'sethares1993-product') {
  const w = model(modelId).weight;
  if (f2 < f1) [f1, a1, f2, a2] = [f2, a2, f1, a1];
  const {b1, b2, dStar, s1, s2} = PLOMP_LEVELT, s = dStar / (s1 * f1 + s2), x = s * (f2 - f1);
  return w(a1, a2) * (Math.exp(-b1 * x) - Math.exp(-b2 * x));
}

/** Total roughness of a set of sounding partials [{hz, amplitude}] over unordered pairs. */
export function totalDissonance(partials, modelId = 'sethares1993-product') {
  let d = 0;
  for (let i = 0; i < partials.length; i++)
    for (let j = i + 1; j < partials.length; j++)
      d += pairDissonance(partials[i].hz, partials[i].amplitude, partials[j].hz, partials[j].amplitude, modelId);
  return d;
}

const toHz = (spectrum, f0) => spectrum.partials.map(p => ({hz: f0 * p.ratio, amplitude: p.amplitude}));

/** Roughness of tone A at f0 sounding with tone B at f0·ratio. */
export function intervalDissonance(spectrumA, spectrumB, f0, ratio, {model: modelId = 'sethares1993-product', terms = 'all'} = {}) {
  const a = toHz(spectrumA, f0), b = toHz(spectrumB, f0 * ratio);
  if (terms === 'all') return totalDissonance([...a, ...b], modelId);
  if (terms !== 'across') throw new RangeError("terms must be 'all' or 'across'.");
  let d = 0;
  for (const p of a) for (const q of b) d += pairDissonance(p.hz, p.amplitude, q.hz, q.amplitude, modelId);
  return d;
}

/**
 * Dissonance curve over an interval range in cents (grid), for tone A at f0 against B (default A).
 * Returns {model, label, f0, terms, points: [{cents, ratio, value}]}.
 */
export function dissonanceCurve(spectrumA, spectrumB = spectrumA, {f0 = 261.6255653005986, model: modelId = 'sethares1993-product',
  terms = 'all', fromCents = 0, toCents = 1250, stepCents = 1} = {}) {
  if (!(f0 > 0) || !Number.isFinite(f0)) throw new RangeError('f0 must be a positive frequency.');
  if (!(toCents > fromCents) || !(stepCents > 0) || (toCents - fromCents) / stepCents > 200000) throw new RangeError('invalid curve range.');
  const m = model(modelId), points = [];
  const n = Math.round((toCents - fromCents) / stepCents);
  for (let i = 0; i <= n; i++) {
    const cents = fromCents + i * stepCents, ratio = 2 ** (cents / 1200);
    points.push({cents, ratio, value: intervalDissonance(spectrumA, spectrumB, f0, ratio, {model: modelId, terms})});
  }
  return {model: m.id, label: m.label, f0, terms, points,
    evaluate: cents => intervalDissonance(spectrumA, spectrumB, f0, 2 ** (cents / 1200), {model: modelId, terms})};
}

/** Golden-section search for a minimum of f on [a, b] (the curve's cusp minima are unimodal locally). */
function goldenMinimum(f, a, b, tolerance = 1e-6) {
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a), d = a + g * (b - a), fc = f(c), fd = f(d);
  while (b - a > tolerance) {
    if (fc <= fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = f(c); }
    else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = f(d); }
  }
  const x = (a + b) / 2;
  return {x, value: f(x)};
}

/**
 * Local minima of a dissonance curve, refined on the model function to 1e-6 cents.
 * depth: value of the lower neighbouring local maximum minus the minimum (prominence);
 * width: cents between the two points where the curve rises halfway to that maximum (half-depth width).
 * A minimum at the range boundary is reported with `boundary: true` and a one-sided width.
 * minDepth discards insignificant ripples (relative to the curve's range).
 */
export function localMinima(curve, {minDepth = 1e-4} = {}) {
  const p = curve.points, v = p.map(x => x.value), range = Math.max(...v) - Math.min(...v), out = [];
  const isMin = i => (i === 0 || v[i] < v[i - 1]) && (i === p.length - 1 || v[i] <= v[i + 1]);
  for (let i = 0; i < p.length; i++) {
    if (!isMin(i)) continue;
    // Neighbouring maxima: climb while the curve rises.
    let l = i; while (l > 0 && v[l - 1] >= v[l]) l--;
    let r = i; while (r < p.length - 1 && v[r + 1] >= v[r]) r++;
    const boundary = i === 0 || i === p.length - 1;
    const refined = boundary ? {x: p[i].cents, value: v[i]} : goldenMinimum(curve.evaluate, p[i - 1].cents, p[i + 1].cents);
    const leftMax = l === i ? null : v[l], rightMax = r === i ? null : v[r];
    const ref = leftMax === null ? rightMax : rightMax === null ? leftMax : Math.min(leftMax, rightMax);
    const depth = ref === null ? 0 : ref - refined.value;
    if (!(depth > minDepth * range)) continue;
    const half = refined.value + depth / 2;
    let a = i; while (a > l && v[a] < half) a--;
    let b = i; while (b < r && v[b] < half) b++;
    const interp = (j, k) => p[j].cents + (half - v[j]) * (p[k].cents - p[j].cents) / (v[k] - v[j]);
    const leftCross = a < i ? interp(a, a + 1) : null, rightCross = b > i ? interp(b, b - 1) : null;
    const width = leftCross !== null && rightCross !== null ? rightCross - leftCross
      : 2 * Math.abs((leftCross ?? rightCross ?? refined.x) - refined.x);
    out.push({cents: refined.x, ratio: 2 ** (refined.x / 1200), value: refined.value, depth, relativeDepth: depth / range,
      width, boundary});
  }
  return out;
}

/** For each target interval (cents), the nearest predicted minimum and its signed error. */
export function matchMinima(minima, targets) {
  return targets.map(t => {
    let best = null;
    for (const m of minima) if (!best || Math.abs(m.cents - t.cents) < Math.abs(best.cents - t.cents)) best = m;
    return {...t, minimum: best, errorCents: best ? best.cents - t.cents : null};
  });
}
