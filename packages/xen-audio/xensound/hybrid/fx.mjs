// XenSound Studio — the per-instrument effects rack of xs.hybrid@1 (one rack per instrument instance
// and destination, shared by all of its voices, never per voice).
//
// Chain (stereo): drive → chorus → delay → reverb → trim. A stage whose mix (or amount) is 0 is not
// built; a patch with every stage off and trim 1 gets no rack at all, so its voices connect straight
// to their bus exactly as before.
//   drive    WaveShaper tanh curve (normalised to unity small-signal gain), 2× oversampling (G-4.5: 4× cost
//            1.75× as much; harmonics below 16 kHz stay within 0.2 dB of 4×).
//   chorus   two modulated delay lines (15 / 21 ms) with quadrature LFOs, left and right.
//   delay    stereo delay with damping in the loop and ping-pong cross-feedback (loop gain ≤ 0.9).
//            Synced times follow the tempo map (G-1.4): the delay time is automated along the voices'
//            beat clocks (linear between the middles of the clock's segments), so it is the same
//            curve whenever the rack is built, and export and playback agree. Echoes glide in pitch
//            while the tempo ramps. Voices without a beat clock use their fallback tempo. Each voice
//            brings its own clock samples: racks agree exactly where the samples coincide, otherwise
//            within the clock's 0.1 s tempo sampling (a shared tempo table, audit G-2.3, removes this).
//   reverb   ConvolverNode with a seeded, decorrelated stereo impulse: exponential decay to −60 dB
//            at `size` seconds, high frequencies decaying faster with `damping`, after `preDelay`.
//   trim     output gain (loudness calibration of the patch).
// Lifetime: a rack counts its voices; when the last voice has ended it waits for its tail and then
// disconnects and releases its reserved cost. Stop and context invalidation retire every rack with
// the shell's 60 ms fade (D-011), and so do cancelGroup / cancelRevision (pause, seek) for a rack
// whose voices all came from the cancelled group or revision, so its cost does not linger (G-1.2).
// Reverb impulses are cached per context and (size, damping, preDelay) and shared by racks (G-2.1).
// Silence bypass (G-4.2): while a section has no voices, a meter on its output retires it as soon as
// the output has stayed below −120 dBFS for 50 ms plus the section's memory (its longest delay time
// and pre-delay, so the gap between echoes never counts as silence), instead of waiting for the
// modelled tail. Removing a signal below −120 dBFS changes the output by at most 1e-6. The next voice
// builds the section again (its impulse comes from the cache). The tail timer stays as a fallback where
// AudioWorklet is unavailable.
import {DELAY_BEATS} from './definition.mjs';
import {workletsReady} from '../worklets.mjs';

// Cost in OVE (one basic oscillator voice = 1), measured by bench/fx-cost.mjs: offline render time
// per rack-second relative to an oscillator voice in the same session (results in bench/results/,
// audit 2026-12-13 G-2.4; one laptop, Chrome). Reverb is linear in impulse length: reverbBase +
// reverbPerSecond × seconds. Drive is the 4× measurement × the 2×/4× ratio
// (bench/results/fx-drive-2x-2026-12-13.json, G-4.5). The mixer's reverb keeps its own three-browser CI calibration (D-034,
// 9 OVE per second) until both are measured on the same machines.
export const FX_COST = Object.freeze({drive: 8, chorus: 5, delay: 5, reverbBase: 4, reverbPerSecond: 19, trim: 0});
export const reverbCost = seconds => FX_COST.reverbBase + FX_COST.reverbPerSecond * seconds;
export const FX_RELEASE = 0.06;
/** Silence bypass (G-4.2): threshold (−120 dBFS) and the quiet time required beyond a section's memory. */
export const FX_SILENCE = Object.freeze({threshold: 1e-6, seconds: 0.05});
let silenceBypass = true;
/** Tests only: compare renders with and without the silence bypass. */
export function setSilenceBypass(enabled) { silenceBypass = !!enabled; }

