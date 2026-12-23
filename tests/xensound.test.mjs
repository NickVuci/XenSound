// B.05.3–B.05.7 xensound layer: pure mathematics, validation, determinism, transformation rules and
// the mocked voice graph. Native PCM checks are in tests/render-xensound.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createXenAudioEngine} from '../src/engine.mjs';
import * as S from '../src/instruments/index.mjs';
import * as X from '../src/synthesis/index.mjs';
import {registerDefinition, registerEngine} from '../src/instruments/registry.mjs';
import {definition} from '../src/instruments/definitions.mjs';
import './support/subtractive-engine.mjs';
import {LEGACY_TEST_PRESETS} from './support/legacy-test-presets.mjs';

// A test-only definition on the fixture native-node engine: the expression handler's graph wiring is
// checked on real multi-node voices in a recording fake context (the hybrid engine needs AudioWorklet).
const TEST_SUBTRACTIVE = registerDefinition(definition({...S.SUBTRACTIVE, definitionId: 'xs.test-subtractive', parameters: S.SUBTRACTIVE.parameters}));
const brassValues = () => LEGACY_TEST_PRESETS.find(p => p.presetId === 'xs.brass').values;
const testBrass = id => S.instantiate({definition: {id: 'xs.test-subtractive', version: 1}, values: brassValues()}, {instanceId: id});

const cents = r => 1200 * Math.log2(r);
const geometric = (n, r) => Array.from({length: n}, (_, i) => r ** i);

// ---- Spectra S1–S7 -------------------------------------------------------------------------
test('S1 harmonic: exact integer ratios with exact provenance; amplitude law and explicit list', () => {
  const s = X.harmonicSpectrum(6);
  assert.deepEqual(s.partials.map(p => p.ratio), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(s.partials.map(p => p.provenance.key), ['', '2:1/1', '3:1/1', '2:2/1', '5:1/1', '2:1/1;3:1/1']);
  assert.deepEqual(s.partials.map(p => p.amplitude), [1, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 6]);
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.partials[0]) && Object.isFrozen(s.partials[0].provenance));
  assert.deepEqual(X.harmonicSpectrum(3, {amplitudes: [1, 0.5, 0]}).partials.map(p => p.amplitude), [1, 0.5, 0]);
  assert.throws(() => X.harmonicSpectrum(0), /1–256/);
  assert.throws(() => X.harmonicSpectrum(257), /1–256/);
});

test('S2 selected harmonics: odd, even, explicit; rejects non-integers', () => {
  assert.deepEqual(X.selectedHarmonicSpectrum({select: 'odd', count: 4}).partials.map(p => p.ratio), [1, 3, 5, 7]);
  assert.deepEqual(X.selectedHarmonicSpectrum({select: 'even', count: 4}).partials.map(p => p.ratio), [1, 2, 4, 6]);
  assert.deepEqual(X.selectedHarmonicSpectrum({harmonics: [9, 1, 3]}).partials.map(p => p.ratio), [1, 3, 9]);
  assert.throws(() => X.selectedHarmonicSpectrum({harmonics: [1, 2.5]}), /integers/);
});

test('S3 stretched: beta = 1 is exactly harmonic; pseudo-octave P gives r2 = P; tritave stretch', () => {
  const one = X.stretchedSpectrum(5, {beta: 1});
  assert.deepEqual(one.partials.map(p => p.ratio), [1, 2, 3, 4, 5]);
  assert.equal(one.partials[1].provenance.kind, 'exact');
  const s = X.stretchedSpectrum(6, {pseudoOctave: 2.1});
  assert.ok(Math.abs(s.partials[1].ratio - 2.1) < 1e-12);
  assert.ok(Math.abs(s.partials[3].ratio - 2.1 ** 2) < 1e-12, 'n = 4 is two pseudo-octaves');
  assert.equal(s.partials[2].provenance.kind, 'numerical');
  const t = X.stretchedSpectrum(4, {pseudoOctave: 3});
  assert.ok(Math.abs(t.partials[1].ratio - 3) < 1e-12);
  assert.throws(() => X.stretchedSpectrum(4, {beta: 1, pseudoOctave: 2}), /exactly one/);
});

