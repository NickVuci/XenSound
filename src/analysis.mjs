// Public entry point: measurement methods for rendered PCM (spectrum, phase-slope frequency,
// out-of-model energy, discontinuity, BS.1770 loudness and true peak). Pure functions.
// Apps import XenSound only through its six entry points, by name; every other file is internal and may
// change without notice (tests/api.test.mjs).
export * from './synthesis/hybrid/analysis.mjs';
