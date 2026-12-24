// Side-effect module: registers the synthesis layer with the shared voice shell (D-025, D-049).
// One synthesis engine plays every instrument: xs.hybrid@1. The retired definitions (xs.subtractive,
// xs.additive, xs.fm, xs.pm, xs.sample) stay registered as data so saved instruments still validate;
// the instance adapter converts them to hybrid patches on their way to the engine (convert.mjs).
import {registerDefinition, registerEngine, registerInstanceAdapter} from '../instruments/registry.mjs';
import {XENSOUND_DEFINITIONS} from './definitions.mjs';
import {registerExpression} from './modulation.mjs';
import {HYBRID} from './hybrid/definition.mjs';
import {HYBRID_ENGINE} from './hybrid/engine.mjs';
import {toHybrid} from './convert.mjs';

for (const d of [...XENSOUND_DEFINITIONS, HYBRID]) registerDefinition(d);
registerEngine(HYBRID_ENGINE);
registerExpression();
registerInstanceAdapter(instance => toHybrid(instance).instance);