test('S4 mapping to tunings: 10-EDO, 13-EDT (non-octave), ratio scales; exact provenance, deterministic ties, duplicates recorded', () => {
  const ten = X.mappedSpectrum({kind: 'ed', divisions: 10, period: '2/1'}, 8);
  for (const p of ten.partials) {
    const steps = cents(p.ratio) / 120;
    assert.ok(Math.abs(steps - Math.round(steps)) < 1e-9, 'every partial is a 10-EDO pitch');
    assert.ok(Math.abs(cents(p.ratio) - cents(p.provenance.harmonic)) <= 60 + 1e-9, 'nearest pitch within half a step');
  }
  assert.equal(ten.partials[2].provenance.key, '2:8/5', 'harmonic 3 -> 16 steps of 10-EDO = 2^(8/5)');
  const edt = X.mappedSpectrum({kind: 'ed', divisions: 13, period: '3/1'}, 9, {harmonics: [1, 3, 5, 7, 9]});
  assert.equal(edt.partials[1].provenance.key, '3:1/1', '3 is exactly a 13-EDT period');
  assert.equal(edt.partials[4].provenance.key, '3:2/1', '9 = two tritaves');
  assert.ok(Math.abs(cents(edt.partials[2].ratio) / (1200 * Math.log2(3) / 13) - Math.round(cents(edt.partials[2].ratio) / (1200 * Math.log2(3) / 13))) < 1e-9);
  // Duplicate mapping: in 1-EDO harmonics 3, 4 and 5 all map to 4; the lowest harmonic is kept, the drops recorded.
  const coarse = X.mappedSpectrum({kind: 'ed', divisions: 1, period: '2/1'}, 6);
  assert.deepEqual(coarse.partials.map(p => p.ratio), [1, 2, 4, 8]);
  assert.equal(coarse.partials[2].provenance.harmonic, 3);
  assert.deepEqual(coarse.parameters.dropped.map(d => d.harmonic), [4, 5]);
  // Tie: nearest of 1 and 2 to sqrt 2 is the lower one.
  assert.equal(X._exactRatio && X.nearestTuningPitch({kind: 'ed', divisions: 1}, Math.SQRT2).terms.length, 0);
  // Determinism: identical input -> identical output.
  assert.deepEqual(JSON.stringify(X.mappedSpectrum({kind: 'ed', divisions: 22}, 12)), JSON.stringify(X.mappedSpectrum({kind: 'ed', divisions: 22}, 12)));
  const ji = X.mappedSpectrum({kind: 'ratios', ratios: ['9/8', '5/4', '3/2', '7/4'], period: '2/1'}, 8);
  assert.deepEqual(ji.partials.map(p => p.provenance.key).slice(0, 4), ['', '2:1/1', '3:1/1', '2:2/1']);
});

test('S5 tempered harmonic series via the B.03.2d exact temperament API; out-of-subgroup harmonics rejected', () => {
  const meantone = {primes: [2, 3, 5], mapping: [[1, 1, 0], [0, 1, 4]], generators: [X.generatorKey.ratio(2), X.generatorKey.root(5, 1, 1, 4)], label: '1/4-comma meantone'};
  const s = X.temperedSpectrum(meantone, 6);
  assert.deepEqual(s.partials.map(p => p.provenance.key), ['', '2:1/1', '2:1/1;5:1/4', '2:2/1', '5:1/1', '2:2/1;5:1/4']);
  assert.ok(Math.abs(s.partials[2].ratio - 2 * 5 ** 0.25) < 1e-12);
  assert.ok(Math.abs(s.partials[4].ratio - 5) < 1e-12, 'pure major third in quarter-comma');
  assert.throws(() => X.temperedSpectrum(meantone, 7), /outside the 2\.3\.5 subgroup/);
  const magic = {primes: [2, 3, 5], mapping: [[1, 0, 2], [0, 5, 1]], generators: [X.generatorKey.ratio(2), X.generatorKey.root(3, 1, 1, 5)], label: 'magic, pure 3'};
  const m = X.temperedSpectrum(magic, 6);
  assert.ok(Math.abs(m.partials[2].ratio - 3) < 1e-12, 'magic with pure 3: harmonic 3 exact');
  assert.ok(Math.abs(m.partials[4].ratio - 4 * 3 ** 0.2) < 1e-12, '5 maps to 4 x generator');
});

test('D-010: derivations are frozen snapshots; a changed tuning never changes a spectrum unless rederived explicitly', () => {
  const tuning = {kind: 'ed', divisions: 10, period: '2/1'};
  const s = X.mappedSpectrum(tuning, 6, {amplitudes: geometric(6, 0.9)});
  const before = JSON.stringify(s);
  tuning.divisions = 11;                         // the caller's object changes...
  assert.equal(JSON.stringify(s), before);       // ...the spectrum does not
  assert.equal(s.derivation.source.divisions, 10);
  assert.equal(X.isDerivationStale(s, tuning), true);
  assert.equal(X.isDerivationStale(s, {kind: 'ed', divisions: 10, period: '2/1'}), false);
  const r = X.rederive(s, tuning);
  assert.equal(r.derivation.source.divisions, 11);
  assert.deepEqual(r.partials.map(p => p.amplitude), s.partials.map(p => p.amplitude));
});

