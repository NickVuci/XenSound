// XenSound Studio — the per-instrument effects rack of xs.hybrid@1 (one rack per instrument instance
// and destination, shared by all of its voices, never per voice).
//
// Chain (stereo): drive → chorus → delay → reverb → trim. A stage whose mix (or amount) is 0 is not
// built; a patch with every stage off and trim 1 gets no rack at all, so its voices connect straight
// to their bus exactly as before.
//   drive    WaveShaper tanh curve (normalised to unity small-signal gain), 4× oversampling.
//   chorus   two modulated delay lines (15 / 21 ms) with quadrature LFOs, left and right.
//   delay    stereo delay with damping in the loop and ping-pong cross-feedback (loop gain ≤ 0.9).
//            Synced times use the tempo at the voice that builds the rack (the tempo at the start of
//            the pass): a rack does not follow tempo ramps inside a pass (documented limitation).
//   reverb   ConvolverNode with a seeded, decorrelated stereo impulse: exponential decay to −60 dB
//            at `size` seconds, high frequencies decaying faster with `damping`, after `preDelay`.
//   trim     output gain (loudness calibration of the patch).
// Lifetime: a rack counts its voices; when the last voice has ended it waits for its tail and then
// disconnects and releases its reserved cost. Stop and context invalidation retire every rack with
// the shell's 60 ms fade (D-011).
import {DELAY_BEATS} from './definition.mjs';

export const FX_COST = Object.freeze({drive: 2, chorus: 3, delay: 5, reverbPerSecond: 18, trim: 0});
export const FX_RELEASE = 0.06;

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
  if (stage.reverb(v)) c += FX_COST.reverbPerSecond * (v['fx.reverb.size'] + v['fx.reverb.preDelay']);
  return c;
}

/** Tempo (bpm) at the voice's onset from its timing (beat clock knots or the fallback tempo). */
export function tempoAt(timing) {
  const beats = timing?.beats;
  if (beats && beats.t.length > 1) {
    const s = timing.projectSeconds + (timing.age ?? 0);
    let i = 0;
    while (i + 2 < beats.t.length && beats.t[i + 1] <= s) i++;
    return 60 * (beats.b[i + 1] - beats.b[i]) / (beats.t[i + 1] - beats.t[i]);
  }
  return timing?.bpm ?? 120;
}

export function delaySeconds(v, bpm) {
  const t = v['fx.delay.sync'] === 'off' ? v['fx.delay.time'] : DELAY_BEATS[v['fx.delay.sync']] * 60 / bpm;
  return Math.min(4, Math.max(0.001, t));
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

function driveCurve(amount) {
  const g = 1 + 15 * amount, n = 2049, curve = new Float32Array(n), norm = 1 / Math.tanh(g);
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; curve[i] = (1 - amount) * x + amount * Math.tanh(g * x) * norm; }
  return curve;
}

