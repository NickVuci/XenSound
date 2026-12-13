// B.05.3 S6: deterministic numerical spectrum optimisation against a target interval set.
//
// Objective (explicit): the mean model roughness of the tone sounding with itself at each target
// interval, J(r) = (1/|T|) Σ_t D(spectrum(r) ⊕ spectrum(r)·2^(t/1200)), using a named dissonance
// model (D-014). Variables: the ratios of partials 2..N (partial 1 stays at 1, the nominal pitch).
// Constraints: each ratio stays within ±maxShiftCents of its starting value and partials stay in
// strictly increasing order with at least minGapCents between neighbours. Amplitudes and phases are
// unchanged. Method: seeded pattern search (coordinate steps that halve on failure, plus seeded
// random directions), bounded by `iterations`. The result is a LOCAL optimum for this objective; no
// global optimum is claimed. Identical inputs and seed give identical output.
import {validateSpectrum} from './spectra.mjs';
import {intervalDissonance} from './dissonance.mjs';

export function seededRandom(seed) {
  let h = 0x811c9dc5;
  for (const ch of String(seed)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193); }
  let x = h >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
}

/**
 * @param spectrum starting spectrum (validated)
 * @param targets [{cents}] target intervals (the unison is not needed)
 * @returns {spectrum, diagnostics}
 */
export function optimiseSpectrum(spectrum, targets, {model = 'sethares1993-product', f0 = 261.6255653005986, seed = 'xensound-s6',
  iterations = 400, maxShiftCents = 100, minGapCents = 20, initialStepCents = 16, minStepCents = 0.01, terms = 'all'} = {}) {
  const start = validateSpectrum(spectrum);
  if (!Array.isArray(targets) || !targets.length || targets.length > 128 || !targets.every(t => Number.isFinite(t.cents) && t.cents > 0 && t.cents < 4800))
    throw new RangeError('S6: targets must be 1–128 intervals in (0, 4800) cents.');
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 2000) throw new RangeError('S6: iterations must be 1–2000.');
  if (Math.abs(start.partials[0].ratio - 1) > 1e-12) throw new RangeError('S6: the lowest partial must be the nominal pitch (ratio 1).');
  const base = start.partials.map(p => 1200 * Math.log2(p.ratio));
  const random = seededRandom(seed);
  const asSpectrum = c => ({partials: start.partials.map((p, i) => ({...p, ratio: 2 ** (c[i] / 1200)}))});
  const feasible = c => c.every((x, i) => i === 0 ? x === 0 : Math.abs(x - base[i]) <= maxShiftCents + 1e-9 && x - c[i - 1] >= minGapCents);
  const objective = c => {
    const s = asSpectrum(c);
    let sum = 0;
    for (const t of targets) sum += intervalDissonance(s, s, f0, 2 ** (t.cents / 1200), {model, terms});
    return sum / targets.length;
  };
  let current = [...base], value = objective(current), step = initialStepCents, evaluations = 1, improvements = 0, lastImprovement = 0;
  const initial = value;
  let iteration = 0;
  for (; iteration < iterations && step >= minStepCents; iteration++) {
    let improved = false;
    // Coordinate moves in a seeded order, then one seeded random direction.
    const order = Array.from({length: base.length - 1}, (_, i) => i + 1);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    const trials = order.flatMap(i => [[i, step], [i, -step]]);
    for (const [i, delta] of trials) {
      const c = [...current]; c[i] += delta;
      if (!feasible(c)) continue;
      const v = objective(c); evaluations++;
      if (v < value - 1e-15) { current = c; value = v; improved = true; improvements++; lastImprovement = iteration; }
    }
    const dir = current.map((_, i) => i === 0 ? 0 : (random() * 2 - 1) * step);
    const c = current.map((x, i) => x + dir[i]);
    if (feasible(c)) {
      const v = objective(c); evaluations++;
      if (v < value - 1e-15) { current = c; value = v; improved = true; improvements++; lastImprovement = iteration; }
    }
    if (!improved) step /= 2;
  }
  const result = validateSpectrum({method: 'S6', normalization: start.normalization,
    parameters: {targets: targets.map(t => ({...t})), model, f0, seed, iterations, maxShiftCents, minGapCents, terms, startMethod: start.method},
    partials: start.partials.map((p, i) => ({...p, ratio: 2 ** (current[i] / 1200),
      provenance: {kind: 'numerical', formula: 'S6 local optimum', startRatio: p.ratio, startProvenance: p.provenance}})),
    derivation: start.derivation});
  return {spectrum: result, diagnostics: {objective: 'mean model roughness at the target intervals (' + model + ')', initial, final: value,
    iterations: iteration, evaluations, improvements, lastImprovement, finalStepCents: step,
    converged: step < minStepCents, note: 'local optimum of the stated objective; not a global optimum and not a perceptual result'}};
}
