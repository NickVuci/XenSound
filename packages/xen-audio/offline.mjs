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
 *
 * Chunked scheduling (G-1.1): render({window, chunkSeconds = 1, leadSeconds = 0.25}) calls
 * window(fromSeconds, toSeconds, engine) once per chunk, and the caller schedules the events whose
 * onset lies in [fromSeconds, toSeconds). The first call, before rendering, covers
 * [0, chunkSeconds + leadSeconds); each later call runs while the render is suspended at a chunk
 * boundary t and covers [t + leadSeconds, t + chunkSeconds + leadSeconds). Voices then exist only
 * near their notes, so a render costs O(notes) instead of O(notes × song length), with the same
 * output up to float summation order (D-019). Where OfflineAudioContext.suspend() is missing,
 * window(0, Infinity, engine) runs once before rendering (upfront scheduling).
 *
 * Before rendering starts and before each resume, the render waits for the audio processors of the
 * voices just scheduled to be constructed (engine.processorsReady()): offline rendering runs far
 * faster than real time, so leadSeconds is only milliseconds of wall time (Stage 1, 1.1).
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
  async function scheduleChunked(window, chunkSeconds, leadSeconds) {
    if (typeof window !== 'function') throw new TypeError('window(fromSeconds, toSeconds, engine) must be a function.');
    if (!Number.isFinite(chunkSeconds) || chunkSeconds < 0.05 || chunkSeconds > 60) throw new RangeError('chunkSeconds must be within [0.05, 60].');
    if (!Number.isFinite(leadSeconds) || leadSeconds < 0 || leadSeconds > 10) throw new RangeError('leadSeconds must be within [0, 10].');
    if (typeof context.suspend !== 'function') { await window(0, Infinity, engine); return; }
    const end = context.length / sampleRate;
    await window(0, chunkSeconds + leadSeconds, engine);
    const arm = k => {
      const t = k * chunkSeconds;
      if (t >= end) return;
      context.suspend(t).then(async () => {
        try {
          if (!errors.length) {
            await window(t + leadSeconds, (k + 1) * chunkSeconds + leadSeconds, engine);
            await engine.processorsReady();
          }
          arm(k + 1);
        } catch (error) { errors.push(error); }
        await context.resume();
      }, error => { errors.push(error); });
    };
    arm(1);
  }
  return {engine, context, async render({window, chunkSeconds = 1, leadSeconds = 0.25} = {}) {
    if (window !== undefined) await scheduleChunked(window, chunkSeconds, leadSeconds);
    await engine.processorsReady();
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
 * (see createOfflineRender). schedule(engine) receives the prepared engine and may be async. Give
 * scheduleWindow(fromSeconds, toSeconds, engine) instead (or as well) for chunked scheduling, which
 * dense songs need: see render({window}) above.
 */
export async function renderOffline({seconds, schedule, scheduleWindow, chunkSeconds, leadSeconds, sampleRate = 48000, channels = 2, engineOptions = {}}) {
  if (typeof schedule !== 'function' && typeof scheduleWindow !== 'function')
    throw new TypeError('schedule(engine) or scheduleWindow(fromSeconds, toSeconds, engine) is required.');
  const r = await createOfflineRender({seconds, sampleRate, channels, engineOptions});
  if (schedule) await schedule(r.engine);
  return r.render(scheduleWindow ? {window: scheduleWindow, chunkSeconds, leadSeconds} : undefined);
}

/**
 * The events whose onset lies in [fromSeconds, toSeconds), for a scheduleWindow callback. With a sorted
 * list (by onsetAudioSeconds) pass {sorted: true} to use binary search.
 */
export function eventsInWindow(events, fromSeconds, toSeconds, {sorted = false} = {}) {
  if (!Array.isArray(events)) throw new TypeError('Expected an array of events.');
  if (!sorted) return events.filter(e => e.onsetAudioSeconds >= fromSeconds && e.onsetAudioSeconds < toSeconds);
  const first = t => { let lo = 0, hi = events.length; while (lo < hi) { const m = (lo + hi) >> 1; if (events[m].onsetAudioSeconds < t) lo = m + 1; else hi = m; } return lo; };
  return events.slice(first(fromSeconds), first(toSeconds));
}
