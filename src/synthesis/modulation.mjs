// B.05.6 modulation and musical expression (proposal §3; decisions D-009, D-028).
//
// Expression = {overrides?, automation?: {path: lane}, modulators?: [modulator]}; it is per event,
// in memory only (no persistence before B.05.8 approval).
//
// Four quantities are kept apart:
//   nominal pitch      the event's pitchCurve. Never read or written here (D-009).
//   acoustic pitch     'pitch.offset' (cents) added to the sounding components, e.g. vibrato.
//   timbre             engine parameters such as 'filter.cutoff' (cents) and 'fm.index' (factor).
//   amplitude          'amp.level': lanes in dB, modulators as linear gain added to the lane's gain.
//
// Time bases. The engine only accepts event-relative seconds (rule 1 of proposal §3). A lane authored
// on 'absolute' (project seconds) or 'rhythmic' (beats on a tempo map) time is realised into
// event-relative seconds by realiseLane() — the caller (lab or, later, xen-music) does this with the
// event's onset and its tempo map; scheduling rejects any other time base.
//
// Interpolation laws between knots (t0, v0) -> (t1, v1), u = (t − t0)/(t1 − t0):
//   linear  v = v0 + u (v1 − v0)                    (cents, factors)
//   db      gain = 10^((v0 + u (v1 − v0))/20)        (exponential ramp on gain: exact)
//   log     v = v0 (v1/v0)^u                         (positive quantities)
//   step    v = v0 until t1
// Before the first knot the first value holds; after the last knot the last value holds.
import {registerExpressionHandler, findEngine} from '../instruments/registry.mjs';
import {envelopeValue, planEnvelope} from '../instruments/envelope.mjs';
import {seededRandom} from './optimise.mjs';

const freeze = Object.freeze;
export const LANE_LIMITS = freeze({knots: 4096, modulators: 16, randomSteps: 16384, depthCents: 1200, depthDb: 48});
export const TIME_BASES = freeze(['event', 'absolute', 'rhythmic']);
export const LAWS = freeze(['linear', 'db', 'log', 'step']);

/**
 * Expression targets: unit, the law lanes use, and validity ranges for lane values. Which targets an
 * instrument accepts is declared by its engine (`targets`, D-049); 'amp.level' is provided by the shell.
 */
export const TARGETS = freeze({
  'amp.level': freeze({unit: 'db', law: 'db', range: [-120, 24]}),
  'pitch.offset': freeze({unit: 'cents', law: 'linear', range: [-1200, 1200]}),
  'filter.cutoff': freeze({unit: 'cents', law: 'linear', range: [-9600, 9600]}),
  'fm.index': freeze({unit: 'factor', law: 'linear', range: [-1, 8]})
});

function fail(message) { throw new RangeError('Expression: ' + message); }
const finite = (x, where) => { if (typeof x !== 'number' || !Number.isFinite(x)) fail(where + ' must be a finite number.'); return x; };

export function validateLane(lane, path) {
  const target = TARGETS[path];
  if (!target) fail('unknown automation target ' + path + '.');
  if (!lane || typeof lane !== 'object') fail(path + ': lane must be an object.');
  const timeBase = lane.timeBase ?? 'event', law = lane.interpolation ?? target.law, mode = lane.mode ?? 'absolute';
  if (!TIME_BASES.includes(timeBase)) fail(path + ': unknown time base ' + timeBase + '.');
  if (!LAWS.includes(law)) fail(path + ': unknown interpolation ' + law + '.');
  if (law === 'db' && target.unit !== 'db') fail(path + ': db interpolation applies to amplitude lanes only.');
  if (target.unit === 'db' && !['db', 'step'].includes(law)) fail(path + ': amplitude lanes interpolate in dB (or step).');
  if (law === 'log' && target.unit !== 'factor') fail(path + ': log interpolation needs a positive factor target.');
  if (!['absolute', 'relative'].includes(mode)) fail(path + ': mode must be absolute or relative.');
  if (!Array.isArray(lane.knots) || !lane.knots.length || lane.knots.length > LANE_LIMITS.knots) fail(path + ': 1–4096 knots required.');
  let previous = -Infinity;
  const knots = lane.knots.map((k, i) => {
    const t = finite(k?.t, path + ' knot ' + i + ' time'), v = finite(k?.v, path + ' knot ' + i + ' value');
    if (!(t > previous)) fail(path + ': knot times must increase strictly.');
    if (timeBase === 'event' && t < 0) fail(path + ': event-relative knot times must be nonnegative.');
    if (v < target.range[0] || v > target.range[1]) fail(path + ': value ' + v + ' outside [' + target.range + '].');
    if (law === 'log' && !(v > 0)) fail(path + ': log interpolation needs positive values.');
    previous = t;
    return freeze({t, v});
  });
  return freeze({timeBase, interpolation: law, mode, knots: freeze(knots)});
}

