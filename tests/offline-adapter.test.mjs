// The offline adapter reports render completion so audio-clock timers can never be stranded.
import test from 'node:test';
import assert from 'node:assert/strict';
import {offlineAdapter} from '../src/offline-context.mjs';

test('whenFinished runs pending callbacks on complete, immediately afterwards, and can be unhooked', () => {
  let complete;
  const ctx = {currentTime: 0, sampleRate: 48000, destination: {}, addEventListener(type, fn) { if (type === 'complete') complete = fn; }};
  const a = offlineAdapter(ctx), ran = [];
  a.whenFinished(() => ran.push('first'));
  const unhook = a.whenFinished(() => ran.push('unhooked'));
  unhook();
  assert.equal(a.finished, false);
  complete();
  assert.equal(a.finished, true);
  assert.deepEqual(ran, ['first']);
  a.whenFinished(() => ran.push('late'));
  assert.deepEqual(ran, ['first', 'late']);
});
