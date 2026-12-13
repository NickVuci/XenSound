// B.05.7 mixing, effects and output (proposal §5; decision D-029).
//
//   voice gate ─► bus input ─► [insert effects in order] ─► bus gain (dB) ─► pan ─► mute/solo ─► BUS GATE ─┬─► mix input
//                                                                                                         └─► send level ─► return effect ─► RETURN GATE ─► mix input
//   mix input = the engine's existing headroom stage ─► protector ─► master volume ─► destination (unchanged)
//
// The legacy Hz path and instrument voices without a busId keep connecting straight to the mix
// input, so existing behaviour and defaults are untouched. Stop (and context invalidation) fades
// every bus and return gate over the shared 60 ms raised cosine, then replaces the effect chains with
// fresh ones, so delay lines and reverb tails never sound after Stop (D-011). Musical tails after a
// normal end are reported by tailSeconds() so a transport can wait for them.
//
// Feedback safety: delay feedback is limited to [0, 0.95] (rejected beyond, never clamped); sends go
// only from buses to returns and returns cannot send, so the graph has no cycles beyond the bounded
// delay loops. Effects that alter pitch acoustically are labelled (alterPitch: true, with a reason).

const freeze = Object.freeze;
const RELEASE = 0.06;
const fadeOut = Float32Array.from({length: 129}, (_, i) => (1 + Math.cos(Math.PI * i / 128)) / 2);

export const EFFECT_TYPES = freeze({
  eq: freeze({alterPitch: false, reason: 'static biquad filters change amplitude and phase per frequency, not frequency'}),
  delay: freeze({alterPitch: false, reason: 'a fixed delay time repeats the signal without changing its frequency', modulatedReason:
    'a modulated delay time changes the instantaneous playback rate (Doppler shift): repeats are detuned by up to ±depth·rate·2π·1200/ln 2 cents'}),
  chorus: freeze({alterPitch: true, reason: 'modulated delay lines detune the wet signal periodically (Doppler shift)'}),
  reverb: freeze({alterPitch: false, reason: 'a fixed impulse response (generated, seeded) smears time, it does not shift frequency'}),
  compressor: freeze({alterPitch: false, reason: 'gain control only; DynamicsCompressorNode behaviour is implementation-defined between browsers'})
});

/**
 * Effect cost per bus or return instance, in OVE: upper bounds of the B.05.7 Chromium measurements
 * (measured by the retired bench/xensound-cost.mjs, XenSound 0.2.0: eq 1.08 for three bands, delay 1.01, chorus 2.29 for three voices,
 * compressor 2.31, reverb 15.2 for a 2.5 s impulse). Reported by mixReport; the voice budget
 * (OVE preflight) covers voices only, so a transport should add report.costOVE to its estimate.
 */
// Upper bounds of every measurement in Chromium, Firefox and WebKit (D-034): EQ 3 bands ≤ 1.39, delay ≤ 2.13,
// chorus 3 voices ≤ 4.27, compressor ≤ 10.7, reverb 2.5 s ≤ 22.2 OVE.
export const EFFECT_COST = freeze({eqBand: 0.5, delay: 2.5, chorusVoice: 1.5, compressor: 11, reverbPerSecond: 9});
export function effectCost(e) {
  switch (e.type) {
    case 'eq': return EFFECT_COST.eqBand * e.bands.length;
    case 'delay': return EFFECT_COST.delay;
    case 'chorus': return EFFECT_COST.chorusVoice * e.voices;
    case 'compressor': return EFFECT_COST.compressor;
    case 'reverb': return EFFECT_COST.reverbPerSecond * e.seconds;
  }
  return 0;
}

function fail(message) { throw new RangeError('Mixer: ' + message); }
const num = (x, lo, hi, where) => {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) fail(where + ' must lie in [' + lo + ', ' + hi + '].');
  return x;
};

