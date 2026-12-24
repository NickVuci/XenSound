// xs.hybrid@1 capabilities that let it replace the retired engines (D-049): additive spectra up to 256
// partials, PM operators with a fixed Hz offset and exponential decay, the notch filter, and the sample
// source. Measured on the host-independent PCM harness (the same kernel runs in the AudioWorklet).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/instruments/index.mjs';
import {HYBRID, voiceConfig} from '../src/synthesis/hybrid/definition.mjs';
import {renderHybrid} from '../src/synthesis/hybrid/render.mjs';
import {registerReferenceTone} from '../src/synthesis/assets.mjs';
import * as A from '../src/synthesis/hybrid/analysis.mjs';

const SR = 48000;
const values = (over = {}) => S.resolveValues(HYBRID, over);
const FLAT = {'amp.attack': 0.005, 'amp.decay': 0.1, 'amp.sustain': 1, 'amp.release': 0.05};
const mono = r => Float32Array.from(r.left, (l, i) => (l + r.right[i]) / 2);
const rms = (x, a, b) => { let s = 0; for (let i = a * SR | 0; i < (b * SR | 0); i++) s += x[i] * x[i]; return Math.sqrt(s / ((b - a) * SR)); };
const bandAmplitude = (x, hz, start = 0.2, n = 32768) => {
  // Blackman–Harris power at the bin nearest hz (±2 bins), converted to a sine amplitude.
  const P = A.powerSpectrum(x, Math.floor(start * SR), n), k = Math.round(hz * n / SR);
  let p = 0; for (let j = k - 2; j <= k + 2; j++) p += P[j];
  return 2 * Math.sqrt(p / 1.9682) / (0.35875 * n);   // window: coherent gain 0.35875, ENBW-normalised power sum
};

test('additive: 200 partials sound at f0 · ratio with their amplitudes (harness)', () => {
  const partials = Array.from({length: 200}, (_, i) => ({ratio: i + 1, amplitude: 0.5 / (i + 1)}));
  const v = values({...FLAT, 'a.mode': 'additive', 'a.level': 1, 'a.spectrum': {format: 'xs-spectrum-1', partials}});
  const x = mono(renderHybrid(v, [{hz: 55, onset: 0, release: null, dynamic: 1}], {seconds: 1.2}));
  for (const k of [1, 7, 61, 150]) {
    // 0.2 s windows separate neighbours 55 Hz apart.
    const hz = A.frequencyByPhase(x, SR, 55 * k, {start: 0.2, end: 1.1, cycles: 11 * k});
    assert.ok(Math.abs(A.cents(hz, 55 * k)) < 0.1, 'partial ' + k + ': ' + hz);
  }
  const ratio = bandAmplitude(x, 55 * 61) / bandAmplitude(x, 55);
  assert.ok(Math.abs(20 * Math.log10(ratio / (1 / 61))) < 0.5, 'partial 61 level ' + 20 * Math.log10(ratio));
});

test('PM: operator fixed offset adds exact Hz; exponential decay follows exp(−t/τ)', () => {
  const base = {...FLAT, 'a.mode': 'pm', 'a.level': 1, 'a.pm.algorithm': '1+2+3+4', 'a.pm.op1.level': 1, 'a.pm.op2.level': 0,
    'a.pm.op3.level': 0, 'a.pm.op4.level': 0, 'a.pm.op1.index': 0};
  const off = mono(renderHybrid(values({...base, 'a.pm.op1.offsetHz': 37.5}), [{hz: 200, onset: 0, release: null, dynamic: 1}], {seconds: 1}));
  assert.ok(Math.abs(A.frequencyByPhase(off, SR, 237.5, {start: 0.2, end: 0.95}) - 237.5) < 0.01);
  const dec = mono(renderHybrid(values({...base, 'a.pm.op1.expDecay': 0.25}), [{hz: 300, onset: 0, release: null, dynamic: 1}], {seconds: 1.2}));
  const db = 20 * Math.log10(rms(dec, 0.7, 0.8) / rms(dec, 0.2, 0.3));
  const expected = 20 * Math.log10(Math.exp(-0.5 / 0.25));
  assert.ok(Math.abs(db - expected) < 0.3, db + ' vs ' + expected);
});

test('PM: index up to 32 and feedback up to 1.5 are accepted and stay finite', () => {
  const v = values({...FLAT, 'a.mode': 'pm', 'a.pm.op2.index': 32, 'a.pm.op2.feedback': 1.5});
  const r = renderHybrid(v, [{hz: 110, onset: 0, release: null, dynamic: 0.5}], {seconds: 0.5});
  assert.ok(r.left.every(Number.isFinite) && r.voices[0].nanResets === 0);
});

test('notch filter removes a sine at the cutoff (≥ 40 dB) and passes an octave away', () => {
  const tone = ({hz, ...over}) => mono(renderHybrid(values({...FLAT, 'a.table': 'classic', 'a.position': 0, 'a.level': 1, 'filter.keyTrack': 0,
    'filter.cutoff': 1000, 'filter.resonance': 0.3, ...over}), [{hz, onset: 0, release: null, dynamic: 0.5}], {seconds: 1}));
  const at = rms(tone({'filter.mode': 'notch', hz: 1000}), 0.4, 0.9) / rms(tone({'filter.mode': 'off', hz: 1000}), 0.4, 0.9);
  const away = rms(tone({'filter.mode': 'notch', hz: 4000}), 0.4, 0.9) / rms(tone({'filter.mode': 'off', hz: 4000}), 0.4, 0.9);
  assert.ok(20 * Math.log10(at) < -40, 'at cutoff ' + 20 * Math.log10(at));
  assert.ok(Math.abs(20 * Math.log10(away)) < 1, 'two octaves away ' + 20 * Math.log10(away));
});

test('sample source: zone by Hz, pitch follows f0 / referenceHz (≤ 0.5 c), seamless loop, missing asset refused', async () => {
  await registerReferenceTone();
  const v = values({...FLAT, 'a.mode': 'sample', 'a.level': 1});
  const x = mono(renderHybrid(v, [{hz: 330, onset: 0, release: null, dynamic: 0.5}], {seconds: 1.5}));
  const hz = A.frequencyByPhase(x, SR, 330, {start: 0.2, end: 1.4});
  assert.ok(Math.abs(A.cents(hz, 330)) <= 0.5, 'sample pitch ' + hz);
  // The reference tone loops after 0.6 s of source (0.4 s at 330 Hz): no step larger than the waveform slope.
  let step = 0; for (let i = 0.2 * SR; i < 1.4 * SR; i++) step = Math.max(step, Math.abs(x[i] - x[i - 1]));
  let peak = 0; for (let i = 0.2 * SR; i < 1.4 * SR; i++) peak = Math.max(peak, Math.abs(x[i]));
  assert.ok(step < peak * 2 * Math.PI * 330 * 8 / SR, 'no loop click: step ' + step);
  const missing = values({...FLAT, 'a.mode': 'sample', 'sample.zones': [{assetId: 'not.loaded', referenceHz: 220, loHz: 15, hiHz: 16001}]});
  assert.throws(() => voiceConfig(missing, {hz: 220}), /unavailable/);
  const narrow = values({...FLAT, 'a.mode': 'sample', 'sample.zones': [{assetId: 'xs.reference-tone', referenceHz: 220, loHz: 100, hiHz: 200}]});
  assert.throws(() => voiceConfig(narrow, {hz: 440}), /No sample zone/);
});