test('S7 physical models and measured spectra', () => {
  const bar = X.freeBarSpectrum(4);
  assert.deepEqual(bar.partials.map(p => +p.ratio.toFixed(3)), [1, 2.757, 5.404, 8.933]);
  const string = X.stiffStringSpectrum(10, 0.001);
  string.partials.forEach((p, i) => { const n = i + 1; assert.ok(Math.abs(p.ratio - n * Math.sqrt(1 + 0.001 * n * n) / Math.sqrt(1.001)) < 1e-12); });
  assert.equal(X.stiffStringSpectrum(5, 0).partials[4].ratio, 5);
  const measured = X.measuredSpectrum([{ratio: 1, amplitude: 1}, {ratio: 2.76, amplitude: 0.4}], 'test fixture');
  assert.equal(measured.partials[1].provenance.source, 'test fixture');
  assert.throws(() => X.measuredSpectrum([{ratio: 1, amplitude: 1}], ''), /cite/);
});

test('spectrum validation rejects rather than clamps; normalisation is deterministic', () => {
  for (const bad of [{partials: []}, {partials: [{ratio: 0, amplitude: 1}]}, {partials: [{ratio: 1, amplitude: 2}]},
    {partials: [{ratio: 1, amplitude: 1}, {ratio: 1 + 1e-12, amplitude: 1}]}, {partials: [{ratio: 1, amplitude: 0}]},
    {partials: [{ratio: 1, amplitude: 1, decay: -1}]}, {partials: [{ratio: 1.5, amplitude: 1, provenance: {kind: 'exact', key: '3:1/1'}}]}])
    assert.throws(() => X.validateSpectrum(bad), /Spectrum/);
  const s = X.validateSpectrum({partials: [{ratio: 3, amplitude: 0.5, phase: -Math.PI / 2}, {ratio: 1, amplitude: 0.25}]});
  assert.deepEqual(s.partials.map(p => p.ratio), [1, 3]);
  assert.ok(Math.abs(s.partials[1].phase - 1.5 * Math.PI) < 1e-12);
  assert.deepEqual(X.normalize(s, 'peak').partials.map(p => p.amplitude), [0.5, 1]);
  assert.ok(Math.abs(X.normalize(s, 'sum').partials.reduce((a, p) => a + p.amplitude, 0) - 1) < 1e-15);
  assert.deepEqual(X.normalize(X.validateSpectrum({partials: [{ratio: 1, amplitude: 0.5}, {ratio: 2, amplitude: 0.25}]}), 'first').partials.map(p => p.amplitude), [1, 0.5]);
  assert.throws(() => X.normalize(X.validateSpectrum({partials: [{ratio: 1, amplitude: 0.1}, {ratio: 2, amplitude: 1}]}), 'first'), /amplitude/);
});

// ---- Dissonance model (D-014) ---------------------------------------------------------------
test('Sethares model: pair term, weighting variants are named, harmonic minima at the published ratios within 1 cent', () => {
  assert.equal(X.pairDissonance(440, 1, 440, 1), 0);
  assert.ok(X.pairDissonance(440, 1, 460, 1) > 0);
  assert.equal(X.pairDissonance(440, 0.5, 460, 1, 'sethares1993-product') * 2, X.pairDissonance(440, 1, 460, 1, 'sethares1993-product'));
  assert.equal(X.pairDissonance(440, 0.5, 460, 1, 'sethares-min'), X.pairDissonance(440, 0.5, 460, 0.5, 'sethares1993-product') * 2);
  assert.throws(() => X.pairDissonance(1, 1, 2, 1, 'consonance'), /Unknown dissonance model/);
  const tone = X.harmonicSpectrum(6, {amplitudes: geometric(6, 0.88)});
  const targets = [[1, 1], [6, 5], [5, 4], [4, 3], [3, 2], [5, 3], [2, 1]].map(([n, d]) => ({label: n + '/' + d, cents: cents(n / d)}));
  for (const model of Object.keys(X.DISSONANCE_MODELS)) {
    const curve = X.dissonanceCurve(tone, tone, {f0: 500, model, stepCents: 1});
    assert.match(curve.label, /Sethares/);
    const matched = X.matchMinima(X.localMinima(curve, {minDepth: 0.01}), targets);
    for (const m of matched) assert.ok(Math.abs(m.errorCents) <= 1, model + ' ' + m.label + ' error ' + m.errorCents);
  }
});

test('terms all = across + the within-tone terms of each tone at its own pitch', () => {
  const tone = X.harmonicSpectrum(5), f0 = 300;
  const a = X.dissonanceCurve(tone, tone, {f0, stepCents: 25, terms: 'all'}), b = X.dissonanceCurve(tone, tone, {f0, stepCents: 25, terms: 'across'});
  const within = hz => X.totalDissonance(tone.partials.map(p => ({hz: hz * p.ratio, amplitude: p.amplitude})));
  a.points.forEach((p, i) => assert.ok(Math.abs(p.value - b.points[i].value - within(f0) - within(f0 * p.ratio)) < 1e-9, 'at ' + p.cents + ' c'));
});