/** Validate an effect description (pure). */
export function validateEffect(e, where = 'effect') {
  if (!e || typeof e !== 'object' || !EFFECT_TYPES[e.type]) fail(where + ': type must be one of ' + Object.keys(EFFECT_TYPES).join(', ') + '.');
  switch (e.type) {
    case 'eq': {
      if (!Array.isArray(e.bands) || !e.bands.length || e.bands.length > 8) fail(where + ': 1–8 EQ bands.');
      return freeze({type: 'eq', bands: freeze(e.bands.map((b, i) => {
        if (!['peaking', 'lowshelf', 'highshelf', 'lowpass', 'highpass'].includes(b.kind)) fail(where + ' band ' + i + ': unknown kind.');
        return freeze({kind: b.kind, hz: num(b.hz, 20, 20000, where + ' band hz'), gainDb: num(b.gainDb ?? 0, -24, 24, where + ' band gainDb'),
          q: num(b.q ?? Math.SQRT1_2, 0.1, 30, where + ' band q')});
      }))});
    }
    case 'delay': return freeze({type: 'delay', time: num(e.time, 0.001, 4, where + ' time'), feedback: num(e.feedback ?? 0, 0, 0.95, where + ' feedback'),
      mix: num(e.mix ?? 0.3, 0, 1, where + ' mix'), modDepth: num(e.modDepth ?? 0, 0, 0.01, where + ' modDepth'), modRate: num(e.modRate ?? 0.5, 0.01, 10, where + ' modRate'),
      damping: num(e.damping ?? 8000, 500, 20000, where + ' damping')});
    case 'chorus': return freeze({type: 'chorus', depth: num(e.depth ?? 0.002, 0.0001, 0.01, where + ' depth'), rate: num(e.rate ?? 0.8, 0.05, 8, where + ' rate'),
      mix: num(e.mix ?? 0.5, 0, 1, where + ' mix'), voices: num(e.voices ?? 2, 1, 4, where + ' voices')});
    case 'reverb': return freeze({type: 'reverb', seconds: num(e.seconds ?? 2, 0.1, 12, where + ' seconds'), mix: num(e.mix ?? 0.25, 0, 1, where + ' mix'),
      preDelay: num(e.preDelay ?? 0.01, 0, 0.2, where + ' preDelay'), seed: String(e.seed ?? 'xs-reverb')});
    case 'compressor': return freeze({type: 'compressor', threshold: num(e.threshold ?? -18, -60, 0, where + ' threshold'), ratio: num(e.ratio ?? 4, 1, 20, where + ' ratio'),
      attack: num(e.attack ?? 0.005, 0, 1, where + ' attack'), release: num(e.release ?? 0.15, 0, 1, where + ' release'), knee: num(e.knee ?? 6, 0, 40, where + ' knee')});
  }
}

/** Does this effect alter pitch acoustically? {alterPitch, reason}. */
export function pitchEffect(e) {
  const t = EFFECT_TYPES[e.type];
  if (e.type === 'delay' && e.modDepth > 0) return {alterPitch: true, reason: t.modulatedReason};
  return {alterPitch: t.alterPitch, reason: t.reason};
}

/** Musical tail after the input stops (seconds), to −120 dB for feedback delays. */
export function effectTail(e) {
  if (e.type === 'reverb') return e.preDelay + e.seconds;
  if (e.type === 'delay') return e.feedback > 0 ? e.time * Math.ceil(Math.log(1e-6) / Math.log(e.feedback)) : e.time;
  if (e.type === 'chorus') return 0.03;
  if (e.type === 'compressor') return e.release;
  return 0;
}

/** Algorithmic latency of the effect's dry path in seconds (what a clock must compensate). */
export function effectLatency(e) {
  // A DynamicsCompressorNode delays its signal by an implementation-defined look-ahead (Chromium
  // documents 6 ms). Measured values per engine are in the B.05.7 record; this is the nominal report.
  return e.type === 'compressor' ? {seconds: 0.006, basis: 'implementation-defined look-ahead; measured per engine in B05_7 record'}
    : {seconds: 0, basis: 'no look-ahead on the dry path'};
}

