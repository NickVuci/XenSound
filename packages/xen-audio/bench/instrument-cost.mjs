// B.05.2: measured render cost of each preset in OVE (relative to the reference sine voice measured
// in the same run), compared with the costPerVoice model used for budget preflight.
// Offline Chromium rendering, so this is throughput on the measuring machine, not real-time capacity.
import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {servePackage} from '../tests/serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const outIndex = process.argv.indexOf('--out');
const browser = await playwright.chromium.launch({headless: true});
try {
  const page = await browser.newPage();
  const base = await servePackage(page);
  const result = await page.evaluate(async base => {
    const {createXenAudioEngine} = await import(base + 'index.mjs');
    const S = await import(base + 'sound/index.mjs');
    const H = await import(base + 'tests/pcm-helpers.mjs');
    const voicesN = 64, seconds = 10, repeats = 5;
    async function cost(instrument) {
      const times = [];
      for (let r = 0; r < repeats; r++) {
        const f = await H.offline(createXenAudioEngine, seconds);
        const list = Array.from({length: voicesN}, (_, i) => ({voiceId: 'v' + i, onsetAudioSeconds: 0.01, releaseAudioSeconds: seconds - 2,
          dynamic: 0.001, instrument, pitchCurve: [{offsetSeconds: 0, hz: 100 + i}, {offsetSeconds: 4, hz: 200 + i * 1.5}, {offsetSeconds: 7, hz: 150 + i}]}));
        const s0 = performance.now();
        f.engine.scheduleInstrumentVoices(list, {groupId: 'g'});
        const scheduleMs = performance.now() - s0, r0 = performance.now();
        await f.render();
        times.push({scheduleMs, renderMs: performance.now() - r0});
      }
      times.sort((a, b) => a.renderMs - b.renderMs);
      return times[Math.floor(repeats / 2)];   // median
    }
    const reference = await cost(S.instantiate(S.getPreset('xs.reference-sine'), {instanceId: 'ref'}));
    const rows = [];
    for (const p of S.BUILTIN_PRESETS) {
      const instrument = S.instantiate(p, {instanceId: 'x'}), m = await cost(instrument);
      const definition = S.getDefinition(p.definition.id, p.definition.version);
      rows.push({preset: p.presetId, measuredOVE: m.renderMs / reference.renderMs, modelOVE: S.costPerVoice(definition, instrument.values),
        renderMs: m.renderMs, scheduleMsFor64: m.scheduleMs, microsecondsPerVoiceSecond: m.renderMs * 1000 / (voicesN * (seconds - 2))});
    }
    return {userAgent: navigator.userAgent, voices: voicesN, seconds, reference, rows};
  }, base);
  const json = JSON.stringify(result, null, 2);
  console.log(json);
  if (outIndex > 0) await writeFile(process.argv[outIndex + 1], json + '\n');
} finally { await browser.close(); }
