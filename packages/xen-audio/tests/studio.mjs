// B.05.3–B.05.7 browser test of the Spectral Studio, served (real ES modules) and as the portable
// single file opened from file:// (which is what proves the AudioWorklet runtimes load from a file
// origin). Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium). Portable file:
// XEN_STUDIO_PORTABLE=path. It checks behaviour, measurements and layout; nobody listens here.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {access} from 'node:fs/promises';
import {servePackage} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);
const portable = process.env.XEN_STUDIO_PORTABLE ? resolve(process.env.XEN_STUDIO_PORTABLE) : null;
if (portable) await access(portable);
let failed = 0;

async function check(engine, mode) {
  const browser = await playwright[engine].launch({headless: true,
    ...(engine === 'chromium' ? {args: ['--autoplay-policy=no-user-gesture-required']} : {}),
    ...(engine === 'firefox' ? {firefoxUserPrefs: {'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0}} : {})});
  const errors = [], results = [];
  const ok = (name, cond, value) => results.push({name, ok: !!cond, value});
  try {
    const context = await browser.newContext({viewport: {width: 1100, height: 900}});
    const page = await context.newPage();
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.text()) && !/ERR_FAILED|net::/.test(m.text())) errors.push('console: ' + m.text()); });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    if (mode === 'served') await page.goto((await servePackage(page)) + 'lab/studio.html');
    else await page.goto(pathToFileURL(portable).href);
    await page.waitForFunction(() => globalThis.xensoundStudio && document.querySelectorAll('#partials tbody tr').length > 0);
    await page.evaluate(() => xensoundStudio.assetsReady);
    const status = () => page.textContent('#status');
    const select = async (id, value) => { await page.selectOption('#' + id, value); };
    const fill = async (id, value) => { await page.fill('#' + id, value); await page.dispatchEvent('#' + id, 'change'); };

    ok('sources S1–S7 and eleven presets listed', await page.locator('#source option').count() === 7 + 11);
    ok('brand link', await page.locator('a.home').evaluate(a => a.href === 'https://nickvuci.com/' && a.target === '_blank' && a.rel === 'noopener'));
    await select('engine', 'additive'); await select('source', 'harmonic'); await fill('count', '8'); await select('runtime', 'native');
    ok('harmonic spectrum: eight partial rows', await page.locator('#partials tbody tr').count() === 8);

    // Additive, native and worklet: measured partials against theory (exit criteria 0.1 c, 0.25 dB).
    for (const runtime of ['native', 'worklet']) {
      await select('runtime', runtime);
      const m = await page.evaluate(() => xensoundStudio.measure());
      ok('additive ' + runtime + ': measured partial frequencies <= 0.1 c', m.freqErrorCents <= 0.1, m.freqErrorCents);
      ok('additive ' + runtime + ': measured partial amplitudes <= 0.25 dB', m.ampErrorDb <= 0.25, m.ampErrorDb);
    }
    await select('runtime', 'native');

    // S4 mapping and the frozen derivation (D-010).
    await select('source', 'mapped'); await fill('tuning', '10edo');
    const exact = await page.locator('#partials tbody tr td:last-child').allTextContents();
    ok('S4 10-EDO: exact values shown', exact.some(t => t.includes('2^')), exact.slice(0, 4));
    const before = await page.evaluate(() => JSON.stringify(xensoundStudio.spectrum));
    await fill('tuning', '12edo');
    const stale = await page.textContent('#derivation');
    ok('tuning change leaves the spectrum unchanged and offers re-derivation', before === await page.evaluate(() => JSON.stringify(xensoundStudio.spectrum)) &&
      stale.includes('has not') && await page.isVisible('#rederive'), stale);
    await page.click('#rederive');
    ok('explicit re-derivation applies the new tuning', await page.evaluate(() => xensoundStudio.spectrum.derivation.source.divisions) === 12);

    // Dissonance curve and minima table.
    await select('source', 'harmonic'); await fill('targets', '12edo'); await fill('diss-f0', '261.6256');
    const c = await page.evaluate(() => { const r = xensoundStudio.curve(); return r.rows.map(x => [x.cents, x.target.cents, x.error]); });
    const fifth = c.find(r => Math.abs(r[0] - 701.955) < 1);
    ok('harmonic curve has a minimum at 3/2 (within 1 c of 701.955)', !!fifth && c.length >= 5, {count: c.length, fifth});
    ok('minima table filled', await page.locator('#minima tbody tr').count() === c.length);

    // Editing a partial makes a user spectrum and keeps the measurement honest.
    await page.locator('#partials tbody tr:nth-child(2) input[data-field=ratio]').fill('2.05');
    await page.locator('#partials tbody tr:nth-child(2) input[data-field=ratio]').dispatchEvent('change');
    const edited = await page.evaluate(() => xensoundStudio.spectrum.partials[1]);
    ok('partial edit applied with user provenance', Math.abs(edited.ratio - 2.05) < 1e-12 && edited.provenance.kind === 'user', edited);
    const me = await page.evaluate(() => xensoundStudio.measure());
    ok('edited spectrum measured within 0.1 c', me.freqErrorCents <= 0.1, me.freqErrorCents);

    // FM (Bessel theory), PM (worklet) and the sample engine.
    await select('engine', 'fm'); await select('algorithm', '2>1'); await fill('op2-ratio', '1.4142'); await fill('op2-index', '2');
    const fm = await page.evaluate(() => xensoundStudio.measure());
    ok('FM: sidebands at Bessel theory (<= 0.1 c, <= 0.5 dB)', fm.freqErrorCents <= 0.1 && fm.ampErrorDb <= 0.5, fm);
    await select('engine', 'pm'); await fill('feedback', '0');
    const pm = await page.evaluate(() => xensoundStudio.measure());
    ok('PM worklet: sidebands at Bessel theory (<= 0.1 c, <= 0.5 dB)', pm.freqErrorCents <= 0.1 && pm.ampErrorDb <= 0.5, pm);
    ok('PM: curve from measured partials', (await page.evaluate(() => xensoundStudio.curve()?.rows.length ?? 0)) > 0);
    for (const runtime of ['native', 'worklet']) {
      await select('engine', 'sample'); await select('runtime', runtime);
      const sm = await page.evaluate(() => xensoundStudio.measure());
      ok('sample ' + runtime + ': fundamental at the nominal pitch (<= 0.5 c)', sm.freqErrorCents <= 0.5 && sm.peak > 0.01, sm);
    }

    // Real-time waits report the engine state and page errors when they time out.
    const waitVoices = async (count, what) => {
      try { await page.waitForFunction(n => xensoundStudio.engine?.getStatus().activeVoices === n, count, {timeout: 10000}); }
      catch (error) {
        const state = await page.evaluate(() => JSON.stringify(xensoundStudio.engine?.getStatus() ?? null));
        throw Error(engine + ' ' + mode + ': ' + what + ' (expected ' + count + ' active voices): ' + state + '; status ' + await status() + '; ' + errors.join(' | '), {cause: error});
      }
    };
    // Real-time audition: interval, Stop, mixer routing.
    await select('engine', 'additive'); await select('runtime', 'native'); await select('source', 'harmonic');
    await page.click('#play');
    await waitVoices(2, 'the interval did not start');
    ok('interval sounds two voices', true);
    await page.click('#play');
    await waitVoices(0, 'Stop did not release the interval');
    ok('Stop releases every voice', (await page.textContent('#play')) === 'Play interval');
    await fill('reverb', '-12'); await fill('vibrato', '20'); await select('swell', 'on');
    await page.click('#glide');
    await waitVoices(1, 'the glide did not start');
    ok('glide with vibrato, swell and reverb send routes through the mixer', !!(await page.evaluate(() => xensoundStudio.mixer)) && (await page.textContent('#mix-note')).includes('no pitch-altering'));
    await page.keyboard.press('Escape');
    await waitVoices(0, 'Escape did not stop the glide');
    await select('delay', 'on');
    ok('delay listed with its tail', (await page.textContent('#mix-note')).includes('tail'));
    await fill('reverb', '-60'); await select('delay', 'off'); await fill('vibrato', '0'); await select('swell', 'off');

    await page.fill('#interval', 'frog');
    await page.click('#play');
    ok('bad interval reported as an error', (await status()).startsWith('Error: Cannot read'), await status());
    await page.fill('#interval', '360c');

    const dark = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.click('#theme');
    ok('theme toggle', await page.evaluate(() => document.documentElement.dataset.theme) !== dark);
    await page.setViewportSize({width: 360, height: 760});
    const overflow = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      // On failure, name what reaches furthest right: element boxes and text runs (text overflow has no box),
      // each with its ancestor chain, so the cause is identifiable from a CI log.
      const label = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).join('.') : '');
      const chain = e => { const out = []; for (let x = e; x && x !== document.body; x = x.parentElement) out.push(label(x)); return out.join(' < '); };
      const items = [...document.querySelectorAll('body *')].map(e => ({e, r: e.getBoundingClientRect()}))
        .filter(x => x.r.right > width + 0.5).map(x => ({what: chain(x.e), left: Math.round(x.r.left), right: Math.round(x.r.right)}));
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode());) {
        if (!n.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        if (r.right > width + 0.5) items.push({what: 'text "' + n.textContent.trim().slice(0, 40) + '" in ' + chain(n.parentElement), left: Math.round(r.left), right: Math.round(r.right)});
      }
      const pixels = document.documentElement.scrollWidth - width;
      // Elimination: hide each child in turn and descend into the one whose removal clears the overflow
      // (finds overflow that no box or text rect shows).
      const culprit = [];
      if (pixels > 0) {
        let parent = document.body;
        for (let depth = 0; depth < 12 && parent; depth++) {
          let found = null;
          for (const child of parent.children) {
            const saved = child.style.display; child.style.display = 'none';
            const cleared = document.documentElement.scrollWidth - width <= 0;
            child.style.display = saved;
            if (cleared) { found = child; break; }
          }
          if (!found) break;
          const r = found.getBoundingClientRect();
          culprit.push(label(found) + ' [' + Math.round(r.left) + '..' + Math.round(r.right) + ', scrollWidth ' + found.scrollWidth + ']');
          parent = found;
        }
      }
      return {pixels, body: Math.round(document.body.getBoundingClientRect().width), bodyScroll: document.body.scrollWidth, culprit, furthest: items.sort((a, b) => b.right - a.right).slice(0, 3)};
    });
    ok('no horizontal scroll at 360 px', overflow.pixels <= 0, overflow);
    ok('no page errors', errors.length === 0, errors);
  } finally { await browser.close(); }
  for (const r of results) {
    console.log((r.ok ? 'ok   ' : 'FAIL ') + engine + ' ' + mode + ': ' + r.name + (r.value !== undefined ? ' ' + JSON.stringify(r.value) : ''));
    if (!r.ok) failed++;
  }
}

for (const engine of engines) {
  await check(engine, 'served');
  if (portable) await check(engine, 'portable');
}
assert.equal(failed, 0, failed + ' studio checks failed');
console.log('Spectral Studio checks passed (' + engines.join(', ') + (portable ? '; served and portable' : '; served') + ').');
