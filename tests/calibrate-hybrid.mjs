// XenSound Studio — factory bank loudness calibration and check, in a real browser (stereo
// OfflineAudioContext, real AudioWorklet and effects).
//
// Rule (hybrid/bank.mjs): the single-note preview (root, held 1.6 s, dynamic 0.14, effects included,
// 4 s rendered) measures −23 LUFS integrated (BS.1770-4, EBU R128 programme level), unless one of
// the audition previews (the chord, strummed 25 ms per note, and the phrase, both at the preview
// dynamic 0.14) would then exceed −1 dBTP; the level is then lowered until the louder of the two
// previews peaks at −1 dBTP.
//   node tests/calibrate-hybrid.mjs          check the committed calibration (CI); exit 1 on failure
//   node tests/calibrate-hybrid.mjs --write  measure uncalibrated patches and write bank-calibration.mjs
// Browsers: XEN_BROWSERS (default chromium); --write uses the first. --write measures the raw patch values
// (bank.mjs uncalibratedValues), so it does not depend on the committed table.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {servePackage} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);
const write = process.argv.includes('--write');
export const TARGET_LUFS = -23, TOLERANCE_LU = 0.5, CEILING_DBTP = -1;

async function measure(engine, mode) {
  const browser = await playwright[engine].launch({headless: true});
  try {
    const page = await browser.newPage();
    const base = await servePackage(page);
    return await page.evaluate(async ({base, mode}) => {
      const {createXenAudioEngine} = await import(base + 'src/engine.mjs');
      const S = await import(base + 'src/instruments/index.mjs');
      await import(base + 'src/synthesis/index.mjs');
      const B = await import(base + 'src/synthesis/hybrid/bank.mjs');
      const A = await import(base + 'src/synthesis/hybrid/analysis.mjs');
      const {offlineAdapter} = await import(base + 'src/offline-context.mjs');
      await (await import(base + 'src/synthesis/assets.mjs')).registerReferenceTone();   // xs.sample-reference
      const SR = 48000;
      async function render(instrument, notes, seconds) {
        const ctx = new OfflineAudioContext(2, Math.ceil(SR * seconds), SR), errors = [];
        const engine = createXenAudioEngine({createContext: () => offlineAdapter(ctx), onError: e => errors.push(String(e)), maxVoices: 64, budget: 1e6, outputLimiter: false});
        await engine.prepare();
        await engine.prepareInstruments([instrument]);
        engine.scheduleInstrumentVoices(notes.map((n, i) => ({voiceId: 'c' + i, instrument, ...n})), {groupId: 'cal'});
        const buffer = await ctx.startRendering();
        if (errors.length) throw Error(errors.join('; '));
        return [buffer.getChannelData(0), buffer.getChannelData(1)];
      }
      const out = {};
      for (const entry of B.HYBRID_BANK) {
        const id = entry.preset.presetId;
        const values = mode === 'write' ? B.uncalibratedValues(id) : entry.preset.values;
        const instrument = S.instantiate({definition: entry.preset.definition, values}, {instanceId: 'cal-' + id.replace(/[^A-Za-z0-9]/g, '')});
        const root = entry.register.root;
        const single = await render(instrument, [{frequencyHz: root, onsetAudioSeconds: 0.05, releaseAudioSeconds: 1.65, dynamic: 0.14}], 4);
        const chord = await render(instrument, entry.chord.map((ratio, i) => ({frequencyHz: root * ratio, onsetAudioSeconds: 0.05 + 0.025 * i,
          releaseAudioSeconds: 1.65, dynamic: 0.14})), 4);
        const phrase = await render(instrument, entry.phrase.map(n => ({frequencyHz: root * n.ratio, onsetAudioSeconds: 0.05 + n.start,
          releaseAudioSeconds: 0.05 + n.start + n.duration, dynamic: 0.14})), 4.5);
        out[id] = {lufs: A.loudness(single, SR), truePeak: Math.max(A.truePeak(chord), A.truePeak(phrase))};
      }
      return {userAgent: navigator.userAgent, out};
    }, {base, mode});
  } finally { await browser.close(); }
}

if (write) {
  const {out, userAgent} = await measure(engines[0], 'write');
  const table = {};
  for (const [id, m] of Object.entries(out)) {
    if (!Number.isFinite(m.lufs)) throw new Error(id + ': silent single-note preview.');
    const loud = 10 ** ((TARGET_LUFS - m.lufs) / 20), peak = 10 ** ((CEILING_DBTP - m.truePeak) / 20);
    const factor = Math.min(loud, peak);
    if (!(factor * 8 >= 1e-3) || factor > 8) throw new Error(id + ': calibration factor ' + factor + ' is out of range; adjust the patch.');
    table[id] = {factor: Number(factor.toPrecision(6)), lufs: Number((m.lufs + 20 * Math.log10(factor)).toFixed(2)),
      previewTruePeak: Number((m.truePeak + 20 * Math.log10(factor)).toFixed(2)), limitedBy: peak < loud ? 'true peak' : 'loudness'};
  }
  const file = fileURLToPath(new URL('../src/synthesis/hybrid/bank-calibration.mjs', import.meta.url));
  const body = '// Generated by tests/calibrate-hybrid.mjs --write — do not edit by hand.\n' +
    '// Measured in ' + userAgent.replace(/\s+/g, ' ') + '.\n' +
    '// factor: applied to output.level (or fx.trim with effect drive); lufs: single-note preview after calibration;\n' +
    '// previewTruePeak: louder of the chord and phrase previews after calibration (dBTP); limitedBy: the binding rule.\n' +
    'export const BANK_CALIBRATION = Object.freeze({\n' +
    Object.entries(table).map(([id, c]) => '  ' + JSON.stringify(id) + ': Object.freeze(' + JSON.stringify(c) + ')').join(',\n') + '\n});\n';
  await writeFile(file, body);
  console.log('wrote ' + Object.keys(table).length + ' calibrations to ' + file);
} else {
  let failed = 0;
  for (const engine of engines) {
    const {out, userAgent} = await measure(engine, 'check');
    console.log('xs.hybrid bank calibration [' + engine + '] ' + userAgent);
    let worstLu = 0, worstTp = -Infinity;
    for (const [id, m] of Object.entries(out)) {
      const loudOk = Math.abs(m.lufs - TARGET_LUFS) <= TOLERANCE_LU || m.lufs < TARGET_LUFS && m.truePeak >= CEILING_DBTP - 0.5;
      const peakOk = m.truePeak <= CEILING_DBTP + 0.05;
      worstTp = Math.max(worstTp, m.truePeak);
      if (Math.abs(m.lufs - TARGET_LUFS) <= TOLERANCE_LU) worstLu = Math.max(worstLu, Math.abs(m.lufs - TARGET_LUFS));
      if (!loudOk || !peakOk) { failed++; console.log('FAIL ' + id + ': ' + JSON.stringify(m)); }
    }
    console.log('worst |LUFS − target| (loudness-bound patches): ' + worstLu.toFixed(2) + ' LU; worst preview true peak: ' + worstTp.toFixed(2) + ' dBTP');
  }
  assert.equal(failed, 0, failed + ' calibration check(s) failed');
  console.log('xs.hybrid bank calibration verified in: ' + engines.join(', '));
}
