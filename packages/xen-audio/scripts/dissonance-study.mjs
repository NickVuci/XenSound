// B.05.3 numerical study: Sethares dissonance curves of tuning-derived spectra (S4, S5) against the
// intervals of their tunings, compared with the harmonic spectrum (S1). Pure computation — these are
// MODEL PREDICTIONS (Sethares 1993 roughness model), not acoustic measurements or listening results.
// Usage: node scripts/dissonance-study.mjs [--json out.json] [--md out.md]
import {writeFile} from 'node:fs/promises';
import * as X from '../xensound/index.mjs';

const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const cents = r => 1200 * Math.log2(r);
const F0 = 261.6255653005986, ROLL = 0.88, TOLERANCE = 5, MIN_DEPTH = 0.01;
const geometric = n => Array.from({length: n}, (_, i) => ROLL ** i);

// ---- Targets -----------------------------------------------------------------------------------
function edTargets(divisions, periodRatio, max) {
  const step = cents(periodRatio) / divisions, out = [];
  for (let k = 0; k * step <= max + 1e-9; k++) out.push({cents: k * step, label: k + '\\' + divisions + (periodRatio === 2 ? 'edo' : periodRatio === 3 ? 'edt' : '')});
  return out;
}
const factor = n => { const e = [0, 0, 0]; [2, 3, 5].forEach((p, i) => { while (n % p === 0) { n /= p; e[i]++; } }); if (n !== 1) throw Error('not 5-smooth'); return e; };
const monzo = (n, d) => factor(n).map((x, i) => x - factor(d)[i]);
const CONSONANCES = [[16, 15], [10, 9], [9, 8], [6, 5], [5, 4], [4, 3], [45, 32], [3, 2], [8, 5], [5, 3], [9, 5], [15, 8], [2, 1]];
function temperamentTargets(t, generatorCents, max) {
  return CONSONANCES.map(([n, d]) => {
    const m = monzo(n, d), coords = t.mapping.map(row => row.reduce((s, x, i) => s + x * m[i], 0));
    return {cents: coords[0] * 1200 + coords[1] * generatorCents, label: n + '/' + d + ' (tempered)', just: cents(n / d)};
  }).filter(x => x.cents >= -1e-9 && x.cents <= max + 1e-9).sort((a, b) => a.cents - b.cents);
}

// ---- Cases ---------------------------------------------------------------------------------------
const harmonics9 = Array.from({length: 9}, (_, i) => i + 1), odd = [1, 3, 5, 7, 9, 11, 13];
const cases = [];
for (const n of [5, 7, 10, 11, 13, 22]) {
  const tuning = {kind: 'ed', divisions: n, period: '2/1'};
  cases.push({id: n + 'edo', tuning, max: 1250, harmonics: harmonics9, derive: o => X.mappedSpectrum(tuning, 9, o), targets: edTargets(n, 2, 1250)});
}
{
  const tuning = {kind: 'ed', divisions: 13, period: '3/1'};
  cases.push({id: '13edt', tuning, max: 1950, harmonics: odd, derive: o => X.mappedSpectrum(tuning, 13, {...o, harmonics: odd}), targets: edTargets(13, 3, 1950)});
}
const smooth = [1, 2, 3, 4, 5, 6, 8, 9, 10];
const TEMPERAMENTS = [
  ['meantone-1/4-comma', {primes: [2, 3, 5], mapping: [[1, 1, 0], [0, 1, 4]], generators: [X.generatorKey.ratio(2), X.generatorKey.root(5, 1, 1, 4)], label: '1/4-comma meantone'}, cents(5) / 4],
  ['magic-pure-3', {primes: [2, 3, 5], mapping: [[1, 0, 2], [0, 5, 1]], generators: [X.generatorKey.ratio(2), X.generatorKey.root(3, 1, 1, 5)], label: 'magic, pure 3/1'}, cents(3) / 5],
  ['porcupine-pure-4/3', {primes: [2, 3, 5], mapping: [[1, 2, 3], [0, -3, -5]], generators: [X.generatorKey.ratio(2), X.generatorKey.root(4, 3, 1, 3)], label: 'porcupine, pure 4/3'}, cents(4 / 3) / 3]];
for (const [id, t, g] of TEMPERAMENTS)
  cases.push({id, tuning: t, max: 1250, harmonics: smooth, derive: o => X.temperedSpectrum(t, 10, {...o, harmonics: smooth}), targets: temperamentTargets(t, g, 1250), generatorCents: g});

// ---- Analysis ------------------------------------------------------------------------------------
function analyse(spectrum, targets, max, model) {
  const curve = X.dissonanceCurve(spectrum, spectrum, {f0: F0, model, stepCents: 1, toCents: max});
  const minima = X.localMinima(curve, {minDepth: MIN_DEPTH});
  // Precision check: each refined minimum against a 0.01-cent grid of the same analytic curve (±2 c).
  let refinement = 0;
  for (const m of minima) {
    if (m.boundary) continue;
    // Independent grid: 0.01 c steps from the nearest whole cent below m − 2 (does not start at the refined point).
    let best = null, bestValue = Infinity;
    for (let i = 0, c0 = Math.floor(m.cents) - 2; i <= 400; i++) { const c = c0 + i * 0.01, v = curve.evaluate(c); if (v < bestValue) { bestValue = v; best = c; } }
    refinement = Math.max(refinement, Math.abs(best - m.cents));
  }
  const rows = minima.map(m => {
    let near = targets[0];
    for (const t of targets) if (Math.abs(t.cents - m.cents) < Math.abs(near.cents - m.cents)) near = t;
    return {cents: +m.cents.toFixed(3), relativeDepth: +m.relativeDepth.toFixed(4), widthCents: +m.width.toFixed(1), boundary: m.boundary,
      nearest: near.label, targetCents: +near.cents.toFixed(3), errorCents: +(m.cents - near.cents).toFixed(3)};
  });
  const interior = targets.filter(t => t.cents > 0);
  const hit = interior.filter(t => rows.some(r => Math.abs(r.cents - t.cents) <= TOLERANCE));
  const onTarget = rows.filter(r => Math.abs(r.errorCents) <= TOLERANCE);
  return {label: curve.label, minima: rows, targetsMatched: hit.length, targets: interior.length, minimaOnTarget: onTarget.length,
    meanAbsErrorOnTarget: onTarget.length ? +(onTarget.reduce((s, r) => s + Math.abs(r.errorCents), 0) / onTarget.length).toFixed(3) : null,
    refinementMaxCents: +refinement.toFixed(4)};
}

