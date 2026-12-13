// xen-audio/xensound — B.05.3+ synthesis, analysis, modulation and mixing layer (decision D-025).
// Importing this module registers its definitions, engines and the expression handler with the shared
// xen-audio voice shell. The workstation includes it starting with B.05.8.
import './register.mjs';
export * from './spectra.mjs';
export * from './dissonance.mjs';
export * from './optimise.mjs';
export * from './trajectory.mjs';
export * from './definitions.mjs';
export * from './modulation.mjs';
export * from './mixer.mjs';
export * from './assets.mjs';
export {WORKLET_SOURCE, WORKLET_PROCESSORS, loadWorklets, workletsReady} from './worklets.mjs';
export {ADDITIVE_COST, NATIVE_FIREFOX_PARTIAL_LIMIT, nativePartialLimit, additiveCost} from './engines/additive.mjs';
export {OPERATOR_COST, fmCost, pmCost, carsonBandwidth, aliasFreeLimitHz} from './engines/operators.mjs';
export {SAMPLE_COST, sampleCost} from './engines/sample.mjs';
export {XENSOUND_PRESETS, getXensoundPreset} from './presets.mjs';
// XenSound Studio (xs.hybrid@1): definition, factory bank, tables and measurement helpers.
export {HYBRID, HYBRID_SOURCES, HYBRID_DESTINATIONS, HYBRID_LIMITS, SOURCE_LABELS, DESTINATION_LABELS, DESTINATION_UNITS, LFO_SHAPES as HYBRID_LFO_SHAPES,
  SYNC_BEATS, DELAY_BEATS, POLARITIES, hybridCost, costRating, hybridTail, checkHybrid, validateRoutes} from './hybrid/definition.mjs';
export {HYBRID_BANK, HYBRID_PRESETS, HYBRID_INIT_ID, FAMILIES as HYBRID_FAMILIES, bankEntry, jiSpectrum} from './hybrid/bank.mjs';
export {WAVETABLES, WAVETABLE_IDS, CYCLE_LIMITS, framePreview, cycleFromTable, cycleFromSamples, decodeWav, validateCycle, CYCLE_FORMAT} from './hybrid/tables.mjs';
export {fxCost, FX_COST} from './hybrid/fx.mjs';