/** The interpolation oracle: lane value at time t (in the lane's own time base). */
export function sampleLane(lane, t) {
  const k = lane.knots;
  if (t <= k[0].t) return k[0].v;
  if (t >= k[k.length - 1].t) return k[k.length - 1].v;
  let i = 0;
  while (k[i + 1].t <= t) i++;
  const a = k[i], b = k[i + 1], u = (t - a.t) / (b.t - a.t);
  switch (lane.interpolation) {
    case 'step': return a.v;
    case 'log': return a.v * (b.v / a.v) ** u;
    default: return a.v + u * (b.v - a.v);   // linear and db (dB values interpolate linearly)
  }
}

/** Gain factor of an amplitude lane value (dB). */
export const dbGain = db => 10 ** (db / 20);

/**
 * Realise a lane into event-relative seconds.
 *  absolute: t_event = t − eventOnsetSeconds
 *  rhythmic: t_event = beatToSeconds(beat) − beatToSeconds(eventOnsetBeat), with the caller's tempo map
 * Knots are converted one by one; on a variable tempo map the segments between knots stay straight in
 * event seconds (densify the lane first if a beat-linear shape must be preserved).
 */
export function realiseLane(lane, {eventOnsetSeconds = 0, eventOnsetBeat = 0, beatToSeconds} = {}) {
  if (lane.timeBase === 'event') return lane;
  let map;
  if (lane.timeBase === 'absolute') map = t => t - eventOnsetSeconds;
  else {
    if (typeof beatToSeconds !== 'function') fail('rhythmic lanes need beatToSeconds (the tempo map).');
    const origin = beatToSeconds(eventOnsetBeat);
    map = b => beatToSeconds(b) - origin;
  }
  const knots = lane.knots.map(k => ({t: map(k.t), v: k.v}));
  // Knots before the event onset collapse to a value at t = 0 (the value the lane has at the onset).
  const at0 = sampleLane({...lane, knots}, 0), kept = knots.filter(k => k.t > 0);
  return freeze({...lane, timeBase: 'event', knots: freeze([freeze({t: 0, v: at0}), ...kept.map(freeze)])});
}

export const MODULATOR_TYPES = freeze(['lfo', 'random', 'envelope']);