test('S6 optimisation: deterministic per seed, improves the stated objective, respects constraints, reports diagnostics', () => {
  const start = X.harmonicSpectrum(6, {amplitudes: geometric(6, 0.88)});
  const targets = Array.from({length: 7}, (_, k) => ({cents: (k + 1) * 1200 / 7}));
  const a = X.optimiseSpectrum(start, targets, {iterations: 40, seed: 's'}), b = X.optimiseSpectrum(start, targets, {iterations: 40, seed: 's'});
  assert.equal(JSON.stringify(a.spectrum), JSON.stringify(b.spectrum));
  assert.ok(a.diagnostics.final < a.diagnostics.initial);
  assert.match(a.diagnostics.note, /local optimum/);
  a.spectrum.partials.forEach((p, i) => assert.ok(Math.abs(cents(p.ratio) - cents(start.partials[i].ratio)) <= 100 + 1e-9));
  assert.equal(a.spectrum.partials[0].ratio, 1);
  assert.throws(() => X.optimiseSpectrum(start, [], {}), /targets/);
});

// ---- Nyquist taper (D-026) -------------------------------------------------------------------
test('taper: smooth raised cosine between 0.40 and 0.45 fs; glide plan follows the exact taper', () => {
  const sr = 48000;
  assert.equal(X.taperGain(19200, sr), 1);
  assert.equal(X.taperGain(21600, sr), 0);
  assert.ok(Math.abs(X.taperGain(20400, sr) - 0.5) < 1e-12);
  const plan = X.taperPlan({ratio: 10, hz: 1000, points: [{offsetSeconds: 2, hz: 4000}], end: 2, sampleRate: sr, scale: 0.5});
  assert.equal(plan[0].v, 0.5);
  assert.equal(plan[plan.length - 1].v, 0);
  for (let i = 1; i < plan.length; i++) assert.ok(plan[i].t > plan[i - 1].t && plan[i].v <= plan[i - 1].v + 1e-15, 'monotone during an upward glide');
  let worst = 0;   // linear ramps between exact samples vs the exact taper
  for (let t = 0; t <= 2; t += 0.0005) {
    const exact = 0.5 * X.taperGain(10 * X.nominalAt(1000, [{offsetSeconds: 2, hz: 4000}], t), sr);
    const j = plan.findIndex(p => p.t >= t), a = plan[Math.max(0, j - 1)], b = plan[j];
    const lin = b.t === a.t ? b.v : a.v + (b.v - a.v) * (t - a.t) / (b.t - a.t);
    worst = Math.max(worst, Math.abs(lin - exact));
  }
  assert.ok(worst < 0.002, 'plan within 0.2 % of the partial amplitude: ' + worst);
  const flat = X.taperPlan({ratio: 2, hz: 440, points: null, end: 1, sampleRate: sr});
  assert.ok(flat.length <= 2 && flat.every(p => p.v === 1), 'static in-band voice: constant plan');
});

// ---- Zones and assets (B.05.5) -------------------------------------------------------------------
test('zones select by Hz and dynamic deterministically; invalid zones rejected', () => {
  const zones = X.validateZones([{assetId: 'b', referenceHz: 440, loHz: 300, hiHz: 600}, {assetId: 'a', referenceHz: 220, loHz: 100, hiHz: 400},
    {assetId: 'c', referenceHz: 440, loHz: 300, hiHz: 600, loDynamic: 0.5}]);
  assert.equal(X.selectZone(zones, 200, 0.2).assetId, 'a');
  assert.equal(X.selectZone(zones, 350, 0.2).assetId, 'b', 'narrower range wins over a');
  assert.equal(X.selectZone(zones, 350, 0.8).assetId, 'b', 'equal width: lowest loHz then assetId');
  assert.equal(X.selectZone(zones, 50, 0.2), null);
  assert.throws(() => X.validateZones([{assetId: 'a', referenceHz: 220, loHz: 400, hiHz: 100}]), /hiHz/);
  assert.throws(() => X.validateZones([{assetId: 'A B', referenceHz: 220, loHz: 1, hiHz: 100}]), /assetId/);
});

test('assets: content hash verified, licence record required, mismatches rejected, generated loop is seamless', async () => {
  const tone = X.generateReferenceTone({referenceHz: 220});
  const {data, loop} = tone;
  assert.equal((loop.end - loop.start) * 220 / 48000 % 1, 0, 'loop holds whole cycles');
  assert.ok(Math.abs(data[loop.end] - data[loop.start]) < 1e-6 && Math.abs(data[loop.end - 1] - data[loop.start - 1]) < 1e-6, 'waveform repeats at the loop');
  const manifest = await X.generatedManifest('t.tone', tone, 'test');
  assert.equal((await X.registerSampleAsset(manifest, data)).sha256, manifest.sha256);
  const corrupted = Float32Array.from(data); corrupted[1000] += 1e-3;
  await assert.rejects(X.registerSampleAsset({...manifest, assetId: 't.bad'}, corrupted), /hash mismatch/);
  await assert.rejects(X.registerSampleAsset({...manifest, assetId: 't.nolicence', licence: undefined}, data), /licence/);
  assert.equal(X.getSampleAsset('t.bad'), null);
  const again = X.generateReferenceTone({referenceHz: 220});
  assert.equal(await X.sha256Hex(X.pcmBytes(again.data)), manifest.sha256, 'generation is deterministic');
});

