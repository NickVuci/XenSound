// Extracted from TemperamentExplorer fa84853aaddf9c396231ef6693a50e31c973d109 (src/ui/audio.mjs).
// B.01.3: shared Hz-first voices and scheduled logarithmic pitch trajectories.
// One context and one voice lifecycle for all app playback.
// The caller owns UI selection/highlighting; this module owns sound only.
// B.05.2 XenSound: instrument voices (scheduleInstrumentVoices, startInstrumentVoice) share the
// same gate, group, revision, capacity and cancellation shell as Hz voices.
import {validateInstance, resolveVoiceParameters, costPerVoice, tailSecondsFor, activeOscillators} from './sound/instrument.mjs';
import {waveTable} from './sound/waves.mjs';
import {buildSubtractiveVoice, noiseSamples} from './engines/subtractive.mjs';
import {findEngine, getExpressionHandler} from './sound/registry.mjs';
import {MIN_FREQUENCY, MAX_FREQUENCY, isAudibleFrequency} from "../xen-math/frequency.mjs";
import {checkLimiterOptions, loadLimiter, createLimiterNode, limiterLatencyFrames, LIMITER_DEFAULTS} from './limiter.mjs';
export {MIN_FREQUENCY, MAX_FREQUENCY, isAudibleFrequency, LIMITER_DEFAULTS};

const RELEASE = 0.06,
  STOP_MARGIN = 0.01;
// Live notes reach full level quickly; the output soft-clipper keeps the short ramp click-free.
const LIVE_ATTACK = 0.004;
// Smooth endpoints avoid a sudden change in envelope slope at note-off.
const fadeOut = Float32Array.from({length: 129}, (_, i) => (1 + Math.cos((Math.PI * i) / 128)) / 2);
// Input attenuation expands the shaper's input range to +/-4. Ordinary signals
// pass through unchanged; excessive polyphony approaches +/-0.95 smoothly.
export const outputCurve = Float32Array.from({length: 32769}, (_, i) => {
  const x = ((i / 32768) * 2 - 1) * 4,
    a = Math.abs(x);
  return a <= 0.6 ? x : Math.sign(x) * (0.6 + 0.35 * Math.tanh((a - 0.6) / 0.35));
});

/**
 * Estimate the audio-context position reaching the output device now.
 * Never use this to schedule sound: scheduling still uses currentTime.
 * Null means the context is not running (the UI should hold position).
 */
export function audibleContextTime(context, performanceMs) {
  if (!context || context.state !== 'running' ||
      !Number.isFinite(context.currentTime) || context.currentTime < 0) return null;
  const processing = context.currentTime;
  // Conservative lower bound on delay: timestamp extrapolation can erase
  // a nonzero device queue (observed in the native Firefox probe).
  // These are alternative estimates, not additive compensations.
  const latency = value => Number.isFinite(value) && value >= 0 ? value : 0;
  const buffered = Math.max(0, processing - latency(context.baseLatency) - latency(context.outputLatency));
  let timestamp;
  try { timestamp = context.getOutputTimestamp?.(); } catch { /* fallback below */ }
  if (timestamp && Number.isFinite(timestamp.contextTime) &&
      timestamp.contextTime >= 0 && timestamp.contextTime <= processing &&
      Number.isFinite(timestamp.performanceTime) && timestamp.performanceTime > 0 &&
      Number.isFinite(performanceMs) &&
      performanceMs - timestamp.performanceTime <= 250 &&
      timestamp.performanceTime - performanceMs <= 100) {
    const estimate = timestamp.contextTime + (performanceMs - timestamp.performanceTime) / 1000;
    if (Number.isFinite(estimate))
      return Math.max(0, Math.min(buffered, estimate));
  }
  // Base latency covers graph-to-host buffering; output latency covers host-to-device.
  return buffered;
}

