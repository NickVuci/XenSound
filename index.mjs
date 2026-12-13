// XenSound public API. The engine's exports at the top level, the other entry points as namespaces.
// Browser apps that load modules without a bundler import the same five files directly from
// packages/xen-audio/: index.mjs, instruments.mjs, synthesis.mjs, offline.mjs, analysis.mjs.
export * from './packages/xen-audio/index.mjs';
export * as instruments from './packages/xen-audio/instruments.mjs';
export * as synthesis from './packages/xen-audio/synthesis.mjs';
export * as offline from './packages/xen-audio/offline.mjs';
export * as analysis from './packages/xen-audio/analysis.mjs';
