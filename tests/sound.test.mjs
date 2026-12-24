// B.05.2 pure XenSound modules: parameters, instances, presets, envelope oracle, waves, cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defineParameter, checkValue, BUILTIN_DEFINITIONS, SUBTRACTIVE, BASIC_OSCILLATOR, getDefinition,
  resolveValues, instantiate, validateInstance, editInstance, differences, resolveVoiceParameters,
  BUILTIN_PRESETS, getPreset, DEFAULT_PRESET_ID, costPerVoice, tailSecondsFor,
  shape, adsValue, releaseValue, envelopeValue, planEnvelope, planRelease, envelopeFrom,
  pulseCoefficients, harmonicCoefficients, waveTable, MAX_HARMONICS
} from '../src/instruments/index.mjs';
import {LEGACY_TEST_PRESETS} from './support/legacy-test-presets.mjs';
// The retired subtractive presets stay valid data in the core xs.subtractive definition (D-049).
const legacyPreset = id => LEGACY_TEST_PRESETS.find(p => p.presetId === id);

test('parameter specifications validate units, ranges and defaults; values are rejected, not clamped', () => {
  assert.throws(() => defineParameter({path: 'Bad', label: 'x', unit: 'gain', range: [0, 1], default: 0}), /path/);
  assert.throws(() => defineParameter({path: 'a.b', label: 'x', unit: 'furlongs', range: [0, 1], default: 0}), /unit/);
  assert.throws(() => defineParameter({path: 'a.b', label: 'x', unit: 'hz', range: [0, 10], scale: 'log', default: 1}), /positive/);
  assert.throws(() => defineParameter({path: 'a.b', label: 'x', unit: 'gain', range: [0, 1], default: 2}), /within/);
  const s = defineParameter({path: 'a.ratio', label: 'r', unit: 'ratio', range: [0.5, 2], scale: 'log', default: 1});
  assert.equal(s.interpolation, 'log');
  assert.equal(s.frequencyReference, 'nominal');
  for (const bad of [0.49, 2.01, NaN, Infinity, '1', null]) assert.throws(() => checkValue(s, bad), /within/);
  assert.equal(checkValue(s, 0.5), 0.5);
  const h = SUBTRACTIVE.byPath.get('osc1.harmonics');
  assert.throws(() => checkValue(h, []), /1–256/);
  assert.throws(() => checkValue(h, new Array(MAX_HARMONICS + 1).fill(0.1)), /1–256/);
  assert.throws(() => checkValue(h, [0, 0]), /nonzero/);
  assert.throws(() => checkValue(h, [1.5]), /\[0, 1\]/);
  assert.ok(Object.isFrozen(checkValue(h, [1, 0.5])));
});

test('definitions are unique, versioned and contain no MIDI, key or tuning assumptions', () => {
  assert.equal(new Set(BUILTIN_DEFINITIONS.map(d => d.definitionId + '@' + d.version)).size, BUILTIN_DEFINITIONS.length);
  assert.equal(getDefinition('xs.subtractive', 1), SUBTRACTIVE);
  assert.throws(() => getDefinition('xs.subtractive', 2), /Unknown/);
  for (const d of BUILTIN_DEFINITIONS)
    for (const s of d.parameters) {
      assert.doesNotMatch(s.path + s.label, /midi|note number|semitone|key ?number|octave/i, s.path);
      if (s.unit === 'ratio') assert.equal(s.frequencyReference, 'nominal');
    }
});

test('instances embed a complete resolved snapshot; edits are copy-on-write; unknown paths rejected', () => {
  const preset = legacyPreset('xs.brass');
  const a = instantiate(preset, {instanceId: 'brass-1'});
  assert.equal(Object.keys(a.values).length, SUBTRACTIVE.parameters.length);
  assert.deepEqual(a.presetOrigin, {presetId: 'xs.brass'});
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a.values));
  assert.deepEqual(validateInstance(JSON.parse(JSON.stringify(a))).values, a.values);
  const b = editInstance(a, {'filter.cutoff': 1200});
  assert.equal(a.values['filter.cutoff'], 700);
  assert.deepEqual(differences(b, preset), ['filter.cutoff']);
  assert.throws(() => editInstance(a, {'filter.cutof': 1200}), /Unknown parameter/);
  assert.throws(() => instantiate(preset, {instanceId: '1bad'}), /instance ID/);
  const partial = JSON.parse(JSON.stringify(a));
  delete partial.values['osc3.ratio'];
  assert.throws(() => validateInstance(partial), /incomplete/);
  assert.throws(() => resolveVoiceParameters(a, {automation: {}}), /B\.05\.6/);
  const v = resolveVoiceParameters(a, {overrides: {'amp.release': 1}});
  assert.equal(v.values['amp.release'], 1);
  assert.equal(a.values['amp.release'], 0.15);
});

test('built-in presets: the neutral reference sine on the plain oscillator path (the other ten are hybrid patches, D-049)', () => {
  assert.deepEqual(BUILTIN_PRESETS.map(p => p.presetId), [DEFAULT_PRESET_ID]);
  const ref = getPreset(DEFAULT_PRESET_ID);
  assert.equal(ref.definition.id, BASIC_OSCILLATOR.definitionId);
  assert.deepEqual(ref.values, {'osc.wave': 'sine', 'output.level': 1});
  assert.equal(costPerVoice(BASIC_OSCILLATOR, ref.values), 1);
  assert.throws(() => getPreset('xs.brass'), /Unknown preset/);
  for (const name of ['Soft sine', 'Triangle', 'Reed', 'Organ', 'Pluck', 'Bass', 'Brass', 'Strings', 'Soft pad', 'Lead'])
    assert.ok(LEGACY_TEST_PRESETS.some(p => p.name === name), name + ' stays valid xs.subtractive data');
});

