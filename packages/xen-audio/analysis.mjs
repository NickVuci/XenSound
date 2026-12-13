// Public entry point: measurement methods for rendered PCM (spectrum, phase-slope frequency,
// out-of-model energy, discontinuity, BS.1770 loudness and true peak). Pure functions.
// Apps import XenSound only through index.mjs, instruments.mjs, synthesis.mjs, offline.mjs and
// analysis.mjs; every other file is internal and may change without notice (tests/api.test.mjs).
export * from './xensound/hybrid/analysis.mjs';
