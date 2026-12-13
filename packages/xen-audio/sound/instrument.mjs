// B.05.2 instrument instances, presets and per-voice parameter resolution. Pure.
import {checkValue, valuesEqual} from './params.mjs';
import {getDefinition} from './definitions.mjs';
import {findEngine, getExpressionHandler, getInstanceAdapter} from './registry.mjs';

const freeze = Object.freeze;
export const ID = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/;

function plain(object, label) {
  if (!object || typeof object !== 'object' || Array.isArray(object)) throw new TypeError(label + ' must be an object.');
  return object;
}

function definitionOf(ref) {
  plain(ref, 'Definition reference');
  return getDefinition(ref.id, ref.version);
}

/** Defaults overlaid with `partial`; unknown paths and invalid values are rejected. */
export function resolveValues(definition, partial = {}) {
  plain(partial, 'Parameter values');
  for (const path of Object.keys(partial))
    if (!definition.byPath.has(path)) throw new RangeError('Unknown parameter ' + path + ' for ' + definition.definitionId + '.');
  const out = {};
  for (const spec of definition.parameters)
    out[spec.path] = Object.hasOwn(partial, spec.path) ? checkValue(spec, partial[spec.path]) : spec.default;
  return freeze(out);
}

export function validatePreset(preset) {
  plain(preset, 'Preset');
  const {presetId, name, category} = preset;
  if (typeof presetId !== 'string' || !ID.test(presetId)) throw new TypeError('Invalid preset ID.');
  if (typeof name !== 'string' || !name) throw new TypeError(presetId + ': preset name required.');
  if (typeof category !== 'string' || !category) throw new TypeError(presetId + ': preset category required.');
  const definition = definitionOf(preset.definition);
  return freeze({presetId, name, category, tags: freeze([...(preset.tags ?? [])]), description: preset.description ?? '',
    definition: freeze({id: definition.definitionId, version: definition.version}),
    values: resolveValues(definition, preset.values)});
}

/**
 * An instrument instance carries a complete, resolved parameter snapshot (decision D-006), so a
 * later preset-library change never alters music that uses it. `source` is a preset or
 * {definition:{id,version}, values}.
 */
export function instantiate(source, {instanceId, name} = {}) {
  if (typeof instanceId !== 'string' || !ID.test(instanceId)) throw new TypeError('Invalid instrument instance ID.');
  const preset = source && source.presetId !== undefined ? validatePreset(source) : null;
  const definition = definitionOf((preset ?? plain(source, 'Instrument source')).definition);
  const values = resolveValues(definition, preset ? preset.values : source.values);
  return freeze({instanceId, name: name ?? preset?.name ?? definition.name,
    definition: freeze({id: definition.definitionId, version: definition.version}), values,
    presetOrigin: preset ? freeze({presetId: preset.presetId}) : null});
}

export function validateInstance(instance) {
  plain(instance, 'Instrument instance');
  const definition = definitionOf(instance.definition);
  const values = resolveValues(definition, instance.values);
  for (const spec of definition.parameters)
    if (!Object.hasOwn(instance.values, spec.path)) throw new RangeError(instance.instanceId + ': incomplete parameter snapshot (' + spec.path + ').');
  return instantiate({definition: instance.definition, values}, {instanceId: instance.instanceId, name: instance.name});
}

/** Copy-on-write edit of an instance; preset provenance is kept and the edit is visible as a difference. */
export function editInstance(instance, changes, {name} = {}) {
  const definition = definitionOf(instance.definition);
  const values = resolveValues(definition, {...instance.values, ...plain(changes, 'Parameter changes')});
  return freeze({...instance, name: name ?? instance.name, values});
}

/** Paths whose values differ from the origin preset (or from defaults). */
export function differences(instance, origin) {
  const definition = definitionOf(instance.definition);
  const base = origin ? origin.values : resolveValues(definition, {});
  return definition.parameters.map(s => s.path).filter(path => !valuesEqual(instance.values[path], base[path]));
}

/**
 * Per-event static overrides on top of the instance snapshot. Automation lanes are part of B.05.6
 * and are rejected explicitly rather than ignored.
 */
export function resolveVoiceParameters(instance, expression) {
  const definition = definitionOf(instance.definition);
  if (expression === undefined || expression === null) return {definition, values: instance.values};
  plain(expression, 'Expression');
  const handler = getExpressionHandler();
  const rest = {};
  for (const key of Object.keys(expression)) {
    if (key === 'overrides') continue;
    // Automation and modulation need the B.05.6 expression handler (registered by xen-audio/xensound).
    if (!handler) throw new RangeError('Expression field ' + key + ' is not supported yet (automation arrives in B.05.6).');
    rest[key] = expression[key];
  }
  const values = resolveValues(definition, {...instance.values, ...(expression.overrides ?? {})});
  if (!Object.keys(rest).length) return {definition, values};
  return {definition, values, expression: handler.validate(definition, values, rest)};
}

const BASIC_TAIL = 0.07;   // 60 ms gate fade + 10 ms stop margin (the oscillator voice's release)

// The engine that plays (definition, values): its own, or, for a retired definition, the engine of the
// instrument the registered adapter converts it to (D-049).
function played(definition, values) {
  const engine = findEngine(definition.engine);
  if (engine) return {engine, values};
  const adapt = getInstanceAdapter();
  if (adapt) {
    const instance = adapt(instantiate({definition: {id: definition.definitionId, version: definition.version}, values}, {instanceId: 'cost'}));
    const target = findEngine(definitionOf(instance.definition).engine);
    if (target) return {engine: target, values: instance.values};
  }
  throw new RangeError('Instrument definition ' + definition.definitionId + ' needs the synthesis layer: import synthesis.mjs, which plays it through the hybrid engine.');
}

export function tailSecondsFor(definition, values) {
  if (definition.engine === 'basic-oscillator') return BASIC_TAIL;
  const p = played(definition, values);
  return p.engine.tailSeconds(p.values);
}

/** Cost per voice in OVE (oscillator-voice equivalents; one basic oscillator voice = 1). */
export const COST = freeze({basic: 1});

export function costPerVoice(definition, values) {
  if (definition.engine === 'basic-oscillator') return COST.basic;
  const p = played(definition, values);
  return p.engine.costPerVoice(p.values);
}