// ---- Expression (B.05.6) ---------------------------------------------------------------------------
test('lanes: interpolation oracle per law, validation, time bases realised to event seconds', () => {
  const lin = X.validateLane({knots: [{t: 0, v: 0}, {t: 1, v: 100}]}, 'pitch.offset');
  assert.equal(X.sampleLane(lin, 0.25), 25);
  assert.equal(X.sampleLane(lin, -1), 0);
  assert.equal(X.sampleLane(lin, 5), 100);
  const db = X.validateLane({knots: [{t: 0, v: -12}, {t: 2, v: 0}]}, 'amp.level');
  assert.equal(db.interpolation, 'db');
  assert.equal(X.sampleLane(db, 1), -6);
  const step = X.validateLane({interpolation: 'step', knots: [{t: 0, v: 1}, {t: 1, v: 3}]}, 'fm.index');
  assert.equal(X.sampleLane(step, 0.99), 1);
  const log = X.validateLane({interpolation: 'log', knots: [{t: 0, v: 1}, {t: 1, v: 4}]}, 'fm.index');
  assert.equal(X.sampleLane(log, 0.5), 2);
  for (const [lane, path] of [[{knots: []}, 'pitch.offset'], [{knots: [{t: 1, v: 0}, {t: 1, v: 1}]}, 'pitch.offset'],
    [{knots: [{t: 0, v: 5000}]}, 'pitch.offset'], [{interpolation: 'linear', knots: [{t: 0, v: 0}]}, 'amp.level'], [{knots: [{t: 0, v: 0}]}, 'nominal.pitch']])
    assert.throws(() => X.validateLane(lane, path), /Expression/);
  const abs = X.validateLane({timeBase: 'absolute', knots: [{t: 9, v: 0}, {t: 11, v: 100}]}, 'pitch.offset');
  const r = X.realiseLane(abs, {eventOnsetSeconds: 10});
  assert.deepEqual(r.knots.map(k => [k.t, k.v]), [[0, 50], [1, 100]]);
  const rhythmic = X.validateLane({timeBase: 'rhythmic', knots: [{t: 4, v: 0}, {t: 6, v: 120}]}, 'pitch.offset');
  const tempo = b => b * 0.5;   // 120 BPM
  assert.deepEqual(X.realiseLane(rhythmic, {eventOnsetBeat: 4, beatToSeconds: tempo}).knots.map(k => [k.t, k.v]), [[0, 0], [1, 120]]);
  const slower = b => b * 0.75; // a tempo change moves rhythmic knots, not seconds knots
  assert.deepEqual(X.realiseLane(rhythmic, {eventOnsetBeat: 4, beatToSeconds: slower}).knots.map(k => [k.t, k.v]), [[0, 0], [1.5, 120]]);
  assert.equal(X.realiseLane(lin, {eventOnsetSeconds: 99}), lin, 'event-relative lanes ignore tempo and onset');
});

test('transformations: move, duplicate, scale, split (continuity), resize, pitch transform; nominal pitch untouched', () => {
  const sub = X.HYBRID, values = X.bankEntry('xs.brass').preset.values;
  const e = X.validateExpression(sub, values, {automation: {'pitch.offset': {knots: [{t: 0, v: 0}, {t: 2, v: 100}]},
    'amp.level': {knots: [{t: 0, v: -6}, {t: 1, v: 0}]}}, modulators: [{type: 'lfo', target: 'pitch.offset', rateHz: 5, depth: 20, delay: 0.5},
    {type: 'random', target: 'filter.cutoff', rateHz: 8, depth: 300, seed: 'x'}]});
  assert.equal(X.moveExpression(e), e);
  const d = X.duplicateExpression(e);
  assert.notEqual(d, e); assert.deepEqual(d, e);
  const scaled = X.scaleExpression(e, 2);
  assert.equal(scaled.automation['pitch.offset'].knots[1].t, 4);
  assert.equal(scaled.modulators[0].rateHz, 5, 'rates in Hz stay; times scale');
  assert.equal(scaled.modulators[0].delay, 1);
  const [left, right] = X.splitExpression(e, 1);
  assert.equal(X.sampleLane(left.automation['pitch.offset'], 1), 50);
  assert.equal(X.sampleLane(right.automation['pitch.offset'], 0), 50, 'continuous across the split');
  assert.equal(X.sampleLane(right.automation['pitch.offset'], 1), 100);
  for (const t of [0, 0.3, 0.77]) {
    for (const [m, n] of [[e.modulators[0], right.modulators[0]], [e.modulators[1], right.modulators[1]]])
      assert.ok(Math.abs(X.modulatorValue(m, 1 + t, {seed: 's'}) - X.modulatorValue(n, t, {seed: 's'})) < 1e-9, 'modulators continue across a split');
  }
  const resized = X.resizeExpression(e, {oldDuration: 2, newDuration: 3, anchor: 'end'});
  assert.equal(X.sampleLane(resized.automation['pitch.offset'], 3), 100, 'end-anchored lane keeps its end');
  assert.equal(X.resizeExpression(e, {oldDuration: 2, newDuration: 3}), e);
  assert.equal(X.pitchTransformExpression(e), e);
  // An event's nominal pitch identity is not part of the expression and never changes.
  const event = {id: 'e1', time: 0, duration: 2, pitchCurve: [{t: 0, hz: 220}, {t: 2, hz: 330}], amplitude: 0.14};
  const snapshot = JSON.stringify(event);
  X.splitExpression(X.scaleExpression(e, 0.5), 0.3); X.resizeExpression(e, {oldDuration: 2, newDuration: 1, anchor: 'end'});
  assert.equal(JSON.stringify(event), snapshot);
});

