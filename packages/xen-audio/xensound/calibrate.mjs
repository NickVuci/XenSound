// Device calibration probe (audit 2026-12-13, G-0.5). The OVE budget (512) was never tied to a device:
// live capacity differs by machine, browser and session (F-02). This probe measures it on the device in
// a few seconds, muted:
//   1. offline: the render cost of the probe voice on this device (µs of CPU per voice-second);
//   2. live: a muted AudioContext and the real engine; held light voices are added in doubling steps
//      (8, 16, 32 …) and each step watches the audio clock against the wall clock and, where the
//      browser has it, AudioContext.playbackStats underruns. The first step that misses deadlines ends
//      the ramp; the last stable step is the device's live capacity.
// Result: capacity in voices, in OVE (voices × the probe voice's cost) and in µs of render work per
// audio second (voices × the offline cost per voice-second). Stored locally per browser (userAgent) so
// apps can calibrate once and re-run on demand. Must start from a user gesture, like playback.
import {createXenAudioEngine} from '../index.mjs';
import {instantiate, editInstance, costPerVoice, resolveVoiceParameters} from '../sound/instrument.mjs';
import {bankEntry, HYBRID_INIT_ID} from './hybrid/bank.mjs';

export const CALIBRATION_KEY = 'xensound.calibration.v1';
const NOFX = {'fx.drive': 0, 'fx.chorus.mix': 0, 'fx.delay.mix': 0, 'fx.reverb.mix': 0, 'fx.trim': 1};
const wall = () => globalThis.performance?.now?.() ?? Date.now();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The probe voice: the init patch without effects (a light, single-oscillator hybrid voice). */
export function calibrationInstrument() {
  return editInstance(instantiate(bankEntry(HYBRID_INIT_ID).preset, {instanceId: 'xs-calibration'}), NOFX);
}

/** The stored calibration for this browser, or null (none, another browser, or no storage). */
export function loadCalibration({storage = globalThis.localStorage, userAgent = globalThis.navigator?.userAgent ?? ''} = {}) {
  try {
    const saved = JSON.parse(storage?.getItem(CALIBRATION_KEY) ?? 'null');
    return saved && saved.userAgent === userAgent && Number.isFinite(saved.capacityOVE) ? saved : null;
  } catch { return null; }
}

/**
 * calibrateDevice(options) → {capacityVoices, capacityOVE, capacityMicrosPerSecond, microsPerVoiceSecond,
 *   voiceOVE, stable, voicePool, steps, seconds, userAgent, date}
 * Two phases. Ramp: voices are added in steps (8, 16, 32 …), each watched for settleMs + measureMs,
 * until the audio clock falls behind (ratio < minClockRatio). Verify (verifyMs > 0): Chrome updates its
 * underrun counter about once a second, too slowly for short steps, so from the last step the clock
 * kept up, levels are held for verifyMs each, stepping down by halves, until one shows neither a slow
 * clock nor more than maxUnderruns underruns; then 1.5× that level is tried once. With verifyMs = 0 the
 * ramp alone decides, counting underruns per step (the audit's ceiling routine: settleMs 1200,
 * measureMs 3000, maxUnderruns 2). stable: false when not even the lowest level held.
 * Options: createContext, steps, settleMs (150), measureMs (250), verifyMs (1200), maxSeconds (8),
 * minClockRatio (0.97), maxUnderruns (1), storage (localStorage; null to skip saving), onStep(row),
 * voicePool (false: the per-node voice path; true: the voice pool, G-5.1).
 */