export function validateModulator(m, i) {
  const where = 'modulator ' + i + ': ';
  if (!m || typeof m !== 'object' || !MODULATOR_TYPES.includes(m.type)) fail(where + 'type must be lfo, random or envelope.');
  const target = TARGETS[m.target];
  if (!target) fail(where + 'unknown target ' + m.target + '.');
  const depth = finite(m.depth, where + 'depth');
  const maxDepth = target.unit === 'cents' ? LANE_LIMITS.depthCents : target.unit === 'db' ? 1 : 8;
  if (Math.abs(depth) > maxDepth) fail(where + 'depth exceeds ' + maxDepth + (target.unit === 'db' ? ' (linear gain for amplitude)' : '') + '.');
  const base = {type: m.type, target: m.target, depth, delay: m.delay ?? 0};
  finite(base.delay, where + 'delay');
  if (base.delay < 0 || base.delay > 60) fail(where + 'delay must lie in [0, 60] s.');
  const timeOffset = m.timeOffset ?? 0;
  if (!Number.isFinite(timeOffset) || timeOffset < 0) fail(where + 'invalid time offset.');
  if (m.type === 'lfo') {
    const shape = m.shape ?? 'sine';
    if (!['sine', 'triangle', 'square', 'sawtooth'].includes(shape)) fail(where + 'unknown LFO shape.');
    const rateHz = finite(m.rateHz, where + 'rateHz'), fadeIn = m.fadeIn ?? 0;
    if (!(rateHz > 0 && rateHz <= 200)) fail(where + 'rateHz must lie in (0, 200].');
    finite(fadeIn, where + 'fadeIn');
    if (fadeIn < 0 || fadeIn > 60) fail(where + 'fadeIn must lie in [0, 60] s.');
    return freeze({...base, shape, rateHz, fadeIn, timeOffset});
  }
  if (m.type === 'random') {
    const rateHz = finite(m.rateHz, where + 'rateHz'), smooth = m.smooth ?? 'step';
    if (!(rateHz > 0 && rateHz <= 200)) fail(where + 'rateHz must lie in (0, 200].');
    if (!['step', 'linear'].includes(smooth)) fail(where + 'smooth must be step or linear.');
    if (m.seed != null && typeof m.seed !== 'string') fail(where + 'seed must be a string.');
    return freeze({...base, rateHz, smooth, seed: m.seed ?? null, timeOffset});
  }
  const source = m.envelope ?? m;
  const env = {attack: source.attack ?? 0.01, attackCurve: 0, decay: source.decay ?? 0.1,
    decayCurve: 0, sustain: source.sustain ?? 0, release: source.release ?? 0.1, releaseCurve: 0};
  for (const [k, v] of Object.entries(env)) finite(v, where + k);
  if (!(env.attack > 0 && env.decay > 0 && env.release > 0 && env.sustain >= 0 && env.sustain <= 1)) fail(where + 'invalid envelope.');
  return freeze({...base, envelope: freeze(env)});
}

const RETIRED = ['xs.subtractive', 'xs.additive', 'xs.fm', 'xs.pm', 'xs.sample'];   // played by the hybrid engine (D-049)
/**
 * The expression targets an instrument definition accepts: 'amp.level' (the shell) plus the targets its
 * engine declares. Retired definitions play on the hybrid engine; a definition without an engine (the
 * plain oscillator) accepts none.
 */
export function expressionTargets(definition) {
  const engine = findEngine(definition.engine) ?? (RETIRED.includes(definition.definitionId) ? findEngine('xs-hybrid') : null);
  return engine ? Object.freeze(['amp.level', ...(engine.targets ?? [])]) : Object.freeze([]);
}

/** Validate an expression against an engine: every target must be exposed by that engine. */
export function validateExpression(definition, values, expression) {
  const out = {};
  const declared = expressionTargets(definition);
  const supports = path => path in TARGETS && declared.includes(path);
  if (expression.automation !== undefined) {
    if (!expression.automation || typeof expression.automation !== 'object') fail('automation must be an object of lanes.');
    const lanes = {};
    for (const [path, lane] of Object.entries(expression.automation)) {
      if (!supports(path)) fail(definition.engine + ' has no automation target ' + path + '.');
      const v = validateLane(lane, path);
      if (v.timeBase !== 'event') fail(path + ': realise ' + v.timeBase + ' lanes to event seconds (realiseLane) before scheduling.');
      lanes[path] = v;
    }
    out.automation = freeze(lanes);
  }
  if (expression.modulators !== undefined) {
    if (!Array.isArray(expression.modulators) || expression.modulators.length > LANE_LIMITS.modulators) fail('modulators must be a list of up to 16.');
    out.modulators = freeze(expression.modulators.map((m, i) => {
      const v = validateModulator(m, i);
      if (!supports(v.target)) fail(definition.engine + ' has no modulation target ' + v.target + '.');
      return v;
    }));
  }
  for (const key of Object.keys(expression)) if (key !== 'automation' && key !== 'modulators') fail('unknown field ' + key + '.');
  return freeze(out);
}

// ---- Scheduling (Web Audio) ------------------------------------------------------------------
const RANDOM_HORIZON = 120;   // held voices: random modulators are generated for up to 120 s