test('expressions are validated per engine: unknown targets, rhythmic lanes and oversize depths are rejected', () => {
  // Targets are declared by each engine: the fixture subtractive engine has no 'fm.index'.
  const add = TEST_SUBTRACTIVE, v = brassValues();
  assert.throws(() => X.validateExpression(add, v, {automation: {'fm.index': {knots: [{t: 0, v: 0}]}}}), /no automation target fm\.index/);
  assert.throws(() => X.validateExpression(X.HYBRID, X.bankEntry('xss.init').preset.values, {automation: {'nope.level': {knots: [{t: 0, v: 0}]}}}), /no automation target/);
  assert.doesNotThrow(() => X.validateExpression(X.HYBRID, X.bankEntry('xss.init').preset.values, {automation: {'fm.index': {knots: [{t: 0, v: 1}]}}}));
  assert.deepEqual([...X.expressionTargets(X.HYBRID)], ['amp.level', 'pitch.offset', 'filter.cutoff', 'fm.index']);
  assert.deepEqual([...X.expressionTargets(S.getDefinition('xs.additive', 1))], [...X.expressionTargets(X.HYBRID)], 'retired definitions play on the hybrid engine');
  assert.deepEqual([...X.expressionTargets(S.BASIC_OSCILLATOR)], [], 'the plain oscillator takes no expression');
  assert.throws(() => X.validateExpression(add, v, {automation: {'pitch.offset': {timeBase: 'rhythmic', knots: [{t: 0, v: 0}]}}}), /realise/);
  assert.throws(() => X.validateExpression(add, v, {modulators: [{type: 'lfo', target: 'pitch.offset', rateHz: 5, depth: 5000}]}), /depth/);
  assert.throws(() => X.validateExpression(add, v, {nominal: {}}), /unknown field/);
});

// ---- Mixer (B.05.7) --------------------------------------------------------------------------------
test('mix validation, feedback limits, pitch-altering labels, latency and tails', () => {
  assert.throws(() => X.validateMix({buses: [{busId: 'a', inserts: [{type: 'delay', time: 0.3, feedback: 1}]}]}), /feedback/);
  assert.throws(() => X.validateMix({buses: [{busId: 'a', sends: [{returnId: 'nowhere'}]}]}), /unknown return/);
  assert.throws(() => X.validateMix({buses: [{busId: 'a'}, {busId: 'a'}]}), /duplicate/);
  const mix = X.validateMix({returns: [{returnId: 'verb', effect: {type: 'reverb', seconds: 2.5, preDelay: 0.02}}],
    buses: [{busId: 'keys', inserts: [{type: 'eq', bands: [{kind: 'highshelf', hz: 4000, gainDb: -3}]}, {type: 'chorus'}], sends: [{returnId: 'verb'}]},
      {busId: 'lead', inserts: [{type: 'delay', time: 0.25, feedback: 0.5, modDepth: 0.001}, {type: 'compressor'}]}]});
  const r = X.mixReport(mix);
  assert.deepEqual(r.pitchAltering, ['keys: chorus', 'lead: delay']);
  assert.equal(r.buses[1].latencySeconds, 0.006);
  const fx = [...mix.buses.flatMap(b => b.inserts), ...mix.returns.map(x => x.effect)];
  assert.equal(r.costOVE, fx.reduce((t, e) => t + X.effectCost(e), 0));
  assert.equal(X.effectCost({type: 'reverb', seconds: 2.5}), 22.5, 'measured at most 22.2 OVE (WebKit): the model is an upper bound in three engines (D-034)');
  assert.ok(Math.abs(X.effectTail({type: 'delay', time: 0.25, feedback: 0.5}) - 0.25 * 20) < 1e-12, '0.5^20 < 1e-6');
  assert.equal(r.tailSeconds, Math.max(2.52, r.buses[1].tailSeconds));
  const ir = X.reverbImpulse(48000, 1, 'seed');
  assert.deepEqual(ir, X.reverbImpulse(48000, 1, 'seed'));
});

