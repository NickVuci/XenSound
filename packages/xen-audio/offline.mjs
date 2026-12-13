// Public entry point: offline rendering through the real engine (exports, previews, measurements).
// Apps import XenSound only through index.mjs, instruments.mjs, synthesis.mjs, offline.mjs and
// analysis.mjs; every other file is internal and may change without notice (tests/api.test.mjs).
import {createXenAudioEngine} from './index.mjs';
import {offlineAdapter} from './offline-context.mjs';
import {checkLimiterOptions, limiterLatencyFrames} from './limiter.mjs';
export {offlineAdapter};

/**
 * An engine on an OfflineAudioContext, for renders that need control between scheduling calls
 * (transport tests, clock-shifted Stop). Schedule on `engine`, then `await render()`.
 *
 * The output stage (look-ahead limiter, then protector) runs as in live playback, so a render sounds
 * like playback; render() removes its delay, so time t in the result is audio time t. Pass
 * engineOptions.outputLimiter = false to measure an instrument without the output stage. `clock`
 * (optional) replaces the engine's view of currentTime before rendering starts, for browsers without
 * OfflineAudioContext.suspend().
 *
 * render() resolves {channels: Float32Array[], sampleRate, status}; it rejects with the first error
 * the engine reported.
 */
export async function createOfflineRender({seconds, sampleRate = 48000, channels = 2, engineOptions = {}, clock} = {}) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) throw new RangeError('seconds must be within (0, 3600].');
  if (![1, 2].includes(channels)) throw new RangeError('channels must be 1 or 2.');
  if (clock !== undefined && typeof clock !== 'function') throw new TypeError('clock must be a function returning audio seconds.');
  const limiter = checkLimiterOptions(engineOptions.outputLimiter);
  const pad = limiter ? limiterLatencyFrames(limiter, sampleRate) : 0;
  const length = Math.ceil(seconds * sampleRate);
  const context = new OfflineAudioContext(channels, length + pad, sampleRate);
  const adapter = offlineAdapter(context);
  if (clock) Object.defineProperty(adapter, 'currentTime', {get: clock});
  const errors = [];
  const engine = createXenAudioEngine({maxVoices: 4096, budget: 1e6, ...engineOptions, createContext: () => adapter,
    onError: error => { errors.push(error); engineOptions.onError?.(error); }});
  await engine.prepare();
  return {engine, context, async render() {
    const status = engine.getStatus();
    const shift = Math.round(status.outputStageLatencyMs * sampleRate / 1000);
    const buffer = await context.startRendering();
    if (errors.length) throw errors[0] instanceof Error ? errors[0] : new Error(String(errors[0]));
    const out = [];
    for (let c = 0; c < channels; c++) out.push(buffer.getChannelData(c).slice(shift, shift + length));
    return {channels: out, sampleRate, status};
  }};
}

/**
 * Render `seconds` of audio offline through the whole engine and return it aligned to the audio clock
 * (see createOfflineRender). schedule(engine) receives the prepared engine and may be async.
 */
export async function renderOffline({seconds, schedule, sampleRate = 48000, channels = 2, engineOptions = {}}) {
  if (typeof schedule !== 'function') throw new TypeError('schedule(engine) is required.');
  const r = await createOfflineRender({seconds, sampleRate, channels, engineOptions});
  await schedule(r.engine);
  return r.render();
}
