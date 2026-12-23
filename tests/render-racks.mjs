// Shared effects sections (audit 2026-12-13, G-4.1) in real browsers: instances with equal delay and
// reverb settings share one section, and that changes nothing audible. (1) Two instances rendered
// together equal the sum of each rendered alone. (2) The instance + shared split of a rack (trim moved
// ahead of the delay and reverb) equals the single-chain rack.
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
      const {createOfflineRender} = await import(base + 'src/offline.mjs');
      const X = await import(base + 'src/synthesis.mjs');
      const {instantiate} = await import(base + 'src/instruments.mjs');
      const {buildRack} = await import(base + 'src/synthesis/hybrid/fx.mjs');
      const results = [];
      const check = (name, ok, value) => results.push({name, ok: !!ok, value});
      const maxDiff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; };
      const peak = a => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
      const SR = 48000;
      const dry = X.HYBRID_BANK.find(e => !Object.keys(e.preset.values).some(k => /^fx\.(chorus|delay|reverb)\.mix$/.test(k) && e.preset.values[k] > 0)).preset.values;
      const fx = {'fx.delay.mix': 0.3, 'fx.delay.sync': 'off', 'fx.delay.time': 0.23, 'fx.delay.feedback': 0.4, 'fx.reverb.mix': 0.35, 'fx.reverb.size': 1.2};
      const make = (id, extra) => instantiate({definition: {id: 'xs.hybrid', version: 1}, values: {...dry, ...fx, ...extra}}, {instanceId: id});
      const a = make('a', {'fx.trim': 0.5}), b = make('b', {'fx.drive': 0.3});
      const notes = {a: [[0.1, 220], [0.9, 330]], b: [[0.4, 277], [1.2, 196]]};
      const events = (instrument, list, id) => list.map(([on, hz], i) => ({voiceId: id + i, onsetAudioSeconds: on, releaseAudioSeconds: on + 0.4,
        frequencyHz: hz, dynamic: 0.03, instrument}));   // quiet: the output protector stays linear below 0.6
      async function render(list) {
        const r = await createOfflineRender({seconds: 3.5, channels: 2, engineOptions: {outputLimiter: false}});
        await r.engine.prepareInstruments([a, b]);
        r.engine.scheduleInstrumentVoices(list, {groupId: 'g'});
        const out = await r.render();
        return {...out, racks: r.engine.getStatus()};
      }
      {
        const both = await render([...events(a, notes.a, 'a'), ...events(b, notes.b, 'b')]);
        const onlyA = await render(events(a, notes.a, 'a')), onlyB = await render(events(b, notes.b, 'b'));
        const sum = [0, 1].map(c => Float32Array.from(onlyA.channels[c], (x, i) => x + onlyB.channels[c][i]));
        const d = Math.max(maxDiff(both.channels[0], sum[0]), maxDiff(both.channels[1], sum[1]));
        check('two instances through one shared section = each alone, summed (<= 1e-6)', d <= 1e-6 && peak(sum[0]) > 1e-3, {maxDiff: d, peak: peak(sum[0])});
      }
      {
        // One rack as a single chain vs as instance section -> shared section, on the same input.
        const v = {...dry, ...fx, 'fx.trim': 0.6, 'fx.drive': 0.4, 'fx.chorus.mix': 0.3};
        async function through(split) {
          const ctx = new OfflineAudioContext(2, SR * 3, SR);
          const osc = ctx.createOscillator(), env = ctx.createGain();
          osc.frequency.value = 247; env.gain.setValueAtTime(0.2, 0); env.gain.setValueAtTime(0, 0.5);
          osc.connect(env); osc.start(0); osc.stop(0.6);
          if (split) {
            const shared = buildRack(ctx, v, ctx.destination, {parts: 'shared'});
            const instance = buildRack(ctx, v, shared.input, {parts: 'instance'});
            env.connect(instance.input);
          } else env.connect(buildRack(ctx, v, ctx.destination).input);
          const out = await ctx.startRendering();
          return [out.getChannelData(0), out.getChannelData(1)];
        }
        const whole = await through(false), split = await through(true);
        const d = Math.max(maxDiff(whole[0], split[0]), maxDiff(whole[1], split[1]));
        check('instance + shared sections = the single-chain rack (<= 1e-6)', d <= 1e-6 && peak(whole[0]) > 1e-3, {maxDiff: d, peak: peak(whole[0])});
      }
      {
        // Silence bypass (G-4.2): an idle section whose output stays below −120 dBFS is retired before
        // its modelled tail, and the output is unchanged within 1e-6. A delay's gaps between echoes
        // are not taken for silence.
        const {setSilenceBypass} = await import(base + 'src/synthesis/hybrid/fx.mjs');
        if (typeof OfflineAudioContext.prototype.suspend !== 'function') check('silence bypass (skipped: this browser has no OfflineAudioContext.suspend to observe a render midway)', true, null);
        else {
        async function idle(values, dynamic, probe) {
          const out = {};
          for (const bypass of [true, false]) {
            setSilenceBypass(bypass);
            const r = await createOfflineRender({seconds: 5, channels: 2, engineOptions: {outputLimiter: false}});
            const i = instantiate({definition: {id: 'xs.hybrid', version: 1}, values: {...dry, ...values}}, {instanceId: 'q'});
            await r.engine.prepareInstruments([i]);
            r.engine.scheduleInstrumentVoices([{voiceId: 'q', onsetAudioSeconds: 0.1, releaseAudioSeconds: 0.3, frequencyHz: 220, dynamic, instrument: i}], {groupId: 'g'});
            // Suspend every 0.1 s, as chunked export and live playback give the main thread turns: the
            // meter's message is handled on the main thread.
            let racks = null;
            for (let t = 0.1; t <= probe + 1e-9; t += 0.1) {
              const last = t + 0.1 > probe + 1e-9;
              r.context.suspend(Math.round(t * 10) / 10).then(() => { if (last) racks = r.engine.getStatus().budgetBreakdown.racks; r.context.resume(); });
            }
            out[bypass] = {...await r.render(), racks};
          }
          setSilenceBypass(true);
          const d = Math.max(maxDiff(out.true.channels[0], out.false.channels[0]), maxDiff(out.true.channels[1], out.false.channels[1]));
          return {maxDiff: d, racksWith: out.true.racks, racksWithout: out.false.racks, peak: peak(out.false.channels[0])};
        }
        // Reverb 2 s fed a very quiet note: silent (< 1e-6) well before its tail timer (voice end 0.56 s + 2.02 + 0.05).
        const quiet = await idle({'fx.reverb.mix': 0.35, 'fx.reverb.size': 2}, 2e-6, 2.3);
        check('silence bypass: a quiet idle reverb section retires before its tail, output unchanged (<= 1e-6)',
          quiet.racksWith === 0 && quiet.racksWithout > 0 && quiet.maxDiff <= 1e-6, quiet);
        // Delay 0.9 s with feedback: echoes after silent gaps still sound (identical output).
        const echo = await idle({'fx.delay.mix': 0.5, 'fx.delay.sync': 'off', 'fx.delay.time': 0.9, 'fx.delay.feedback': 0.5}, 0.05, 1.6);
        check('silence bypass: gaps between delay echoes are not silence (output unchanged, section kept)',
          echo.maxDiff <= 1e-6 && echo.racksWith > 0 && echo.peak > 1e-3, echo);
        }
      }
      {
        // Shared tempo table (G-2.3): voices that reference one table sound the same as voices that
        // carry the same knots inline (tempo-synced LFO in the kernel, synced delay in the rack).
        const {createOfflineRender: render} = await import(base + 'src/offline.mjs');
        const walk = X.HYBRID_PRESETS.find(p => p.presetId === 'xss.pad-walk');
        const values = {...walk.values, 'fx.delay.mix': 0.3, 'fx.delay.sync': '1/4', 'fx.delay.feedback': 0.4};
        const inst = instantiate({definition: {id: 'xs.hybrid', version: 1}, values}, {instanceId: 'w'});
        const knots = {t: [], b: []};   // 80 -> 160 bpm ramp over 20 s, 0.1 s knots
        for (let k = 0, beat = 0; k <= 400; k++) { const t = k * 0.1; knots.t.push(t); knots.b.push(beat); beat += 0.1 * (80 + 4 * (t + 0.05)) / 60; }
        const notes = [[1.0, 2.2], [4.3, 1.5], [7.7, 2.0]];
        // mode: 'inline' (knots per voice), 'shared' (one table), 'evicted' (the table was deleted from
        // the audio thread after four newer ones: its voices carry their knots, Stage 1 1.2).
        async function play(mode) {
          const shared = mode !== 'inline';
          const r = await render({seconds: 13, channels: 2, engineOptions: {outputLimiter: false}});
          await r.engine.prepareInstruments([inst]);
          const table = shared ? await r.engine.prepareTempoTable(knots) : null;
          if (mode === 'evicted') for (let i = 1; i <= 4; i++) await r.engine.prepareTempoTable({t: knots.t, b: knots.b.map(x => x * (1 + i / 1000))});
          r.engine.scheduleInstrumentVoices(notes.map(([on, dur], i) => {
            const until = on + dur + 2;
            let beats = table;
            if (!shared) { const lo = knots.t.findLastIndex(t => t <= on), hi = Math.min(knots.t.length - 1, knots.t.findLastIndex(t => t <= until) + 1);
              beats = {t: knots.t.slice(lo, hi + 1), b: knots.b.slice(lo, hi + 1)}; }
            return {voiceId: 'w' + i, onsetAudioSeconds: on, releaseAudioSeconds: on + dur, frequencyHz: 196 * 1.25 ** i, dynamic: 0.05,
              instrument: inst, timing: {age: 0, projectSeconds: on, beats, ...(shared ? {until} : {})}};
          }), {groupId: 'g'});
          return (await r.render()).channels;
        }
        const inline = await play('inline'), shared = await play('shared'), evicted = await play('evicted');
        const d = Math.max(maxDiff(inline[0], shared[0]), maxDiff(inline[1], shared[1]));
        check('a shared tempo table sounds like the same knots inline (synced LFO and delay, <= 1e-6)', d <= 1e-6 && peak(inline[0]) > 1e-3, {maxDiff: d, peak: peak(inline[0])});
        const e = Math.max(maxDiff(inline[0], evicted[0]), maxDiff(inline[1], evicted[1]));
        check('an evicted tempo table: its voices carry their knots and sound the same (<= 1e-6)', e <= 1e-6, {maxDiff: e});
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
if (failed) { console.error(failed + ' shared-rack check(s) failed.'); process.exit(1); }
console.log('Shared effects section verification passed in: ' + engines.join(', '));