const results = [];
for (const c of cases) {
  const derived = c.derive({amplitudes: geometric(c.harmonics.length)});
  const harmonic = X.selectedHarmonicSpectrum({harmonics: c.harmonics}, {amplitudes: geometric(c.harmonics.length)});
  const entry = {id: c.id, tuning: c.tuning, generatorCents: c.generatorCents ?? null, f0: F0, amplitudeRolloff: ROLL, harmonics: c.harmonics,
    derivedPartials: derived.partials.map(p => ({ratio: +p.ratio.toFixed(9), cents: +cents(p.ratio).toFixed(3), exact: p.provenance.key ?? null, harmonic: p.provenance.harmonic ?? null})),
    dropped: derived.parameters.dropped ?? [], models: {}};
  for (const model of Object.keys(X.DISSONANCE_MODELS))
    entry.models[model] = {derived: analyse(derived, c.targets, c.max, model), harmonic: analyse(harmonic, c.targets, c.max, model)};
  results.push(entry);
}

// ---- Output ----------------------------------------------------------------------------------------
const meta = {generatedBy: 'packages/xen-audio/scripts/dissonance-study.mjs', nature: 'model prediction (Sethares 1993 roughness); no acoustic or perceptual claim',
  f0: F0, stepCents: 1, refinement: 'golden-section on the analytic curve', minRelativeDepth: MIN_DEPTH, toleranceCents: TOLERANCE, models: Object.values(X.DISSONANCE_MODELS).map(m => m.label)};
const json = JSON.stringify({meta, results}, null, 2);
const md = ['# B.05.3 dissonance study (generated)', '',
  'Generated by `packages/xen-audio/scripts/dissonance-study.mjs`. **Model predictions only** (Sethares 1993 roughness curves of the',
  'stated spectra at f0 = 261.626 Hz); they say nothing about how the timbres sound to listeners. Interpretation is in',
  '[B05_3_ACCEPTANCE.md](B05_3_ACCEPTANCE.md#4-numerical-study).', '',
  'Spectrum: harmonics listed per case with amplitudes 0.88^(i−1); derived = mapped (S4) or tempered (S5), harmonic = the same',
  'harmonics unmapped (S1/S2). Minima: local minima with relative depth ≥ ' + MIN_DEPTH + '; "on target" = within ±' + TOLERANCE + ' c of a tuning interval;',
  '"matched" = tuning intervals (0 < c ≤ range) with a minimum within ±' + TOLERANCE + ' c. Refinement = largest disagreement between the',
  'golden-section minimum and a 0.01 c grid search of the same analytic curve (exit criterion ≤ 1 c).', ''];
for (const model of Object.keys(X.DISSONANCE_MODELS)) {
  md.push('## ' + X.DISSONANCE_MODELS[model].label, '',
    '| Tuning | Spectrum | Minima | On target | Mean abs error on target (c) | Intervals matched | Refinement (c) |', '|---|---|---|---|---|---|---|');
  for (const r of results) for (const kind of ['derived', 'harmonic']) {
    const a = r.models[model][kind];
    md.push('| ' + r.id + ' | ' + kind + ' | ' + a.minima.length + ' | ' + a.minimaOnTarget + ' | ' + (a.meanAbsErrorOnTarget ?? '—') + ' | ' + a.targetsMatched + ' / ' + a.targets + ' | ' + a.refinementMaxCents + ' |');
  }
  md.push('');
}
md.push('## Minima of the derived spectra (' + X.DISSONANCE_MODELS['sethares1993-product'].label + ')', '');
for (const r of results) {
  const a = r.models['sethares1993-product'].derived;
  md.push('### ' + r.id, '', 'Partials (cents): ' + r.derivedPartials.map(p => p.cents.toFixed(1)).join(', ') + (r.dropped.length ? ' · dropped duplicate harmonics: ' + r.dropped.map(d => d.harmonic).join(', ') : ''), '',
    '| Minimum (c) | Relative depth | Half-depth width (c) | Nearest interval | Error (c) |', '|---|---|---|---|---|');
  for (const m of a.minima) md.push('| ' + m.cents.toFixed(2) + (m.boundary ? ' (edge)' : '') + ' | ' + m.relativeDepth + ' | ' + m.widthCents + ' | ' + m.nearest + ' | ' + m.errorCents.toFixed(2) + ' |');
  md.push('');
}
const jsonOut = arg('--json'), mdOut = arg('--md');
if (jsonOut) await writeFile(jsonOut, json + '\n');
if (mdOut) await writeFile(mdOut, md.join('\n') + '\n');
if (!jsonOut && !mdOut) console.log(md.join('\n'));
const worst = Math.max(...results.flatMap(r => Object.values(r.models).flatMap(m => [m.derived.refinementMaxCents, m.harmonic.refinementMaxCents])));
console.error('cases: ' + results.length + ', worst refinement disagreement: ' + worst + ' c');
if (worst > 1) process.exitCode = 1;
