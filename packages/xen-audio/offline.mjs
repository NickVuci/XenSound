// Public entry point: offline rendering through the real engine (exports, previews, measurements).
// Apps import XenSound only through index.mjs, instruments.mjs, synthesis.mjs, offline.mjs and
// analysis.mjs; every other file is internal and may change without notice (tests/api.test.mjs).
import {createXenAudioEngine} from './index.mjs';
import {offlineAdapter} from './offline-context.mjs';
import {checkLimiterOptions, limiterLatencyFrames} from './limiter.mjs';
export {offlineAdapter};

/**
 * Render `seconds` of audio offline through the whole engine and return it aligned to the audio clock.
 *
 * schedule(engine) receives a prepared engine (prepareInstruments, scheduleInstrumentVoices, a mixer,
 * ...) and may be async. The output stage (look-ahead limiter, then protector) runs as in live
 * playback, so an export sounds like playback; its delay is removed, so time t in the result is audio
 * time t. Pass engineOptions.outputLimiter = false to measure an instrument without the output stage.
 *
 * Returns {channels: Float32Array[], sampleRate, status} where status is the engine's getStatus().
 */
export async function renderOffline({seconds, schedule, sampleRate = 48000, channels = 2, engineOptions = {}}) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) throw new RangeError('seconds must be within (0, 3600].');
  if (typeof schedule !== 'function') throw new TypeError('schedule(engine) is required.');
  if (![1, 2].includes(channels)) throw new RangeError('channels must be 1 or 2.');
  const limiter = checkLimiterOptions(engineOptions.outputLimiter);
  const pad = limiter ? limiterLatencyFrames(limiter, sampleRate) : 0;
  const length = Math.ceil(seconds * sampleRate);
  const ctx = new OfflineAudioContext(channels, length + pad, sampleRate);
  const errors = [];
  const engine = createXenAudioEngine({maxVoices: 4096, budget: 1e6, ...engineOptions, createContext: () => offlineAdapter(ctx),
    onError: error => { errors.push(error); engineOptions.onError?.(error); }});
  await engine.prepare();
  await schedule(engine);
  const status = engine.getStatus();
  const shift = Math.round(status.outputStageLatencyMs * sampleRate / 1000);
  const buffer = await ctx.startRendering();
  if (errors.length) throw errors[0] instanceof Error ? errors[0] : new Error(String(errors[0]));
  const out = [];
  for (let c = 0; c < channels; c++) out.push(buffer.getChannelData(c).slice(shift, shift + length));
  return {channels: out, sampleRate, status};
}
