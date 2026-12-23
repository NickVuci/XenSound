// Builds XenSound's public site in dist/pages/, which GitHub Pages serves at
// https://nickvuci.github.io/XenSound/ once every test has passed on main:
//   index.html, studio.html    the lab and Spectral Studio (npm run build:lab)
//   lib/xensound.browser.js    the library as one ES module, for pages without a build step
//   lib/version.json           the release and commit it was built from, and the XenCore commit inside it
import {build} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const site = resolve(root, 'dist/pages'), lib = resolve(site, 'lib');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

rmSync(site, {recursive: true, force: true});
mkdirSync(lib, {recursive: true});
await import('../packages/xen-audio/scripts/build-lab.mjs');
for (const page of ['index.html', 'studio.html']) copyFileSync(resolve(root, 'dist/xensound-lab', page), resolve(site, page));
copyFileSync(resolve(root, 'LICENSE'), resolve(site, 'LICENSE.txt'));
writeFileSync(resolve(site, '.nojekyll'), '');

// The bundle's public surface is the package's own top level (index.mjs).
const bundle = resolve(lib, 'xensound.browser.js');
await build({absWorkingDir: root, entryPoints: ['index.mjs'], bundle: true, format: 'esm', platform: 'browser',
  outfile: bundle, legalComments: 'inline', logLevel: 'warning'});

// It must load and export exactly what the source does before it can be published.
const [built, source] = await Promise.all([import(pathToFileURL(bundle)), import('../index.mjs')]);
const groups = ['instruments', 'synthesis', 'offline', 'analysis'];
const names = module => [...Object.keys(module).filter(name => !groups.includes(name)),
  ...groups.flatMap(group => Object.keys(module[group]).map(name => group + '.' + name))].sort();
const [a, b] = [names(built), names(source)];
const missing = b.filter(n => !a.includes(n)), extra = a.filter(n => !b.includes(n));
if (missing.length || extra.length) throw new Error('Library bundle differs from index.mjs: ' + JSON.stringify({missing, extra}));

// package.json may name a version tag; the lock file always has the commit that was installed.
const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));
const installedCommit = name => /#([0-9a-f]{40})$/.exec(lock.packages['node_modules/' + name]?.resolved ?? '')?.[1] ?? null;
const version = {
  version: pkg.version,
  xensound: execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim(),
  xencore: installedCommit('xencore'),
};
writeFileSync(resolve(lib, 'version.json'), JSON.stringify(version, null, 2) + '\n');
console.log('Built dist/pages (' + b.length + ' library exports)', version);