function connectSignal(source, target, nodes) {
  for (const param of target.params) source.connect(param);
  nodes.push(source);
}

/** Linear-in-value plan for a lane (event seconds) on an AudioParam at base time `at`. */
function scheduleLinearLane(param, lane, at, transform = v => v) {
  const k = lane.knots;
  param.setValueAtTime(transform(k[0].v), at);
  if (k[0].t > 0) param.setValueAtTime(transform(k[0].v), at + k[0].t);
  for (let i = 1; i < k.length; i++) {
    if (lane.interpolation === 'step') param.setValueAtTime(transform(k[i].v), at + k[i].t);
    else if (lane.interpolation === 'log' || lane.interpolation === 'db') param.exponentialRampToValueAtTime(transform(k[i].v), at + k[i].t);
    else param.linearRampToValueAtTime(transform(k[i].v), at + k[i].t);
  }
}

function offsetLane(lane, elapsed) {
  if (!elapsed) return lane;
  return {...lane, knots: [{t: 0, v: sampleLane(lane, elapsed)},
    ...lane.knots.filter(k => k.t > elapsed).map(k => ({t: k.t - elapsed, v: k.v}))]};
}

function phaseOscillator(context, oscillator, shape, phase) {
  if (!phase) { oscillator.type = shape; return; }
  // Rotate the Fourier coefficients so a newly scheduled oscillator begins at the original phase.
  const count = shape === 'sine' ? 1 : 64;
  const real = new Float32Array(count + 1), imag = new Float32Array(count + 1);
  for (let k = 1; k <= count; k++) {
    let amplitude = 1;
    if (shape === 'square') amplitude = k % 2 ? 4 / (Math.PI * k) : 0;
    if (shape === 'sawtooth') amplitude = (k % 2 ? 2 : -2) / (Math.PI * k);
    if (shape === 'triangle') amplitude = k % 2 ? 8 * (-1) ** ((k - 1) / 2) / (Math.PI * k) ** 2 : 0;
    real[k] = amplitude * Math.sin(2 * Math.PI * k * phase);
    imag[k] = amplitude * Math.cos(2 * Math.PI * k * phase);
  }
  oscillator.setPeriodicWave(context.createPeriodicWave(real, imag, {disableNormalization: true}));
}

