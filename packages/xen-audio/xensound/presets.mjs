// B.05.3–B.05.5 presets. Descriptions state design intentions, not listening results. `output.level`
// follows the D-008/D-018 rule (RMS matched to the reference sine at 220 Hz, dynamic 0.14, unless the
// single-voice peak would exceed 0.28; then the peak is set to 0.28); values measured in Chromium by
// tests/render-xensound.mjs (LEVELS line) and recorded in docs/xensound/B05_3_ACCEPTANCE.md.
import './register.mjs';
import {validatePreset} from '../sound/instrument.mjs';
import {harmonicSpectrum, selectedHarmonicSpectrum, stretchedSpectrum, freeBarSpectrum, stiffStringSpectrum, mappedSpectrum} from './spectra.mjs';

const additive = {id: 'xs.additive', version: 1}, fm = {id: 'xs.fm', version: 1}, pm = {id: 'xs.pm', version: 1}, sample = {id: 'xs.sample', version: 1};
const geometric = (count, r) => Array.from({length: count}, (_, i) => r ** i);

const RAW = [
  {presetId: 'xs.additive-harmonic', name: 'Harmonic partials', category: 'Spectral', tags: ['additive', 'S1', 'harmonic'],
    description: 'Twelve harmonics with amplitudes 1/n (the sawtooth series), sine phases.',
    definition: additive, values: {spectrum: harmonicSpectrum(12), 'amp.attack': 0.01, 'amp.release': 0.2, 'output.level': 0.8009}},
  {presetId: 'xs.additive-sethares', name: 'Sethares reference tone', category: 'Spectral', tags: ['additive', 'S1', 'dissonance reference'],
    description: 'Seven harmonics with amplitudes 0.88^(n−1), the reference spectrum of the dissonance-curve tools.',
    definition: additive, values: {spectrum: harmonicSpectrum(7, {amplitudes: geometric(7, 0.88)}), 'amp.attack': 0.01, 'amp.release': 0.2, 'output.level': 0.5214}},
  {presetId: 'xs.additive-odd', name: 'Odd partials', category: 'Spectral', tags: ['additive', 'S2', 'tritave', 'Bohlen–Pierce'],
    description: 'Odd harmonics 1, 3, 5 … 15 with amplitudes 1/n, emphasising 3:1 (for tritave tunings).',
    definition: additive, values: {spectrum: selectedHarmonicSpectrum({select: 'odd', count: 8}), 'amp.attack': 0.01, 'amp.release': 0.2, 'output.level': 0.9137}},
  {presetId: 'xs.additive-stretched', name: 'Stretched partials', category: 'Spectral', tags: ['additive', 'S3', 'stretched'],
    description: 'Ten partials n^β with pseudo-octave 2.1 (β = log2 2.1).',
    definition: additive, values: {spectrum: stretchedSpectrum(10, {pseudoOctave: 2.1}), 'amp.attack': 0.01, 'amp.release': 0.3, 'output.level': 0.7907}},
  {presetId: 'xs.additive-10edo', name: '10-EDO mapped partials', category: 'Spectral', tags: ['additive', 'S4', '10edo'],
    description: 'Harmonics 1–9 moved to the nearest 10-EDO pitch (Sethares 1993 method). Frozen derivation.',
    definition: additive, values: {spectrum: mappedSpectrum({kind: 'ed', divisions: 10, period: '2/1'}, 9, {amplitudes: geometric(9, 0.88)}),
      'amp.attack': 0.01, 'amp.release': 0.25, 'output.level': 0.4964}},
  {presetId: 'xs.additive-bar', name: 'Free bar', category: 'Mallets', tags: ['additive', 'S7', 'inharmonic', 'modal'],
    description: 'Five free-bar modes (1 : 2.756 : 5.404 : 8.933 : 13.344) with faster decay for higher modes.',
    definition: additive, values: {spectrum: freeBarSpectrum(5, {amplitudes: [1, 0.5, 0.3, 0.2, 0.1], decay: n => 1.6 / n}),
      'amp.attack': 0.002, 'amp.decay': 3, 'amp.sustain': 0, 'amp.decayCurve': 0.8, 'amp.release': 0.6, 'output.level': 0.9818}},
  {presetId: 'xs.additive-stiff-string', name: 'Stiff string', category: 'Plucked', tags: ['additive', 'S7', 'inharmonic'],
    description: 'Sixteen partials of a stiff string, B = 0.0004 (piano-like stretch), decaying with partial number.',
    definition: additive, values: {spectrum: stiffStringSpectrum(16, 0.0004, {decay: n => 2.5 / Math.sqrt(n)}),
      'amp.attack': 0.002, 'amp.decay': 4, 'amp.sustain': 0, 'amp.decayCurve': 0.8, 'amp.release': 0.5, 'output.level': 0.8679}},
  {presetId: 'xs.fm-bell', name: 'FM bell', category: 'Mallets', tags: ['FM', 'inharmonic'],
    description: 'Carrier 1, modulator 3.5 (inharmonic sidebands), decaying index.',
    definition: fm, values: {algorithm: '2>1', 'op2.ratio': 3.5, 'op2.index': 4, 'op2.decay': 1.2,
      'amp.attack': 0.002, 'amp.decay': 3, 'amp.sustain': 0, 'amp.decayCurve': 0.8, 'amp.release': 0.6, 'output.level': 1.8303}},
  // Integer-ratio pairs are phase-sensitive: on native FM nodes their level depends on each engine's
  // modulator–carrier timing (Firefox −2.96 dB vs Chromium/WebKit, B.05.4 §5), so this design uses the
  // PM worklet, whose phases are defined by our code and identical in every engine.
  {presetId: 'xs.pm-keys', name: 'PM keys', category: 'Keys', tags: ['PM', 'harmonic'],
    description: 'Two 1:1 pairs, the second an octave up with a short bright index decay.',
    definition: pm, values: {algorithm: '2>1,4>3', 'op1.level': 0.8, 'op2.index': 1.2, 'op2.decay': 0.8,
      'op3.ratio': 2, 'op3.level': 0.25, 'op4.ratio': 2, 'op4.index': 2, 'op4.decay': 0.25,
      'amp.attack': 0.003, 'amp.decay': 1.5, 'amp.sustain': 0.3, 'amp.release': 0.25, 'output.level': 2.0971}},
  {presetId: 'xs.pm-brass', name: 'PM brass', category: 'Brass', tags: ['PM', 'feedback', 'brass-like'],
    description: 'Phase modulation with operator-2 feedback (sawtooth-like modulator).',
    definition: pm, values: {algorithm: '2>1', 'op2.index': 1.8, 'op2.feedback': 0.9,
      'amp.attack': 0.06, 'amp.attackCurve': -0.2, 'amp.decay': 0.3, 'amp.sustain': 0.85, 'amp.release': 0.15, 'output.level': 1.9483}},
  {presetId: 'xs.sample-reference', name: 'Reference sample', category: 'Samples', tags: ['sample', 'generated', 'looped'],
    description: 'The generated 220 Hz reference tone (CC0), looped; one zone over the whole range.',
    definition: sample, values: {'output.level': 4.4200}}
];

export const XENSOUND_PRESETS = Object.freeze(RAW.map(validatePreset));
export function getXensoundPreset(presetId) {
  const p = XENSOUND_PRESETS.find(x => x.presetId === presetId);
  if (!p) throw new RangeError('Unknown preset ' + presetId + '.');
  return p;
}