const stage = {
  drive: v => v['fx.drive'] > 0,
  chorus: v => v['fx.chorus.mix'] > 0,
  delay: v => v['fx.delay.mix'] > 0,
  reverb: v => v['fx.reverb.mix'] > 0,
  trim: v => v['fx.trim'] !== 1
};
export const fxActive = v => Object.values(stage).some(f => f(v));
export const fxKey = v => JSON.stringify(Object.keys(v).filter(k => k.startsWith('fx.')).sort().map(k => [k, v[k]]));

/** Preflight cost of a rack (OVE), 0 when no rack is built. */
export function fxCost(v) {
  let c = 0;
  if (stage.drive(v)) c += FX_COST.drive;
  if (stage.chorus(v)) c += FX_COST.chorus;
  if (stage.delay(v)) c += FX_COST.delay;
  if (stage.reverb(v)) c += reverbCost(v['fx.reverb.size'] + v['fx.reverb.preDelay']);
  return c;
}

/**
 * The knots of a voice's beat clock it can reach: all of an inline clock; for a shared tempo table
 * (G-2.3), those spanning [projectSeconds, until] (until defaults to 60 s after the onset).
 * Returns {t, b, lo, hi} (indices lo..hi inclusive) or null.
 */
export function clockKnots(timing) {
  const beats = timing?.beats;
  if (!beats || !beats.t.length) return null;
  const {t, b} = beats;
  if (!beats.tempoTable) return {t, b, lo: 0, hi: t.length - 1};
  const find = x => { let lo = 0, hi = t.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t[m] <= x) lo = m; else hi = m - 1; } return lo; };
  const from = timing.projectSeconds, until = timing.until ?? from + 60;
  return {t, b, lo: find(from), hi: Math.min(t.length - 1, find(until) + 1)};
}

/** Tempo (bpm) at the voice's onset from its timing (beat clock knots or the fallback tempo). */
export function tempoAt(timing) {
  const k = clockKnots(timing);
  if (k && k.hi > k.lo) {
    const s = timing.projectSeconds + (timing.age ?? 0);
    let i = k.lo;
    while (i + 1 < k.hi && k.t[i + 1] <= s) i++;
    return 60 * (k.b[i + 1] - k.b[i]) / (k.t[i + 1] - k.t[i]);
  }
  return timing?.bpm ?? 120;
}

export function delaySeconds(v, bpm) {
  const t = v['fx.delay.sync'] === 'off' ? v['fx.delay.time'] : DELAY_BEATS[v['fx.delay.sync']] * 60 / bpm;
  return Math.min(4, Math.max(0.001, t));
}
/** Time for a delay of `t` seconds with the patch's feedback to fall to −60 dB. */
export const delayTail = (v, t) => { const fb = v['fx.delay.feedback']; return fb > 0 ? t * (1 + Math.log(1e-3) / Math.log(fb)) : t; };

/**
 * Synced delay times along a voice's beat clock (G-1.4): {offset, points}, points being
 * [audio seconds, delay seconds] at the middle of each clock segment, where that segment's tempo
 * holds. offset = audio time − project time for the voice (at = the audio time its sound starts).
 * Null for an unsynced or inactive delay, or without a beat clock (the fallback tempo then applies).
 */
export function delayPlan(v, timing, at) {
  const k = clockKnots(timing);
  if (!stage.delay(v) || v['fx.delay.sync'] === 'off' || !k || k.hi <= k.lo || !Number.isFinite(at)) return null;
  const offset = at - timing.projectSeconds - (timing.age ?? 0), points = [];
  for (let i = k.lo; i < k.hi; i++) {
    const db = k.b[i + 1] - k.b[i], dt = k.t[i + 1] - k.t[i];
    if (db > 0) points.push([(k.t[i] + k.t[i + 1]) / 2 + offset, delaySeconds(v, 60 * db / dt)]);
  }
  return points.length ? {offset, points} : null;
}

