// Performance benchmark for CI (audit 2026-12-13, G-0.4). Offline Web Audio in a real browser, every
// figure relative to one basic oscillator voice measured in the same session (1 OVE), so a faster or
// slower machine cancels out and runs can be compared across nights.
//   presets   every factory preset: 16 voices × 1 s, no effects, measured OVE per voice
//   fx        effects stages: drive, chorus, delay, reverb 2 s (OVE per rack)
//   pool      voice pool vs per-node voices, 64 voices of two presets (cost ratio)
//   export    500 notes, chunked offline render: real-time factor (absolute; reported, not gated)
// Usage: node bench/perf.mjs [--browser chromium|firefox] [--only id,id] [--out file.json]
// PLAYWRIGHT_CHANNEL=chrome uses an installed Chrome (chromium only).
import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {servePackage} from '../tests/serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href) : await import('playwright');
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const engineName = arg('--browser') ?? 'chromium', out = arg('--out'), only = arg('--only')?.split(',') ?? null;
const channel = engineName === 'chromium' ? process.env.PLAYWRIGHT_CHANNEL : undefined;

export async function runPerf({engine = engineName, only: ids = only, trials = 3} = {}) {
  const browser = await playwright[engine].launch({headless: true, ...(channel ? {channel} : {})});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(0);
    const base = await servePackage(page);
    return await page.evaluate(async ({base, ids, trials}) => {
      const {createOfflineRender, eventsInWindow} = await import(base + 'offline.mjs');
      const X = await import(base + 'synthesis.mjs');
      const {instantiate, editInstance} = await import(base + 'instruments.mjs');
      const {buildRack} = await import(base + 'xensound/hybrid/fx.mjs');
      await X.registerReferenceTone('xs.reference-tone');
      const SR = 48000, median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
      const NOFX = {'fx.drive': 0, 'fx.chorus.mix': 0, 'fx.delay.mix': 0, 'fx.reverb.mix': 0, 'fx.trim': 1};
      const timed = async ctx => { const t = performance.now(); await ctx.startRendering(); return performance.now() - t; };
      // 1 OVE: basic oscillator voices as the shell builds them (oscillator -> gain -> gate).
      const plain = async (n, seconds = 2) => {
        const ctx = new OfflineAudioContext(2, SR * seconds, SR);
        for (let k = 0; k < n; k++) { const o = ctx.createOscillator(), g = ctx.createGain(), h = ctx.createGain();
          o.frequency.value = 110 + k; g.gain.value = 0.001; o.connect(g); g.connect(h); h.connect(ctx.destination); o.start(); }
        return timed(ctx);
      };
      await plain(64);
      const msPerOVESecond = (median(await Promise.all([0, 0, 0].map(() => 0)).then(async () => { const xs = []; for (let i = 0; i < trials; i++) xs.push(await plain(256) - await plain(0)); return xs; }))) / (256 * 2);
      // Engine render of `voices` held voices of `instance` for `seconds`, minus an empty engine render.
      async function engineMs(instance, voices, seconds, voicePool = false) {
        const run = async n => {
          const r = await createOfflineRender({seconds, channels: 2, engineOptions: {outputLimiter: false, voicePool}});
          await r.engine.prepareInstruments([instance]);
          if (n) r.engine.scheduleInstrumentVoices(Array.from({length: n}, (_, k) => ({voiceId: 'v' + k, onsetAudioSeconds: 0, releaseAudioSeconds: seconds,
            frequencyHz: 110 * 2 ** ((k % 24) / 12), dynamic: 0.01, instrument: instance})), {groupId: 'b'});
          const t = performance.now(); await r.render(); return performance.now() - t;
        };
        const xs = [];
        for (let i = 0; i < trials; i++) xs.push(await run(voices) - await run(0));
        return median(xs);
      }
      const ove = ms => ms / msPerOVESecond;
      const result = {env: {userAgent: navigator.userAgent, cores: navigator.hardwareConcurrency, date: new Date().toISOString(), trials},
        msPerOVESecond, presets: {}, fx: {}, pool: {}, export: null};
      const presets = X.HYBRID_PRESETS.filter(p => !ids || ids.includes(p.presetId));
      if (presets.length) await engineMs(editInstance(instantiate(presets[0], {instanceId: 'w'}), NOFX), 4, 0.5);   // warm-up
      for (const p of presets) {
        const inst = editInstance(instantiate(p, {instanceId: 'p'}), NOFX);
        result.presets[p.presetId] = {measuredOVE: +(ove(await engineMs(inst, 16, 1)) / 16).toFixed(3), modelOVE: +X.hybridCost(inst.values).toFixed(2)};
      }
      if (!ids) {
        // Effects stages: K racks on one shared source, minus the source alone (as bench/fx-cost.mjs).
        const off = {...NOFX, 'fx.chorus.rate': 0.8, 'fx.chorus.depth': 0.5, 'fx.delay.sync': 'off', 'fx.delay.time': 0.3, 'fx.delay.feedback': 0.4,
          'fx.delay.damping': 6000, 'fx.delay.pingPong': 0.5, 'fx.reverb.size': 2, 'fx.reverb.damping': 0.5, 'fx.reverb.preDelay': 0};
        const rackMs = async (v, racks) => {
          const one = async n => { const ctx = new OfflineAudioContext(2, SR * 4, SR); const s = ctx.createOscillator(), g = ctx.createGain();
            s.type = 'sawtooth'; s.frequency.value = 220; g.gain.value = 0.1; s.connect(g); s.start(); if (!n) g.connect(ctx.destination);
            for (let i = 0; i < n; i++) g.connect(buildRack(ctx, v, ctx.destination).input); return timed(ctx); };
          const xs = []; for (let i = 0; i < trials; i++) xs.push(await one(racks) - await one(0)); return median(xs);
        };
        for (const [stage, over, racks] of [['drive', {'fx.drive': 0.5}, 8], ['chorus', {'fx.chorus.mix': 0.5}, 8], ['delay', {'fx.delay.mix': 0.3}, 8],
          ['reverb2s', {'fx.reverb.mix': 0.3}, 2]])
          result.fx[stage] = {measuredOVE: +(ove(await rackMs({...off, ...over}, racks)) / (racks * 4)).toFixed(3)};
        // Voice pool vs per-node voices.
        for (const id of ['xss.init', 'xs.pm-keys']) {
          const p = X.HYBRID_PRESETS.find(x => x.presetId === id); if (!p) continue;
          const inst = editInstance(instantiate(p, {instanceId: 'q'}), NOFX);
          const nodes = await engineMs(inst, 64, 2, false), pool = await engineMs(inst, 64, 2, 'always');
          result.pool[id] = {ratio: +(pool / nodes).toFixed(3)};
        }
        // Chunked export: 500 notes, 8 at a time, of a light preset.
        const lead = editInstance(instantiate(X.HYBRID_PRESETS.find(x => x.presetId === 'xss.lead-saw') ?? presets[0], {instanceId: 'e'}), NOFX);
        const notes = Array.from({length: 500}, (_, k) => ({voiceId: 'n' + k, onsetAudioSeconds: 0.05 * k, releaseAudioSeconds: 0.05 * k + 0.4,
          frequencyHz: 110 * 2 ** ((k % 24) / 12), dynamic: 0.02, instrument: lead}));
        const seconds = 25.9;
        const r = await createOfflineRender({seconds, channels: 2, engineOptions: {outputLimiter: false}});
        await r.engine.prepareInstruments([lead]);
        const t = performance.now();
        await r.render({window: (from, to, e) => { const list = eventsInWindow(notes, from, to, {sorted: true}); if (list.length) e.scheduleInstrumentVoices(list, {groupId: 'x'}); }});
        result.export = {notes: 500, seconds, ms: Math.round(performance.now() - t), realtimeFactor: +(seconds * 1000 / (performance.now() - t)).toFixed(2)};
      }
      return result;
    }, {base, ids, trials});
  } finally { await browser.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const t = Date.now();
  const result = {browser: engineName, ...(await runPerf())};
  result.env.wallSeconds = Math.round((Date.now() - t) / 1000);
  const text = JSON.stringify(result, null, 1) + '\n';
  if (out) await writeFile(out, text); else process.stdout.write(text);
  console.error('perf: ' + Object.keys(result.presets).length + ' presets in ' + result.env.wallSeconds + ' s');
}