// ---- Registry and shell (mocked graph) ----------------------------------------------------------------
function fixture({budget = 512} = {}) {
  const nodes = [], sources = [];
  const param = name => ({name, value: 0, events: [], connected: [],
    setValueAtTime(v, t) { this.events.push(['set', v, t]); }, linearRampToValueAtTime(v, t) { this.events.push(['lin', v, t]); },
    exponentialRampToValueAtTime(v, t) { this.events.push(['exp', v, t]); }, setValueCurveAtTime(c, t, d) { this.events.push(['curve', c.length, t, d]); },
    cancelScheduledValues(t) { this.events.push(['cancel', t]); }, setTargetAtTime(v, t, k) { this.events.push(['target', v, t, k]); }});
  const node = (kind, extra = {}) => {
    const n = Object.assign({kind, connections: [], connect(x) { this.connections.push(x); if (x?.connected) x.connected.push(this); }, disconnect() { this.disconnected = true; }}, extra);
    nodes.push(n); return n;
  };
  const source = (kind, extra) => { const s = node(kind, {stops: [], start(t) { this.started = t; }, stop(t) { this.stops.push(t); }, ...extra}); sources.push(s); return s; };
  const ctx = {state: 'running', currentTime: 10, sampleRate: 48000, destination: {}, addEventListener() {}, removeEventListener() {},
    resume: () => Promise.resolve(), close() { return Promise.resolve(); },
    createGain() { return node('gain', {gain: param('gain')}); }, createWaveShaper() { return node('shaper'); },
    createOscillator() { return source('osc', {type: 'sine', frequency: param('frequency'), detune: param('detune'), setPeriodicWave(w) { this.wave = w; }}); },
    createConstantSource() { return source('const', {offset: param('offset')}); },
    createBiquadFilter() { return node('biquad', {type: 'lowpass', frequency: param('frequency'), Q: param('Q'), detune: param('detune'), gain: param('gain')}); },
    createBufferSource() { return source('buffer', {playbackRate: param('playbackRate'), detune: param('detune')}); },
    createPeriodicWave(real, imag, o) { return {real, imag, o}; },
    createBuffer(ch, length, sampleRate) { const data = new Float32Array(length); return {length, sampleRate, getChannelData: () => data}; }};
  const audio = createXenAudioEngine({createContext: () => ctx, budget});
  return {audio, ctx, nodes, sources};
}
const additive = (spectrum, extra = {}) => S.instantiate({definition: {id: 'xs.additive', version: 1}, values: {spectrum, ...extra}}, {instanceId: 'add'});
const event = (id, instrument, extra = {}) => ({voiceId: id, onsetAudioSeconds: 11, releaseAudioSeconds: 12, frequencyHz: 220, instrument, dynamic: 0.14, ...extra});

test('registry: idempotent for the same object, rejects a different object under an existing identity', () => {
  assert.equal(registerDefinition(X.HYBRID), X.HYBRID);
  assert.throws(() => registerDefinition(Object.freeze({...X.HYBRID})), /already registered/);
  assert.throws(() => registerEngine(Object.freeze({engineId: 'xs-hybrid', build() {}, costPerVoice: () => 1, tailSeconds: () => 0})), /already registered/);
  assert.throws(() => registerEngine({engineId: 'x'}), /frozen/);
});

test('nyquist cross-field check and unavailable assets reject the batch before any node', async () => {
  const f = fixture(); await f.audio.prepare();
  const before = f.nodes.length;
  const bad = additive(X.harmonicSpectrum(2), {'nyquist.start': 0.45, 'nyquist.end': 0.44});
  assert.throws(() => f.audio.scheduleInstrumentVoices([event('n', bad)], {groupId: 't'}), /nyquist\.end/);
  const sample = S.instantiate({definition: {id: 'xs.sample', version: 1}, values: {zones: [{assetId: 'missing.pack', referenceHz: 220, loHz: 15, hiHz: 16001}]}}, {instanceId: 's'});
  assert.throws(() => f.audio.scheduleInstrumentVoices([event('s', sample)], {groupId: 't'}), /missing\.pack is unavailable/);
  assert.equal(f.nodes.length, before);
});