/** The plan's delay time at audio time t: linear between points, held before the first and after the last. */
export function delayAt(points, t) {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, d1] = points[i];
    if (t <= t1) { const [t0, d0] = points[i - 1]; return d0 + (d1 - d0) * (t - t0) / (t1 - t0); }
  }
  return points[points.length - 1][1];
}

/** Seeded stereo reverb impulse: [left, right] Float32Arrays. Pure. */
export function stereoImpulse(sampleRate, size, damping, preDelay, seed = 'xs-hybrid-reverb') {
  const n = Math.ceil((size + preDelay) * sampleRate), pre = Math.round(preDelay * sampleRate);
  const k = Math.log(1000) / (size * sampleRate);
  return [0, 1].map(ch => {
    let h = 0x811c9dc5;
    for (const c of seed + ':' + ch) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193); }
    let x = h >>> 0 || 1, lp = 0;
    const out = new Float32Array(n);
    for (let i = pre; i < n; i++) {
      x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
      const u = (i - pre) / (size * sampleRate);
      // One-pole low-pass whose coefficient closes over the decay: brightness falls with time.
      const a = Math.min(0.995, damping * (0.15 + 0.85 * Math.min(1, u)));
      lp = (1 - a) * ((x / 0x100000000) * 2 - 1) + a * lp;
      out[i] = lp * Math.exp(-k * (i - pre)) * 0.2 / Math.sqrt(Math.max(0.05, 1 - a));
    }
    return out;
  });
}

// Impulse buffers per context, least recently used first; a ConvolverNode only reads its buffer.
const IR_CACHE_LIMIT = 16;
const irCaches = new WeakMap();
export function impulseBuffer(context, size, damping, preDelay) {
  const owner = context.raw ?? context;
  let cache = irCaches.get(owner);
  if (!cache) irCaches.set(owner, cache = new Map());
  const key = size + '|' + damping + '|' + preDelay;
  let buffer = cache.get(key);
  if (buffer) { cache.delete(key); cache.set(key, buffer); return buffer; }
  const [l, r] = stereoImpulse(context.sampleRate, size, damping, preDelay);
  buffer = context.createBuffer(2, l.length, context.sampleRate);
  buffer.getChannelData(0).set(l); buffer.getChannelData(1).set(r);
  cache.set(key, buffer);
  if (cache.size > IR_CACHE_LIMIT) cache.delete(cache.keys().next().value);
  return buffer;
}

function driveCurve(amount) {
  const g = 1 + 15 * amount, n = 2049, curve = new Float32Array(n), norm = 1 / Math.tanh(g);
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; curve[i] = (1 - amount) * x + amount * Math.tanh(g * x) * norm; }
  return curve;
}

// A rack is two sections (G-4.1). The instance section (drive, chorus, trim) is per instrument
// instance: drive is nonlinear and chorus has its own LFO phase. The shared section (delay, reverb) is
// linear, so instances whose delay and reverb settings and destination are equal share one: the sum
// of their inputs through one section equals the sum of separate sections. Trim, a gain, moves ahead
// of the shared section, which changes nothing for the same reason.
const PARTS = {all: ['drive', 'chorus', 'delay', 'reverb', 'trim'], instance: ['drive', 'chorus', 'trim'], shared: ['delay', 'reverb']};
const instanceActive = v => stage.drive(v) || stage.chorus(v) || stage.trim(v);
const sharedActive = v => stage.delay(v) || stage.reverb(v);
const instanceCost = v => (stage.drive(v) ? FX_COST.drive : 0) + (stage.chorus(v) ? FX_COST.chorus : 0);
const sharedCost = v => fxCost(v) - instanceCost(v);
const partKey = (v, prefixes) => JSON.stringify(Object.keys(v).filter(k => prefixes.some(p => k.startsWith('fx.' + p))).sort().map(k => [k, v[k]]));

