// Builds the XenSound lab pages as portable single HTML files (no server needed):
//   dist/xensound-lab/index.html   — instruments at any frequency (B.05.2)
//   dist/xensound-lab/studio.html  — spectral studio: additive, FM/PM, sample, modulation, mixer (B.05.3–B.05.7)
// AudioWorklet processors are inlined in the bundle and loaded from a Blob URL, so the worklet
// runtimes work from file:// as well (xensound/worklets.mjs).
import {build} from 'esbuild';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const lab = new URL('../lab/', import.meta.url);
const out = new URL('../../../dist/xensound-lab/', import.meta.url);
const css = await readFile(new URL('lab.css', lab), 'utf8');
await mkdir(out, {recursive: true});
for (const [page, script] of [['index.html', 'lab.mjs'], ['studio.html', 'studio.mjs']]) {
  const html = await readFile(new URL(page, lab), 'utf8');
  const result = await build({absWorkingDir: root, entryPoints: ['packages/xen-audio/lab/' + script], bundle: true, format: 'iife',
    platform: 'browser', target: ['es2022'], write: false, legalComments: 'inline', minify: false});
  const code = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  let text = html.replace('<link rel="stylesheet" href="./lab.css">', () => '<style>' + css + '</style>');
  // The import map finds XenCore for a page served from the repository; the bundle has it inside.
  text = text.replace(/<script type="importmap">.*?<\/script>\n/, '');
  text = text.replace('<script type="module" src="./' + script + '"></script>', () => '<script>' + code + '</script>');
  if (text.includes('./lab.') || text.includes('./studio.') || text.includes('importmap')) throw Error(page + ': portable build left a relative reference.');
  await writeFile(new URL(page, out), text);
  console.log('Built dist/xensound-lab/' + page + ' (' + Buffer.byteLength(text) + ' bytes).');
}