export function validateMix(spec) {
  if (!spec || typeof spec !== 'object') fail('mix description must be an object.');
  const ID = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;
  const returns = (spec.returns ?? []).map((r, i) => {
    if (!ID.test(r.returnId ?? '')) fail('return ' + i + ': invalid returnId.');
    return freeze({returnId: r.returnId, gainDb: num(r.gainDb ?? 0, -96, 12, 'return gainDb'), effect: validateEffect(r.effect, 'return ' + r.returnId)});
  });
  const returnIds = new Set(returns.map(r => r.returnId));
  if (returnIds.size !== returns.length) fail('duplicate returnId.');
  if (!Array.isArray(spec.buses) || !spec.buses.length || spec.buses.length > 64) fail('1–64 buses required.');
  const buses = spec.buses.map((b, i) => {
    if (!ID.test(b.busId ?? '')) fail('bus ' + i + ': invalid busId.');
    const sends = (b.sends ?? []).map(s => {
      if (!returnIds.has(s.returnId)) fail('bus ' + b.busId + ' sends to unknown return ' + s.returnId + '.');
      return freeze({returnId: s.returnId, levelDb: num(s.levelDb ?? -12, -96, 6, 'send levelDb')});
    });
    if ((b.inserts ?? []).length > 8) fail('bus ' + b.busId + ': at most 8 inserts.');
    return freeze({busId: b.busId, gainDb: num(b.gainDb ?? 0, -96, 12, 'bus gainDb'), pan: num(b.pan ?? 0, -1, 1, 'bus pan'),
      mute: !!b.mute, solo: !!b.solo, inserts: freeze((b.inserts ?? []).map((e, j) => validateEffect(e, 'bus ' + b.busId + ' insert ' + j))), sends: freeze(sends)});
  });
  if (new Set(buses.map(b => b.busId)).size !== buses.length) fail('duplicate busId.');
  return freeze({buses: freeze(buses), returns: freeze(returns)});
}

/** Report for a mix: per bus and return, latency, tail and pitch-alteration labels (pure). */
export function mixReport(mix) {
  const describe = e => ({type: e.type, ...pitchEffect(e), tailSeconds: effectTail(e), latency: effectLatency(e)});
  const buses = mix.buses.map(b => ({busId: b.busId, inserts: b.inserts.map(describe),
    latencySeconds: b.inserts.reduce((s, e) => s + effectLatency(e).seconds, 0), tailSeconds: b.inserts.reduce((s, e) => s + effectTail(e), 0)}));
  const returns = mix.returns.map(r => ({returnId: r.returnId, effect: describe(r.effect)}));
  const costOVE = mix.buses.reduce((s, b) => s + b.inserts.reduce((t, e) => t + effectCost(e), 0), 0) + mix.returns.reduce((s, r) => s + effectCost(r.effect), 0);
  return {buses, returns, costOVE, tailSeconds: Math.max(0, ...buses.map(b => b.tailSeconds), ...returns.map(r => r.effect.tailSeconds)),
    maxLatencySeconds: Math.max(0, ...buses.map(b => b.latencySeconds)),
    pitchAltering: [...buses.flatMap(b => b.inserts.filter(e => e.alterPitch).map(e => b.busId + ': ' + e.type)),
      ...returns.filter(r => r.effect.alterPitch).map(r => r.returnId + ': ' + r.effect.type)]};
}

// ---- Web Audio realisation ---------------------------------------------------------------------
const dbToGain = db => (db <= -96 ? 0 : 10 ** (db / 20));

/** Deterministic stereo-free generated reverb impulse response: seeded noise × exponential decay to −60 dB. */
export function reverbImpulse(sampleRate, seconds, seed, preDelay = 0) {
  let h = 0x811c9dc5;
  for (const ch of seed) { h ^= ch.charCodeAt(0); h = Math.imul(h, 0x01000193); }
  let x = h >>> 0 || 1;
  const n = Math.ceil((seconds + preDelay) * sampleRate), out = new Float32Array(n), pre = Math.round(preDelay * sampleRate);
  const k = Math.log(1000) / (seconds * sampleRate);   // −60 dB at `seconds`
  for (let i = pre; i < n; i++) {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    out[i] = ((x / 0x100000000) * 2 - 1) * Math.exp(-k * (i - pre)) * 0.25;
  }
  return out;
}