test('envelope shapes are monotone with exact endpoints; c = 0 is linear', () => {
  for (const c of [-1, -0.5, 0, 0.5, 1]) {
    assert.equal(shape(0, c), 0);
    assert.equal(shape(1, c), 1);
    let prev = 0;
    for (let u = 0.01; u < 1; u += 0.01) { const w = shape(u, c); assert.ok(w > prev); prev = w; }
  }
  assert.equal(shape(0.25, 0), 0.25);
  assert.ok(shape(0.25, 1) > 0.25 && shape(0.25, -1) < 0.25);
});

test('ADS x R oracle: stage boundaries, sustain, release from any stage, tail', () => {
  const env = envelopeFrom(resolveValues(SUBTRACTIVE, {'amp.attack': 0.1, 'amp.decay': 0.2, 'amp.sustain': 0.5,
    'amp.release': 0.3, 'amp.attackCurve': 0, 'amp.decayCurve': 0, 'amp.releaseCurve': 0}), 'amp');
  assert.equal(adsValue(env, 0), 0);
  assert.equal(adsValue(env, 0.05), 0.5);
  assert.equal(adsValue(env, 0.1), 1);
  assert.ok(Math.abs(adsValue(env, 0.2) - 0.75) < 1e-12);
  assert.equal(adsValue(env, 0.3), 0.5);
  assert.equal(adsValue(env, 9), 0.5);
  assert.equal(releaseValue(env, -1), 1);
  assert.ok(Math.abs(releaseValue(env, 0.15) - 0.5) < 1e-12);
  assert.equal(releaseValue(env, 0.3), 0);
  // Release during attack: product form, continuous, reaches zero exactly at r + release.
  assert.ok(Math.abs(envelopeValue(env, 0.06, 0.05) - 0.6 * (1 - 0.01 / 0.3)) < 1e-12);
  assert.equal(envelopeValue(env, 0.35, 0.05), 0);
});

test('ramp plans hit the oracle at every point and stay within 1% of range between points', () => {
  const values = resolveValues(SUBTRACTIVE, {'amp.attack': 0.05, 'amp.attackCurve': -0.7, 'amp.decay': 0.4,
    'amp.decayCurve': 0.9, 'amp.sustain': 0.3, 'amp.release': 0.5, 'amp.releaseCurve': 0.8});
  const env = envelopeFrom(values, 'amp');
  for (const releaseAt of [null, 0.02, 0.2, 1]) {
    const end = releaseAt === null ? 2 : releaseAt + env.release;
    const pts = planEnvelope(env, {end, releaseAt, scale: 2});
    assert.equal(pts[0].t, 0);
    assert.equal(pts.at(-1).t, end);
    for (let i = 1; i < pts.length; i++) {
      assert.ok(pts[i].t > pts[i - 1].t);
      assert.ok(Math.abs(pts[i].v - 2 * envelopeValue(env, pts[i].t, releaseAt)) < 1e-12);
      for (const f of [0.25, 0.5, 0.75]) {
        const t = pts[i - 1].t + f * (pts[i].t - pts[i - 1].t);
        const lin = pts[i - 1].v + f * (pts[i].v - pts[i - 1].v);
        assert.ok(Math.abs(lin - 2 * envelopeValue(env, t, releaseAt)) <= 0.02, releaseAt + ' at ' + t);
      }
    }
  }
  const linear = envelopeFrom(resolveValues(SUBTRACTIVE, {'amp.decayCurve': 0, 'amp.release': 0.1}), 'amp');
  assert.equal(planEnvelope(linear, {end: 1}).length, 4, 'linear segments need one ramp each');
  const rel = planRelease(linear, 0.5);
  assert.deepEqual(rel, [{t: 0.5, v: 1}, {t: 0.6, v: 0}]);
});

test('pulse and custom wave coefficients match their Fourier series', () => {
  const {real, imag} = pulseCoefficients(0.5);
  assert.equal(real[0], 0);
  assert.ok(Math.abs(imag[1] - 2 / Math.PI) < 1e-7);
  assert.ok(Math.abs(imag[2]) < 1e-7, '50% pulse has no even harmonics');
  // Reconstruct a 25% pulse (minus DC) and check its levels away from the edges.
  const q = pulseCoefficients(0.25), at = x => { let s = 0; for (let n = 1; n < q.real.length; n++) s += q.real[n] * Math.cos(2 * Math.PI * n * x) + q.imag[n] * Math.sin(2 * Math.PI * n * x); return s; };
  assert.ok(Math.abs(at(0.125) - 0.75) < 0.01 && Math.abs(at(0.6) + 0.25) < 0.01);
  assert.throws(() => pulseCoefficients(1), /width/);
  const c = harmonicCoefficients([1, 0, 0.5]);
  assert.deepEqual([...c.imag], [0, 1, 0, 0.5]);
  assert.equal(waveTable('sine'), null);
  assert.equal(waveTable('custom', {harmonics: [1, 0.5]}).key, 'custom:1,0.5');
});

test('tails and costs follow the definitions', () => {
  const ref = instantiate(getPreset('xs.reference-sine'), {instanceId: 'r'});
  assert.equal(tailSecondsFor(BASIC_OSCILLATOR, ref.values), 0.07);
  assert.equal(costPerVoice(BASIC_OSCILLATOR, ref.values), 1);
  // Without the synthesis layer, a retired definition has no engine and says where it plays.
  const strings = instantiate(legacyPreset('xs.strings'), {instanceId: 's'});
  assert.throws(() => costPerVoice(SUBTRACTIVE, strings.values), /import synthesis\.mjs/);
  assert.throws(() => tailSecondsFor(SUBTRACTIVE, strings.values), /import synthesis\.mjs/);
});