/**
 * Build a rack (or one section of it: parts 'instance' or 'shared') on `context` into `destination`.
 * Returns {input, nodes, sources, gate, tail, delayParams}. delayTime (seconds) overrides the synced or
 * fixed time; tailDelay is the longest delay time the rack will use, for its tail.
 */
export function buildRack(context, v, destination, {bpm = 120, delayTime, tailDelay, parts = 'all'} = {}) {
  const use = new Set(PARTS[parts]), on = name => use.has(name) && stage[name](v);
  const nodes = [], sources = [], delayParams = [];
  const make = n => { nodes.push(n); return n; };
  const stereo = n => { n.channelCount = 2; n.channelCountMode = 'explicit'; n.channelInterpretation = 'speakers'; return n; };
  const input = stereo(make(context.createGain())), gate = make(context.createGain());
  input.gain.value = 1; gate.gain.value = 1;
  let node = input, tail = 0, memory = 0;
  const dryWet = (mix, build) => {
    const out = stereo(make(context.createGain())), dry = make(context.createGain()), wet = make(context.createGain());
    out.gain.value = 1; dry.gain.value = 1 - mix; wet.gain.value = mix;
    node.connect(dry); dry.connect(out); build(node, wet); wet.connect(out);
    node = out;
  };
  try {
    if (on('drive')) {
      const shaper = make(context.createWaveShaper());
      shaper.curve = driveCurve(v['fx.drive']); shaper.oversample = '2x';
      node.connect(shaper); node = shaper;
    }
    if (on('chorus')) dryWet(v['fx.chorus.mix'], (from, wet) => {
      const split = make(context.createChannelSplitter(2)), merge = make(context.createChannelMerger(2));
      const lfo = make(context.createOscillator()), inv = make(context.createGain());
      lfo.frequency.value = v['fx.chorus.rate']; inv.gain.value = -1;
      from.connect(split);
      [0, 1].forEach(ch => {
        const d = make(context.createDelay(0.1)), depth = make(context.createGain());
        d.delayTime.value = ch ? 0.021 : 0.015; depth.gain.value = 0.004 * v['fx.chorus.depth'];
        (ch ? inv : lfo).connect(depth); depth.connect(d.delayTime);
        split.connect(d, ch); d.connect(merge, 0, ch);
      });
      lfo.connect(inv);
      merge.connect(wet);
      lfo.start(); sources.push(lfo);
      tail = Math.max(tail, 0.05);
      memory = Math.max(memory, 0.025);
    });
    // In an instance section trim comes last of its stages, ahead of the shared section.
    const trimHere = use.has('trim') && parts === 'instance';
    const trimNode = () => { const trim = make(context.createGain()); trim.gain.value = v['fx.trim']; node.connect(trim); node = trim; };
    if (trimHere) trimNode();
    if (on('delay')) dryWet(v['fx.delay.mix'], (from, wet) => {
      const t = delayTime ?? delaySeconds(v, bpm), fb = v['fx.delay.feedback'], pp = v['fx.delay.pingPong'];
      const split = make(context.createChannelSplitter(2)), merge = make(context.createChannelMerger(2));
      from.connect(split);
      const lines = [0, 1].map(ch => {
        const d = make(context.createDelay(4.1)), damp = make(context.createBiquadFilter());
        d.delayTime.value = t; damp.type = 'lowpass'; damp.frequency.value = v['fx.delay.damping'];
        delayParams.push(d.delayTime);
        split.connect(d, ch); d.connect(damp); damp.connect(merge, 0, ch);
        return {d, damp};
      });
      // Feedback matrix: straight (1 − pp) and crossed (pp), each scaled by fb: loop gain = fb ≤ 0.9.
      for (const [a, b, g] of [[0, 0, 1 - pp], [1, 1, 1 - pp], [0, 1, pp], [1, 0, pp]]) {
        if (!(g > 0)) continue;
        const k = make(context.createGain());
        k.gain.value = fb * g;
        lines[a].damp.connect(k); k.connect(lines[b].d);
      }
      merge.connect(wet);
      tail = Math.max(tail, delayTail(v, Math.max(t, tailDelay ?? 0)));
      memory = Math.max(memory, t, tailDelay ?? 0);
    });
    if (on('reverb')) dryWet(v['fx.reverb.mix'], (from, wet) => {
      const conv = make(context.createConvolver());
      conv.normalize = false;
      conv.buffer = impulseBuffer(context, v['fx.reverb.size'], v['fx.reverb.damping'], v['fx.reverb.preDelay']);
      from.connect(conv); conv.connect(wet);
      tail = Math.max(tail, v['fx.reverb.size'] + v['fx.reverb.preDelay']);
      memory = Math.max(memory, v['fx.reverb.preDelay']);
    });
    if (parts === 'all') trimNode();
    node.connect(gate); gate.connect(destination);
    return {input, nodes, sources, gate, tail, memory, delayParams};
  } catch (error) {
    for (const s of sources) { try { s.stop(); } catch {} }
    for (const n of nodes) { try { n.disconnect(); } catch {} }
    throw error;
  }
}

