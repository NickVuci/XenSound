// The presets of the retired engines (subtractive, additive, FM, PM, sample), kept as data in their
// original definitions (D-049). The factory bank (hybrid/bank.mjs) converts each to an xs.hybrid@1
// patch with the same preset ID (convert.mjs); tests/render-convert.mjs checks every conversion against
// tests/fixtures/legacy-reference.json, the retired engines' own renders. Not public API.
// `output.level` values are the B.05.2/B.05.3 loudness normalisation factors of the retired engines.
import './register.mjs';
import {validatePreset} from '../instruments/instrument.mjs';
import {LEGACY_PRESET_DATA} from './legacy-preset-data.mjs';

export const LEGACY_PRESETS = Object.freeze(LEGACY_PRESET_DATA.map(validatePreset));