function apply({context, targets, at, release, expression, elapsed = 0, seed}) {
  const nodes = [], sources = [], startAtOnset = [];
  const end = release === null ? RANDOM_HORIZON : Math.max(0.001, release - at) + 30;
  for (const [path, original] of Object.entries(expression.automation ?? {})) {
    const lane = offsetLane(original, elapsed);
    const target = targets[path];
    if (!target) fail('this voice exposes no ' + path + ' target.');
    if (path === 'amp.level') {
      // dB lane: exponential ramps on the modulation gain are exactly 10^(linear dB / 20).
      const param = target.params[0];
      if (lane.interpolation === 'step') scheduleLinearLane(param, lane, at, dbGain);
      else scheduleLinearLane(param, {...lane, interpolation: 'db'}, at, dbGain);
      continue;
    }
    // Cents and factor lanes: a ConstantSource carries the lane value, added to each target parameter.
    const src = context.createConstantSource();
    src.offset.value = 0;
    if (lane.interpolation === 'log' && path === 'fm.index' && lane.mode === 'absolute') {
      const bias = context.createConstantSource();
      bias.offset.value = -1;
      connectSignal(bias, target, nodes);
      sources.push(bias); startAtOnset.push(bias);
      scheduleLinearLane(src.offset, lane, at);
    } else scheduleLinearLane(src.offset, lane, at, v => lane.mode === 'relative' || path !== 'fm.index' ? v : v - 1);
    connectSignal(src, target, nodes);
    sources.push(src); startAtOnset.push(src);
  }
  (expression.modulators ?? []).forEach((m, i) => {
    const target = targets[m.target];
    if (!target) fail('this voice exposes no ' + m.target + ' target.');
    const depth = context.createGain(), local = Math.max(0, elapsed - m.delay);
    const delay = Math.max(0, m.delay - elapsed), begin = at + delay;
    depth.gain.value = 0;
    if (m.type === 'lfo') {
      const osc = context.createOscillator();
      phaseOscillator(context, osc, m.shape, (m.rateHz * (local + m.timeOffset)) % 1);
      osc.frequency.value = m.rateHz;
      osc.connect(depth);
      const fade = m.fadeIn ? Math.min(1, local / m.fadeIn) : 1;
      depth.gain.setValueAtTime(m.depth * fade, begin);
      if (fade < 1) depth.gain.linearRampToValueAtTime(m.depth, begin + m.fadeIn - local);
      osc.start(begin);
      sources.push(osc);
      nodes.push(osc);
    } else if (m.type === 'random') {
      const src = context.createConstantSource(), random = seededRandom((m.seed ?? seed) + '|' + m.target + '|' + i);
      const position = (m.timeOffset + local) * m.rateHz;
      const index = Math.min(LANE_LIMITS.randomSteps - 1, Math.floor(position));
      let current;
      for (let s = 0; s <= index; s++) current = random() * 2 - 1;
      const fraction = position - Math.floor(position);
      const remaining = Math.min(LANE_LIMITS.randomSteps - 1 - index, Math.ceil((end - delay) * m.rateHz));
      src.offset.value = 0;
      let next = remaining > 0 ? random() * 2 - 1 : current;
      src.offset.setValueAtTime(m.smooth === 'linear' ? current + (next - current) * fraction : current, begin);
      for (let s = 1; s <= remaining; s++) {
        const t = begin + (s - fraction) / m.rateHz;
        if (m.smooth === 'step') src.offset.setValueAtTime(next, t);
        else src.offset.linearRampToValueAtTime(next, t);
        next = random() * 2 - 1;
      }
      src.connect(depth);
      depth.gain.setValueAtTime(m.depth, at);
      sources.push(src); startAtOnset.push(src);
      nodes.push(src);
    } else {
      const src = context.createConstantSource();
      src.offset.value = 0;
      const relAt = release === null ? null : Math.max(0, release - begin + local);
      const adsEnd = m.envelope.attack + m.envelope.decay;
      const plan = planEnvelope(m.envelope, {end: relAt === null ? adsEnd : Math.max(relAt, adsEnd) + m.envelope.release, releaseAt: relAt});
      src.offset.setValueAtTime(envelopeValue(m.envelope, local, relAt), begin);
      for (const point of plan) if (point.t > local) src.offset.linearRampToValueAtTime(point.v, begin + point.t - local);
      src.connect(depth);
      depth.gain.setValueAtTime(m.depth, at);
      sources.push(src); startAtOnset.push(src);
      nodes.push(src);
    }
    connectSignal(depth, target, nodes);
  });
  for (const s of startAtOnset) s.start(at);
  return {nodes, sources};
}

export const EXPRESSION_HANDLER = freeze({validate: validateExpression, apply});
export function registerExpression() { return registerExpressionHandler(EXPRESSION_HANDLER); }

// ---- Pure oracle of a modulator's contribution (tests and lab plots) ----------------------------
export function modulatorValue(m, t, {releaseAt = null, seed = ''} = {}) {
  const local = t - m.delay;
  if (local < 0) return 0;
  if (m.type === 'lfo') {
    const fade = m.fadeIn > 0 ? Math.min(1, local / m.fadeIn) : 1, x = m.rateHz * (local + m.timeOffset), ph = x - Math.floor(x);
    const w = m.shape === 'sine' ? Math.sin(2 * Math.PI * ph) : m.shape === 'square' ? (ph < 0.5 ? 1 : -1)
      : m.shape === 'sawtooth' ? 2 * ((ph + 0.5) % 1) - 1 : 1 - 4 * Math.abs(((ph + 0.25) % 1) - 0.5);
    return m.depth * fade * w;
  }
  if (m.type === 'envelope') return m.depth * envelopeValue(m.envelope, local, releaseAt === null ? null : releaseAt - m.delay);
  const random = seededRandom((m.seed ?? seed) + '|' + m.target + '|0');
  const position = (local + m.timeOffset) * m.rateHz;
  const index = Math.min(LANE_LIMITS.randomSteps - 1, Math.floor(position));
  let a = 0, b = 0;
  for (let s = 0; s <= index + 1; s++) { const v = random() * 2 - 1; if (s === index) a = v; if (s === index + 1) b = v; }
  if (m.smooth === 'step' || index === LANE_LIMITS.randomSteps - 1) return m.depth * a;
  const u = position - index;
  return m.depth * (a + (b - a) * u);
}