export async function calibrateDevice({createContext = () => new (globalThis.AudioContext || globalThis.webkitAudioContext)({latencyHint: 'interactive'}),
  steps = [8, 16, 32, 64, 128, 256, 512, 1024], settleMs = 150, measureMs = 250, verifyMs = 1200, maxSeconds = 8, minClockRatio = 0.97,
  maxUnderruns = 1, storage = globalThis.localStorage, onStep = () => {}, voicePool = false} = {}) {
  const started = wall();
  const instrument = calibrationInstrument();
  const {definition, values} = resolveVoiceParameters(instrument), voiceOVE = costPerVoice(definition, values);
  const microsPerVoiceSecond = await offlineCost(instrument);
  const context = createContext();
  const audio = createXenAudioEngine({createContext: () => context, budget: 1e6, maxVoices: 4096, outputLimiter: false, voicePool});
  const rows = [], tokens = [];
  let capacity = 0, made = 0;
  const elapsed = () => (wall() - started) / 1000;
  try {
    await audio.prepare({retryResume: true});
    audio.setMasterVolume(0);
    await audio.prepareInstruments([instrument]);
    // The audio clock can stand still for a moment after resume while the device starts (the first
    // reference-laptop run measured a clock ratio of 0 and read 3 voices). Wait until it runs.
    for (let i = 0, t0 = audio.currentTime(); i < 40; i++) {
      await sleep(50);
      if (audio.currentTime() - t0 > 0.1) break;
    }
    const stats = () => { try { const s = (context.raw ?? context).playbackStats; return Number.isFinite(s?.underrunEvents) ? s.underrunEvents : null; } catch { return null; } };
    const level = n => {
      if (n > tokens.length) {
        const now = audio.currentTime(), add = [];
        for (let k = tokens.length; k < n; k++) add.push({voiceId: 'c' + (made++), onsetAudioSeconds: now + 0.02, releaseAudioSeconds: now + 3600,
          frequencyHz: 110 * 2 ** ((k % 37) / 12), dynamic: 0.01, instrument});
        tokens.push(...audio.scheduleInstrumentVoices(add, {groupId: 'xs-calibration'}));
      } else while (tokens.length > n) tokens.pop().cancel();
    };
    const watch = async (n, settle, measure, phase, countUnderruns) => {
      level(n);
      await sleep(settle);
      const u0 = stats(), w0 = wall(), a0 = audio.currentTime();
      await sleep(measure);
      const ratio = (audio.currentTime() - a0) / ((wall() - w0) / 1000), u1 = stats();
      const underruns = u0 === null || u1 === null ? null : u1 - u0;
      const ok = ratio >= minClockRatio && (!countUnderruns || (underruns ?? 0) <= maxUnderruns);
      const row = {phase, voices: n, clockRatio: Math.round(ratio * 1e4) / 1e4, underruns, stable: ok};
      rows.push(row); onStep(row);
      return ok;
    };
    let ramped = 0, failedAt = null;
    for (const target of steps) {
      if (elapsed() + (settleMs + measureMs) / 1000 > maxSeconds) break;
      if (!(await watch(target, settleMs, measureMs, 'ramp', verifyMs === 0))) { failedAt = target; break; }
      ramped = target;
    }
    if (verifyMs === 0) capacity = ramped;
    else {
      // Step down by halves from the last level the clock kept up with, holding each long enough for
      // the underrun counter.
      for (let n = ramped || Math.floor(steps[0] / 2); n >= 1; n = Math.floor(n / 2)) {
        if (await watch(n, 300, verifyMs, 'verify', true)) { capacity = n; break; }
        failedAt = n;
        if (elapsed() > maxSeconds + 6) break;
      }
      // One finer step: 1.5× the verified level, when that lies below the first failure.
      const finer = Math.round(capacity * 1.5);
      if (capacity && (failedAt === null || finer < failedAt) && await watch(finer, 300, verifyMs, 'verify', true)) capacity = finer;
    }
  } finally {
    try { audio.cancelGroup('xs-calibration'); } catch {}
    await audio.dispose();
  }
  const stable = capacity > 0;
  const capacityVoices = stable ? capacity : Math.max(1, Math.floor(steps[0] / 2));
  const result = {capacityVoices, capacityOVE: round(capacityVoices * voiceOVE), capacityMicrosPerSecond: Math.round(capacityVoices * microsPerVoiceSecond),
    microsPerVoiceSecond: round(microsPerVoiceSecond), voiceOVE: round(voiceOVE), stable, voicePool,
    steps: rows, seconds: round(elapsed()), userAgent: globalThis.navigator?.userAgent ?? '', date: new Date().toISOString()};
  try { storage?.setItem(CALIBRATION_KEY, JSON.stringify(result)); } catch { /* private mode, quota: not stored */ }
  return result;
}
const round = x => Math.round(x * 100) / 100;

// CPU per probe voice-second on this device: 32 voices for 0.5 s offline, minus an empty render.
async function offlineCost(instrument, voices = 32, seconds = 0.5) {
  const {offlineAdapter} = await import('../offline-context.mjs');
  const SR = 48000;
  const run = async n => {
    const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
    const audio = createXenAudioEngine({createContext: () => offlineAdapter(ctx), budget: 1e6, maxVoices: 4096, outputLimiter: false});
    await audio.prepare();
    await audio.prepareInstruments([instrument]);
    if (n) audio.scheduleInstrumentVoices(Array.from({length: n}, (_, k) => ({voiceId: 'o' + k, onsetAudioSeconds: 0, releaseAudioSeconds: seconds * 2,
      frequencyHz: 110 * 2 ** ((k % 37) / 12), dynamic: 0.01, instrument})), {groupId: 'o'});
    const t = wall();
    await ctx.startRendering();
    const ms = wall() - t;
    await audio.dispose();
    return ms;
  };
  await run(voices);   // warm-up (worklet compile, JIT)
  const empty = await run(0), full = await run(voices);
  return Math.max(0, full - empty) * 1000 / (voices * seconds);
}
