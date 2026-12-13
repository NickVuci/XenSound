// B.05.3–B.05.7: measured render cost in OVE (relative to the reference sine voice measured in the
// same run) of additive voices (native and worklet, 1–128 partials), FM/PM operator voices, sample
// voices and mixer effects; compared with the costPerVoice models used for budget preflight.
// Offline rendering: throughput on the measuring machine, not real-time capacity on any device.
// Usage: node bench/xensound-cost.mjs [--browser chromium|firefox|webkit] [--out file.json]
import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {servePackage} from '../tests/serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const browser = await playwright[arg('--browser') ?? 'chromium'].launch({headless: true});
try {
  const page = await browser.newPage();
  const base = await servePackage(page);
  const result = await page.evaluate(async base => {
    const {createXenAudioEngine} = await import(base + 'index.mjs');
    const S = await import(base + 'sound/index.mjs');
    const X = await import(base + 'xensound/index.mjs');
    const H = await import(base + 'tests/pcm-helpers.mjs');
    await X.registerReferenceTone();
    const voicesN = 16, seconds = 6, repeats = 3;
    const curve = i => [{offsetSeconds: 0, hz: 100 + i * 7}, {offsetSeconds: 2.5, hz: 180 + i * 9}, {offsetSeconds: 4.5, hz: 130 + i * 7}];
    async function cost(instrument, {busId, mix} = {}) {
      const times = [];
      for (let r = 0; r < repeats; r++) {
        const f = await H.offline(createXenAudioEngine, seconds);
        await f.engine.prepareInstruments([instrument]);
        if (mix) X.createMixer(f.engine, mix);
        const list = Array.from({length: voicesN}, (_, i) => ({voiceId: 'v' + i, onsetAudioSeconds: 0.01, releaseAudioSeconds: seconds - 1,
          dynamic: 0.001, instrument, pitchCurve: curve(i), ...(busId ? {busId} : {})}));
        const s0 = performance.now();
        f.engine.scheduleInstrumentVoices(list, {groupId: 'g'});
        const scheduleMs = performance.now() - s0, r0 = performance.now();
        await f.render();
        times.push({scheduleMs, renderMs: performance.now() - r0});
      }
      times.sort((a, b) => a.renderMs - b.renderMs);
      return times[Math.floor(repeats / 2)];
    }
    const reference = await cost(S.instantiate(S.getPreset('xs.reference-sine'), {instanceId: 'ref'}));
    const model = inst => S.costPerVoice(S.getDefinition(inst.definition.id, inst.definition.version), inst.values);
    const rows = [];
    async function row(group, label, instrument, options) {
      // D-034: a configuration the budget refuses in this browser (native additive above the Firefox
      // partial limit) is recorded as refused, not measured.
      if (instrument) try { model(instrument); } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        rows.push({group, label, refused: e.message});
        return;
      }
      const m = await cost(instrument, options);
      rows.push({group, label, measuredOVE: m.renderMs / reference.renderMs, modelOVE: instrument ? model(instrument) : null,
        renderMs: m.renderMs, scheduleMsFor16: m.scheduleMs});
    }
    const make = (id, values) => S.instantiate({definition: {id, version: 1}, values}, {instanceId: 'b'});
    for (const runtime of ['native', 'worklet'])
      for (const n of [1, 8, 16, 32, 64, 128])
        await row('additive-' + runtime, n + ' partials', make('xs.additive', {runtime, spectrum: X.harmonicSpectrum(n, {rolloff: 1})}));
    await row('additive-native', '16 decaying partials', make('xs.additive', {runtime: 'native', spectrum: X.stiffStringSpectrum(16, 0.001, {decay: n => 2 / n})}));
    for (const alg of ['2>1', '3>2>1', '4>3>2>1', '1+2+3+4']) {
      const v = {algorithm: alg, 'op1.level': 1, 'op2.index': 1, 'op3.index': 1, 'op4.index': 1, 'op2.level': 0.5, 'op3.level': 0.5, 'op4.level': 0.5};
      await row('fm', alg, make('xs.fm', v));
      await row('pm', alg, make('xs.pm', v));
    }
    for (const runtime of ['native', 'worklet']) await row('sample', runtime, make('xs.sample', {runtime}));
    // Effects: one bus carrying all 16 reference voices; effect cost = (bus run − direct run) in OVE, per bus.
    const sine = S.instantiate(S.getPreset('xs.reference-sine'), {instanceId: 's'});
    const plain = await cost(sine, {busId: 'b', mix: {buses: [{busId: 'b'}]}});
    rows.push({group: 'mixer', label: 'empty bus (16 voices routed)', measuredOVE: plain.renderMs / reference.renderMs, modelOVE: null, renderMs: plain.renderMs});
    for (const [label, mix] of [
      ['eq (3 bands)', {buses: [{busId: 'b', inserts: [{type: 'eq', bands: [{kind: 'lowshelf', hz: 200, gainDb: 3}, {kind: 'peaking', hz: 1000, gainDb: -3, q: 1}, {kind: 'highshelf', hz: 5000, gainDb: 2}]}]}]}],
      ['delay', {buses: [{busId: 'b', inserts: [{type: 'delay', time: 0.3, feedback: 0.5}]}]}],
      ['chorus (3 voices)', {buses: [{busId: 'b', inserts: [{type: 'chorus'}]}]}],
      ['compressor', {buses: [{busId: 'b', inserts: [{type: 'compressor'}]}]}],
      ['reverb 2.5 s (send)', {returns: [{returnId: 'r', effect: {type: 'reverb', seconds: 2.5}}], buses: [{busId: 'b', sends: [{returnId: 'r'}]}]}]]) {
      const m = await cost(sine, {busId: 'b', mix});
      rows.push({group: 'mixer', label, measuredOVE: (m.renderMs - plain.renderMs) / reference.renderMs * voicesN, unit: 'OVE per bus instance', renderMs: m.renderMs});
    }
    return {userAgent: navigator.userAgent, voices: voicesN, seconds, repeats, reference, rows};
  }, base);
  const json = JSON.stringify(result, null, 2);
  console.log(json);
  const out = arg('--out');
  if (out) await writeFile(out, json + '\n');
} finally { await browser.close(); }
