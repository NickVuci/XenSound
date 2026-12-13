// Public entry point: instrument definitions, presets, instances and validation (the B.05.2 model).
// Apps import XenSound only through index.mjs, instruments.mjs, synthesis.mjs, offline.mjs and
// analysis.mjs; every other file is internal and may change without notice (tests/api.test.mjs).
export * from './sound/index.mjs';
