// Predictive cost timeline (audit 2026-12-13, G-0.3): the OVE a song will hold while it plays, from
// its event list alone, before any audio starts. Pure: no context, no nodes, no engine state.
//
// It sweeps the same lifetimes the engine charges (../engine.mjs, hybrid/engine.mjs, hybrid/fx.mjs):
//   voice    its costPerVoice, from when the transport schedules it (onset − lookahead) until its sound
//            ends (release + amp.release + stop margin for hybrid voices; release + 70 ms for oscillator
//            voices). Voices are charged when scheduled, before they sound: that is what lookahead is for.
//   section  each effects section (G-4.1) once while it lives, under the key insertFx uses: the instance
//            section (drive, chorus, trim) per instance, settings and destination; the shared section
//            (delay, reverb) per settings and destination, across instances. A section opens with the
//            first voice that uses it and retires `tail + FX_IDLE` after its last voice ends, unless
//            another voice arrives first.
//   mixer    a constant reservation (reserveAudioCost, owner 'mixer') for the whole run.
// Admission happens per scheduling window at times ≥ onset − lookahead, and voices end on audio-clock
// events that arrive after their stop time, so `margin` extends every end slightly: the prediction is
// an upper bound of what the engine holds at any moment (tests/render-cost-timeline.mjs).
import {validateInstance, resolveVoiceParameters, costPerVoice, tailSecondsFor} from '../instruments/instrument.mjs';
import {findEngine, getInstanceAdapter} from '../instruments/registry.mjs';
import {FX_IDLE} from './hybrid/fx.mjs';

const BASIC_END = 0.07;   // the shell's 60 ms gate fade + 10 ms stop margin (engine.mjs RELEASE, STOP_MARGIN)
const DIRECT = '\0direct';

function lookup(instruments) {
  if (!instruments) return () => null;
  if (instruments instanceof Map) return id => instruments.get(id) ?? null;
  if (Array.isArray(instruments)) { const m = new Map(instruments.map(i => [i.instanceId, i])); return id => m.get(id) ?? null; }
  if (typeof instruments === 'object') return id => Object.hasOwn(instruments, id) ? instruments[id] : null;
  throw new TypeError('instruments must be a Map, an array or an object of instances by instanceId.');
}

// The shell's resolution (engine.mjs instrumentOf / instrumentWithOverrides): validate, convert retired
// definitions (D-049), and apply per-event overrides before conversion.
function resolver() {
  const played = new WeakMap();
  const adapt = instance => { const a = getInstanceAdapter(), v = validateInstance(instance); return a ? a(v) : v; };
  const playedOf = instance => { if (!played.has(instance)) played.set(instance, adapt(instance)); return played.get(instance); };
  const plain = new WeakMap();
  return (instance, expression) => {
    const overrides = expression?.overrides;
    if (!overrides && plain.has(instance)) return plain.get(instance);
    let p = playedOf(instance), given = overrides ? {overrides} : undefined;
    if (overrides && p.definition.id !== instance.definition.id) { p = adapt({...instance, values: {...instance.values, ...overrides}}); given = undefined; }
    const {definition, values} = resolveVoiceParameters(p, given);
    const engine = definition.engine === 'basic-oscillator' ? null : findEngine(definition.engine);
    if (definition.engine !== 'basic-oscillator' && !engine)
      throw new RangeError('Unsupported synthesis engine ' + definition.engine + ' (' + definition.definitionId + ').');
    const r = {definition, values, engine, instanceId: p.instanceId, cost: costPerVoice(definition, values)};
    if (!overrides) plain.set(instance, r);
    return r;
  };
}

/**
 * projectCostTimeline(events, instruments, options) → {peak, over, budget, lookahead, mixer, end, steps?}
 *
 * events: the events the engine would be given (scheduleVoiceWindow / scheduleInstrumentVoices), in
 *   audio seconds from the start of the run: {voiceId, onsetAudioSeconds, releaseAudioSeconds,
 *   instrument?, expression?, busId?, timing?}. `instrument` is an instance, or an instanceId looked up
 *   in `instruments`. An event without one is an oscillator (Hz) voice of 1 OVE.
 * instruments: optional Map, array or object of instances by instanceId.
 * options: lookahead (0.25 s, the transport's window), budget (the engine's, for `over`), mixer (OVE the
 *   mixer reserves for the run, 0), margin (0.01 s added to every end), sampleRate (48000), steps (false).
 *
 * peak and over (the first moment the total exceeds `budget`; null when it never does, or without a
 * budget) are {ove, voices, racks, mixer, rackShare, at, onset, voiceId, activeVoices, sections}: the
 * total and its shares in OVE, the racks' share of the total, the audio time the charge happens (the
 * onset minus the lookahead, not before 0), the onset and voiceId of the note that brings it, and how
 * many voices and effects sections are held then. end is when the last cost is released. With
 * steps: true, steps lists {at, ove, voices, racks} after every change.
 */
