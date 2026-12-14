// Reference-machine checks for the 2026-12-13 audit (run on the audit laptop, idle, on mains power):
//   1. G-0.5  calibrateDevice() (3 runs) against the audit's live ceiling routine (3 s windows, unstable
//             when the clock ratio falls below 0.97 or more than 2 underruns appear), on the same voice
//             (xss.init without effects), same session. Done when the probe is within ±25%.
//   2. G-5.1  the same ceiling routine with the voice pool. Done when the pool holds ≥ 2× the voices.
//   3. G-4.5  bench/fx-cost.mjs: the 2×/4× drive cost ratio (0.57 measured on a Linux container).
// Usage (PowerShell): $env:PLAYWRIGHT_CHANNEL='chrome'; node packages/xen-audio/bench/laptop-check.mjs
// Writes packages/xen-audio/bench/results/laptop-check-<date>.json and prints a summary.
import {spawnSync} from 'node:child_process';
import {writeFile, mkdir} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {servePackage} from '../tests/serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href) : await import('playwright');
const channel = process.env.PLAYWRIGHT_CHANNEL;
const here = fileURLToPath(new URL('.', import.meta.url));
const say = (...a) => console.log(...a);

const browser = await playwright.chromium.launch({headless: true, ...(channel ? {channel} : {}),
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio']});
let live;
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(0);
  page.on('console', m => { if (m.text().startsWith('step')) say('  ' + m.text()); });
  const base = await servePackage(page);
  say('Live checks (about 3 minutes; keep the machine idle)...');
  live = await page.evaluate(async base => {
    const X = await import(base + 'synthesis.mjs');
    const steps = [8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768, 1024];
    // The audit's ceiling routine: 1.2 s settle, 3 s measured per step.
    const ceiling = voicePool => X.calibrateDevice({voicePool, storage: null, steps, settleMs: 1200, measureMs: 3000, verifyMs: 0, maxUnderruns: 2, maxSeconds: 120,
      onStep: r => console.log('step ' + (voicePool ? 'pool ' : 'nodes ') + JSON.stringify(r))});
    const probe = voicePool => X.calibrateDevice({voicePool, storage: null});
    const out = {userAgent: navigator.userAgent, cores: navigator.hardwareConcurrency, probes: [], poolProbes: []};
    for (let i = 0; i < 3; i++) out.probes.push(await probe(false));
    out.ceilingNodes = await ceiling(false);
    out.ceilingPool = await ceiling(true);
    for (let i = 0; i < 3; i++) out.poolProbes.push(await probe(true));
    return out;
  }, base);
} finally { await browser.close(); }

say('Drive cost (bench/fx-cost.mjs, about 1–2 minutes)...');
const fx = spawnSync(process.execPath, [here + 'fx-cost.mjs', '--runs', '3'], {encoding: 'utf8', env: process.env});
let drive = null;
try {
  const rows = JSON.parse(fx.stdout).rows, get = s => rows.find(r => r.stage === s)?.measuredOVE;
  drive = {drive2x: get('drive'), drive4x: get('drive-4x'), ratio: +(get('drive') / get('drive-4x')).toFixed(3), chorus: get('chorus'), delay: get('delay')};
} catch { drive = {error: (fx.stderr || fx.stdout || '').slice(0, 500)}; }

const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const probe = median(live.probes.map(p => p.capacityVoices)), poolProbe = median(live.poolProbes.map(p => p.capacityVoices));
const nodes = live.ceilingNodes.capacityVoices, pool = live.ceilingPool.capacityVoices;
const summary = {
  'G-0.5 probe vs ceiling (per-node)': {probeVoices: probe, ceilingVoices: nodes, ratio: +(probe / nodes).toFixed(2), pass: Math.abs(probe / nodes - 1) <= 0.25,
    probeSeconds: live.probes.map(p => p.seconds)},
  'G-5.1 pool vs per-node ceiling': {poolVoices: pool, nodeVoices: nodes, ratio: +(pool / nodes).toFixed(2), pass: pool >= 2 * nodes, poolProbeVoices: poolProbe},
  'G-4.5 drive 2x/4x ratio': {...drive, charged: 'assumes 0.57 (drive charged 8 OVE)'}};
const result = {date: new Date().toISOString(), channel: channel ?? 'playwright chromium', summary, live, drive};
await mkdir(here + 'results', {recursive: true});
const file = here + 'results/laptop-check-' + result.date.slice(0, 10) + '.json';
await writeFile(file, JSON.stringify(result, null, 1) + '\n');
say('\n' + JSON.stringify(summary, null, 1));
say('\nWrote ' + file);
