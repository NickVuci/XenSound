// B.05.2 foundational presets. `output.level` values are loudness normalisation factors
// measured by packages/xen-audio/bench/calibrate-presets.mjs (decision D-008: RMS over the first
// second of a 1 s note at 220 Hz, dynamic 0.14, matched to the reference sine), limited so
// that one voice never peaks above PEAK_CAP (2x the reference sine peak 0.14) before the protector.
// Musical descriptions ("reed-like", "brass-like") are design intentions, not listening results.
import {validatePreset} from './instrument.mjs';

const basic = {id: 'xs.basic-oscillator', version: 1};

const RAW = [
  {presetId: 'xs.reference-sine', name: 'Reference sine', category: 'Reference tones', tags: ['neutral', 'reference'],
    description: 'The original XenCore sine voice: neutral reference for tuning and interval evaluation.',
    definition: basic, values: {'osc.wave': 'sine', 'output.level': 1}}
];

export const BUILTIN_PRESETS = Object.freeze(RAW.map(validatePreset));
export const PEAK_CAP = 0.28;
export const DEFAULT_PRESET_ID = 'xs.reference-sine';

export function getPreset(presetId) {
  const found = BUILTIN_PRESETS.find(p => p.presetId === presetId);
  if (!found) throw new RangeError('Unknown preset ' + presetId + '.');
  return found;
}
