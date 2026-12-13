// XenSound extension registry (decision D-025). Pure: no DOM, no Web Audio.
//
// The shared voice shell (index.mjs) and the pure instrument model know the B.05.2 definitions and
// engines directly. Later stages (B.05.3+) add definitions and engines from the separate
// `xen-audio/xensound` layer, which registers them here when it is imported. Applications that never
// import that layer (the workstation, until B.05.8 is approved) see exactly the B.05.2 behaviour:
// unknown definitions and engines are rejected as before.
//
// Registration is idempotent for the same frozen object and rejects a different object under an
// existing identity, so a definition id@version or an engine id always means one thing.

const definitions = new Map();
const engines = new Map();
let expressionHandler = null;

const key = (id, version) => id + '@' + version;

/** Register an immutable instrument definition built with the same shape as sound/definitions.mjs. */
export function registerDefinition(definition) {
  if (!definition || !Object.isFrozen(definition) || typeof definition.definitionId !== 'string' ||
      !Number.isSafeInteger(definition.version) || !(definition.byPath instanceof Map))
    throw new TypeError('registerDefinition needs a frozen definition with definitionId, version and byPath.');
  const k = key(definition.definitionId, definition.version), existing = definitions.get(k);
  if (existing && existing !== definition) throw new Error('Instrument definition ' + k + ' is already registered.');
  definitions.set(k, definition);
  return definition;
}

export const findRegisteredDefinition = (id, version) => definitions.get(key(id, version)) ?? null;
export const registeredDefinitions = () => [...definitions.values()];

/**
 * Register a synthesis engine:
 * {engineId, engineVersion, costPerVoice(values, {sampleRate}), tailSeconds(values),
 *  prepare?({context, resources, values}) (async), available?(context) -> {ok, reason},
 *  build({context, destination, values, at, release, hz, points, gainScale, seed, resources})
 *    -> {sources, nodes, release(t) -> stopTime, retune(hz, now), targets?}}
 */
export function registerEngine(engine) {
  if (!engine || !Object.isFrozen(engine) || typeof engine.engineId !== 'string' || typeof engine.build !== 'function' ||
      typeof engine.costPerVoice !== 'function' || typeof engine.tailSeconds !== 'function')
    throw new TypeError('registerEngine needs a frozen engine with engineId, build, costPerVoice and tailSeconds.');
  const existing = engines.get(engine.engineId);
  if (existing && existing !== engine) throw new Error('Synthesis engine ' + engine.engineId + ' is already registered.');
  engines.set(engine.engineId, engine);
  return engine;
}

export const findEngine = engineId => engines.get(engineId) ?? null;
export const registeredEngines = () => [...engines.values()];

/**
 * Register the expression (automation and modulation) handler. Without one, expression fields other
 * than `overrides` are rejected exactly as in B.05.2.
 * handler = {validate(definition, values, expression) -> canonical, apply({context, targets, at, release,
 *   expression, seed, values}) -> {nodes, sources}}
 */
export function registerExpressionHandler(handler) {
  if (!handler || !Object.isFrozen(handler) || typeof handler.validate !== 'function' || typeof handler.apply !== 'function')
    throw new TypeError('registerExpressionHandler needs a frozen {validate, apply}.');
  if (expressionHandler && expressionHandler !== handler) throw new Error('An expression handler is already registered.');
  expressionHandler = handler;
  return handler;
}

export const getExpressionHandler = () => expressionHandler;

let instanceAdapter = null;
/**
 * Register the instance adapter (D-049): fn(validatedInstance) -> the instance the engine plays. The
 * synthesis layer uses it to play instruments of retired definitions through the hybrid engine.
 */
export function registerInstanceAdapter(fn) {
  if (typeof fn !== 'function') throw new TypeError('registerInstanceAdapter needs a function.');
  if (instanceAdapter && instanceAdapter !== fn) throw new Error('An instance adapter is already registered.');
  instanceAdapter = fn;
  return fn;
}
export const getInstanceAdapter = () => instanceAdapter;
