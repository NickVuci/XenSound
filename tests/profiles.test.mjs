// Playback profiles (audit 2026-12-13, G-3.3): settings per profile, the calibration fallback, and the
// engine setters they use.
import test from 'node:test';
import assert from 'node:assert/strict';
import {PLAYBACK_PROFILES, profileSettings, applyProfile} from '../src/synthesis.mjs';
import {createXenAudioEngine} from '../src/engine.mjs';

test('standard is the engine defaults; every profile documents what it changes', () => {
  assert.deepEqual(profileSettings('standard'), {profile: 'standard', latencyHint: 'interactive', overloadPolicy: 'stop', calibrated: false, note: null, budget: 512});
  for (const [id, p] of Object.entries(PLAYBACK_PROFILES)) assert.ok(p.label && p.description.length > 40, id);
  assert.equal(profileSettings('offline').budget, 1e6);
  assert.throws(() => profileSettings('turbo'), RangeError);
});

test('calibrated profiles scale the measured capacity, and fall back to 512 without a calibration', () => {
  const calibration = {capacityOVE: 1228.8};
  assert.equal(profileSettings('balanced', calibration).budget, 922);
  assert.equal(profileSettings('max-fidelity', calibration).budget, 737);
  assert.equal(profileSettings('mobile', calibration).overloadPolicy, 'steal-releases');
  assert.equal(profileSettings('balanced', {capacityOVE: 10}).budget, 64);
  const none = profileSettings('balanced', null);
  assert.equal(none.budget, 512); assert.equal(none.calibrated, false); assert.match(none.note, /Not calibrated/);
});

test('applyProfile sets budget and policy; a new latency hint replaces the context at the next prepare', async () => {
  const hints = [];
  const fake = ({latencyHint}) => { hints.push(latencyHint); return {state: 'running', currentTime: 0, sampleRate: 48000, destination: {},
    addEventListener() {}, removeEventListener() {}, resume: () => Promise.resolve(), close() { this.state = 'closed'; },
    createGain: () => ({gain: {value: 1, setTargetAtTime() {}}, connect() {}, disconnect() {}}), createWaveShaper: () => ({connect() {}, disconnect() {}})}; };
  const engine = createXenAudioEngine({createContext: fake, outputLimiter: false});
  await engine.prepare();
  assert.equal(applyProfile(engine, profileSettings('balanced', {capacityOVE: 1000})), true);
  assert.equal(engine.getStatus().budget, 750);
  assert.equal(engine.getOverloadPolicy(), 'stop');
  await engine.prepare();
  assert.deepEqual(hints, ['interactive', 'balanced']);
  assert.equal(applyProfile(engine, profileSettings('balanced', {capacityOVE: 1000})), false, 'same hint: context kept');
  assert.throws(() => engine.setBudget(0), RangeError);
  assert.throws(() => engine.setLatencyHint('fast'), RangeError);
});
