// B.05.2 foundational presets. `output.level` values are loudness normalisation factors
// measured by packages/xen-audio/bench/calibrate-presets.mjs (decision D-008: RMS over the first
// second of a 1 s note at 220 Hz, dynamic 0.14, matched to the reference sine), limited so
// that one voice never peaks above PEAK_CAP (2x the reference sine peak 0.14) before the protector.
// Musical descriptions ("reed-like", "brass-like") are design intentions, not listening results.
import {validatePreset} from './instrument.mjs';

const basic = {id: 'xs.basic-oscillator', version: 1};
const sub = {id: 'xs.subtractive', version: 1};

const RAW = [
  {presetId: 'xs.reference-sine', name: 'Reference sine', category: 'Reference tones', tags: ['neutral', 'reference'],
    description: 'The original XenCore sine voice: neutral reference for tuning and interval evaluation.',
    definition: basic, values: {'osc.wave': 'sine', 'output.level': 1}},
  {presetId: 'xs.soft-sine', name: 'Soft sine', category: 'Reference tones', tags: ['sine', 'soft'],
    description: 'A sine with gentle attack and release.',
    definition: sub, values: {'osc1.wave': 'sine', 'amp.attack': 0.06, 'amp.attackCurve': -0.3,
      'amp.release': 0.35, 'amp.releaseCurve': 0.6, 'output.level': 1.0233}},
  {presetId: 'xs.triangle', name: 'Triangle', category: 'Keys', tags: ['triangle', 'mellow'],
    definition: sub, values: {'osc1.wave': 'triangle', 'amp.attack': 0.008, 'amp.decay': 0.4, 'amp.sustain': 0.75,
      'amp.release': 0.15, 'amp.releaseCurve': 0.5, 'output.level': 1.57}},
  {presetId: 'xs.reed', name: 'Reed', category: 'Winds', tags: ['reed', 'clarinet-like', 'odd harmonics'],
    description: 'Odd-harmonic source with a key-tracked low-pass filter and breathy onset.',
    definition: sub, values: {'osc1.wave': 'square', 'osc2.wave': 'sawtooth', 'osc2.level': 0.2, 'noise.level': 0.03,
      'amp.attack': 0.035, 'amp.attackCurve': 0.3, 'amp.release': 0.08, 'amp.releaseCurve': 0.4,
      'filter.type': 'lowpass', 'filter.cutoff': 1400, 'filter.keyTrack': 0.8, 'filter.resonance': 1.1,
      'filter.envAmount': 500, 'fenv.attack': 0.04, 'fenv.decay': 0.25, 'fenv.sustain': 0.4, 'fenv.release': 0.1,
      'output.level': 0.7564}},
  {presetId: 'xs.organ', name: 'Organ', category: 'Organs', tags: ['organ', 'additive drawbars'],
    description: 'Fixed harmonic registration (custom periodic wave) plus a sub-octave sine.',
    definition: sub, values: {'osc1.wave': 'custom', 'osc1.harmonics': [1, 0.6, 0.5, 0.4, 0, 0.25, 0, 0.2],
      'osc2.wave': 'sine', 'osc2.ratio': 0.5, 'osc2.level': 0.4,
      'amp.attack': 0.008, 'amp.release': 0.05, 'output.level': 1.1897}},
  {presetId: 'xs.pluck', name: 'Pluck', category: 'Plucked', tags: ['pluck', 'percussive'],
    description: 'Bright percussive onset with a fast filter decay.',
    definition: sub, values: {'osc1.wave': 'sawtooth', 'osc2.wave': 'pulse', 'osc2.pulseWidth': 0.3, 'osc2.level': 0.4, 'osc2.detune': 6,
      'amp.attack': 0.002, 'amp.decay': 1.4, 'amp.decayCurve': 0.8, 'amp.sustain': 0, 'amp.release': 0.2, 'amp.releaseCurve': 0.5,
      'filter.type': 'lowpass', 'filter.cutoff': 900, 'filter.keyTrack': 0.85, 'filter.resonance': 1.8,
      'filter.envAmount': 3000, 'fenv.attack': 0.002, 'fenv.decay': 0.3, 'fenv.decayCurve': 0.7, 'fenv.sustain': 0,
      'output.level': 1.2163}},
  {presetId: 'xs.bass', name: 'Bass', category: 'Bass', tags: ['bass', 'sub-octave'],
    definition: sub, values: {'osc1.wave': 'sawtooth', 'osc2.wave': 'square', 'osc2.ratio': 0.5, 'osc2.level': 0.5,
      'amp.attack': 0.004, 'amp.decay': 0.5, 'amp.sustain': 0.7, 'amp.release': 0.08,
      'filter.type': 'lowpass', 'filter.cutoff': 500, 'filter.keyTrack': 0.5, 'filter.resonance': 2.5,
      'filter.envAmount': 1800, 'fenv.attack': 0.003, 'fenv.decay': 0.18, 'fenv.sustain': 0.2,
      'output.level': 0.9804}},
  {presetId: 'xs.brass', name: 'Brass', category: 'Brass', tags: ['brass-like', 'swell'],
    description: 'Filter opens with the attack, as in the classic analogue brass patch.',
    definition: sub, values: {'osc1.wave': 'sawtooth', 'osc2.wave': 'sawtooth', 'osc2.level': 0.7, 'osc2.detune': 5,
      'amp.attack': 0.05, 'amp.attackCurve': -0.2, 'amp.decay': 0.25, 'amp.sustain': 0.85, 'amp.release': 0.15,
      'filter.type': 'lowpass', 'filter.cutoff': 700, 'filter.keyTrack': 1, 'filter.resonance': 0.9,
      'filter.envAmount': 2000, 'fenv.attack': 0.07, 'fenv.attackCurve': -0.4, 'fenv.decay': 0.35, 'fenv.sustain': 0.55, 'fenv.release': 0.15,
      'output.level': 1.319}},
  {presetId: 'xs.strings', name: 'Strings', category: 'Strings', tags: ['string-like', 'ensemble', 'detuned'],
    description: 'Three detuned sawtooths with a slow bow-like attack.',
    definition: sub, values: {'osc1.wave': 'sawtooth', 'osc2.wave': 'sawtooth', 'osc2.level': 0.8, 'osc2.detune': 7,
      'osc3.wave': 'sawtooth', 'osc3.level': 0.8, 'osc3.detune': -7,
      'amp.attack': 0.22, 'amp.attackCurve': -0.2, 'amp.release': 0.45, 'amp.releaseCurve': 0.5,
      'filter.type': 'lowpass', 'filter.cutoff': 2200, 'filter.keyTrack': 0.6, 'filter.resonance': 0.7,
      'output.level': 1.2527}},
  {presetId: 'xs.soft-pad', name: 'Soft pad', category: 'Pads', tags: ['pad', 'sustained', 'soft'],
    definition: sub, values: {'osc1.wave': 'triangle', 'osc2.wave': 'sawtooth', 'osc2.level': 0.35, 'osc2.detune': 10,
      'osc3.wave': 'sine', 'osc3.ratio': 0.5, 'osc3.level': 0.45,
      'amp.attack': 0.8, 'amp.attackCurve': -0.3, 'amp.release': 1.4, 'amp.releaseCurve': 0.6,
      'filter.type': 'lowpass', 'filter.cutoff': 1100, 'filter.keyTrack': 0.4, 'filter.resonance': 1,
      'filter.envAmount': 800, 'fenv.attack': 1.2, 'fenv.attackCurve': -0.3, 'fenv.decay': 1.5, 'fenv.sustain': 0.6, 'fenv.release': 1.4,
      'output.level': 1.2589}},
  // B.05.2 reconciliation: the tenth preset beside the neutral reference (plan exit criterion 6).
  {presetId: 'xs.lead', name: 'Lead', category: 'Leads', tags: ['lead', 'bright', 'monophonic-style'],
    description: 'Two slightly detuned sawtooths and a narrow pulse through a fully key-tracked low-pass filter.',
    definition: sub, values: {'osc1.wave': 'sawtooth', 'osc2.wave': 'sawtooth', 'osc2.level': 0.6, 'osc2.detune': -4,
      'osc3.wave': 'pulse', 'osc3.pulseWidth': 0.2, 'osc3.ratio': 2, 'osc3.level': 0.25,
      'amp.attack': 0.01, 'amp.decay': 0.3, 'amp.sustain': 0.8, 'amp.release': 0.12, 'amp.releaseCurve': 0.4,
      'filter.type': 'lowpass', 'filter.cutoff': 2600, 'filter.keyTrack': 1, 'filter.resonance': 1.4,
      'filter.envAmount': 1200, 'fenv.attack': 0.01, 'fenv.decay': 0.25, 'fenv.sustain': 0.3, 'fenv.release': 0.12,
      'output.level': 1.1422}}
];

export const BUILTIN_PRESETS = Object.freeze(RAW.map(validatePreset));
export const PEAK_CAP = 0.28;
export const DEFAULT_PRESET_ID = 'xs.reference-sine';

export function getPreset(presetId) {
  const found = BUILTIN_PRESETS.find(p => p.presetId === presetId);
  if (!found) throw new RangeError('Unknown preset ' + presetId + '.');
  return found;
}
