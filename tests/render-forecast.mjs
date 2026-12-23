// Predicted cost before Play (audit 2026-12-13, G-0.3 / F-08) on a dense song (fixtures/tidal-prism.mjs),
// through the playback path of the apps: soundPlayback() + XenCore's transport + the engine at XenStudio's
// budget (512 OVE). Nightly: takes minutes.
//
// The engine runs on an OfflineAudioContext and the transport's 25 ms timer is the audio clock
// (OfflineAudioContext.suspend), so each run is deterministic and schedules exactly as live playback.
//   rejection  1 651 and 399 events: the forecast's first crossing of the budget is within 5% of the
//              engine's rejection ("needs X OVE") and not later; its rack share is reported;
//   order      the forecast reaches onForecast before the first voice is scheduled;
//   bound      budget lifted: the engine's OVE after every scheduling window never exceeds the forecast
//              for that moment, so the predicted peak is >= the observed one.
// XEN_LIVE=1 adds one run in real time. That the app shows the forecast is XenStudio's own test.
// Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium). PLAYWRIGHT_CHANNEL=chrome uses an
// installed Chrome instead of Playwright's Chromium.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {servePackage} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);


async function verify(browser, log, live = !!process.env.XEN_LIVE) {
  const page = await browser.newPage();
  page.setDefaultTimeout(0);
  try {
    const results = await page.evaluate(async ({base, live}) => {
      const {createXenAudioEngine} = await import(base + 'src/engine.mjs');
      const {offlineAdapter} = await import(base + 'src/offline.mjs');
      const X = await import(base + 'src/synthesis.mjs');
      const {realizePitchContourProject} = await import('xencore/music');
      const {createXenTransport} = await import('xencore/transport');
      const {soundPlayback} = await import(base + 'src/project.mjs');
      const {buildTidalPrism} = await import(base + 'tests/fixtures/tidal-prism.mjs');
      await X.registerReferenceTone();
      const SR = 48000;

      // One run of the fixture through the app's playback path. Returns the forecast, the order of
      // forecast and scheduling, the rejection (if any) and the engine's OVE after every window.
      async function play(options, {budget = 512, seconds = 12, realtime = false} = {}) {
        const {doc, stats} = buildTidalPrism(options), project = realizePitchContourProject(doc.project);
        const ctx = realtime ? new AudioContext({latencyHint: 'interactive', sampleRate: SR}) : new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
        const audio = createXenAudioEngine({createContext: () => realtime ? ctx : offlineAdapter(ctx), budget});
        const order = [], samples = [], scheduled = [];
        let forecast = null, last = null, attempt = null;
        const schedule = audio.scheduleVoiceWindow;
        // Audio-clock times throughout; `scheduled` keeps the admitted events as the engine saw them.
        const engine = {...audio, scheduleVoiceWindow(frequency, instruments, options) {
          order.push('schedule');
          attempt = audio.currentTime();
          const tokens = schedule(frequency, instruments, options);
          scheduled.push(...frequency, ...instruments);
          samples.push({at: attempt, ove: audio.getStatus().budgetUsed});
          return tokens;
        }};
        // The transport's timer runs on the audio clock: every 25 ms of rendered audio.
        const timers = new Set();
        const setTimer = realtime ? undefined : (fn, ms) => {
          const id = {}; timers.add(id);
          ctx.suspend(ctx.currentTime + ms / 1000).then(() => { if (timers.delete(id)) fn(); ctx.resume(); });
          return id;
        };
        const transport = createXenTransport({audio: engine, groupId: 'transport', onChange: change => { last = change; },
          ...(setTimer ? {setTimer, clearTimer: id => timers.delete(id)} : {}),
          prepareRun: soundPlayback(engine, () => doc, {onForecast: f => { order.push('forecast'); forecast = f; }})});
        const t0 = performance.now();
        await transport.play(project);
        if (realtime) { while (last?.state === 'playing' && performance.now() - t0 < seconds * 1000) await new Promise(r => setTimeout(r, 50)); }
        else await ctx.startRendering();
        const ms = Math.round(performance.now() - t0);
        const error = last?.error?.message ?? null;
        transport.dispose();
        if (realtime) await ctx.close();
        await audio.dispose();
        const needs = error ? Number(/needs ([\d.]+) OVE/.exec(error)?.[1]) : null;
        return {stats, forecast, order: [...new Set(order)], samples, scheduled, error, needs, rejectedAt: error ? attempt : null, ms};
      }
      const summary = ({stats, forecast: f, order, error, needs, rejectedAt, ms}) => ({events: stats.events, seconds: +stats.seconds.toFixed(2),
        needs, engineError: error, rejectedAt: rejectedAt === null ? null : +rejectedAt.toFixed(3),
        predicted: f.over && +f.over.ove.toFixed(2), predictedAt: f.over && +f.over.at.toFixed(3), predictedRackShare: f.over && +f.over.rackShare.toFixed(3),
        predictedRacks: f.over && +f.over.racks.toFixed(2), predictedVoices: f.over && f.over.activeVoices, predictedSections: f.over && f.over.sections,
        error: needs && f.over ? +((f.over.ove - needs) / needs).toFixed(4) : null,
        peak: +f.peak.ove.toFixed(2), peakAt: +f.peak.at.toFixed(3), peakRackShare: +f.peak.rackShare.toFixed(3),
        firstStep: order[0], ms});

      const out = {};
      out.full = summary(await play({events: 1651}));
      out.reduced = summary(await play({events: 399}));
      {
        // Budget lifted: what the engine really holds through the whole song, after every window,
        // against the forecast for that moment (the admitted events on the same audio clock).
        const r = await play({events: 1651}, {budget: 1e6, seconds: 90});
        const {steps} = X.projectCostTimeline(r.scheduled, null, {lookahead: 0.25, steps: true});
        let k = -1;
        const at = t => { while (k + 1 < steps.length && steps[k + 1].at <= t) k++; return k < 0 ? 0 : steps[k].ove; };
        let observed = {ove: 0, at: 0}, worst = -Infinity, worstAt = null;
        for (const s of r.samples) {
          if (s.ove > observed.ove) observed = s;
          const d = s.ove - at(s.at);
          if (d > worst) { worst = d; worstAt = s.at; }
        }
        out.bound = {events: r.stats.events, windows: r.samples.length, finished: r.error === null, engineError: r.error,
          predictedPeak: +r.forecast.peak.ove.toFixed(2), predictedPeakAt: +r.forecast.peak.at.toFixed(3),
          observedPeak: +observed.ove.toFixed(2), observedPeakAt: +observed.at.toFixed(3),
          ratio: +(r.forecast.peak.ove / observed.ove).toFixed(4), worstExcess: +worst.toFixed(4), worstAt, ms: r.ms};
      }
      if (live) out.live = summary(await play({events: 1651}, {realtime: true, seconds: 20}));
      return out;
    }, {base: await servePackage(page), live});
    log('Cost forecast: ' + JSON.stringify(results));
    for (const key of ['full', 'reduced']) {
      const r = results[key];
      assert.ok(r.needs > 512, key + ': the engine rejects at the app budget (' + r.engineError + ')');
      assert.equal(r.firstStep, 'forecast', key + ': the forecast comes before the first scheduling window');
      assert.ok(r.predicted > 512, key + ': the forecast exceeds the budget');
      assert.ok(Math.abs(r.error) <= 0.05, key + ': forecast ' + r.predicted + ' vs engine ' + r.needs + ' OVE (within 5%)');
      assert.ok(r.predictedAt <= r.rejectedAt + 0.05 + 1e-9, key + ': the crossing is not predicted later than the rejection');
    }
    const b = results.bound;
    assert.ok(b.finished, 'budget lifted: the song plays to the end');
    assert.ok(b.worstExcess <= 1e-6, 'the engine never holds more than the forecast (worst excess ' + b.worstExcess + ' OVE at ' + b.worstAt + ' s)');
    assert.ok(b.predictedPeak >= b.observedPeak - 1e-6, 'predicted peak >= observed peak');
  } finally { await page.close(); }
}

for (const name of engines) {
  const channel = name === 'chromium' ? process.env.PLAYWRIGHT_CHANNEL : undefined;
  const browser = await playwright[name].launch({headless: true, ...(channel ? {channel} : {})});
  try { await verify(browser, (...line) => console.log(name, ...line)); } finally { await browser.close(); }
}
