// Prints the version tag this commit should get, or nothing when no file that other repositories install
// has changed since the last tag. The first two numbers come from package.json; the last counts up by itself:
// v0.1.0, v0.1.1, … then v0.2.0 once package.json says 0.2.0. Needs the full history and its tags.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const git = (...args) => execFileSync('git', args, {encoding: 'utf8'}).trim();
const {version, files} = JSON.parse(readFileSync('package.json', 'utf8'));
const series = 'v' + version.split('.').slice(0, 2).join('.') + '.';
const tags = git('tag', '--list', 'v*').split('\n').filter(tag => /^v\d+\.\d+\.\d+$/.test(tag));

const installed = ['package.json', ...files.map(path => (path.startsWith('!') ? ':(exclude)' + path.slice(1) + '/*' : path))];
const last = git('tag', '--list', 'v*', '--merged', 'HEAD', '--sort=-version:refname').split('\n').find(tag => tags.includes(tag));
if (!last || git('diff', '--name-only', last, 'HEAD', '--', ...installed)) {
  const used = tags.filter(tag => tag.startsWith(series)).map(tag => Number(tag.slice(series.length)));
  console.log(series + (used.length ? Math.max(...used) + 1 : 0));
}
