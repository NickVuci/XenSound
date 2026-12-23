// Serves packages/xen-audio to a Playwright page from a virtual secure origin, so the browser
// loads the real ES modules (including relative imports) without a server or bundler.
// Secure origin: AudioWorklet (later stages) requires a secure context.
import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve, relative, sep} from 'node:path';

export const ORIGIN = 'https://xen-audio.test';
// Root: the repository; modules are addressed under /packages/xen-audio/. XenCore is an ordinary package,
// which Node and bundlers find by name. A browser needs an import map for that, made here from the entry
// points XenCore's package.json lists.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const xencore = JSON.parse(readFileSync(resolve(root, 'node_modules/xencore/package.json'), 'utf8'));
export const importMap = JSON.stringify({imports: Object.fromEntries(Object.entries(xencore.exports).map(([entry, file]) =>
  [entry, file].map((path, i) => (i ? '/node_modules/xencore' : 'xencore') + path.slice(1).replace('*', ''))))});
const PACKAGE = '/packages/xen-audio/';
const types = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.css': 'text/css'};

/** Route the virtual origin to package files, open a blank page on it, return the module base URL. */
export async function servePackage(page) {
  await page.route(ORIGIN + '/**', async route => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path === '/') return route.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><title>xen-audio test</title><script type="importmap">' + importMap + '</script>'});
    const file = resolve(root, '.' + path);
    if (relative(root, file).startsWith('..' + sep) || relative(root, file) === '..') return route.fulfill({status: 403, body: ''});
    try {
      const ext = file.slice(file.lastIndexOf('.'));
      return route.fulfill({status: 200, contentType: types[ext] ?? 'application/octet-stream', body: await readFile(file)});
    } catch { return route.fulfill({status: 404, body: ''}); }
  });
  await page.goto(ORIGIN + '/');
  return ORIGIN + PACKAGE;
}
