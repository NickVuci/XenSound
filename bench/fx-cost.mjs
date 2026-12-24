// Effects-rack cost in OVE (audit 2026-12-13, G-2.4). Offline render time of K racks of one stage,
// fed by one shared source, minus the same graph without racks, per rack-second, divided by the cost
// of one basic oscillator voice (1 OVE) measured in the same session and context type. Median of
// `--runs` (default 3). Prints JSON; --out <file> writes it.
//   node bench/fx-cost.mjs [--runs 3] [--out file.json]       PLAYWRIGHT_CHANNEL=chrome: installed Chrome
import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {servePackage} from '../tests/serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const runs = Number(arg('--runs') ?? 3), out = arg('--out');
const channel = process.env.PLAYWRIGHT_CHANNEL;
const browser = await playwright.chromium.launch({headless: true, ...(channel ? {channel} : {})});
try {
  const page = await browser.newPage();
  const base = await servePackage(page);
  const result = await page.evaluate(async ({base, runs}) => {
    const {buildRack, fxCost, FX_COST} = await import(base + 'src/synthesis/hybrid/fx.mjs');
    const SR = 48000, SECONDS = 10;
    const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    // Render time of `build(ctx, source)` for SECONDS, in ms.
    async function time(build) {
      const ctx = new OfflineAudioContext(2, SR * SECONDS, SR);
      const src = ctx.createOscillator(), level = ctx.createGain();
      src.type = 'sawtooth'; src.frequency.value = 220; level.gain.value = 0.1;
      src.connect(level); src.start();
      build(ctx, level);
      const t = performance.now();
      await ctx.startRendering();
      return performance.now() - t;
    }
    const measure = async build => median(await Promise.all(Array.from({length: runs}, () => 0)).then(async () => {
      const xs = []; for (let i = 0; i < runs; i++) xs.push(await time(build)); return xs;
    }));
    // 1 OVE: one basic oscillator voice (OscillatorNode -> gain -> gate -> mix), as the shell builds it.
    const VOICES = 256;
    const baseline = await measure((ctx, src) => src.connect(ctx.destination));
    const voices = await measure((ctx, src) => {
      src.connect(ctx.destination);
      for (let i = 0; i < VOICES; i++) {
        const o = ctx.createOscillator(), g = ctx.createGain(), gate = ctx.createGain();
        o.frequency.value = 110 + i; g.gain.value = 0.001; o.connect(g); g.connect(gate); gate.connect(ctx.destination); o.start();
      }
    });
    const ove = (voices - baseline) / (VOICES * SECONDS);   // ms per OVE-second
    const off = {'fx.drive': 0, 'fx.chorus.mix': 0, 'fx.chorus.rate': 0.8, 'fx.chorus.depth': 0.5, 'fx.delay.mix': 0, 'fx.delay.sync': 'off',
      'fx.delay.time': 0.3, 'fx.delay.feedback': 0.4, 'fx.delay.damping': 6000, 'fx.delay.pingPong': 0.5,
      'fx.reverb.mix': 0, 'fx.reverb.size': 1, 'fx.reverb.damping': 0.5, 'fx.reverb.preDelay': 0, 'fx.trim': 1};
    const cases = [
      ['drive', 0.5, {'fx.drive': 0.5}], ['drive-4x', 0.5, {'fx.drive': 0.5}], ['chorus', 0.5, {'fx.chorus.mix': 0.5}], ['delay', 0.3, {'fx.delay.mix': 0.3}],
      ...[0.5, 1, 2, 3, 4.5, 8].map(size => ['reverb', size, {'fx.reverb.mix': 0.3, 'fx.reverb.size': size}])];
    const rows = [];
    for (const [stage, param, over] of cases) {
      const v = {...off, ...over}, racks = stage === 'reverb' ? 2 : 8;
      // drive-4x: the drive as charged before G-4.5 (4× oversampling), the reference for the 2× ratio.
      const build = ctx => { const r = buildRack(ctx, v, ctx.destination); if (stage === 'drive-4x') r.nodes.find(n => n instanceof WaveShaperNode).oversample = '4x'; return r; };
      const ms = await measure((ctx, src) => { for (let i = 0; i < racks; i++) src.connect(build(ctx).input); });
      const measuredOVE = (ms - baseline) / (racks * SECONDS) / ove;
      rows.push({stage, param, racks, ms: Math.round(ms), baselineMs: Math.round(baseline), measuredOVE: Math.round(measuredOVE * 100) / 100, modelOVE: Math.round(fxCost(v) * 100) / 100});
    }
    return {env: {userAgent: navigator.userAgent, cores: navigator.hardwareConcurrency, date: new Date().toISOString(), runs},
      msPerOVESecond: ove, model: FX_COST, rows};
  }, {base, runs});
  console.log(JSON.stringify(result, null, 1));
  if (out) await writeFile(out, JSON.stringify(result, null, 1) + '\n');
} finally { await browser.close(); }