/** Build a rack on `context` into `destination`. Returns {input, nodes, sources, gate, tail}. */
export function buildRack(context, v, destination, {bpm = 120} = {}) {
  const nodes = [], sources = [];
  const make = n => { nodes.push(n); return n; };
  const stereo = n => { n.channelCount = 2; n.channelCountMode = 'explicit'; n.channelInterpretation = 'speakers'; return n; };
  const input = stereo(make(context.createGain())), gate = make(context.createGain());
  input.gain.value = 1; gate.gain.value = 1;
  let node = input, tail = 0;
  const dryWet = (mix, build) => {
    const out = stereo(make(context.createGain())), dry = make(context.createGain()), wet = make(context.createGain());
    out.gain.value = 1; dry.gain.value = 1 - mix; wet.gain.value = mix;
    node.connect(dry); dry.connect(out); build(node, wet); wet.connect(out);
    node = out;
  };
  try {
    if (stage.drive(v)) {
      const shaper = make(context.createWaveShaper());
      shaper.curve = driveCurve(v['fx.drive']); shaper.oversample = '4x';
      node.connect(shaper); node = shaper;
    }
    if (stage.chorus(v)) dryWet(v['fx.chorus.mix'], (from, wet) => {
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
    });
    if (stage.delay(v)) dryWet(v['fx.delay.mix'], (from, wet) => {
      const t = delaySeconds(v, bpm), fb = v['fx.delay.feedback'], pp = v['fx.delay.pingPong'];
      const split = make(context.createChannelSplitter(2)), merge = make(context.createChannelMerger(2));
      from.connect(split);
      const lines = [0, 1].map(ch => {
        const d = make(context.createDelay(4.1)), damp = make(context.createBiquadFilter());
        d.delayTime.value = t; damp.type = 'lowpass'; damp.frequency.value = v['fx.delay.damping'];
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
      tail = Math.max(tail, fb > 0 ? t * (1 + Math.log(1e-3) / Math.log(fb)) : t);
    });
    if (stage.reverb(v)) dryWet(v['fx.reverb.mix'], (from, wet) => {
      const conv = make(context.createConvolver());
      conv.normalize = false;
      const [l, r] = stereoImpulse(context.sampleRate, v['fx.reverb.size'], v['fx.reverb.damping'], v['fx.reverb.preDelay']);
      const buffer = context.createBuffer(2, l.length, context.sampleRate);
      buffer.getChannelData(0).set(l); buffer.getChannelData(1).set(r);
      conv.buffer = buffer;
      from.connect(conv); conv.connect(wet);
      tail = Math.max(tail, v['fx.reverb.size'] + v['fx.reverb.preDelay']);
    });
    const trim = make(context.createGain());
    trim.gain.value = v['fx.trim'];
    node.connect(trim); trim.connect(gate); gate.connect(destination);
    return {input, nodes, sources, gate, tail};
  } catch (error) {
    for (const s of sources) { try { s.stop(); } catch {} }
    for (const n of nodes) { try { n.disconnect(); } catch {} }
    throw error;
  }
}

/**
 * Rack registry per context: insert() returns the node a voice connects to (the rack input, or the
 * destination itself when the patch has no active effects) and counts the voice in.
 */
const registries = new WeakMap();
function registry(resources) {
  let r = registries.get(resources.raw);
  if (!r) {
    r = {racks: new Map(), ids: new WeakMap(), next: 1, retireAll: null};
    registries.set(resources.raw, r);
    r.retireAll = () => { for (const rack of [...r.racks.values()]) rack.retire(true); };
    resources.onStop?.(r.retireAll);
  }
  return r;
}
const destinationId = (r, node) => { if (!r.ids.has(node)) r.ids.set(node, r.next++); return r.ids.get(node); };

/** Cost a voice of this instance adds before admission: the rack's cost when it is not built yet. */
export function pendingFxCost(resources, values, instanceId) {
  if (!fxActive(values)) return 0;
  const r = registries.get(resources.raw);
  const prefix = instanceId + '|' + fxKey(values) + '|';
  if (r) for (const key of r.racks.keys()) if (key.startsWith(prefix)) return 0;
  return fxCost(values);
}

/**
 * The engine's `insert` hook: {node, release()} where node is what the voice's gate connects to and
 * release() counts the voice out when it has ended (the shell calls it once).
 */
export function insertFx({context, resources, values, instanceId, destination, timing, reserve}) {
  if (!fxActive(values)) return {node: destination, release() {}};
  const r = registry(resources);
  const key = instanceId + '|' + fxKey(values) + '|' + destinationId(r, destination);
  let rack = r.racks.get(key);
  if (!rack) {
    const release = reserve ? reserve(fxCost(values)) : () => {};
    let built;
    try { built = buildRack(context, values, destination, {bpm: tempoAt(timing)}); }
    catch (error) { release(); throw error; }
    let retired = false, idle = null;
    rack = {...built, voices: 0,
      retire(fade) {
        if (retired) return;
        retired = true;
        r.racks.delete(key);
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
        timer(now + FX_RELEASE + 0.02, destroy);
      },
      voiceIn() { this.voices++; if (idle) { idle(); idle = null; } },
      voiceOut() {
        if (--this.voices > 0 || retired) return;
        const at = context.currentTime + built.tail + 0.05;
        let cancelled = false;
        idle = () => { cancelled = true; };
        timer(at, () => { if (!cancelled && this.voices === 0) this.retire(false); });
      }};
    r.racks.set(key, rack);
  }
  rack.voiceIn();
  let out = false;
  return {node: rack.input, release() { if (!out) { out = true; rack.voiceOut(); } }};

  function timer(at, fn) {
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
}
