// The published library (dist/pages/lib/xensound.browser.js, `npm run build:site`) in real browsers.
// Pages without a build step import that one file, so it has to start its AudioWorklets and sound the
// same as the source modules this repository tests. Also checks that the site's two pages open and
// link to each other. Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium).
import {access} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {servePackage, ORIGIN} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);
await access(fileURLToPath(new URL('../dist/pages/lib/xensound.browser.js', import.meta.url)));
let failed = 0;

async function run(engine) {
  const browser = await playwright[engine].launch({headless: true});
  try {
    const page = await browser.newPage();
    const base = await servePackage(page);
    const results = await page.evaluate(async ({base, site}) => {
      const results = [], check = (name, ok, value) => results.push({name, ok: !!ok, value});
      const built = await import(site + 'lib/xensound.browser.js');
      const source = {
        instruments: await import(base + 'src/instruments.mjs'), synthesis: await import(base + 'src/synthesis.mjs'),
        offline: await import(base + 'src/offline.mjs'),
      };
      // The reference sine and effect-free hybrid patches: a convolver's tail can differ slightly
      // between two renders of the same graph in WebKit, whichever module built it.
      const ids = ['xs.triangle', 'xs.bass', 'xs.fm-bell'];
      async function render(X) {
        const sine = X.instruments.instantiate(X.instruments.BUILTIN_PRESETS[0], {instanceId: 'sine'});
        const patches = ids.map((id, i) => X.instruments.instantiate(X.synthesis.bankEntry(id).preset, {instanceId: 'p' + i}));
        const events = [sine, ...patches].map((instrument, i) => ({voiceId: 'v' + i, instrument, dynamic: 0.14,
          frequencyHz: 220 * [1, 5 / 4, 3 / 2, 7 / 4][i], onsetAudioSeconds: 0.05 + i * 0.1, releaseAudioSeconds: 0.6}));
        const r = await X.offline.renderOffline({seconds: 0.9, schedule: async audio => {
          await audio.prepareInstruments([sine, ...patches]);
          audio.scheduleInstrumentVoices(events, {groupId: 'g'});
        }});
        return r.channels[0];
      }
      const a = await render(built), b = await render(source);
      let peak = 0, difference = 0;
      for (let i = 0; i < b.length; i++) { peak = Math.max(peak, Math.abs(b[i])); difference = Math.max(difference, Math.abs(a[i] - b[i])); }
      check('the library sounds', peak > 0.05, peak);
      check('the library renders what the source renders', a.length === b.length && difference <= 1e-6, difference);
      const version = await (await fetch(site + 'lib/version.json')).json();
      check('version.json names both commits', /^[0-9a-f]{40}$/.test(version.xensound) && /^[0-9a-f]{40}$/.test(version.xencore) && version.version, version);
      return results;
    }, {base, site: ORIGIN + '/dist/pages/'});

    await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(ORIGIN + '/dist/pages/index.html');
    await page.getByRole('link', {name: 'Spectral Studio'}).click();
    await page.waitForURL('**/studio.html');
    const heading = await page.getByRole('heading', {level: 1}).textContent();
    await page.getByRole('link', {name: 'XenSound Lab'}).click();
    await page.waitForURL('**/index.html');
    results.push({name: 'the lab and Spectral Studio link to each other without errors', ok: !errors.length && !!heading, value: {heading, errors}});
    return results;
  } finally { await browser.close(); }
}

for (const engine of engines) {
  for (const r of await run(engine)) {
    if (!r.ok) failed++;
    console.log((r.ok ? 'PASS ' : 'FAIL ') + engine + ' ' + r.name + ': ' + JSON.stringify(r.value));
  }
}
if (failed) { console.error(failed + ' library check(s) failed.'); process.exit(1); }
console.log('Published library verification passed in: ' + engines.join(', '));
