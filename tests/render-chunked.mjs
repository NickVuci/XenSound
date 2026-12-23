// Chunked offline scheduling (audit 2026-12-13, G-1.1) in real browsers: render({window}) gives the
// same PCM as scheduling every note before rendering (within float summation order, D-019), keeps
// only the voices near the render position alive (a few dozen, not all 300), and is faster on a
// dense song. Racks are built when their first voice is scheduled, as in playback; reverb and delay
// racks are time-invariant, so the song with reverb racks matches too. (A chorus LFO starts when its
// rack is built, so chorus patches can differ in LFO phase from an upfront render: not tested here.)
// Stage 1, 1.1: a render waits for its voices' audio processors before it resumes (processorsReady), so
// repeated chunked renders are identical, and a voice that starts after its onset is an error.
// Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium). PLAYWRIGHT_CHANNEL=chrome uses
// an installed Chrome instead of Playwright's Chromium.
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
    const base = await servePackage(page);
    return await page.evaluate(async base => {
      const {createOfflineRender, renderOffline, eventsInWindow} = await import(base + 'src/offline.mjs');
      const X = await import(base + 'src/synthesis.mjs');
      const {instantiate} = await import(base + 'src/instruments.mjs');
      const results = [];
      const check = (name, ok, value) => results.push({name, ok: !!ok, value});
      const maxDiff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; };
      const rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);
      const hasFx = e => Object.entries(e.preset.values).some(([k, v]) => (k === 'fx.reverb.mix' || k === 'fx.delay.mix' || k === 'fx.chorus.mix') && v > 0);
      const make = (entry, id) => instantiate({definition: {id: 'xs.hybrid', version: 1}, values: entry.preset.values}, {instanceId: id});
      const dry = X.HYBRID_BANK.filter(e => !hasFx(e)).slice(0, 3).map((e, i) => make(e, 'dry' + i));
      const wet = X.HYBRID_BANK.filter(e => e.preset.values['fx.reverb.mix'] > 0 && !(e.preset.values['fx.chorus.mix'] > 0)).slice(0, 2).map((e, i) => make(e, 'wet' + i));
      // A dense song: 8 notes at a time, 0.4 s each, a new note every 0.05 s.
      const song = (instruments, notes) => Array.from({length: notes}, (_, i) => ({
        voiceId: 'n' + i, onsetAudioSeconds: 0.05 + i * 0.05, releaseAudioSeconds: 0.45 + i * 0.05,
        frequencyHz: 110 * 2 ** ((i * 7 % 24) / 12), dynamic: 0.14, instrument: instruments[i % instruments.length]}));
      async function render(events, seconds, chunked) {
        const r = await createOfflineRender({seconds, channels: 2});
        await r.engine.prepareInstruments([...new Set(events.map(e => e.instrument))]);
        let windows = 0, peakVoices = 0;
        const t0 = performance.now();
        const out = chunked
          ? await r.render({window(from, to, engine) {
            windows++;
            peakVoices = Math.max(peakVoices, engine.getStatus().activeVoices);
            engine.scheduleInstrumentVoices(eventsInWindow(events, from, to, {sorted: true}), {groupId: 'export'});
          }})
          : (r.engine.scheduleInstrumentVoices(events, {groupId: 'export'}), await r.render());
        return {...out, ms: performance.now() - t0, windows, peakVoices};
      }

      const hasSuspend = typeof OfflineAudioContext.prototype.suspend === 'function';
      {
        const events = song(dry, 300), seconds = 0.6 + 300 * 0.05;
        const up = await render(events, seconds, false), ch = await render(events, seconds, true);
        const d = Math.max(maxDiff(up.channels[0], ch.channels[0]), maxDiff(up.channels[1], ch.channels[1]));
        check('chunked = upfront on a dry song (<= 1e-6)', d <= 1e-6 && rms(up.channels[0]) > 1e-3, {maxDiff: d, rms: rms(up.channels[0])});
        check('chunked: one window per second, few voices alive at a time', hasSuspend ? ch.windows === Math.ceil(seconds) && ch.peakVoices <= 40 : ch.windows === 1,
          {windows: ch.windows, peakVoices: ch.peakVoices, suspend: hasSuspend});
        check('chunked is faster than upfront on a dense song', !hasSuspend || ch.ms < up.ms, {upfrontMs: Math.round(up.ms), chunkedMs: Math.round(ch.ms)});
        let again = 0;
        for (let i = 0; i < 3; i++) {
          const next = await render(events, seconds, true);
          again = Math.max(again, maxDiff(ch.channels[0], next.channels[0]), maxDiff(ch.channels[1], next.channels[1]));
        }
        check('chunked renders are repeatable: three more equal the first (<= 1e-6)', again <= 1e-6, {maxDiff: again});
      }
      {
        // Voices scheduled before rendering announce their processors; processorsReady resolves true
        // (where the browser delivers the announcements; elsewhere false after its timeout).
        const r = await createOfflineRender({seconds: 1});
        await r.engine.prepareInstruments(dry);
        r.engine.scheduleInstrumentVoices(song(dry, 12), {groupId: 'g'});
        const t0 = performance.now(), ready = await r.engine.processorsReady();
        const chromium = /Chrome\//.test(navigator.userAgent);
        check('processorsReady() resolves once the voices are constructed', chromium ? ready === true : typeof ready === 'boolean',
          {ready, ms: Math.round(performance.now() - t0)});
        // A voice whose processor starts after its onset frame is an error, not a silently late note:
        // the engine is told the time is 0 (clock) while the render is suspended at 1 s, so a note at
        // 0.3 s is created after its onset.
        if (hasSuspend) {
          const late = await createOfflineRender({seconds: 2, clock: () => 0});
          await late.engine.prepareInstruments(dry);
          let scheduled = false;
          const error = await late.render({chunkSeconds: 1, window(from, to, engine) {
            if (from < 1 || scheduled) return;
            scheduled = true;
            engine.scheduleInstrumentVoices([{voiceId: 'late', onsetAudioSeconds: 0.3, releaseAudioSeconds: 1.8, frequencyHz: 220, dynamic: 0.14, instrument: dry[0]}], {groupId: 'g'});
          }}).then(() => null, e => e);
          check('a voice that starts after its onset in an offline render is reported', scheduled && /after its onset in an offline render/.test(String(error)), String(error));
        }
      }
      if (wet.length) {
        const events = song(wet, 120), seconds = 0.6 + 120 * 0.05 + 3;
        const up = await render(events, seconds, false), ch = await render(events, seconds, true);
        const d = maxDiff(up.channels[0], ch.channels[0]), ratio = rms(ch.channels[0]) / rms(up.channels[0]);
        check('chunked = upfront with reverb racks (<= 1e-6, same level)', Math.abs(20 * Math.log10(ratio)) < 0.01 && d <= 1e-6,
          {maxDiff: d, levelDb: 20 * Math.log10(ratio)});
      }
      {
        // G-1.4: a synced delay on a tempo ramp (80 bpm + 4 bpm/s), notes 3 s apart so the rack goes
        // idle and chunked export rebuilds it. The delay follows the tempo map, so the two agree.
        const base = X.HYBRID_BANK.find(e => !hasFx(e)).preset.values;
        const echo = instantiate({definition: {id: 'xs.hybrid', version: 1}, values: {...base, 'fx.delay.mix': 0.5, 'fx.delay.sync': '1/2', 'fx.delay.feedback': 0}}, {instanceId: 'echo'});
        const seconds = 23, t = Array.from({length: seconds * 10 + 31}, (_, i) => i / 10), beats = {t, b: t.map(x => (80 * x + 2 * x * x) / 60)};
        const events = Array.from({length: 7}, (_, i) => ({voiceId: 'd' + i, onsetAudioSeconds: 0.2 + 3 * i, releaseAudioSeconds: 0.5 + 3 * i,
          frequencyHz: 330, dynamic: 0.14, instrument: echo, timing: {age: 0, projectSeconds: 0.2 + 3 * i, beats}}));
        const up = await render(events, seconds, false), ch = await render(events, seconds, true);
        const d = maxDiff(up.channels[0], ch.channels[0]);
        check('synced delay on a tempo ramp: chunked (racks rebuilt after gaps) = upfront (<= 1e-4)', d <= 1e-4 && rms(up.channels[0]) > 1e-3, {maxDiff: d, rms: rms(up.channels[0])});
      }
      {
        const events = song(dry, 20);
        const r = await renderOffline({seconds: 2, schedule: engine => engine.prepareInstruments(dry), scheduleWindow: (from, to, engine) => engine.scheduleInstrumentVoices(eventsInWindow(events, from, to), {groupId: 'g'}),
          engineOptions: {}, chunkSeconds: 0.5}).catch(e => e);
        check('renderOffline({scheduleWindow}) renders', !(r instanceof Error) && rms(r.channels[0]) > 1e-3, r instanceof Error ? String(r) : rms(r.channels[0]));
        const failing = await createOfflineRender({seconds: 2});
        const error = await failing.render({window(from) { if (from > 0) throw new Error('window failed'); }}).then(() => null, e => e);
        check('an error in a later window rejects render()', !hasSuspend || /window failed/.test(String(error)), String(error));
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
if (failed) { console.error(failed + ' chunked-render check(s) failed.'); process.exit(1); }
console.log('Chunked offline render verification passed in: ' + engines.join(', '));
