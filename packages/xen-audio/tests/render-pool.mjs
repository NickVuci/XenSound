// Voice pool (audit 2026-12-13, G-5.1) in a real browser. The same notes through per-node voices and
// through the pool (createXenAudioEngine({voicePool: 'always'}), which pools offline too) must sound the same: every hybrid source
// type, mono and stereo patches, pitch glides, effects sections and buses, upfront and chunked
// scheduling. Cancellation (the shell's 60 ms fade) is checked live. Budget accounting returns to 0, and
// offline cost per voice is measured for both paths.
// Browsers: XEN_BROWSERS (default chromium); PLAYWRIGHT_CHANNEL=chrome; PLAYWRIGHT_MODULE shim.
import {pathToFileURL} from 'node:url';
import {servePackage} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href) : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);
let failed = 0;
for (const engine of engines) {
  const channel = engine === 'chromium' ? process.env.PLAYWRIGHT_CHANNEL : undefined;
  const browser = await playwright[engine].launch({headless: true, ...(channel ? {channel} : {}),
    ...(engine === 'chromium' ? {args: ['--autoplay-policy=no-user-gesture-required']} : {})});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(0);
    const base = await servePackage(page);
    const results = await page.evaluate(async base => {
      const {createOfflineRender, eventsInWindow} = await import(base + 'offline.mjs');
      const X = await import(base + 'synthesis.mjs');
      const {instantiate} = await import(base + 'instruments.mjs');
      await X.registerReferenceTone('xs.reference-tone');
      const out = [];
      const check = (name, ok, value) => out.push({name, ok: !!ok, value});
      const maxDiff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; };
      const peak = a => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
      // One preset of each kind: wavetable unison (stereo), additive, PM, sample, and one with effects.
      const kinds = ['xss.init', 'xss.pad-warm', 'xs.additive-harmonic', 'xs.pm-keys', 'xs.sample-reference', 'xss.vowel-glass'];
      const presets = kinds.map(id => X.HYBRID_PRESETS.find(p => p.presetId === id)).filter(Boolean);
      const instances = presets.map((p, i) => instantiate(p, {instanceId: 'p' + i}));
      let s = 3; const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
      const events = Array.from({length: 48}, (_, k) => {
        const on = 0.05 + rnd() * 3, len = 0.1 + rnd() * 0.8, hz = 110 * 2 ** (rnd() * 3), glide = rnd() < 0.4;
        return {voiceId: 'v' + k, onsetAudioSeconds: on, releaseAudioSeconds: on + len, instrument: instances[k % instances.length], dynamic: 0.03,
          ...(k % 3 === 0 ? {busId: 'b' + (k % 2)} : {}),
          ...(glide ? {pitchCurve: [{offsetSeconds: 0, hz}, {offsetSeconds: len / 2, hz: hz * 1.5}, {offsetSeconds: len, hz: hz * 0.75}]} : {frequencyHz: hz})};
      }).sort((a, b) => a.onsetAudioSeconds - b.onsetAudioSeconds);
      async function render(voicePool, {chunked = false, cancelAt = null, list = events} = {}) {
        const r = await createOfflineRender({seconds: 6, channels: 2, engineOptions: {outputLimiter: false, voicePool}});
        await r.engine.prepareInstruments(instances);
        const buses = {b0: r.context.createGain(), b1: r.context.createGain()};
        for (const b of Object.values(buses)) b.connect(r.engine.getMixInput().node);
        r.engine.setVoiceRouter(id => buses[id]);
        if (cancelAt !== null) r.context.suspend(cancelAt).then(() => { r.engine.cancelGroup('g'); r.context.resume(); });
        const rendered = chunked
          ? await r.render({window: (from, to, e) => { const part = eventsInWindow(list, from, to, {sorted: true}); if (part.length) e.scheduleInstrumentVoices(part, {groupId: 'g'}); }, chunkSeconds: 0.5})
          : (r.engine.scheduleInstrumentVoices(list, {groupId: 'g'}), await r.render());
        await new Promise(ok => setTimeout(ok, 50));   // let the pools' last 'ended' messages arrive
        return {channels: rendered.channels, status: r.engine.getStatus()};
      }
      const compare = (a, b) => Math.max(maxDiff(a.channels[0], b.channels[0]), maxDiff(a.channels[1], b.channels[1]));
      const POOL = 'always';
      // Notes without pitch glides first: everything but the frequency automation.
      const still = events.filter(e => !e.pitchCurve);
      const nodesS = await render(false, {list: still}), poolS = await render(POOL, {list: still});
      check('pool = per-node voices, notes without glides (<= 1e-4)', compare(nodesS, poolS) <= 1e-4 && peak(nodesS.channels[0]) > 1e-3,
        {notes: still.length, maxDiff: compare(nodesS, poolS)});
      // With glides: the pool computes the exponential law (D-009) itself; per-node voices use the
      // browser's exponentialRampToValueAtTime. Chromium and WebKit agree with the law to ~1e-5;
      // Firefox's ramps differ (3.9e-3 here, while notes without glides match to 7e-6), so there the
      // comparison is reported, not required.
      const firefox = /Firefox\//.test(navigator.userAgent), limit = firefox ? Infinity : 1e-4, note = firefox ? ' (Firefox: reported only)' : ' (<= 1e-4)';
      const nodes = await render(false), pool = await render(POOL);
      check('pool = per-node voices with glides, upfront' + note, compare(nodes, pool) <= limit && peak(nodes.channels[0]) > 1e-3,
        {maxDiff: compare(nodes, pool), peak: peak(nodes.channels[0])});
      const nodesC = await render(false, {chunked: true}), poolC = await render(POOL, {chunked: true});
      check('pool = per-node voices with glides, chunked scheduling' + note, compare(nodesC, poolC) <= limit, {maxDiff: compare(nodesC, poolC)});
      check('pooled voices release their cost when they end', pool.status.budgetBreakdown.voices === 0, pool.status.budgetBreakdown);
      // Offline cost per voice-second: 64 held voices of one light and one heavy preset, 4 s.
      const cost = [];
      for (const id of ['xss.init', 'xss.lead-saw', 'xs.pm-keys']) {
        const p = X.HYBRID_PRESETS.find(x => x.presetId === id); if (!p) continue;
        const inst = instantiate(p, {instanceId: 'c'});
        const time = async (voicePool, n) => {
          const r = await createOfflineRender({seconds: 4, channels: 2, engineOptions: {outputLimiter: false, voicePool: voicePool && POOL}});
          await r.engine.prepareInstruments([inst]);
          if (n) r.engine.scheduleInstrumentVoices(Array.from({length: n}, (_, k) => ({voiceId: 'c' + k, onsetAudioSeconds: 0, releaseAudioSeconds: 3.9,
            frequencyHz: 110 * 2 ** ((k % 24) / 12), dynamic: 0.01, instrument: inst})), {groupId: 'c'});
          const t = performance.now(); await r.render(); return performance.now() - t;
        };
        const med = async f => { const xs = []; for (let i = 0; i < 3; i++) xs.push(await f()); return xs.sort((a, b) => a - b)[1]; };
        await time(true, 8); await time(false, 8);   // warm up
        const empty = await med(() => time(false, 0)), nodeMs = await med(() => time(false, 64)), poolMs = await med(() => time(true, 64));
        cost.push({id, nodeUsPerVoiceSecond: Math.round((nodeMs - empty) * 1000 / 256), poolUsPerVoiceSecond: Math.round((poolMs - empty) * 1000 / 256),
          ratio: +((poolMs - empty) / (nodeMs - empty)).toFixed(3)});
      }
      check('offline cost per voice, pool vs per-node (measured)', true, cost);
      return out;
    }, base);
    // Cancellation needs messages delivered while the audio runs: offline renders deliver them late
    // (why voicePool: true pools only live). Live, after a click (WebKit starts audio only after a user
    // gesture), cancelled pooled voices must stop and release their cost.
    const live = async () => { await page.mouse.click(5, 5); return page.evaluate(async base => {
      const X = await import(base + 'synthesis.mjs');
      const {instantiate} = await import(base + 'instruments.mjs');
      const {createXenAudioEngine} = await import(base + 'index.mjs');
      const instances = ['xss.init', 'xss.pad-warm', 'xs.pm-keys'].map((id, i) => instantiate(X.HYBRID_PRESETS.find(p => p.presetId === id), {instanceId: 'l' + i}));
      const ctx = new AudioContext();
      const audio = createXenAudioEngine({createContext: () => ctx, voicePool: true, outputLimiter: false});
      try {
        await audio.prepare({retryResume: true}); audio.setMasterVolume(0);
        await audio.prepareInstruments(instances);
        const now = audio.currentTime();
        audio.scheduleInstrumentVoices(Array.from({length: 24}, (_, k) => ({voiceId: 'l' + k, onsetAudioSeconds: now + 0.1 + 0.02 * k, releaseAudioSeconds: now + 30,
          frequencyHz: 220 + k, dynamic: 0.01, instrument: instances[k % 3]})), {groupId: 'live'});
        await new Promise(ok => setTimeout(ok, 400));
        const before = audio.getStatus();
        audio.cancelGroup('live');
        await new Promise(ok => setTimeout(ok, 600));
        const after = audio.getStatus();
        return {name: 'live: cancelled pooled voices fade, end and release their cost', ok: before.activeVoices === 24 && before.budgetBreakdown.voices > 0 &&
          after.activeVoices === 0 && after.budgetBreakdown.voices === 0, value: {before: before.activeVoices, after: after.activeVoices, ove: after.budgetBreakdown.voices}};
      } finally { await audio.dispose(); }
    }, base); };
    try { results.push(await live()); }
    catch (error) { console.log('live check: ' + error.message.split('\n')[0] + '; retrying once'); results.push(await live()); }
    for (const r of results) { if (!r.ok) failed++; console.log((r.ok ? 'PASS ' : 'FAIL ') + engine + ' ' + r.name + ': ' + JSON.stringify(r.value)); }
  } finally { await browser.close(); }
}
if (failed) { console.error(failed + ' voice pool check(s) failed.'); process.exit(1); }
console.log('Voice pool verification passed in: ' + engines.join(', '));
