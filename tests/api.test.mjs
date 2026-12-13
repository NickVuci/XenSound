import test from 'node:test';
import assert from 'node:assert/strict';
import { createXenAudioEngine, instruments, synthesis, isAudibleFrequency } from '../index.mjs';
import { isAudibleFrequency as validate } from '../packages/xen-math/frequency.mjs';

test('XenSound loads without a browser and shares the XenCore frequency contract', () => {
  assert.equal(typeof createXenAudioEngine, 'function');
  assert.equal(typeof instruments.validateInstance, 'function');
  assert.ok(synthesis.HYBRID_PRESETS.length > 0);
  assert.equal(isAudibleFrequency, validate);
});