/**
 * Section registry per context: insert() returns the node a voice connects to (the first section's
 * input, or the destination itself when the patch has no active effects) and counts the voice in.
 */
const registries = new WeakMap();
function registry(resources) {
  let r = registries.get(resources.raw);
  if (!r) {
    r = {racks: new Map(), ids: new WeakMap(), next: 1, retireAll: null};
    registries.set(resources.raw, r);
    r.retireAll = () => { for (const rack of [...r.racks.values()]) rack.retire(true); };
    resources.onStop?.(r.retireAll);
    resources.onCancel?.(({groupId, revision}) => {
      for (const rack of [...r.racks.values()]) if (rack.ownedBy(groupId, revision)) rack.retire(true);
    });
  }
  return r;
}
const destinationId = (r, node) => { if (!r.ids.has(node)) r.ids.set(node, r.next++); return r.ids.get(node); };
// Section identity. `dest` is any stable identity of the destination: the registry numbers nodes,
// the cost prediction (cost-timeline.mjs) uses bus ids.
const sharedKey = (v, dest) => 'shared|' + partKey(v, ['delay', 'reverb']) + '|' + dest;
const instanceKey = (v, instanceId, dest) => instanceId + '|' + partKey(v, ['drive', 'chorus', 'trim']) + '|' +
  (sharedActive(v) ? sharedKey(v, dest) : dest);
/** The sections a voice of this instance uses: [{key, cost, parts}] in signal order (instance, shared). */
function sectionKeys(v, instanceId, dest) {
  const list = [];
  if (instanceActive(v)) list.push({key: instanceKey(v, instanceId, dest), cost: instanceCost(v), parts: 'instance'});
  if (sharedActive(v)) list.push({key: sharedKey(v, dest), cost: sharedCost(v), parts: 'shared'});
  return list;
}
const sectionsFor = (r, v, instanceId, destination) => sectionKeys(v, instanceId, destinationId(r, destination));

/** A section waits this long after its tail before it retires (voiceOut below). */
export const FX_IDLE = 0.05;

/** The longest delay time (seconds) a voice with this timing drives its section to: delayPlan's points, or the fixed time. */
export function longestDelay(v, timing) {
  const k = clockKnots(timing);
  if (v['fx.delay.sync'] !== 'off' && k && k.hi > k.lo) {
    let longest = 0;
    for (let i = k.lo; i < k.hi; i++) {
      const db = k.b[i + 1] - k.b[i];
      if (db > 0) longest = Math.max(longest, delaySeconds(v, 60 * db / (k.t[i + 1] - k.t[i])));
    }
    if (longest > 0) return longest;
  }
  return delaySeconds(v, tempoAt(timing));
}

/**
 * The sections a voice of this instance holds, for cost prediction (G-0.3): [{key, cost, tail}] with
 * the keys insertFx uses (`destination` is a stable id for the voice's destination, such as its bus id)
 * and the tail a section waits after its last voice ends before it retires (plus FX_IDLE). Pure.
 */
