// Serves packages/xen-audio to a Playwright page from a virtual secure origin, so the browser
// loads the real ES modules (including relative imports) without a server or bundler.
// Secure origin: AudioWorklet (later stages) requires a secure context.
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve, relative, sep} from 'node:path';

export const ORIGIN = 'https://xen-audio.test';
// Root: the repository, so the xensound layer's exact-math imports (../../xen-math, ../../../public)
// resolve exactly as they do on disk; modules are addressed under /packages/xen-audio/.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const PACKAGE = '/packages/xen-audio/';
const types = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.css': 'text/css'};

/** Route the virtual origin to package files, open a blank page on it, return the module base URL. */
export async function servePackage(page) {
  await page.route(ORIGIN + '/**', async route => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname);
    if (path === '/') return route.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><title>xen-audio test</title>'});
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
