// XenSound's public API for a page without a build step, which gets it as one file: the engine's exports at
// the top level, and four more entry points as namespaces. Apps with a build import each entry point by name
// instead (`@nickvuci/xensound/engine`, `…/instruments`, …). Playing XenCore projects is only there, as
// `@nickvuci/xensound/project`: it has to share one copy of XenCore with the app, so it can't be in this file.
export * from './engine.mjs';
export * as instruments from './instruments.mjs';
export * as synthesis from './synthesis.mjs';
export * as offline from './offline.mjs';
export * as analysis from './analysis.mjs';