// ---- Transformation rules (proposal §10; pure, never touch the nominal pitch) -----------------------
// Event-relative transforms apply to event-time lanes only: absolute lanes are anchored to transport
// seconds and rhythmic lanes to beats, and both are realised against each event's onset at scheduling.
const mapLanes = (expression, fn) => expression.automation
  ? freeze({...expression, automation: freeze(Object.fromEntries(Object.entries(expression.automation).map(([p, l]) => [p, l.timeBase === 'event' ? fn(l, p) : l])))})
  : expression;

/** Move: event-relative expression travels with the event unchanged. */
export const moveExpression = expression => expression;

/** Duplicate: an independent copy (the caller gives the new event its own ID). */
export const duplicateExpression = expression => structuredClone(expression);

/** Time scaling by factor (event stretched): event-relative knot times and modulator delays/fades scale; rates in Hz do not. */
export function scaleExpression(expression, factor) {
  if (!(factor > 0) || !Number.isFinite(factor)) fail('scale factor must be positive.');
  const scaled = mapLanes(expression, l => freeze({...l, knots: freeze(l.knots.map(k => freeze({t: k.t * factor, v: k.v})))}));
  return expression.modulators ? freeze({...scaled, modulators: freeze(scaled.modulators.map(m => freeze({...m, delay: m.delay * factor,
    ...(m.type === 'lfo' ? {fadeIn: m.fadeIn * factor} : {})})))}) : scaled;
}

/**
 * Split at event-relative time s: the left part keeps knots before s plus an interpolated knot at s;
 * the right part starts with the interpolated value at 0 and shifts later knots by −s. LFO phase and
 * random sequences continue across the split through timeOffset.
 */
export function splitExpression(expression, s) {
  if (!(s > 0) || !Number.isFinite(s)) fail('split time must be positive.');
  const left = mapLanes(expression, l => freeze({...l, knots: freeze([...l.knots.filter(k => k.t < s), freeze({t: s, v: sampleLane(l, s)})])}));
  const right = mapLanes(expression, l => freeze({...l, knots: freeze([freeze({t: 0, v: sampleLane(l, s)}),
    ...l.knots.filter(k => k.t > s).map(k => freeze({t: k.t - s, v: k.v}))])}));
  const shiftMod = m => {
    if (m.type === 'envelope') return m;   // an envelope restarts on each resulting event
    const elapsed = Math.max(0, s - m.delay);
    return freeze({...m, delay: Math.max(0, m.delay - s), timeOffset: m.timeOffset + elapsed,
      ...(m.type === 'lfo' && m.fadeIn > 0 ? {fadeIn: Math.max(0, m.fadeIn - elapsed)} : {})});
  };
  return [left, expression.modulators ? freeze({...right, modulators: freeze(right.modulators.map(shiftMod))}) : right];
}

/** Resize: anchored at the start, knots stay (beyond the new end they still hold); anchored at the end, knots shift by the duration change. */
export function resizeExpression(expression, {oldDuration, newDuration, anchor = 'start'}) {
  if (!(oldDuration > 0 && newDuration > 0)) fail('durations must be positive.');
  if (anchor === 'start') return expression;
  if (anchor !== 'end') fail("anchor must be 'start' or 'end'.");
  const d = newDuration - oldDuration;
  return mapLanes(expression, l => {
    const shifted = l.knots.map(k => ({t: k.t + d, v: k.v}));
    const at0 = sampleLane({...l, knots: shifted}, 0);
    return freeze({...l, knots: freeze([freeze({t: 0, v: at0}), ...shifted.filter(k => k.t > 0).map(freeze)])});
  });
}

/** Pitch transformation of the event: timbral and acoustic-pitch expression are left unchanged (D-009). */
export const pitchTransformExpression = expression => expression;
