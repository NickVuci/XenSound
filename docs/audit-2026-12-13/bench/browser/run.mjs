// Drive bench.mjs in a real installed browser through Playwright (no browser download needed).
// Usage: XEN_REPOS=... node docs/audit-2026-12-13/bench/browser/run.mjs <suite...> [--channel=chrome|msedge] [--headed]
// Suites: ref presets centralized fx export export-tidal ceiling tidal all
// Results: docs/audit-2026-12-13/results/browser-<suite>.json. Audio is muted (--mute-audio); the audio thread still renders.
import {writeFileSync, mkdirSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import os from 'node:os';
import {startServer} from './server.mjs';

const REPOS = process.env.XEN_REPOS;
if (!REPOS) throw new Error('Set XEN_REPOS.');
const require = createRequire(join(REPOS, 'XenSound', 'package.json'));
const {chromium} = require('playwright');
const args = process.argv.slice(2);
const channel = (args.find(a => a.startsWith('--channel=')) ?? '--channel=chrome').split('=')[1];
const suites = args.filter(a => !a.startsWith('--'));
const RESULTS = new URL('../../results/', import.meta.url);
mkdirSync(RESULTS, {recursive: true});

const {server, url} = await startServer(REPOS);
const browser = await chromium.launch({channel, headless: !args.includes('--headed'),
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding']});
const page = await browser.newPage();
page.on('console', m => { if (m.type() === 'error') console.error('[page]', m.text()); });
page.setDefaultTimeout(0);
await page.goto(url + '/docs/audit-2026-12-13/bench/browser/bench.html');
await page.waitForFunction(() => window.READY || window.LOAD_ERROR, null, {timeout: 120000});
const err = await page.evaluate(() => window.LOAD_ERROR);
if (err) throw new Error(err);
const env = {browser: await page.evaluate(() => B.ua()), channel, version: browser.version(), cores: await page.evaluate(() => B.cores()),
  cpu: os.cpus()[0].model, memGB: +(os.totalmem() / 2 ** 30).toFixed(1), os: `${os.platform()} ${os.release()}`, date: new Date().toISOString(),
  note: 'Real device; headless browser with muted output (audio thread renders normally).'};
const call = (fn, ...a) => page.evaluate(([fn, a]) => B[fn](...a), [fn, a]);
const save = (name, data) => { writeFileSync(new URL('browser-' + name + '.json', RESULTS), JSON.stringify({env, ...data}, null, 1)); console.log('saved', name); };
const log = x => console.log(JSON.stringify(x));

const S = {
  async sched() {
    const rows = [];
    for (const live of [false, true]) for (const timing of [false, true]) for (const N of [16, 64, 256]) {
      const r = await call('schedulingCost', 'xss.pad-warm', N, {live, timing}); rows.push(r); log(r);
    }
    save('sched', {rows});
  },
  async controls() {
    const rows = [];
    for (const [kind, o] of [['osc', {}], ['noop', {}], ['poly', {id: 'xss.init', steps: [32, 64, 96, 128, 192, 256, 384, 512]}], ['poly', {id: 'xss.lead-saw', steps: [32, 64, 96, 128, 192, 256, 384, 512]}],
      ['poly', {id: 'xs.pm-keys', steps: [16, 32, 48, 64, 96, 128]}]]) { const r = await call('realtimeControl', kind, o); rows.push(r); log(r); }
    // Repeat the per-node engine ceiling in the same session for a like-for-like comparison.
    for (const id of ['xss.init', 'xss.lead-saw', 'xs.pm-keys']) { const r = await call('realtimeCeiling', id, {fx: false, steps: [16, 32, 48, 64, 96, 128, 192, 256]}); rows.push({kind: 'engine', ...r}); log(rows.at(-1)); }
    save('controls', {rows});
  },
  async headedcheck() {
    // Same live tests, intended to run with --headed (foreground window) to compare with headless.
    const rows = [];
    rows.push(await call('realtimeControl', 'osc', {steps: [128, 256, 512, 768, 1024, 1536]})); log(rows.at(-1));
    rows.push({kind: 'engine', ...(await call('realtimeCeiling', 'xss.init', {fx: false, steps: [16, 32, 48, 64, 96, 128]}))}); log(rows.at(-1));
    rows.push(await call('realtimeControl', 'poly', {id: 'xss.init', steps: [32, 64, 96, 128, 192, 256]})); log(rows.at(-1));
    save('headedcheck', {headed: args.includes('--headed'), rows});
  },
  async release() {
    const rows = [];
    for (const N of [1000, 2000, 4000]) { const r = await call('exportScaling', N, {mode: 'chunked'}); rows.push(r); log(r); }
    save('release', {rows});
  },
  async cycles() {
    // Repeated identical offline renders: wall time per call, render time and JS heap.
    const rows = [];
    for (let c = 0; c < 8; c++) {
      const w = Date.now();
      const r = await call('presetCost', 'xss.lead-saw', {voices: 256, seconds: 4, fx: false, trials: 1});
      const heap = await page.evaluate(() => performance.memory ? performance.memory.usedJSHeapSize : null);
      rows.push({cycle: c, wallMs: Date.now() - w, renderMs: r.ms, heapMB: heap && +(heap / 2 ** 20).toFixed(1)}); log(rows.at(-1));
    }
    save('cycles', {rows});
  },
  async ref() {
    const osc = []; for (let t = 0; t < 5; t++) osc.push(await call('refOsc', 64, 10));
    const nodes = []; for (const n of [64, 256, 1024]) nodes.push(await call('workletOverhead', n, 5));
    nodes.forEach(log); osc.forEach(log);
    save('ref', {osc, workletOverhead: nodes});
  },
  async presets() {
    const ids = await call('presets'); const rows = [];
    for (const id of ids) { const r = await call('presetCost', id, {voices: 16, seconds: 3, fx: false, trials: 3}); rows.push(r); process.stdout.write('.'); }
    save('presets', {rows});
  },
  async centralized() {
    const rows = [];
    for (const id of ['xss.init', 'xss.lead-saw', 'xs.pm-keys', 'xss.pad-warm'].filter(Boolean))
      for (const K of [16, 64, 256]) { try { const r = await call('centralized', id, K, 4); rows.push(r); log(r); } catch (e) { rows.push({id, K, error: String(e)}); log(rows.at(-1)); } }
    save('centralized', {rows});
  },
  async fx() {
    const rows = [];
    for (const s of [0.5, 1, 2, 3, 4.5, 8]) rows.push(await call('fxStage', 'reverb', {param: s}));
    rows.push(await call('fxStage', 'reverb', {param: 4.5, input: 'silent'}));
    rows.push(await call('fxStage', 'reverb', {param: 2.5, racks: 8}));
    for (const st of ['delay', 'chorus', 'drive']) rows.push(await call('fxStage', st, {racks: 8}));
    rows.forEach(log); save('fx', {rows});
  },
  async export() {
    const rows = [];
    const prev = JSON.parse(readFileSync(new URL('browser-export.json', RESULTS))).rows ?? []; rows.push(...prev.filter(r => r.N <= 2000));
    for (const N of [4000]) { const r = await call('exportScaling', N, {mode: 'chunked'}); rows.push(r); log(r); }
    const eq = await call('exportEquivalence', 400); log(eq);
    save('export', {rows, equivalence: eq});
  },
  async 'export-tidal'() {
    const rows = [];
    for (const [label, o] of [['reduced 399, fx off, release<=0.25', {events: 399, effects: 'off', maxRelease: 0.25}], ['399 original fx', {events: 399}], ['1651 original fx', {events: 1651}]]) {
      for (const fn of ['tidalExportChunked', 'tidalExport']) {
        const t = Date.now();
        try { const r = await call(fn, o); rows.push({label, fn, ...r}); } catch (e) { rows.push({label, fn, error: String(e), ms: Date.now() - t}); }
        log(rows.at(-1));
      }
    }
    save('export-tidal', {rows});
  },
  async ceiling() {
    const rows = [];
    for (const [id, fx] of [['xss.init', false], ['xss.lead-saw', false], ['xs.pm-keys', false], ['xss.pad-warm', false]]) { const r = await call('realtimeCeiling', id, {fx}); rows.push(r); log(r); }
    const fx = [];
    for (const [stage, p] of [['reverb', 4.5], ['reverb', 1], ['drive', 0]]) { const r = await call('realtimeFx', stage, p); fx.push(r); log(r); }
    save('ceiling', {rows, fx});
  },
  async tidal() {
    const rows = [];
    const cases = [['1651 original fx, production budget', {events: 1651}, {}], ['399 original fx, production budget', {events: 399}, {}],
      ['399 fx off + release<=0.25, production budget', {events: 399, effects: 'off', maxRelease: 0.25}, {}],
      ['1651 original fx, experimental budget 1e6', {events: 1651}, {budget: 1e6, maxVoices: 4096}],
      ['1651 fx off, experimental budget 1e6', {events: 1651, effects: 'off'}, {budget: 1e6, maxVoices: 4096}]];
    for (const [label, o, b] of cases) { const r = await call('tidalPlayback', o, b); rows.push({label, ...r}); log({label, ...r, stats: undefined}); }
    save('tidal', {rows});
  }
};
for (const s of (suites.includes('all') ? Object.keys(S) : suites)) { console.log('== suite', s); const t = Date.now(); await S[s](); console.log('   ', ((Date.now() - t) / 1000).toFixed(1) + ' s'); }
await browser.close(); server.close();
