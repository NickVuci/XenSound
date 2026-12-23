// TEST FIXTURE: the retired subtractive presets (validated against the core xs.subtractive definition)
// and the reference sine, for the voice-shell tests that use the fixture subtractive engine.
import {validatePreset, BUILTIN_PRESETS} from '../../src/instruments/index.mjs';
import {LEGACY_PRESET_DATA} from '../../src/synthesis/legacy-preset-data.mjs';

export const LEGACY_TEST_PRESETS = Object.freeze([...BUILTIN_PRESETS,
  ...LEGACY_PRESET_DATA.filter(p => p.definition.id === 'xs.subtractive').map(validatePreset)]);