function buildEffect(context, e, nodes, sources) {
  const make = n => { nodes.push(n); return n; };
  const input = make(context.createGain()), output = make(context.createGain());
  input.gain.value = 1; output.gain.value = 1;
  const dryWet = mix => {
    const dry = make(context.createGain()), wet = make(context.createGain());
    dry.gain.value = 1 - mix; wet.gain.value = mix;
    input.connect(dry); dry.connect(output); wet.connect(output);
    return wet;
  };
  switch (e.type) {
    case 'eq': {
      let node = input;
      for (const b of e.bands) {
        const f = make(context.createBiquadFilter());
        f.type = b.kind; f.frequency.value = b.hz; f.gain.value = b.gainDb;
        f.Q.value = b.kind === 'lowpass' || b.kind === 'highpass' ? 20 * Math.log10(b.q) : b.q;
        node.connect(f); node = f;
      }
      node.connect(output);
      break;
    }
    case 'delay': {
      const wet = dryWet(e.mix), delay = make(context.createDelay(4.1)), fb = make(context.createGain()), damp = make(context.createBiquadFilter());
      delay.delayTime.value = e.time;
      fb.gain.value = e.feedback;            // ≤ 0.95: the loop gain is strictly below 1
      damp.type = 'lowpass'; damp.frequency.value = e.damping;
      input.connect(delay); delay.connect(damp); damp.connect(fb); fb.connect(delay); damp.connect(wet);
      if (e.modDepth > 0) {
        const lfo = make(context.createOscillator()), depth = make(context.createGain());
        lfo.frequency.value = e.modRate; depth.gain.value = e.modDepth;
        lfo.connect(depth); depth.connect(delay.delayTime); lfo.start(); sources.push(lfo);
      }
      break;
    }
    case 'chorus': {
      const wet = dryWet(e.mix);
      for (let v = 0; v < e.voices; v++) {
        const delay = make(context.createDelay(0.1)), lfo = make(context.createOscillator()), depth = make(context.createGain()), level = make(context.createGain());
        delay.delayTime.value = 0.015 + 0.005 * v;
        lfo.frequency.value = e.rate * (1 + 0.13 * v); depth.gain.value = e.depth;
        level.gain.value = 1 / e.voices;
        lfo.connect(depth); depth.connect(delay.delayTime); lfo.start(); sources.push(lfo);
        input.connect(delay); delay.connect(level); level.connect(wet);
      }
      break;
    }
    case 'reverb': {
      const wet = dryWet(e.mix), conv = make(context.createConvolver());
      conv.normalize = false;                // the generated IR's level is the definition
      const ir = reverbImpulse(context.sampleRate, e.seconds, e.seed, e.preDelay), buffer = context.createBuffer(1, ir.length, context.sampleRate);
      buffer.getChannelData(0).set(ir);
      conv.buffer = buffer;
      input.connect(conv); conv.connect(wet);
      break;
    }
    case 'compressor': {
      const c = make(context.createDynamicsCompressor());
      c.threshold.value = e.threshold; c.ratio.value = e.ratio; c.attack.value = e.attack; c.release.value = e.release; c.knee.value = e.knee;
      input.connect(c); c.connect(output);
      break;
    }
  }
  return {input, output};
}

/**
 * Attach a mixer to an engine (createXenAudioEngine). Call after engine.prepare(). Instrument voices
 * with `busId` are routed to that bus; everything else is unchanged.
 */
