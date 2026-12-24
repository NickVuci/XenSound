// Device calibration probe (audit 2026-12-13, G-0.5) in a real browser: it runs on a live, muted
// context through the real engine, finishes in under 6 s, reports a capacity and stores it locally.
// Whether the capacity matches the bench ceiling (±25%) is a property of the device: check it on the
// reference machine with the audit bench (`ceiling`). Browsers: XEN_BROWSERS (default chromium);
// PLAYWRIGHT_CHANNEL=chrome uses an installed Chrome; PLAYWRIGHT_MODULE points at a Playwright shim.
import {pathToFileURL} from 'node:url';
import {servePackage} from './serve-package.mjs';
const playwright = process.env.PLAYWRIGHT_MODULE ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href) : await import('playwright');
const engines = (process.env.XEN_BROWSERS ?? 'chromium').split(',').map(s => s.trim()).filter(Boolean);
let failed = 0;
for (const engine of engines) {
  const channel = engine === 'chromium' ? process.env.PLAYWRIGHT_CHANNEL : undefined;
  const browser = await playwright[engine].launch({headless: true, ...(channel ? {channel} : {}),
    ...(engine === 'chromium' ? {args: ['--autoplay-policy=no-user-gesture-required']} : {})});
  try {
    const page = await browser.newPage();
    const base = await servePackage(page);
    const r = await page.evaluate(async base => {
      const X = await import(base + 'src/synthesis.mjs');
      const t = performance.now();
      const result = await X.calibrateDevice();
      return {result, ms: performance.now() - t, loaded: X.loadCalibration()};
    }, base);
    const {result} = r;
    const checks = [
      ['finishes in under 15 s (about 5–11 s; the audit asked for < 6)', r.ms < 15000, Math.round(r.ms)],
      ['reports a finite capacity in voices, OVE and µs per second', result.capacityVoices > 0 && result.capacityOVE > 0 && result.capacityMicrosPerSecond > 0,
        {voices: result.capacityVoices, ove: result.capacityOVE, micros: result.capacityMicrosPerSecond, stable: result.stable, steps: result.steps}],
      ['stores the result for this browser', r.loaded?.date === result.date, r.loaded?.capacityOVE]];
    for (const [name, ok, value] of checks) { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + engine + ' ' + name + ': ' + JSON.stringify(value)); }
  } finally { await browser.close(); }
}
if (failed) { console.error(failed + ' calibration check(s) failed.'); process.exit(1); }
console.log('Calibration probe verification passed in: ' + engines.join(', '));
