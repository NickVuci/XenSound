// Output limiter: options, fallback without AudioWorklet, latency reporting (mocked contexts).
// The limiter's sound is verified in real browsers by tests/render-limiter.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createXenAudioEngine, LIMITER_DEFAULTS} from '../src/engine.mjs';
import {checkLimiterOptions, limiterLatencyFrames} from '../src/limiter.mjs';

function context() {
  const param = () => ({value: 0, setValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {}});
  const node = () => ({connect() {}, disconnect() {}});
  return {state: 'running', currentTime: 1, sampleRate: 48000, baseLatency: 0.01, outputLatency: 0.02, destination: {},
    addEventListener() {}, removeEventListener() {}, resume: () => Promise.resolve(),
    createGain: () => ({...node(), gain: param()}), createWaveShaper: () => node()};
}

test('limiter options: defaults, false disables, ranges are validated', () => {
  assert.deepEqual({...checkLimiterOptions(true)}, {...LIMITER_DEFAULTS});
  assert.deepEqual({...checkLimiterOptions(undefined)}, {...LIMITER_DEFAULTS});
  assert.equal(checkLimiterOptions(false), null);
  assert.equal(checkLimiterOptions({threshold: 0.5}).threshold, 0.5);
  for (const bad of [{threshold: 0}, {threshold: 1}, {lookahead: -1}, {lookahead: 0.02}, {hold: 1}, {release: 0}, {threshold: NaN}])
    assert.throws(() => checkLimiterOptions(bad), RangeError);
  assert.throws(() => createXenAudioEngine({createContext: context, outputLimiter: {release: 9}}), RangeError);
  // The threshold sits exactly at the protector's linear limit, so the limiter never changes what the
  // protector alone would have passed unchanged.
  assert.equal(LIMITER_DEFAULTS.threshold, 0.6);
  assert.equal(limiterLatencyFrames(LIMITER_DEFAULTS, 48000), 145);
});

test('without AudioWorklet the chain stays protector-only and adds no latency', async () => {
  const audio = createXenAudioEngine({createContext: context});
  await audio.prepare();
  assert.equal(audio.getStatus().outputStage, 'protector');
  assert.equal(audio.getStatus().outputStageLatencyMs, 0);
  assert.ok(Math.abs(audio.outputLatency() - 30) < 1e-9);
});

test('outputLimiter: false keeps the protector-only chain', async () => {
  const audio = createXenAudioEngine({createContext: context, outputLimiter: false});
  await audio.prepare();
  assert.equal(audio.getStatus().outputStage, 'protector');
});
