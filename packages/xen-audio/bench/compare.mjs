// Compare a bench/perf.mjs result with the committed baseline for its browser (audit 2026-12-13,
// G-0.4). Fails (exit 1) when:
//   - a preset costs > 25% more than its baseline in two full runs (the lower counts: one run on a
//     shared machine can read 25–35% high for a few presets);
//   - the geometric mean over all presets is > 10% higher (a broad slowdown);
//   - an effects stage costs > 25% more, or the voice pool's cost ratio is > 25% worse.
// The export real-time factor is absolute (machine-dependent) and only reported.
// The baseline is the median of several full runs (--update run1.json run2.json run3.json).
// Usage: node bench/compare.mjs current.json [--baseline file]
//        node bench/compare.mjs --update run1.json run2.json run3.json [--baseline file]
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
import {runPerf} from './perf.mjs';

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? (args[i + 1] ?? true) : null; };
const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--baseline');
if (!files.length) { console.error('Usage: node bench/compare.mjs current.json [--baseline file] | --update run1.json run2.json run3.json'); process.exit(2); }
const runs = await Promise.all(files.map(async f => JSON.parse(await readFile(f, 'utf8'))));
const current = runs[0];
const here = fileURLToPath(new URL('.', import.meta.url));
const baselineFile = flag('--baseline') ?? here + 'baselines/' + current.browser + '.json';
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
if (flag('--update') !== null) {
  // The baseline is the per-figure median of several full runs (one run on a shared machine is too noisy).
  const merged = {browser: current.browser, env: {...current.env, runs: runs.length, dates: runs.map(r => r.env.date)},
    msPerOVESecond: median(runs.map(r => r.msPerOVESecond)), presets: {}, fx: {}, pool: {},
    export: {...current.export, realtimeFactor: median(runs.map(r => r.export?.realtimeFactor ?? 0))}};
  for (const id of Object.keys(current.presets)) merged.presets[id] = {...current.presets[id], measuredOVE: median(runs.map(r => r.presets[id].measuredOVE))};
  for (const id of Object.keys(current.fx ?? {})) merged.fx[id] = {measuredOVE: median(runs.map(r => r.fx[id].measuredOVE))};
  for (const id of Object.keys(current.pool ?? {})) merged.pool[id] = {ratio: median(runs.map(r => r.pool[id].ratio))};
  await mkdir(dirname(baselineFile), {recursive: true});
  await writeFile(baselineFile, JSON.stringify(merged, null, 1) + '\n');
  console.log('Baseline written from ' + runs.length + ' run(s): ' + baselineFile);
  process.exit(0);
}
if (!existsSync(baselineFile)) { console.log('No baseline for ' + current.browser + ' (' + baselineFile + '): nothing to compare.'); process.exit(0); }
const baseline = JSON.parse(await readFile(baselineFile, 'utf8'));

const LIMIT = 1.25, MEAN_LIMIT = 1.10, failures = [], notes = [];
const ratio = (now, then) => now / then;
// Presets, with confirmation of each one over the limit.
const rows = Object.entries(current.presets).filter(([id]) => baseline.presets[id]).map(([id, v]) => ({id, r: ratio(v.measuredOVE, baseline.presets[id].measuredOVE)}));
const flagged = rows.filter(row => row.r > LIMIT);
if (flagged.length) {
  // A second full run (measured in isolation a preset reads differently): the lower ratio counts.
  console.log('Second full run: ' + flagged.length + ' preset(s) over ' + LIMIT + '×: ' + flagged.map(f => f.id).join(', '));
  const again = await runPerf({engine: current.browser});
  for (const row of flagged) {
    const r2 = ratio(again.presets[row.id].measuredOVE, baseline.presets[row.id].measuredOVE);
    notes.push(row.id + ': ' + row.r.toFixed(2) + '× then ' + r2.toFixed(2) + '×');
    row.r = Math.min(row.r, r2);
    if (row.r > LIMIT) failures.push('preset ' + row.id + ' costs ' + row.r.toFixed(2) + '× its baseline in two runs');
  }
}
const mean = Math.exp(rows.reduce((s, row) => s + Math.log(row.r), 0) / Math.max(1, rows.length));
if (mean > MEAN_LIMIT) failures.push('presets cost ' + mean.toFixed(3) + '× their baseline on average (limit ' + MEAN_LIMIT + ')');
for (const [stage, v] of Object.entries(current.fx ?? {})) {
  const b = baseline.fx?.[stage]; if (!b) continue;
  const r = ratio(v.measuredOVE, b.measuredOVE);
  if (r > LIMIT) failures.push('effects stage ' + stage + ' costs ' + r.toFixed(2) + '× its baseline');
}
for (const [id, v] of Object.entries(current.pool ?? {})) {
  const b = baseline.pool?.[id]; if (!b) continue;
  const r = ratio(v.ratio, b.ratio);
  if (r > LIMIT) failures.push('voice pool on ' + id + ': cost ratio ' + r.toFixed(2) + '× its baseline');
}
const worst = [...rows].sort((a, b) => b.r - a.r).slice(0, 5).map(row => row.id + ' ' + row.r.toFixed(2) + '×');
console.log(JSON.stringify({browser: current.browser, presets: rows.length, meanRatio: +mean.toFixed(3), worst, confirmed: notes,
  export: {now: current.export?.realtimeFactor ?? null, baseline: baseline.export?.realtimeFactor ?? null}}, null, 1));
if (failures.length) { console.error('Performance regression:\n- ' + failures.join('\n- ')); process.exit(1); }
console.log('No performance regression against ' + baselineFile + '.');