export function projectCostTimeline(events, instruments = null, {lookahead = 0.25, budget = null, mixer = 0, margin = 0.01,
  sampleRate = 48000, steps = false} = {}) {
  if (!Array.isArray(events)) throw new TypeError('Expected an array of events.');
  const fin = (x, lo) => typeof x === 'number' && Number.isFinite(x) && x >= lo;
  if (!fin(lookahead, 0) || !fin(mixer, 0) || !fin(margin, 0) || !fin(sampleRate, 1))
    throw new RangeError('lookahead, mixer, margin and sampleRate must be finite and nonnegative.');
  if (budget !== null && !fin(budget, 0)) throw new RangeError('budget must be a nonnegative number or null.');
  const find = lookup(instruments), resolve = resolver();
  const items = [];               // {start, end, cost, kind, onset, voiceId}
  const sections = new Map();     // key -> [{start, end, cost, tail, onset, voiceId}]
  for (const event of events) {
    const {voiceId, onsetAudioSeconds: onset, releaseAudioSeconds: release} = event ?? {};
    if (!Number.isFinite(onset) || onset < 0 || !Number.isFinite(release) || release <= onset)
      throw new RangeError('Event times must be finite, nonnegative, and strictly ordered (' + voiceId + ').');
    const start = Math.max(0, onset - lookahead);
    let instance = event.instrument ?? null;
    if (typeof instance === 'string') {
      const id = instance;
      instance = find(id);
      if (!instance) throw new RangeError('Unknown instrument ' + id + ' for ' + voiceId + '.');
    }
    if (!instance) { items.push({start, end: release + BASIC_END + margin, cost: 1, kind: 'voices', onset, voiceId}); continue; }
    const {definition, values, engine, instanceId, cost} = resolve(instance, event.expression);
    let end;
    if (!engine) end = release + BASIC_END;
    else if (engine.voiceEnd) end = engine.voiceEnd({values, at: onset, release, sampleRate});
    else end = release + tailSecondsFor(definition, values);   // an engine without the hook: its whole tail
    items.push({start, end: end + margin, cost, kind: 'voices', onset, voiceId});
    if (!engine?.insertSections) continue;
    const destination = event.busId === undefined || event.busId === null ? DIRECT : event.busId;
    for (const s of engine.insertSections({values, instanceId, destination, timing: event.timing ?? null})) {
      if (!sections.has(s.key)) sections.set(s.key, []);
      sections.get(s.key).push({start, end, cost: s.cost, tail: s.tail, onset, voiceId});
    }
  }
  // A section lives from its first voice until FX_IDLE after the tail that follows its last voice; a
  // voice scheduled before then keeps it alive (and its tail can grow: synced delays at a new tempo).
  for (const uses of sections.values()) {
    uses.sort((a, b) => a.start - b.start);
    let open = null;
    for (const u of uses) {
      if (open && u.start <= open.lastEnd + open.tail + FX_IDLE + margin) {
        open.lastEnd = Math.max(open.lastEnd, u.end); open.tail = Math.max(open.tail, u.tail);
        continue;
      }
      if (open) items.push(close(open));
      open = {start: u.start, lastEnd: u.end, tail: u.tail, cost: u.cost, onset: u.onset, voiceId: u.voiceId};
    }
    if (open) items.push(close(open));
  }
  function close(o) { return {start: o.start, end: o.lastEnd + o.tail + FX_IDLE + margin, cost: o.cost, kind: 'racks', onset: o.onset, voiceId: o.voiceId}; }

  // Sweep: at equal times charges come before releases, so the result never under-states a window.
  const marks = [];
  for (const item of items) { if (item.cost > 0 || item.kind === 'voices') { marks.push({t: item.start, d: +1, item}, {t: item.end, d: -1, item}); } }
  marks.sort((a, b) => a.t - b.t || b.d - a.d);
  const total = {voices: 0, racks: 0}, count = {voices: 0, racks: 0};
  const snapshot = mark => {
    const ove = total.voices + total.racks + mixer, clean = x => Math.max(0, Math.round(x * 1e6) / 1e6);
    return {ove: clean(ove), voices: clean(total.voices), racks: clean(total.racks), mixer, rackShare: ove > 0 ? clean(total.racks) / clean(ove) : 0,
      at: mark ? mark.t : 0, onset: mark ? mark.item.onset : null, voiceId: mark ? mark.item.voiceId : null,
      activeVoices: count.voices, sections: count.racks};
  };
  let peak = snapshot(null), over = null, end = 0;
  const out = steps ? [] : null;
  for (let i = 0; i < marks.length; i++) {
    const m = marks[i];
    total[m.item.kind] += m.d * m.item.cost; count[m.item.kind] += m.d;
    if (!count.voices) total.voices = 0;   // no float residue once nothing is held
    if (!count.racks) total.racks = 0;
    if (m.d < 0) end = Math.max(end, m.t);
    if (out && (i + 1 === marks.length || marks[i + 1].t !== m.t)) { const s = snapshot(m); out.push({at: m.t, ove: s.ove, voices: s.voices, racks: s.racks}); }
    // Judge a moment once all of its charges are in.
    const next = marks[i + 1];
    if (m.d < 0 || (next && next.t === m.t && next.d > 0)) continue;
    const ove = total.voices + total.racks + mixer;
    if (ove > peak.ove + 1e-9) peak = snapshot(m);
    if (over === null && budget !== null && ove > budget + 1e-9) over = snapshot(m);
  }
  return {peak, over, budget, lookahead, mixer, end, ...(out ? {steps: out} : {})};
}