test('expression on the shell: modulation gain inserted only with expression; LFO and lanes reach the engine targets', async () => {
  const f = fixture(); await f.audio.prepare();
  const inst = testBrass('b');
  f.audio.scheduleInstrumentVoices([event('plain', inst)], {groupId: 't'});
  const plainNodes = f.nodes.length;
  f.audio.scheduleInstrumentVoices([event('expr', inst, {expression: {automation: {'amp.level': {knots: [{t: 0, v: -12}, {t: 0.5, v: 0}]}},
    modulators: [{type: 'lfo', target: 'pitch.offset', rateHz: 5, depth: 25}]}})], {groupId: 't'});
  const added = f.nodes.slice(plainNodes);
  const detunes = added.filter(n => n.kind === 'osc' && n.detune).map(n => n.detune);
  const lfo = added.find(n => n.kind === 'osc' && n.frequency.value === 5);
  assert.ok(lfo, 'LFO oscillator at 5 Hz');
  const depth = lfo.connections[0];
  assert.equal(depth.connections.length, detunes.length - 1, 'LFO depth reaches every oscillator detune (excluding the LFO itself)');
  const modGain = added.find(n => n.kind === 'gain' && n.gain.events.some(e => e[0] === 'exp' && e[1] === 1));
  assert.ok(modGain && Math.abs(modGain.gain.events[0][1] - 10 ** (-12 / 20)) < 1e-12, 'dB lane as exponential gain ramps');
});

test('mixer Stop: old chains are discarded on the audio clock (timer source end), never before the voices stop', async () => {
  // Regression: a wall-clock timer could disconnect a chain while a voice still fed it on a slow audio
  // clock; WebKit then never rendered that voice to its 'ended' event, so it was never retired.
  const f = fixture(); await f.audio.prepare();
  const mixer = X.createMixer(f.audio, {buses: [{busId: 'b'}]});
  const oldInput = mixer.inputOf('b');
  const before = new Set(f.sources);
  f.audio.stopAll();
  const timer = f.sources.find(s => !before.has(s) && s.kind === 'const' && typeof s.onended === 'function');
  assert.ok(timer, 'a timer source is scheduled');
  assert.equal(timer.started, 10);
  assert.ok(timer.stops.length === 1 && timer.stops[0] > 10 + 0.06 + 0.01, 'ends after the 60 ms fade and the voices\' stop margin');
  assert.notEqual(mixer.inputOf('b'), oldInput, 'new voices use a fresh chain at once');
  assert.ok(!oldInput.disconnected, 'old chain still connected until the timer ends');
  timer.onended();
  assert.ok(oldInput.disconnected, 'old chain discarded when the timer ends');
  mixer.dispose();
});

test('D-034: effect cost models bound every Chromium, Firefox and WebKit CI measurement', async () => {
  const {readFile} = await import('node:fs/promises');
  const docs = new URL('../docs/history/', import.meta.url);
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    const data = JSON.parse(await readFile(new URL('b05-xensound-cost-ci-' + engine + '.json', docs), 'utf8'));
    for (const row of data.rows.filter(r => r.group === 'mixer')) {
      const effect = {'eq (3 bands)': {type: 'eq', bands: [1, 2, 3]}, delay: {type: 'delay'}, 'chorus (3 voices)': {type: 'chorus', voices: 3},
        compressor: {type: 'compressor'}, 'reverb 2.5 s (send)': {type: 'reverb', seconds: 2.5}}[row.label];
      if (!effect) continue;
      assert.ok(X.effectCost(effect) >= row.measuredOVE, engine + ' ' + row.label + ': model ' + X.effectCost(effect) + ' < measured ' + row.measuredOVE);
    }
  }
});

test('expression transforms leave absolute and rhythmic lanes unchanged (they are anchored to transport time and beats)', () => {
  const def = X.HYBRID, values = X.bankEntry('xs.additive-harmonic').preset.values;
  const e = X.validateExpression(def, values, {automation: {'pitch.offset': {knots: [{t: 0.5, v: 0}, {t: 1, v: 50}]}}});
  const abs = {...e, automation: {...e.automation, 'amp.level': X.validateLane({timeBase: 'absolute', knots: [{t: 3, v: -6}, {t: 4, v: 0}]}, 'amp.level')}};
  const rhy = {...e, automation: {...e.automation, 'amp.level': X.validateLane({timeBase: 'rhythmic', knots: [{t: 2, v: -6}]}, 'amp.level')}};
  for (const x of [abs, rhy]) {
    const lane = x.automation['amp.level'];
    assert.equal(X.scaleExpression(x, 2).automation['amp.level'], lane);
    assert.equal(X.resizeExpression(x, {oldDuration: 2, newDuration: 3, anchor: 'end'}).automation['amp.level'], lane);
    const [l, r] = X.splitExpression(x, 0.75);
    assert.equal(l.automation['amp.level'], lane); assert.equal(r.automation['amp.level'], lane);
    assert.deepEqual(X.scaleExpression(x, 2).automation['pitch.offset'].knots.map(k => k.t), [1, 2], 'event lanes still scale');
  }
});
