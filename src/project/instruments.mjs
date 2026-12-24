// The instruments a project carries, as XenSound sees them: which it can play, which samples they need,
// what will not be heard as saved, and the edits that need to know what their parameters mean. Every other
// edit to a project's sound is in `xencore/project`.
import {instrumentFor} from 'xencore/project';
import * as S from '../instruments.mjs';
import * as X from '../synthesis.mjs';

const freeze = Object.freeze;
/** True when this build can play the instance's definition. */
export function definitionAvailable(definition) {
  try { S.getDefinition(definition.id, definition.version); return true; } catch { return false; }
}
const engineOf = instance => (definitionAvailable(instance.definition) ? S.getDefinition(instance.definition.id, instance.definition.version).engine : null);
/** Sample zones an instrument plays: a retired xs.sample instrument's, or a hybrid instrument's when a source is of type sample. */
export const sampleZones = instance => (instance.definition.id === 'xs.sample' ? instance.values.zones ?? []
  : engineOf(instance) === 'xs-hybrid' && (instance.values['a.mode'] === 'sample' || instance.values['b.mode'] === 'sample') ? instance.values['sample.zones'] : []);

/**
 * Loss report (proposal §9.2): what will not be heard as saved. `assetAvailable(assetId)` says whether
 * the run-time asset registry holds a verified copy (default: the xensound registry).
 */
export function soundReport(sound, eventIds, {assetAvailable = id => X.getSampleAsset(id) !== null} = {}) {
  const empty = {unavailableInstruments: [], missingAssets: [], inactiveLanes: [], ok: true};
  if (!sound) return freeze(empty);
  const users = new Map();
  for (const id of eventIds) {
    const inst = instrumentFor(sound, id);
    if (!inst) continue;
    if (!users.has(inst.instanceId)) users.set(inst.instanceId, []);
    users.get(inst.instanceId).push(id);
  }
  const unavailable = [], missing = new Map(), inactive = [];
  for (const inst of Object.values(sound.instruments)) {
    const events = users.get(inst.instanceId) ?? [];
    if (!definitionAvailable(inst.definition)) {
      unavailable.push(freeze({instanceId: inst.instanceId, name: inst.name, definition: inst.definition.id + '@' + inst.definition.version, eventIds: freeze(events)}));
      continue;
    }
    for (const z of sampleZones(inst)) if (!assetAvailable(z.assetId)) {
      const m = missing.get(z.assetId) ?? {assetId: z.assetId, instanceIds: [], eventIds: []};
      if (!m.instanceIds.includes(inst.instanceId)) { m.instanceIds.push(inst.instanceId); m.eventIds.push(...events); }
      missing.set(z.assetId, m);
    }
  }
  for (const id of eventIds) {
    const expression = sound.events[id]?.expression;
    if (!expression) continue;
    const inst = instrumentFor(sound, id);
    const targets = [...Object.keys(expression.automation ?? {}), ...(expression.modulators ?? []).map(m => m.target)];
    const accepted = inst && definitionAvailable(inst.definition) ? X.expressionTargets(S.getDefinition(inst.definition.id, inst.definition.version)) : [];
    for (const target of new Set(targets)) if (!accepted.includes(target))
      inactive.push(freeze({eventId: id, target, instanceId: inst?.instanceId ?? null}));
  }
  const report = {unavailableInstruments: freeze(unavailable),
    missingAssets: freeze([...missing.values()].map(m => freeze({...m, instanceIds: freeze(m.instanceIds), eventIds: freeze(m.eventIds)}))),
    inactiveLanes: freeze(inactive)};
  report.ok = !report.unavailableInstruments.length && !report.missingAssets.length && !report.inactiveLanes.length;
  return freeze(report);
}

// ---- Edits. Each takes and returns a project's sound section; createPitchDocument validates the result. ----
function instance(sound, instanceId) {
  const inst = sound?.instruments[instanceId];
  if (!inst) throw new RangeError('Unknown instrument ' + instanceId + '.');
  return inst;
}
/** Parameter edit of a shared instance (every event using it changes; that is what an instance is). */
export function editInstrument(sound, instanceId, changes, {name} = {}) {
  const inst = instance(sound, instanceId);
  if (!definitionAvailable(inst.definition)) throw new RangeError('Instrument ' + instanceId + ' uses a definition this build does not have; it cannot be edited here.');
  const edited = S.editInstance(inst, changes, {name});
  return {...sound, instruments: {...sound.instruments, [instanceId]: {...inst, name: edited.name, values: edited.values}}};
}
/**
 * Replace an instrument of a retired definition (D-049) with its hybrid conversion, keeping its ID, name,
 * assignments and routing. values (optional) are hybrid values edited after the conversion.
 */
export function convertInstrument(sound, instanceId, values = null) {
  const inst = instance(sound, instanceId);
  if (!X.isLegacyDefinition(inst.definition.id)) throw new RangeError('Instrument ' + instanceId + ' is not of a retired definition.');
  const converted = X.toHybrid(inst).instance, origin = inst.presetOrigin?.presetId, preset = origin && X.bankEntry(origin)?.preset;
  const source = preset && preset.definition.id === converted.definition.id ? {...preset, values: values ?? converted.values} : {definition: converted.definition, values: values ?? converted.values};
  const next = S.instantiate(source, {instanceId, name: inst.name});
  return {...sound, instruments: {...sound.instruments, [instanceId]: next}};
}
/** Balance control: change the output level by deltaDb (the definition's output.level range applies). */
export function trimInstrument(sound, instanceId, deltaDb) {
  const inst = instance(sound, instanceId);
  if (!Number.isFinite(deltaDb)) throw new RangeError('Level change must be finite.');
  return editInstrument(sound, instanceId, {'output.level': inst.values['output.level'] * 10 ** (deltaDb / 20)});
}