export function fxSections(v, instanceId, destination, timing = null) {
  if (!fxActive(v)) return [];
  return sectionKeys(v, instanceId, 'd:' + String(destination)).map(({key, cost, parts}) => {
    let tail = 0;
    if (parts === 'instance') tail = stage.chorus(v) ? 0.05 : 0;
    else {
      if (stage.delay(v)) tail = Math.max(tail, delayTail(v, longestDelay(v, timing)));
      if (stage.reverb(v)) tail = Math.max(tail, v['fx.reverb.size'] + v['fx.reverb.preDelay']);
    }
    return {key, cost, tail};
  });
}

/**
 * Cost a voice of this instance adds before admission: [{key, cost}] for its sections, where key is
 * the identity insertFx will use and cost is 0 for a section already built.
 */
export function pendingFxCost(resources, values, instanceId, destination) {
  if (!fxActive(values)) return 0;
  const r = registry(resources);
  return sectionsFor(r, values, instanceId, destination).map(({key, cost}) => ({key, cost: r.racks.has(key) ? 0 : cost}));
}

/**
 * The engine's `insert` hook: {node, release()} where node is what the voice's gate connects to and
 * release() counts the voice out when it has ended (the shell calls it once).
 */
export function insertFx({context, resources, values, instanceId, destination, timing, at, group, revision, reserve}) {
  if (!fxActive(values)) return {node: destination, release() {}};
  const r = registry(resources);
  const plan = delayPlan(values, timing, at);
  const [first, second] = sectionsFor(r, values, instanceId, destination);
  const specs = second ? [second, first] : [first];   // build back to front: the shared section first
  const opened = [];
  let target = destination;
  try {
    for (const spec of specs) {
      let section = r.racks.get(spec.key);
      // An instance section whose shared section was retired and replaced is rebuilt with it.
      if (section && section.next !== (opened[0] ?? null)) { section.retire(false); section = null; }
      if (!section) {
        const options = spec.parts === 'shared' && plan
          ? {delayTime: delayAt(plan.points, context.currentTime), tailDelay: Math.max(...plan.points.map(p => p[1]))}
          : {bpm: tempoAt(timing)};
        section = openSection(r, spec.key, context, resources, values, target, spec.cost, reserve, {...options, parts: spec.parts});
        section.next = opened[0] ?? null;
      }
      opened.unshift(section);
      target = section.input;
    }
  } catch (error) {
    for (const section of opened) if (section.voices === 0) section.retire(false);
    throw error;
  }
  for (const section of opened) { section.own(group, revision); section.follow(plan); section.voiceIn(); }
  let out = false;
  return {node: opened[0].input, release() { if (!out) { out = true; for (const section of opened) section.voiceOut(); } }};
}

