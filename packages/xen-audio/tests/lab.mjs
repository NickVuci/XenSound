// B.05.2 browser test of the XenSound lab, served (real ES modules) and as the portable single file.
// Browsers: XEN_BROWSERS=chromium,firefox,webkit (default chromium). Portable file: XEN_LAB_PORTABLE=path.
// It checks behaviour and layout, not sound quality: nobody listens here.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {access} from 'node:fs/promises';
import {servePackage, ORIGIN} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);
const portable = process.env.XEN_LAB_PORTABLE ? resolve(process.env.XEN_LAB_PORTABLE) : null;
if (portable) await access(portable);
let failed = 0;

async function check(engine, mode) {
  const browser = await playwright[engine].launch({headless: true,
    ...(engine === 'chromium' ? {args: ['--autoplay-policy=no-user-gesture-required']} : {}),
    ...(engine === 'firefox' ? {firefoxUserPrefs: {'media.autoplay.default': 0, 'media.autoplay.blocking_policy': 0}} : {})});
  const errors = [];
  try {
    const context = await browser.newContext({viewport: {width: 1100, height: 900}});
    const page = await context.newPage();
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error' && !/fonts\.(googleapis|gstatic)/.test(m.text()) && !/ERR_FAILED|net::/.test(m.text())) errors.push('console: ' + m.text()); });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());   // offline: fall back to system faces
    if (mode === 'served') { await page.goto((await servePackage(page)) + 'lab/index.html'); }
    else await page.goto(pathToFileURL(portable).href);
    await page.waitForFunction(() => globalThis.xensoundLab && document.querySelectorAll('#preset option').length > 0);

    const results = [];
    const ok = (name, cond, value) => results.push({name, ok: !!cond, value});
    ok('reference sine plus the 13 Classic hybrid patches listed', await page.locator('#preset option').count() === 14, await page.locator('#preset option').count());
    ok('brand link', await page.locator('a.home').evaluate(a => a.href === 'https://nickvuci.com/' && a.target === '_blank' && a.rel === 'noopener'));
    const rows = await page.locator('#pitch-list li').allTextContents();
    ok('chord frequencies listed', rows.length === 4 && rows[1].includes('386.31¢') && rows[1].includes('327.032 Hz'), rows);

    const buttons = async () => page.locator('.controlbar button').evaluateAll(bs => bs.map(b => { const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(','); }).join(' '));
    const before = await buttons();

    await page.click('#play');
    try {
      await page.waitForFunction(() => xensoundLab.engine?.getStatus().activeVoices === 4, null, {timeout: 10000});
    } catch (error) {
      const state = await page.evaluate(() => ({status: document.getElementById('status').textContent, engine: xensoundLab.engine?.getStatus() ?? null}));
      throw Error(engine + ' ' + mode + ': the chord did not start: ' + JSON.stringify(state) + '; ' + errors.join(' | '), {cause: error});
    }
    ok('chord sounds four voices', true);
    ok('centre button offers Stop', (await page.textContent('#play')) === 'Stop');
    ok('no layout shift while playing', (await buttons()) === before);
    await page.click('#play');
    await page.waitForFunction(() => xensoundLab.engine.getStatus().activeVoices === 0, null, {timeout: 5000});
    ok('stop releases every voice', true);

    await page.selectOption('#preset', 'xs.strings');
    await page.click('#glide');
    await page.waitForFunction(() => xensoundLab.engine.getStatus().activeVoices === 1, null, {timeout: 5000});
    const [used, cost] = await page.evaluate(() => [xensoundLab.engine.getStatus().budgetUsed,
      xensoundLab.engine.getInstrumentInfo(xensoundLab.instrument).costPerVoice]);
    ok('glide uses the strings cost (one hybrid voice)', used > 0 && Math.abs(used - cost) < 1e-9, {used, cost});
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => xensoundLab.engine.getStatus().activeVoices === 0, null, {timeout: 5000});

    await page.selectOption('#preset', 'xs.organ');
    await page.click('#measure');
    await page.waitForFunction(() => document.getElementById('status').textContent !== 'Measuring.', null, {timeout: 20000});
    const m = await page.evaluate(() => xensoundLab.measure());
    ok('measured lowest partial within 0.05 cents', m.measuredHz !== null && Math.abs(1200 * Math.log2(m.measuredHz / m.lowestHz)) < 0.05, m.measuredHz);
    ok('measured peak below the protector ceiling', m.peak > 0.01 && m.peak < 0.95, m.peak);
    ok('readout filled', !(await page.textContent('#m-f0')).includes('—'));

    await page.fill('#chord', '1/1 frog');
    await page.click('#play');
    const status = await page.textContent('#status');
    ok('bad pitch reported as an error', status.startsWith('Error: Cannot read') && (await page.getAttribute('#status', 'data-kind')) === 'error', status);
    ok('no layout shift after error', (await buttons()) === before);
    await page.fill('#chord', '1/1 5/4 3/2 7/4');

    const dark = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.click('#theme');
    const after = await page.evaluate(() => [document.documentElement.dataset.theme, localStorage.getItem('theme'), document.getElementById('theme').getAttribute('aria-pressed')]);
    ok('theme toggle sets and keeps the theme', after[0] !== dark && after[1] === after[0] && after[2] === String(after[0] === 'dark'), after);

    await page.setViewportSize({width: 360, height: 760});
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok('no horizontal scroll at 360 px', overflow <= 0, overflow);

    ok('no page errors', errors.length === 0, errors);
    for (const r of results) {
      console.log((r.ok ? 'ok   ' : 'FAIL ') + engine + ' ' + mode + ': ' + r.name + (r.value !== undefined ? ' ' + JSON.stringify(r.value) : ''));
      if (!r.ok) failed++;
    }
  } finally { await browser.close(); }
}

for (const engine of engines) {
  await check(engine, 'served');
  if (portable) await check(engine, 'portable');
}
assert.equal(failed, 0, failed + ' lab checks failed');
console.log('XenSound lab checks passed (' + engines.join(', ') + (portable ? '; served and portable' : '; served') + ').');
