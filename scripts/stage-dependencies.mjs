// Keep relative ESM imports usable in Node, esbuild and an unbundled browser.
// npm verifies the archives against package-lock.json before this runs.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const sources = {
  'xen-tune-core': ['packages/xen-math', 'public/xen-tune-core.browser.js'],
};

function digest(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) throw new Error('Unexpected link at ' + path);
  const data = stat.isDirectory()
    ? JSON.stringify(readdirSync(path).sort().map(name => [name, digest(join(path, name))]))
    : readFileSync(path);
  return createHash('sha256').update(data).digest('hex');
}

const manifest = '.xen-staged.json';
const previous = existsSync(manifest) ? JSON.parse(readFileSync(manifest)) : {};
for (const [pkg, paths] of Object.entries(sources)) {
  for (const path of paths) {
    const source = join('node_modules', pkg, path);
    const next = digest(source);
    const current = existsSync(path) ? digest(path) : null;
    if (current && current !== next && current !== previous[path]) {
      throw new Error('Local changes in ' + path + '. Move them aside before installing ' + pkg);
    }
    if (current !== next) {
      mkdirSync(dirname(path), { recursive: true });
      // Keep the previous install until the next npm ci, including files removed upstream.
      if (current) {
        const backup = join('node_modules', '.xen-previous', current, path);
        mkdirSync(dirname(backup), { recursive: true });
        renameSync(path, backup);
      }
      cpSync(source, path, { recursive: true });
    }
    previous[path] = next;
    writeFileSync(manifest, JSON.stringify(previous, null, 2));
  }
}