function openSection(r, key, context, resources, values, destination, cost, reserve, options) {
  const release = reserve ? reserve(cost, 'racks') : () => {};
  let built;
  try { built = buildRack(context, values, destination, options); }
  catch (error) { release(); throw error; }
  let retired = false, idle = null, meter = null;
  const disarm = () => {
    if (!meter) return;
    try { meter.port.postMessage('stop'); meter.port.onmessage = null; built.gate.disconnect(meter); } catch {}
    meter = null;
  };
  // While idle: retire as soon as the output is silent (G-4.2).
  const arm = () => {
    if (!silenceBypass || typeof globalThis.AudioWorkletNode !== 'function' || !workletsReady(resources)) return;
    try {
      meter = new AudioWorkletNode(resources.raw, 'xs-silence', {numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2,
        channelCountMode: 'explicit', processorOptions: {threshold: FX_SILENCE.threshold, seconds: FX_SILENCE.seconds + section.memory}});
      const own = meter;
      meter.port.onmessage = () => { if (meter === own) { meter = null; if (section.voices === 0) section.retire(false); } };
      built.gate.connect(meter);
    } catch (error) { meter = null; resources.reportError?.(error); }
  };
  // The groups and revisions whose voices used the section since it last went idle (a section waiting
  // for its tail keeps the set of the voices that made the tail).
  const owners = new Map();
  const section = {...built, voices: 0, plan: null, next: null,
    ownedBy(groupId, rev) {
      if (owners.size !== 1 || !owners.has(groupId)) return false;
      const revisions = owners.get(groupId);
      return rev === undefined || (revisions.size === 1 && revisions.has(rev));
    },
    own(groupId, rev) {
      if (this.voices === 0) owners.clear();
      if (!owners.has(groupId)) owners.set(groupId, new Set());
      owners.get(groupId).add(rev);
    },
    retire(fade) {
      if (retired) return;
      retired = true;
      disarm();
      if (r.racks.get(key) === section) r.racks.delete(key);
      release();
      const destroy = () => {
        for (const s of built.sources) { try { s.stop(); } catch {} }
        for (const n of built.nodes) { try { n.disconnect(); } catch {} }
      };
      if (!fade || context.state !== 'running') { destroy(); return; }
      const now = context.currentTime;
      built.gate.gain.cancelScheduledValues(now);
      built.gate.gain.setValueAtTime(built.gate.gain.value, now);
      built.gate.gain.linearRampToValueAtTime(0, now + FX_RELEASE);
      audioTimer(context, destination, now + FX_RELEASE + 0.02, destroy);
    },
    voiceIn() { this.voices++; if (idle) { idle(); idle = null; } disarm(); },
    // Synced delay along the tempo map: the same piecewise-linear curve from now on, whenever the
    // section was built. A later voice extends it past what is scheduled; a new project-to-audio
    // mapping (a seek that reuses the section) restarts it from now.
    follow(next) {
      if (!next || !built.delayParams.length) return;
      const now = context.currentTime;
      if (this.plan === null || Math.abs(next.offset - this.plan.offset) > 1e-6) {
        const value = delayAt(next.points, now);
        for (const p of built.delayParams) {
          if (this.plan !== null) { if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(now); else p.cancelScheduledValues(now); }
          p.setValueAtTime(value, now);
        }
        this.plan = {offset: next.offset, until: now};
      }
      let longest = 0;
      for (const [t, d] of next.points) {
        if (t <= this.plan.until) continue;
        for (const p of built.delayParams) p.linearRampToValueAtTime(d, t);
        this.plan.until = t;
        longest = Math.max(longest, d);
      }
      this.tail = Math.max(this.tail, delayTail(values, longest));
      this.memory = Math.max(this.memory, longest);
    },
    voiceOut() {
      if (--this.voices > 0 || retired) return;
      const at = context.currentTime + this.tail + FX_IDLE;
      let cancelled = false;
      idle = () => { cancelled = true; };
      audioTimer(context, destination, at, () => { if (!cancelled && this.voices === 0) this.retire(false); });
      arm();
    }};
  r.racks.set(key, section);
  return section;
}

function audioTimer(context, destination, at, fn) {
  // Audio-clock timer (offline contexts render faster than wall time). A finished offline render
  // never fires another event (Firefox can dispatch "ended" events after completion), so run fn
  // now, or when the render completes, instead of never.
  if (context.finished || (context.raw ?? context).state === 'closed') { fn(); return; }
  const t = context.createConstantSource(), silent = context.createGain();
  silent.gain.value = 0;
  t.connect(silent); silent.connect(destination);
  let done = false, unhook = () => {};
  const finish = () => { if (done) return; done = true; unhook(); try { t.disconnect(); silent.disconnect(); } catch {} fn(); };
  // Offline: if the render completes before this source ends, finish then.
  if (context.whenFinished) unhook = context.whenFinished(finish);
  if (t.addEventListener) t.addEventListener('ended', finish); else t.onended = finish;
  t.start(); t.stop(Math.max(at, context.currentTime));
}
