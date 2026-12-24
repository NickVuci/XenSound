// Predictive cost timeline (audit 2026-12-13, G-0.3) against the real engine in a browser.
//
// Each fixture is played through the real engine on an OfflineAudioContext, scheduled the way XenCore's
// transport does it: every 25 ms of audio time (OfflineAudioContext.suspend), the events whose onset
// lies within the next 250 ms. After every window the engine's budgetUsed is the OVE it holds then.
//   property   at every window, and so at its peak, the engine holds no more than projectCostTimeline
//              predicts for that moment (prediction ≥ observed);
//   tightness  the predicted peak is within 10% of the observed one (the engine admits only at pump times);
//   rejection  at a budget below the peak, the engine's rejection ("needs X OVE") and the predicted
//              first crossing agree within 5%, the crossing is not predicted later than it happens, and
//              the prediction at the rejection instant is ≥ the need and within 5% of it.
// Fixtures: 114 presets with their own effects, three buses and a tempo ramp driving synced delays;
// one shared reverb used by 40 instances; the factory bank with effects off; sparse notes around
// section retirement times.
// Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium). PLAYWRIGHT_CHANNEL=chrome uses an
// installed Chrome; PLAYWRIGHT_MODULE points at a Playwright shim.
import {pathToFileURL} from 'node:url';
import {servePackage} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);
let failed = 0;

