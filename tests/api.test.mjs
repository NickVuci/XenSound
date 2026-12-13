import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { createXenAudioEngine, instruments, synthesis, offline, analysis, isAudibleFrequency } from '../index.mjs';
import { isAudibleFrequency as validate } from '../packages/xen-math/frequency.mjs';

test('XenSound loads without a browser and shares the XenCore frequency contract', () => {
  assert.equal(typeof createXenAudioEngine, 'function');
  assert.equal(typeof instruments.validateInstance, 'function');
  assert.ok(synthesis.HYBRID_PRESETS.length > 0);
  assert.equal(typeof offline.renderOffline, 'function');
  assert.equal(typeof analysis.loudness, 'function');
  assert.equal(isAudibleFrequency, validate);
});

// The public API is exactly these five entry points. Apps (XenStudio and everything after it) import
// only them; every other file is internal. Changing what an entry point exports is an API change:
// update tests/api-surface.json in the same commit, and say so in the changelog.
const ENTRIES = {engine: 'index.mjs', instruments: 'instruments.mjs', synthesis: 'synthesis.mjs', offline: 'offline.mjs', analysis: 'analysis.mjs'};

test('public API surface matches tests/api-surface.json', async () => {
  const expected = JSON.parse(readFileSync(new URL('./api-surface.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(ENTRIES).sort());
  for (const [name, file] of Object.entries(ENTRIES)) {
    const actual = Object.keys(await import('../packages/xen-audio/' + file)).sort();
    const added = actual.filter(k => !expected[name].includes(k)), removed = expected[name].filter(k => !actual.includes(k));
    assert.deepEqual({added, removed}, {added: [], removed: []}, name + ' (' + file + ') exports changed');
  }
});

test('package exports map lists every public entry point', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.exports['.'], './index.mjs');
  for (const [name, file] of Object.entries(ENTRIES))
    assert.equal(pkg.exports['./' + name], './packages/xen-audio/' + file, name);
});
