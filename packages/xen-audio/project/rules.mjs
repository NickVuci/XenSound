// XenSound's half of the checks on a project's sound section. XenCore owns the section's shape, its
// references and its edits, and asks these what a valid instrument, automation lane, modulator, mix or
// sample record is, and how lanes follow a note whose start moved.
import {useSoundRules} from 'xencore/project';
import * as S from '../instruments.mjs';
import * as X from '../synthesis.mjs';
import {definitionAvailable, sampleZones} from './instruments.mjs';

useSoundRules({
  instrument(raw) {
    // Kept as it is in the file: a build that has this definition will play it.
    if (!definitionAvailable(raw.definition)) return null;
    const {name, definition, values} = S.validateInstance(raw);
    return {name, definition, values, assets: sampleZones({definition, values}).map(zone => zone.assetId)};
  },
  lane: X.validateLane,
  modulator: X.validateModulator,
  resize: X.resizeExpression,
  mix: raw => X.validateMix(raw),
  asset: X.checkAssetManifest,
});
