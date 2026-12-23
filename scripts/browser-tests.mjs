// Runs every real-browser XenSound suite (native Web Audio PCM, AudioWorklet, labs) in sequence.
//   npm run test:browser                       Chromium
//   XEN_BROWSERS=chromium,firefox,webkit npm run test:browser
//   ... --nightly                              the long renders instead, which take minutes
// The portable lab, Spectral Studio and published library checks need `npm run build:site` first; they
// are skipped (with a message) when its output is missing. Exits 1 if any suite fails, after running
// all of them.
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const pkg = resolve(root, 'packages/xen-audio');
const lab = resolve(root, 'dist/xensound-lab/index.html'), studio = resolve(root, 'dist/xensound-lab/studio.html');
const library = resolve(root, 'dist/pages/lib/xensound.browser.js');
const browsers = process.env.XEN_BROWSERS ?? 'chromium';

const suites = process.argv.includes('--nightly') ? [
  ['render-long-export.mjs', {}],
  ['render-forecast.mjs', {}],
] : [
  ['render.mjs', {}, 'chromium'],            // native oscillator PCM (Chromium-only by design)
  ['render-convert.mjs', {}],
  ['render-xensound.mjs', {}],
  ['render-hybrid.mjs', {}],
  ['render-limiter.mjs', {}],
  ['render-chunked.mjs', {}],
  ['render-racks.mjs', {}],
  ['render-cost-timeline.mjs', {}],
  ['render-calibrate.mjs', {}],
  ['calibrate-hybrid.mjs', {}],
  ['render-project.mjs', {}],
  ['lab.mjs', existsSync(lab) ? {XEN_LAB_PORTABLE: lab} : {}],
  ['studio.mjs', existsSync(studio) ? {XEN_STUDIO_PORTABLE: studio} : {}],
  ...(existsSync(library) ? [['library.mjs', {}]] : []),
];
if (!existsSync(lab) || !existsSync(studio)) console.log('Portable lab checks skipped: run `npm run build:site` first.');
if (!existsSync(library)) console.log('Published library check skipped: run `npm run build:site` first.');

const failed = [];
for (const [file, env, only] of suites) {
  if (only && !browsers.split(',').map(s => s.trim()).includes(only)) { console.log('\n=== ' + file + ' skipped (' + only + ' only)'); continue; }
  console.log('\n=== ' + file + ' [' + browsers + ']');
  const r = spawnSync(process.execPath, ['tests/' + file], {cwd: pkg, stdio: 'inherit', env: {...process.env, XEN_BROWSERS: browsers, ...env}});
  if (r.status !== 0) failed.push(file);
}
console.log('\n' + (failed.length ? 'FAILED: ' + failed.join(', ') : 'All browser suites passed [' + browsers + '].'));
process.exit(failed.length ? 1 : 0);