export function createXenAudioEngine({
  createContext = () =>
    new (globalThis.AudioContext || globalThis.webkitAudioContext)({latencyHint: 'interactive'}),
  onError = () => {},
  maxVoices = 512, resumeTimeoutMs = 5000, budget = 512,
  // Output limiter ahead of the protector (limiter.mjs): true (defaults), false (protector only), or options.
  outputLimiter = true
} = {}) {
  const limiterOptions = checkLimiterOptions(outputLimiter);
  if (!Number.isFinite(budget) || budget < 1 || budget > 1e6)
    throw new RangeError('budget must be a number in [1, 1000000] OVE.');
  if (!Number.isFinite(resumeTimeoutMs) || resumeTimeoutMs <= 0)
    throw new RangeError('Invalid audio resume timeout.');
  if (!Number.isSafeInteger(maxVoices) || maxVoices < 1 || maxVoices > 4096)
    throw new RangeError('maxVoices must be an integer in [1, 4096].');
  let context,
    output,
    revision = 0,
    clockRevision = 0, protector, master, masterVolume = 1, stateListener, disposed = false, disposal;
  // Limiter state for the current context: null (not tried), a Promise (installing), or the result.
  let limiter = null, limiterInstall = null, outputStage = 'protector', limiterLatency = 0;
  const latency = value => Number.isFinite(value) && value >= 0 ? value : 0;
  let resumePromise = null;
  let additionalOutputDelayMs = 0;
  let headroomGain = 1;
  const voices = new Set();
  let reservedOVE = 0;
  const pendingHeld = new Set();
  // D-025 extension points: bus routing for instrument voices and Stop listeners (mixer tails).
  let voiceRouter = null;
  const stopListeners = new Set();
  const notifyStop = () => { for (const fn of stopListeners) { try { fn(context); } catch (error) { onError(error); } } };
  // Voice groups ('live', 'preview', 'transport', ...) let one source cancel its own
  // sound without touching another. Every group has its own revision so a request
  // started before a cancel can never start audio after it.
  const groups = new Map();
  const groupState = id => {
    let g = groups.get(id);
    if (!g) {
      g = {revision: 0};
      groups.set(id, g);
    }
    return g;
  };

  // Oscillator voices are {oscillator, gain, gate}; instrument voices list their sources and nodes.
  const voiceSources = voice => voice.sources ?? [voice.oscillator];
  const voiceNodes = voice => voice.nodes ?? [voice.oscillator, voice.gain, voice.gate];
  const usedBudget = () => { let sum = reservedOVE; for (const v of voices) sum += v.cost ?? 1; return sum; };
  function destroyVoice(voice, at = 0) {
    if (voice.ended) return;
    voice.ended = true;
    voices.delete(voice);
    voice.insert?.release();
    for (const s of voiceSources(voice)) s.onended = null;
    for (const s of voiceSources(voice)) { try { s.stop(at); } catch {} }
    for (const n of voiceNodes(voice)) {
      try { n.disconnect(); } catch {}
    }
  }
  function invalidateVoices() {
    notifyStop();
    revision++;
    for (const pending of pendingHeld) pending.cancel();
    for (const g of groups.values()) g.revision++;
    for (const voice of voices) destroyVoice(voice);
  }
  function detachContext() {
    if (stateListener) context?.removeEventListener?.('statechange', stateListener);
    stateListener = null;
    for (const n of [output, limiter, protector, master]) { try { n?.disconnect?.(); } catch {} }
    output = protector = master = limiter = null;
    limiterInstall = null;
    outputStage = 'protector';
    limiterLatency = 0;
  }
  function dispose() {
    if (disposal) return disposal;
    disposed = true;
    // Invalidate pending resume work and release every node before closing.
    invalidateVoices();
    detachContext();
    const old = context;
    context = undefined;
    clockRevision++;
    resumePromise = null;
    disposal = Promise.resolve().then(() => old && old.state !== 'closed' && old.close?.());
    return disposal;
  }
  async function ready({retryResume=false} = {}) {
    if (disposed) throw Error('Audio engine is disposed.');
    if (!context || context.state === 'closed') {
      if (context) {
        for (const voice of voices) destroyVoice(voice);
        detachContext();
        resumePromise = null;
      }
      context = createContext();
      clockRevision++;
      const input = context.createGain();
      protector = context.createWaveShaper();
      input.gain.value = 0.25 * headroomGain;
      protector.curve = outputCurve;
      input.connect(protector);
      master = context.createGain();
      master.gain.value = masterVolume;
      protector.connect(master);
      master.connect(context.destination);
      output = input;
      const watched = context;
      let wasRunning = watched.state === 'running';
      stateListener = () => {
        if (watched !== context || disposed) return;
        if (watched.state === 'running') wasRunning = true;
        else if (wasRunning || watched.state === 'closed') {
          wasRunning = false;
          clockRevision++;
          // A suspended graph must not unexpectedly sound after a later resume.
          invalidateVoices();
        }
      };
      watched.addEventListener?.('statechange', stateListener);
    }
    const target = context;
    if (target.state !== 'running') {
      if (!resumePromise || retryResume) {
        const previous = resumePromise;
        const resumed = Promise.resolve(target.resume());
        const pending = previous ? Promise.race([previous,resumed]) : resumed;
        resumePromise = pending;
        pending.then(() => { if (resumePromise === pending) resumePromise = null; },
          () => { if (resumePromise === pending) resumePromise = null; });
      }
      const attempt = resumePromise;
      let timeout;
      try {
        await Promise.race([attempt,new Promise((_,reject)=>{
          timeout=setTimeout(()=>reject(Error('Audio initialization timed out. Check browser sound permission and output device, then press Play again.')),resumeTimeoutMs);
        })]);
      } finally {
        clearTimeout(timeout);
        if (resumePromise===attempt) resumePromise=null;
      }
    }
    if (disposed || target !== context) throw Error('Audio context changed during preparation.');
    if (target.state !== 'running') throw Error('Audio context is not running. Check sound permission and press Play again.');
    await installLimiter(target);
    if (disposed || target !== context) throw Error('Audio context changed during preparation.');
    return target;
  }

  // Insert the limiter between the mix input and the protector, once per context. Never throws: if
  // AudioWorklet is unavailable the chain stays protector-only (outputStage 'protector').
  function installLimiter(target) {
    if (!limiterOptions) return Promise.resolve();
    if (!limiterInstall) {
      limiterInstall = (async () => {
        const raw = target.raw ?? target;
        const ok = await loadLimiter(raw);
        if (!ok || disposed || target !== context || !output || !protector) return;
        const node = createLimiterNode(raw, limiterOptions, 0.25);
        if (!node) return;
        try {
          output.disconnect(protector);
          output.connect(node);
          node.connect(protector);
          limiter = node;
          outputStage = 'limiter';
          limiterLatency = limiterLatencyFrames(limiterOptions, target.sampleRate) / target.sampleRate;
        } catch (error) {
          try { node.disconnect(); } catch {}
          try { output.connect(protector); } catch {}
          onError(error);
        }
      })();
    }
    return limiterInstall;
  }

  function createVoiceHz(frequency, wave, at, volume, attack, duration,
    group = 'live', voiceRevision = 0, curve = null, sustain = false, destination = output) {
    if (!isAudibleFrequency(frequency)) return null;
    if (disposed || !context) throw Error('Audio engine is unavailable.');
    if (voices.size >= maxVoices) throw new RangeError('Audio voice capacity exceeded (' + maxVoices + ').');
    let oscillator, gain, gate, voice;
    try {
    oscillator = context.createOscillator();
    gain = context.createGain();
    gate = context.createGain();
    oscillator.type = wave;
    oscillator.frequency.value = frequency;
    if (curve) {
      oscillator.frequency.setValueAtTime(frequency, at);
      for (const point of curve) {
        oscillator.frequency.exponentialRampToValueAtTime(point.hz, at + point.offsetSeconds);
      }
    }
    // Initialise to silence even if node construction spans a render quantum.
    gain.gain.value = 0;
    gain.gain.setValueAtTime(0, at);
    const attackEnd = at + (duration === undefined ? attack : Math.min(attack, duration));
    gain.gain.linearRampToValueAtTime(volume, attackEnd);
    if (duration !== undefined && !sustain && at + duration > attackEnd)
      gain.gain.exponentialRampToValueAtTime(0.001, at + duration);
    gate.gain.value = 1;
    oscillator.connect(gain);
    gain.connect(gate);
    gate.connect(destination);
    voice = {
      oscillator,
      gain,
      gate,
      startedAt: at,
      releaseAt: null,
      ended: false,
      group,
      revision: voiceRevision
    };
    voices.add(voice);
    oscillator.onended = () => {
      voice.ended = true;
      voices.delete(voice);
      oscillator.disconnect();
      gain.disconnect();
      gate.disconnect();
    };
    oscillator.start(at);
    // Natural endings and interrupted notes use the same independent fade.
    if (duration !== undefined) fadeVoice(voice, at + duration);
    return voice;
    } catch (error) {
      if (voice) destroyVoice(voice);
      else {
        try { oscillator?.stop(); } catch {}
        for (const n of [oscillator, gain, gate]) { try { n?.disconnect(); } catch {} }
      }
      throw error;
    }
  }

  function fadeVoice(voice, at) {
    if (!voice || voice.ended) return;
    // Already fading: leave it alone. An earlier Stop can replace a future
    // release because its curve has not started; no active automation is cut.
    if (voice.releaseAt !== null) {
      if (voice.releaseAt <= at) return;
      voice.gate.gain.cancelScheduledValues(voice.releaseAt);
    }
    voice.releaseAt = at;
    voice.gate.gain.setValueCurveAtTime(fadeOut, at, RELEASE);
    for (const s of voiceSources(voice)) s.stop(at + RELEASE + STOP_MARGIN);
  }

  // Ends one voice now: a future note never starts, a sounding one fades out.
  function silence(voice) {
    if (voice.ended) return;
    if (!context || context.state !== 'running') { destroyVoice(voice); return; }
    if (voice.startedAt > context.currentTime) {
      if (voice.releaseAt !== null && voice.releaseAt <= context.currentTime) return;
      // Future sequence notes never start; their gain is still zero.
      voice.gate.gain.cancelScheduledValues(voice.releaseAt ?? context.currentTime);
      voice.gate.gain.setValueAtTime(0, context.currentTime);
      voice.releaseAt = context.currentTime;
      // WebKit can omit "ended" when a synthesis source is stopped before its scheduled start.
      // Reclaim an unstarted instrument graph without relying on an event from each source.
      if (voice.handle) destroyVoice(voice, voice.releaseAt);
      else voice.oscillator.stop(voice.releaseAt);
    } else fadeVoice(voice, context.currentTime);
  }

  // Global stop: every group, including anything a pending resume would have started.
  function stop() {
    revision++;
    for (const pending of pendingHeld) pending.cancel();
    for (const g of groups.values()) g.revision++;
    if (context) for (const voice of voices) silence(voice);
    notifyStop();
  }

  function cancelGroup(groupId) {
    groupState(groupId).revision++;
    for (const pending of pendingHeld) if (pending.group === groupId) pending.cancel();
    if (!context) return;
    for (const voice of voices) if (voice.group === groupId) silence(voice);
  }

  function cancelRevision(groupId, voiceRevision) {
    for (const pending of pendingHeld)
      if (pending.group === groupId && pending.revision === voiceRevision) pending.cancel();
    if (!context) return;
    for (const voice of voices)
      if (voice.group === groupId && voice.revision === voiceRevision) silence(voice);
  }

  // Resolves once the context is running. Call from a user gesture before scheduling.
  const prepare = (options) => ready(options);

  /** Clock anchors: AudioContext seconds paired with performance.now() milliseconds. */
  function getClockSnapshot() {
    const perf = () => globalThis.performance?.now?.() ?? Date.now();
    if (!context) return {audioSeconds: null, performanceMs: perf(), state: 'none', clockRevision};
    let ts;
    try { ts = context.getOutputTimestamp?.(); } catch {}
    const anchored =
      ts &&
      Number.isFinite(ts.contextTime) &&
      Number.isFinite(ts.performanceTime) &&
      ts.performanceTime > 0;
    return {
      audioSeconds: context.currentTime,
      performanceMs: perf(),
      anchor: anchored
        ? {audioSeconds: ts.contextTime, performanceMs: ts.performanceTime}
        : {audioSeconds: context.currentTime, performanceMs: perf()},
      state: context.state,
      clockRevision
    };
  }

  function checkHz(hz) {
    if (!isAudibleFrequency(hz) || (context?.sampleRate && hz >= context.sampleRate / 2))
      throw new RangeError('Frequency must be within 15–16000 Hz and below Nyquist.');
    return hz;
  }

  function directSettings({wave = 'sine', gain = 0.14} = {}) {
    if (!['sine', 'triangle', 'square', 'sawtooth'].includes(wave))
      throw new RangeError('Unsupported oscillator waveform.');
    if (!Number.isFinite(gain) || gain < 0 || gain > 1)
      throw new RangeError('Gain must be within [0, 1].');
    return {wave, gain};
  }

  function checkGroup(groupId) {
    if (typeof groupId !== 'string' || !groupId.trim()) throw new TypeError('A groupId is required.');
    return groupId;
  }

  /** A continuous held Hz voice. The handle can be cancelled before context resume. */
  function startVoiceHz(hz, options = {}) {
    if (disposed) throw Error('Audio engine is disposed.');
    let target = checkHz(hz), voice, cancelled = false;
    const {wave, gain} = directSettings(options);
    const group = checkGroup(options.groupId ?? 'live');
    const g = groupState(group), groupRevision = g.revision, request = revision;
    const current = () => !cancelled && request === revision && groupRevision === g.revision;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      pendingHeld.delete(pending);
      if (voice && !voice.ended) silence(voice);
    };
    const pending = {group, revision: groupRevision, cancel};
    function begin(lead) {
      pendingHeld.delete(pending);
      if (!current()) return;
      try {
        checkHz(target);
        voice = createVoiceHz(target, wave, context.currentTime + lead, gain, LIVE_ATTACK,
          undefined, group, groupRevision, null, true);
      } catch (error) {
        cancelled = true;
        onError(error);
      }
    }
    if (context?.state === 'running') begin(0);
    else {
      pendingHeld.add(pending);
      ready().then(() => begin(0.005)).catch(error => {
        pendingHeld.delete(pending);
        if (current()) { cancelled = true; onError(error); }
      });
    }
    return {
      release: cancel,
      cancel,
      retuneHz(next) {
        if (!current() || voice?.ended || voice?.releaseAt != null) return;
        target = checkHz(next);
        if (voice) voice.oscillator.frequency.setTargetAtTime(target,
          Math.max(context.currentTime, voice.startedAt), 0.008);
      }
    };
  }

  function normalizeFrequencyEvent(event) {
    const {voiceId, onsetAudioSeconds: onset, releaseAudioSeconds: release} = event;
    if (typeof voiceId !== 'string' || !voiceId)
      throw new TypeError('Each event needs a nonempty voiceId.');
    if (!Number.isFinite(onset) || onset < 0 || !Number.isFinite(release) || release <= onset)
      throw new RangeError('Event times must be finite, nonnegative, and strictly ordered.');
    const duration = release - onset;
    const {wave, gain} = directSettings(event);
    return {voiceId, onset, release, wave, gain, curve: normalizeCurve(event, duration)};
  }

  function normalizeCurve(event, duration) {
    const hasHz = event.frequencyHz !== undefined, hasCurve = event.pitchCurve !== undefined;
    if (hasHz === hasCurve) throw new TypeError('Supply exactly one of frequencyHz or pitchCurve.');
    const points = hasHz ? [{offsetSeconds: 0, hz: event.frequencyHz}] : event.pitchCurve;
    if (!Array.isArray(points) || !points.length || points.length > 16384)
      throw new RangeError('A pitch curve must contain 1–16384 points.');
    let previous = -1;
    const curve = Array.from(points, (point, i) => {
      const {offsetSeconds, hz} = point;
      if (!Number.isFinite(offsetSeconds) || offsetSeconds < 0 || offsetSeconds > duration + 1e-9 ||
          offsetSeconds <= previous || (i === 0 && offsetSeconds !== 0))
        throw new RangeError('Curve offsets must begin at zero, increase, and lie within duration.');
      const offset = Math.min(offsetSeconds, duration);
      if (offset <= previous) throw new RangeError('Curve points overlap at release.');
      previous = offset;
      return {offsetSeconds: offset, hz: checkHz(hz)};
    });
    return curve;
  }

  // Late/seeked events enter the original log-frequency path at the correct pitch.
  function remainingCurve(curve, elapsed) {
    let i = 0;
    while (i + 1 < curve.length && curve[i + 1].offsetSeconds <= elapsed) i++;
    const a = curve[i], b = curve[i + 1];
    const hz = b ? a.hz * (b.hz / a.hz) ** ((elapsed - a.offsetSeconds) /
      (b.offsetSeconds - a.offsetSeconds)) : a.hz;
    return {hz, points: curve.slice(i + 1).map(p => ({
      offsetSeconds: p.offsetSeconds - elapsed, hz: p.hz
    }))};
  }

  /** Audio-clock seconds; piecewise linear cents = exponential Hz ramps. */
  function scheduleFrequencyVoices(list, {groupId, revision: wanted} = {}) {
    return scheduleVoiceWindow(list, [], {groupId, revision: wanted});
  }

  // A window shares one admission decision and rollback across both voice paths.
  function scheduleVoiceWindow(frequencyEvents, instrumentEvents, {groupId, revision: wanted, direct, voiceInput} = {}) {
    checkGroup(groupId);
    if (!context || context.state !== 'running')
      throw new Error('Audio is not ready; call prepare() from a user gesture first.');
    const group = groupState(groupId);
    if (wanted !== undefined && wanted !== group.revision) return [];
    if (!Array.isArray(frequencyEvents) || !Array.isArray(instrumentEvents))
      throw new TypeError('Expected arrays of events.');
    const events = [...Array.from(frequencyEvents, normalizeFrequencyEvent),
      ...Array.from(instrumentEvents, normalizeInstrumentEvent)];
    const now = context.currentTime;
    const live = events.filter(event => event.release > now);
    if (live.length + voices.size > maxVoices)
      throw new RangeError('Audio voice capacity exceeded (' + maxVoices + ').');
    if (instrumentEvents.length || reservedOVE || direct) {
      let required = live.reduce((sum, event) => sum + (event.cost ?? 1), usedBudget());
      // Shared per-instance inserts not built yet (effect racks) are charged once per instance.
      const pending = new Map();
      for (const event of live) {
        const engine = event.definition && event.definition.engine !== 'subtractive' ? findEngine(event.definition.engine) : null;
        if (engine?.insertCost && !pending.has(event.instanceId)) pending.set(event.instanceId, engine.insertCost(resourcesFor(context), event.values, event.instanceId));
      }
      for (const cost of pending.values()) required += cost;
      if (required > budget) throw new RangeError('Audio cost budget exceeded: needs ' + required + ' OVE, budget is ' + budget + ' OVE.');
    }
    const tokens = [], created = [];
    try {
      for (const event of live) {
        const at = Math.max(event.onset, now);
        const {hz, points} = remainingCurve(event.curve, at - event.onset);
        // Optional session fader before any shared inserts and bus processing.
        const input = voiceInput && (node => voiceInput(event.voiceId, node));
        const voice = event.definition
          ? createInstrumentVoice({...event, hz, points, at, direct, inputForVoice: input,
            expressionElapsed: event.expressionElapsed + (at - event.onset),
            timing: event.timing && {...event.timing, age: event.timing.age + (at - event.onset)}}, groupId, group.revision)
          : createVoiceHz(hz, event.wave, at, event.gain, LIVE_ATTACK, event.release - at,
            groupId, group.revision, points, true, input ? input(direct ?? output) : direct);
        if (voice === SILENT) { tokens.push({voiceId: event.voiceId, silent: true, cancel() {}}); continue; }
        if (voice) {
          created.push(voice);
          tokens.push({voiceId: event.voiceId, cancel: () => silence(voice)});
        }
      }
    } catch (error) {
      for (const voice of created) destroyVoice(voice);
      throw error;
    }
    return tokens;
  }

  // ---- B.05.2 XenSound instrument voices -------------------------------------------------
  const contextResources = new WeakMap();
  function resourcesFor(ctx) {
    let r = contextResources.get(ctx);
    if (!r) {
      const waves = new Map(), cached = new Map();
      let noise = null;
      r = {
        // The context that real node constructors (AudioWorkletNode, AudioBufferSourceNode options) need.
        raw: ctx.raw ?? ctx,
        /** Engines report asynchronous voice failures (worklet processor errors) through onError. */
        reportError(error) { try { onError(error); } catch {} },
        /** Run fn on Stop and on context invalidation (engine-level shared graphs such as effect racks). */
        onStop(fn) { stopListeners.add(fn); return () => stopListeners.delete(fn); },
        /** Per-context cache for engine resources (worklet modules, decoded buffers, tables). */
        cache(key, make) {
          if (!cached.has(key)) cached.set(key, make());
          return cached.get(key);
        },
        periodicWave(table) {
          let w = waves.get(table.key);
          if (!w) { const {real, imag} = table.make(); w = ctx.createPeriodicWave(real, imag); waves.set(table.key, w); }
          return w;
        },
        noiseBuffer() {
          if (!noise) {
            const length = 1 << 17;
            noise = ctx.createBuffer(1, length, ctx.sampleRate);
            noise.getChannelData(0).set(noiseSamples(length));
          }
          return noise;
        }
      };
      contextResources.set(ctx, r);
    }
    return r;
  }
  // Validation is cached by identity only for immutable instances (as instantiate() returns), so a
  // mutable object edited after its first use is validated again rather than trusted.
  const validatedInstances = new WeakMap();
  const immutable = instance => Object.isFrozen(instance) && Object.isFrozen(instance.definition) &&
    Object.isFrozen(instance.values) && Object.values(instance.values).every(v => !v || typeof v !== 'object' || Object.isFrozen(v));
  function instrumentOf(instance) {
    if (instance && typeof instance === 'object' && validatedInstances.has(instance)) return validatedInstances.get(instance);
    const valid = validateInstance(instance);
    if (immutable(instance)) validatedInstances.set(instance, valid);
    return valid;
  }
  function checkDynamic(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
      throw new RangeError('dynamic must be a number within [0, 1].');
    return value;
  }
  const SILENT = Object.freeze({silent: true});

  /** Build one instrument voice through the shared shell. `release` null = held voice. */
  function createInstrumentVoice({hz, points, at, release, definition, values, dynamic, seed, expression, expressionElapsed = 0, busId, direct,
    timing = null, instanceId = null, inputForVoice}, group, voiceRevision) {
    if (disposed || !context) throw Error('Audio engine is unavailable.');
    let destination = routeOf(busId, direct);
    if (definition.engine === 'basic-oscillator' && !expression) {
      // The OVE budget applies to every instrument voice, held ones included (one basic oscillator voice = 1 OVE).
      if (usedBudget() + costPerVoice(definition, values) > budget) throw new RangeError('Audio cost budget exceeded (' + budget + ' OVE).');
      // The original code path, so the result is sample-identical to scheduleFrequencyVoices/startVoiceHz.
      return createVoiceHz(hz, values['osc.wave'], at, dynamic * values['output.level'], LIVE_ATTACK,
        release === null ? undefined : release - at, group, voiceRevision, points, true, inputForVoice ? inputForVoice(destination) : destination);
    }
    const registered = definition.engine === 'subtractive' ? null : findEngine(definition.engine);
    if (definition.engine !== 'subtractive' && !registered)
      throw new RangeError('Unsupported synthesis engine ' + definition.engine + '.');
    const cost = costPerVoice(definition, values);
    if (voices.size >= maxVoices) throw new RangeError('Audio voice capacity exceeded (' + maxVoices + ').');
    if (usedBudget() + cost > budget) throw new RangeError('Audio cost budget exceeded (' + budget + ' OVE).');
    // An engine with an `insert` hook (per-instance effects, XenSound Studio) places a shared node
    // between the voice gate and its route; release() counts the voice out when it has ended.
    const insert = registered?.insert ? registered.insert({context, resources: resourcesFor(context), values, instanceId, destination, timing,
      reserve: reserveAudioCost}) : null;
    if (insert) destination = insert.node;
    if (inputForVoice) {
      try { destination = inputForVoice(destination); }
      catch (error) { insert?.release(); throw error; }
    }
    const gate = context.createGain();
    gate.gain.value = 1;
    // Expression (B.05.6) inserts one modulation gain between the engine and the gate; without
    // expression the graph is exactly the B.05.2 graph.
    const modGain = expression ? context.createGain() : null;
    if (modGain) { modGain.gain.value = 1; modGain.connect(gate); }
    const input = modGain ?? gate;
    const spec = {context, destination: input, values, at, release, hz, points,
      gainScale: dynamic * values['output.level'], dynamic, seed, timing, resources: resourcesFor(context)};
    let built, extra = {nodes: [], sources: []};
    try {
      built = registered ? registered.build(spec) : buildSubtractiveVoice(spec);
      if (expression) extra = getExpressionHandler().apply({context, targets: {...built.targets, 'amp.level': {unit: 'gain', params: [modGain.gain]}},
        at, release, expression, elapsed: expressionElapsed, seed, values, hz, points, resources: spec.resources});
    } catch (error) {
      for (const s of [...(built?.sources ?? []), ...extra.sources]) { try { s.stop(); } catch {} }
      for (const n of [...(built?.nodes ?? []), ...extra.nodes, gate, modGain]) { try { n?.disconnect(); } catch {} }
      insert?.release();
      throw error;
    }
    const lifetime = built.sources;
    if (!lifetime.length) {
      // Every component lies above the Nyquist exclusion limit: nothing to play.
      for (const n of [...built.nodes, ...extra.nodes, gate, modGain]) { try { n?.disconnect(); } catch {} }
      for (const s of extra.sources) { try { s.stop(); } catch {} }
      insert?.release();
      return SILENT;
    }
    gate.connect(destination);
    const sources = [...lifetime, ...extra.sources];
    if (built.stopAt != null) for (const s of extra.sources) s.stop(built.stopAt);
    const voice = {sources, nodes: [...built.nodes, ...extra.nodes, ...(modGain ? [modGain] : []), gate], gate, startedAt: at,
      releaseAt: null, ended: false, group, revision: voiceRevision, cost, handle: built, musicalReleaseAt: release,
      extraSources: extra.sources, insert};
    voices.add(voice);
    let remaining = lifetime.length;
    for (const source of lifetime) source.onended = () => {
      if (--remaining > 0 || voice.ended) return;
      voice.ended = true;
      voices.delete(voice);
      for (const s of extra.sources) { try { s.stop(); } catch {} }
      for (const n of voice.nodes) { try { n.disconnect(); } catch {} }
      insert?.release();
    };
    return voice;
  }

  function routeOf(busId, direct = output) {
    if (busId === undefined || busId === null) return direct;
    if (!voiceRouter) throw new RangeError('No mixer is attached for bus ' + busId + '.');
    const node = voiceRouter(busId);
    if (!node) throw new RangeError('Unknown bus ' + busId + '.');
    return node;
  }

  function normalizeInstrumentEvent(event) {
    const {voiceId, onsetAudioSeconds: onset, releaseAudioSeconds: release} = event ?? {};
    if (typeof voiceId !== 'string' || !voiceId)
      throw new TypeError('Each event needs a nonempty voiceId.');
    if (!Number.isFinite(onset) || onset < 0 || !Number.isFinite(release) || release <= onset)
      throw new RangeError('Event times must be finite, nonnegative, and strictly ordered.');
    const instance = instrumentOf(event.instrument);
    const {definition, values, expression} = resolveVoiceParameters(instance, event.expression);
    const seed = event.seed ?? voiceId;
    if (typeof seed !== 'string') throw new TypeError('seed must be a string.');
    if (event.busId !== undefined) routeOf(event.busId);
    const expressionElapsed = event.expressionElapsed ?? 0;
    if (!Number.isFinite(expressionElapsed) || expressionElapsed < 0) throw new RangeError('Invalid expression offset.');
    return {voiceId, onset, release, expressionElapsed, curve: normalizeCurve(event, release - onset), definition, values, expression,
      busId: event.busId, dynamic: checkDynamic(event.dynamic), seed, cost: costPerVoice(definition, values),
      timing: checkTiming(event.timing), instanceId: instance.instanceId};
  }

  /**
   * Optional voice timing (XenSound Studio, D-037), passed to engines that restore their state on a
   * seek: {age: seconds since the musical onset at onsetAudioSeconds, projectSeconds: project time of
   * the musical onset, bpm?: fallback tempo, beats?: {t: project seconds, b: project beats} piecewise
   * linear knots (≤ 1024, t strictly increasing, b nondecreasing)}. Engines that ignore it are unchanged.
   */
  function checkTiming(timing) {
    if (timing === undefined || timing === null) return null;
    const fin = x => typeof x === 'number' && Number.isFinite(x);
    if (typeof timing !== 'object' || !fin(timing.age) || timing.age < 0 || !fin(timing.projectSeconds))
      throw new RangeError('Invalid voice timing.');
    if (timing.bpm !== undefined && !(fin(timing.bpm) && timing.bpm > 0 && timing.bpm <= 2000)) throw new RangeError('Invalid voice timing tempo.');
    const beats = timing.beats;
    if (beats !== undefined && beats !== null) {
      const {t, b} = beats;
      if (!Array.isArray(t) || !Array.isArray(b) || t.length !== b.length || t.length > 1024 ||
          t.some((x, i) => !fin(x) || (i && !(x > t[i - 1]))) || b.some((x, i) => !fin(x) || (i && x < b[i - 1])))
        throw new RangeError('Invalid voice timing beat clock.');
    }
    return Object.freeze({age: timing.age, projectSeconds: timing.projectSeconds, ...(timing.bpm !== undefined ? {bpm: timing.bpm} : {}),
      ...(beats ? {beats: Object.freeze({t: [...beats.t], b: [...beats.b]})} : {})});
  }

  /**
   * Audio-clock instrument events: the scheduleFrequencyVoices contract (frequencyHz or pitchCurve,
   * onset/release, group and revision) plus {instrument, dynamic, expression?, seed?}. The whole
   * batch is validated (parameters, curves, voice capacity and OVE budget) before any node exists.
   */
  function scheduleInstrumentVoices(list, {groupId, revision: wanted} = {}) {
    return scheduleVoiceWindow([], list, {groupId, revision: wanted});
  }

  function reserveAudioCost(cost) {
    if (!Number.isFinite(cost) || cost < 0) throw new RangeError('Invalid audio cost.');
    const required = usedBudget() + cost;
    if (required > budget) throw new RangeError('Mixer needs ' + required + ' OVE, budget is ' + budget + ' OVE.');
    reservedOVE += cost;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      reservedOVE -= cost;
    };
  }

  /**
   * A held instrument voice for live input and previews. release() is the musical release (the
   * instrument's release tail); cancel() is the 60 ms cancellation fade. Basic oscillator instruments keep the
   * oscillator held-voice behaviour, where release and cancel are the same fade.
   */
  function startInstrumentVoice(hz, instrument, options = {}) {
    if (disposed) throw Error('Audio engine is disposed.');
    let target = checkHz(hz), voice, cancelled = false, released = false;
    const instance = instrumentOf(instrument);
    const {definition, values, expression} = resolveVoiceParameters(instance, options.expression);
    const instanceId = instance.instanceId;
    const dynamic = checkDynamic(options.dynamic ?? 0.14);
    const busId = options.busId;
    const seed = options.seed ?? 'live';
    const timing = checkTiming(options.timing);
    const group = checkGroup(options.groupId ?? 'live');
    const g = groupState(group), groupRevision = g.revision, request = revision;
    const current = () => !cancelled && request === revision && groupRevision === g.revision;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      pendingHeld.delete(pending);
      if (voice && voice !== SILENT && !voice.ended) silence(voice);
    };
    const pending = {group, revision: groupRevision, cancel};
    function begin(lead) {
      pendingHeld.delete(pending);
      if (!current()) return;
      try {
        checkHz(target);
        voice = createInstrumentVoice({hz: target, points: null, at: context.currentTime + lead, release: null,
          definition, values, dynamic, seed, expression, busId, timing, instanceId}, group, groupRevision);
      } catch (error) {
        cancelled = true;
        onError(error);
      }
    }
    if (context?.state === 'running') begin(0);
    else {
      pendingHeld.add(pending);
      ready().then(() => begin(0.005)).catch(error => {
        pendingHeld.delete(pending);
        if (current()) { cancelled = true; onError(error); }
      });
    }
    const release = () => {
      if (!voice || voice === SILENT || !voice.handle || voice.ended) { cancel(); return; }
      if (released || cancelled) return;
      released = true;
      pendingHeld.delete(pending);
      voice.musicalReleaseAt = voice.handle.release(Math.max(context.currentTime, voice.startedAt));
      for (const s of voice.extraSources ?? []) s.stop(voice.musicalReleaseAt);
    };
    return {
      release,
      cancel,
      retuneHz(next) {
        if (!current() || released || voice?.ended || voice?.releaseAt != null) return;
        target = checkHz(next);
        if (!voice || voice === SILENT) return;
        const at = Math.max(context.currentTime, voice.startedAt);
        if (voice.handle) voice.handle.retune(target, at);
        else voice.oscillator.frequency.setTargetAtTime(target, at, 0.008);
      }
    };
  }

  /** Validate instances and warm per-context resources (wave tables, noise) before playback. */
  async function prepareInstruments(instances) {
    if (disposed) throw Error('Audio engine is disposed.');
    if (!Array.isArray(instances)) throw new TypeError('Expected an array of instrument instances.');
    const valid = instances.map(instrumentOf);
    if (context && context.state !== 'closed') {
      const r = resourcesFor(context);
      for (const {definition, values} of valid.map(i => resolveVoiceParameters(i))) {
        const registered = definition.engine === 'subtractive' ? null : findEngine(definition.engine);
        if (registered?.prepare) await registered.prepare({context, resources: r, values});
        if (definition.engine !== 'subtractive') continue;
        for (const n of activeOscillators(values)) {
          const table = waveTable(values['osc' + n + '.wave'], {pulseWidth: values['osc' + n + '.pulseWidth'], harmonics: values['osc' + n + '.harmonics']});
          if (table) r.periodicWave(table);
        }
        if (values['noise.level'] > 0) r.noiseBuffer();
      }
    }
    return {instruments: valid.length};
  }

  function getInstrumentInfo(instance) {
    const {definition, values} = resolveVoiceParameters(instrumentOf(instance));
    return {definition: {id: definition.definitionId, version: definition.version}, engine: definition.engine,
      tailSeconds: tailSecondsFor(definition, values), costPerVoice: costPerVoice(definition, values)};
  }

  /** Headroom before the output protector, in (0, 1]; default 1 leaves the output unchanged. */
  function setHeadroomGain(value) {
    if (!Number.isFinite(value) || value <= 0 || value > 1) throw new RangeError('Headroom gain must be within (0, 1].');
    if (disposed) throw Error('Audio engine is disposed.');
    headroomGain = value;
    if (output && context?.state !== 'closed') {
      if (context.state === 'running') output.gain.setTargetAtTime(0.25 * value, context.currentTime, 0.008);
      else output.gain.value = 0.25 * value;
    }
  }

  function setMasterVolume(value) {
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError('Master volume must be within [0, 1].');
    if (disposed) throw Error('Audio engine is disposed.');
    masterVolume = value;
    if (master && context?.state !== 'closed') {
      if (context.state === 'running') master.gain.setTargetAtTime(value, context.currentTime, 0.008);
      else master.gain.value = value;
    }
  }
  return {
    setMasterVolume,
    getMasterVolume: () => masterVolume,
    stopAll: stop,
    dispose,
    getStatus: () => ({state: disposed ? 'disposed' : context?.state ?? 'none',
      clockRevision, activeVoices: voices.size, maxVoices, budget, budgetUsed: usedBudget(), outputStage,
      outputStageLatencyMs: limiterLatency * 1000}),
    scheduleInstrumentVoices,
    scheduleVoiceWindow,
    reserveAudioCost,
    startInstrumentVoice,
    prepareInstruments,
    getInstrumentInfo,
    /**
     * D-025 extension points for the xensound layer (mixer, effects). `router(busId)` returns the
     * AudioNode a voice's gate connects to; Stop listeners run on Stop and on context invalidation.
     */
    setVoiceRouter(router) {
      if (router !== null && typeof router !== 'function') throw new TypeError('Voice router must be a function or null.');
      voiceRouter = router;
    },
    addStopListener(fn) {
      if (typeof fn !== 'function') throw new TypeError('Stop listener must be a function.');
      stopListeners.add(fn);
      return () => stopListeners.delete(fn);
    },
    /** The running context and the node every voice and bus feeds (before headroom and protection). */
    getMixInput: () => (context && output ? {context, node: output} : null),
    setHeadroomGain,
    getHeadroomGain: () => headroomGain,
    currentTime: () => context?.currentTime ?? null,
    /** Additional device delay for position reporting only; never changes scheduled sound. */
    setAdditionalOutputDelayMs(value) {
      if (!Number.isFinite(value) || value < 0 || value > 1000)
        throw new RangeError('Additional output delay must be 0–1000 ms.');
      if (disposed) throw Error('Audio engine is disposed.');
      additionalOutputDelayMs = value;
    },
    getAdditionalOutputDelayMs: () => additionalOutputDelayMs,
    audibleTime: () => {
      const t = audibleContextTime(context, globalThis.performance?.now?.() ?? NaN);
      return t === null ? null : Math.max(0, t - limiterLatency - additionalOutputDelayMs / 1000);
    },
    startVoiceHz,
    scheduleFrequencyVoices,
    groupRevision: groupId => groupState(checkGroup(groupId)).revision,
    prepare,
    cancelGroup,
    cancelRevision,
    getClockSnapshot,
    /** The audio device's buffering, in ms (null before audio starts). */
    outputLatency: () =>
      context && context.state !== 'closed'
        ? (latency(context.baseLatency) + latency(context.outputLatency) + limiterLatency) * 1000
        : null
  };
}