async function run(engine) {
  const channel = engine === 'chromium' ? process.env.PLAYWRIGHT_CHANNEL : undefined;
  const browser = await playwright[engine].launch({headless: true, ...(channel ? {channel} : {})});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(0);
    const base = await servePackage(page);
    return await page.evaluate(async base => {
      if (typeof OfflineAudioContext.prototype.suspend !== 'function')
        return [{name: 'skipped: this browser has no OfflineAudioContext.suspend to schedule like the transport', ok: true, value: null}];
      const {createXenAudioEngine} = await import(base + 'src/engine.mjs');
      const {offlineAdapter} = await import(base + 'src/offline.mjs');
      const X = await import(base + 'src/synthesis.mjs');
      const {instantiate, editInstance} = await import(base + 'src/instruments.mjs');
      await X.registerReferenceTone('xs.reference-tone');
      const SR = 48000, PUMP = 0.025, LOOKAHEAD = 0.25;
      const results = [];
      const check = (name, ok, value) => results.push({name, ok: !!ok, value});

      let s = 7;   // xorshift32, deterministic
      const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
      // Tempo ramp 80 → 156 → 80 bpm every 16 s; beat clocks as XenStudio builds them (0.1 s knots).
      const bpm = t => { const u = (t % 32) / 16; return u < 1 ? 80 + 76 * u : 156 - 76 * (u - 1); };
      const beatAt = (() => { const b = [0]; for (let k = 1; k <= 4000; k++) b.push(b[k - 1] + 0.1 * (bpm((k - 0.5) * 0.1) / 60)); return t => { const k = Math.floor(t / 0.1); return b[k] + (t - k * 0.1) * bpm(t) / 60; }; })();
      const clock = (from, to) => { const n = Math.min(1023, Math.ceil(Math.max(0.1, to - from) / 0.1)); const t = Array.from({length: n + 1}, (_, i) => from + (to - from) * i / n); return {t, b: t.map(beatAt)}; };
      const NOFX = {'fx.drive': 0, 'fx.chorus.mix': 0, 'fx.delay.mix': 0, 'fx.reverb.mix': 0};

      function notes({instances, count, seconds, buses = [null], maxLength = 1.5, chords = 1}) {
        const list = [];
        for (let k = 0; k < count; k++) {
          const on = rnd() * seconds, len = 0.05 + rnd() * maxLength, instrument = instances[Math.floor(rnd() * instances.length)];
          const busId = buses[Math.floor(rnd() * buses.length)];
          for (let c = 0; c < chords; c++) list.push({voiceId: 'v' + k + '.' + c, onsetAudioSeconds: on, releaseAudioSeconds: on + len,
            frequencyHz: 110 * 2 ** (rnd() * 3), dynamic: 0.02, instrument, ...(busId ? {busId} : {}),
            timing: {age: 0, projectSeconds: on, beats: clock(on, on + len + 30)}});
        }
        return list.sort((a, b) => a.onsetAudioSeconds - b.onsetAudioSeconds || (a.voiceId < b.voiceId ? -1 : 1));
      }

      // Plays `events` like the transport; returns the engine's OVE after every window, or its rejection.
      async function play(events, instances, {budget = 1e6, buses = []} = {}) {
        const end = Math.max(...events.map(e => e.releaseAudioSeconds)) + 12;
        const ctx = new OfflineAudioContext(2, Math.ceil(end * SR), SR);
        const audio = createXenAudioEngine({createContext: () => offlineAdapter(ctx), budget, maxVoices: 4096, outputLimiter: false});
        await audio.prepare();
        await audio.prepareInstruments(instances);
        const busNodes = new Map(buses.map(id => { const g = ctx.createGain(); g.connect(audio.getMixInput().node); return [id, g]; }));
        audio.setVoiceRouter(id => busNodes.get(id));
        const samples = [];
        let next = 0, rejection = null;
        const pump = () => {
          const now = ctx.currentTime, batch = [];
          while (next < events.length && events[next].onsetAudioSeconds <= now + LOOKAHEAD) batch.push(events[next++]);
          try { if (batch.length) audio.scheduleInstrumentVoices(batch, {groupId: 't'}); }
          catch (error) { rejection = {at: now, message: error.message, breakdown: error.budgetBreakdown,
            needs: Number(/needs ([\d.]+) OVE/.exec(error.message)?.[1])}; return; }
          samples.push({at: now, ove: audio.getStatus().budgetUsed});
        };
        pump();
        for (let k = 1; k * PUMP < end - 0.1; k++) ctx.suspend(k * PUMP).then(() => { if (!rejection) pump(); ctx.resume(); });
        await ctx.startRendering();
        await audio.dispose();
        return {samples, rejection};
      }

      async function compare(name, events, instances, {buses = [], budgets = []} = {}) {
        const predicted = X.projectCostTimeline(events, null, {lookahead: LOOKAHEAD, steps: true});
        const at = t => { let lo = 0, hi = predicted.steps.length - 1, v = 0; while (lo <= hi) { const m = (lo + hi) >> 1; if (predicted.steps[m].at <= t) { v = predicted.steps[m].ove; lo = m + 1; } else hi = m - 1; } return v; };
        const t0 = performance.now();
        const {samples} = await play(events, instances, {buses});
        const observed = samples.reduce((m, x) => x.ove > m.ove ? x : m, {ove: 0, at: 0});
        const worst = samples.reduce((m, x) => { const d = x.ove - at(x.at); return d > m.excess ? {excess: d, at: x.at, ove: x.ove, predicted: at(x.at)} : m; }, {excess: -Infinity});
        const value = {events: events.length, predictedPeak: +predicted.peak.ove.toFixed(2), predictedAt: +predicted.peak.at.toFixed(3),
          rackShare: +predicted.peak.rackShare.toFixed(3), observedPeak: +observed.ove.toFixed(2), observedAt: +observed.at.toFixed(3),
          ratio: +(predicted.peak.ove / observed.ove).toFixed(4), worstExcess: +worst.excess.toFixed(4), worstAt: worst.at, ms: Math.round(performance.now() - t0)};
        check(name + ': prediction >= engine at every window', worst.excess <= 1e-6, value);
        // The engine admits only at pump times, when some voices charged between pumps have already
        // ended; the continuous sweep cannot know the pump phase, so it can sit a little above.
        check(name + ': predicted peak within 10% of the observed peak', predicted.peak.ove >= observed.ove - 1e-6 && predicted.peak.ove <= 1.1 * observed.ove, value);
        for (const fraction of budgets) {
          const budget = Math.round(fraction * observed.ove);
          const {rejection} = await play(events, instances, {budget, buses});
          const over = X.projectCostTimeline(events, null, {lookahead: LOOKAHEAD, budget}).over;
          const v = {budget, needs: rejection?.needs ?? null, rejectedAt: rejection ? +rejection.at.toFixed(3) : null,
            predicted: over ? +over.ove.toFixed(2) : null, predictedAt: over ? +over.at.toFixed(3) : null,
            racks: rejection?.breakdown?.racks != null ? +rejection.breakdown.racks.toFixed(2) : null, predictedRacks: over ? +over.racks.toFixed(2) : null};
          v.error = rejection && over ? +((over.ove - rejection.needs) / rejection.needs).toFixed(4) : null;
          // The prediction at the instant the engine rejected: an upper bound of what it needed.
          v.predictedThen = rejection ? +at(rejection.at).toFixed(2) : null;
          v.errorThen = rejection ? +((v.predictedThen - rejection.needs) / rejection.needs).toFixed(4) : null;
          check(name + ': at budget ' + budget + ' the predicted crossing matches the rejection within 5%, no later',
            rejection && over && Math.abs(v.error) <= 0.05 && over.at <= rejection.at + 1e-9, v);
          check(name + ': at budget ' + budget + ' the prediction at the rejection instant is >= the need and within 5%',
            rejection && v.errorThen >= -1e-6 && v.errorThen <= 0.05, v);
        }
      }

      const presets = X.HYBRID_PRESETS;
      {
        // 114 presets, their own effects, three buses, tempo ramps.
        const instances = presets.map((p, i) => instantiate(p, {instanceId: 'p' + i}));
        const buses = ['a', 'b', 'c'];
        await compare('bank with effects', notes({instances, count: 420, seconds: 24, buses}), instances, {buses, budgets: [0.6, 0.85]});
      }
      {
        // One reverb shared by 40 instances (equal delay/reverb settings), each with its own drive.
        const base = presets.find(p => p.values['fx.reverb.mix'] > 0);
        const instances = Array.from({length: 40}, (_, i) => editInstance(instantiate(base, {instanceId: 's' + i}), {'fx.drive': i % 2 ? 0.2 : 0}));
        await compare('shared reverb', notes({instances, count: 300, seconds: 16, maxLength: 0.6}), instances, {budgets: [0.7]});
      }
      {
        // The bank without effects, in four-note chords.
        const instances = presets.map((p, i) => editInstance(instantiate(p, {instanceId: 'n' + i}), NOFX));
        await compare('bank without effects, chords', notes({instances, count: 120, seconds: 16, chords: 4}), instances, {budgets: [0.75]});
      }
      {
        // Sparse notes: sections retire and reopen between them.
        const instances = presets.filter(p => p.values['fx.reverb.mix'] > 0 || p.values['fx.delay.mix'] > 0).slice(0, 8)
          .map((p, i) => instantiate(p, {instanceId: 'r' + i}));
        await compare('sparse, sections reopen', notes({instances, count: 40, seconds: 60, maxLength: 0.3}), instances);
      }
      return results;
    }, base);
  } finally { await browser.close(); }
}

for (const engine of engines) {
  const results = await run(engine);
  for (const r of results) {
    if (!r.ok) failed++;
    console.log((r.ok ? 'PASS ' : 'FAIL ') + engine + ' ' + r.name + ': ' + JSON.stringify(r.value));
  }
}
if (failed) { console.error(failed + ' cost timeline check(s) failed.'); process.exit(1); }
console.log('Cost timeline verification passed in: ' + engines.join(', '));
