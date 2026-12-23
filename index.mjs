// XenSound's public API for a page without a build step, which gets it as one file: the engine's exports at
// the top level, and four more entry points as namespaces. Apps with a build import each entry point by name
// instead (`@nickvuci/xensound/engine`, `…/instruments`, …). Playing XenCore projects is only there, as
// `@nickvuci/xensound/project`: it has to share one copy of XenCore with the app, so it can't be in this file.
export * from './packages/xen-audio/index.mjs';
export * as instruments from './packages/xen-audio/instruments.mjs';
export * as synthesis from './packages/xen-audio/synthesis.mjs';
export * as offline from './packages/xen-audio/offline.mjs';
export * as analysis from './packages/xen-audio/analysis.mjs';