export function createMixer(engine, description, {compensate = false} = {}) {
  const mix = validateMix(description);
  const target = engine.getMixInput();
  if (!target) throw new Error('Mixer: the audio engine is not prepared.');
  const {context, node: mixInput} = target;
  const report = mixReport(mix);
  const busReports = new Map(report.buses.map(bus => [bus.busId, bus]));
  const returnReports = new Map(report.returns.map(ret => [ret.returnId, ret.effect]));
  const latency = Math.max(report.maxLatencySeconds, ...mix.buses.flatMap(bus => bus.sends.map(send =>
    busReports.get(bus.busId).latencySeconds + returnReports.get(send.returnId).latency.seconds)));
  let graph = null;
  const soloActive = () => mix.buses.some(b => b.solo);

  function buildGraph() {
    const nodes = [], sources = [], inputs = new Map(), gates = [];
    const make = n => { nodes.push(n); return n; };
    const connectAligned = (source, destination, seconds) => {
      if (!compensate || !(seconds > 0)) { source.connect(destination); return; }
      const delay = make(context.createDelay(1));
      delay.delayTime.value = seconds;
      source.connect(delay);
      delay.connect(destination);
    };
    let direct;
    if (compensate) {
      direct = make(context.createGain());
      const gate = make(context.createGain());
      connectAligned(direct, gate, latency);
      gate.connect(mixInput);
      gates.push(gate);
    }
    const returnInputs = new Map();
    for (const r of mix.returns) {
      const fx = buildEffect(context, {...r.effect, mix: 1}, nodes, sources), gain = make(context.createGain()), gate = make(context.createGain());
      gain.gain.value = dbToGain(r.gainDb); gate.gain.value = 1;
      fx.output.connect(gain); gain.connect(gate); gate.connect(mixInput);
      returnInputs.set(r.returnId, fx.input); gates.push(gate);
    }
    for (const b of mix.buses) {
      const input = make(context.createGain());
      input.gain.value = 1;
      let node = input;
      for (const e of b.inserts) { const fx = buildEffect(context, e, nodes, sources); node.connect(fx.input); node = fx.output; }
      const gain = make(context.createGain()), mute = make(context.createGain()), gate = make(context.createGain());
      gain.gain.value = dbToGain(b.gainDb);
      mute.gain.value = b.mute || (soloActive() && !b.solo) ? 0 : 1; gate.gain.value = 1;
      node.connect(gain);
      // A centred bus has no panner, so it is gain-transparent. A panned bus uses StereoPannerNode's
      // equal-power law (a mono source at pan 0 would be −3 dB per channel, which is why it is omitted).
      if (b.pan !== 0) { const pan = make(context.createStereoPanner()); pan.pan.value = b.pan; gain.connect(pan); pan.connect(mute); }
      else gain.connect(mute);
      const busLatency = busReports.get(b.busId).latencySeconds;
      connectAligned(mute, gate, latency - busLatency);
      gate.connect(mixInput);
      for (const s of b.sends) {
        const send = make(context.createGain());
        send.gain.value = dbToGain(s.levelDb);
        mute.connect(send);
        connectAligned(send, returnInputs.get(s.returnId),
          latency - busLatency - returnReports.get(s.returnId).latency.seconds);
      }
      inputs.set(b.busId, input); gates.push(gate);
    }
    return {nodes, sources, inputs, gates, direct};
  }

  graph = buildGraph();
  engine.setVoiceRouter(busId => graph?.inputs.get(busId) ?? null);
  function destroy(old) {
    for (const source of old.sources) { try { source.stop(); } catch {} }
    for (const node of old.nodes) { try { node.disconnect(); } catch {} }
  }

  function retire(old, fade) {
    // A finished context (completed offline render) never fires the timer below: destroy now.
    if (!fade || context.state !== 'running' || context.finished || (context.raw ?? context).state === 'closed') { destroy(old); return; }
    const now = context.currentTime;
    for (const gate of old.gates) {
      gate.gain.cancelScheduledValues(now);
      gate.gain.setValueCurveAtTime(fadeOut, now, RELEASE);
    }
    // Keep the old graph connected until the audio clock has rendered its cancellation fades.
    const timer = context.createConstantSource(), silent = context.createGain();
    silent.gain.value = 0;
    timer.connect(silent); silent.connect(mixInput);
    let done = false, unhook = () => {};
    const finish = () => { if (done) return; done = true; unhook(); destroy(old); timer.disconnect(); silent.disconnect(); };
    timer.onended = finish;
    if (context.whenFinished) unhook = context.whenFinished(finish);
    timer.start(now); timer.stop(now + RELEASE + 0.05);
  }

  const removeStop = engine.addStopListener(() => {
    if (context.state !== 'running') return;
    retire(graph, true);
    graph = buildGraph();
  });
  return {
    description: mix, report,
    tailSeconds: () => report.tailSeconds,
    tailFor(busId) {
      const bus = mix.buses.find(candidate => candidate.busId === busId);
      if (!bus || bus.mute || (soloActive() && !bus.solo)) return 0;
      return busReports.get(busId).tailSeconds +
        Math.max(0, ...bus.sends.map(send => returnReports.get(send.returnId).tailSeconds));
    },
    latencySeconds: () => compensate ? latency : report.maxLatencySeconds,
    inputOf: busId => graph?.inputs.get(busId) ?? null,
    directInput: () => graph?.direct,
    dispose({fade = false} = {}) {
      if (!graph) return;
      removeStop();
      engine.setVoiceRouter(null);
      retire(graph, fade);
      graph = null;
    }
  };
}
