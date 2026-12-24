// Predictive cost timeline (audit 2026-12-13, G-0.3): projectCostTimeline is pure, so its lifetimes
// and section keys are checked here against the engine's own rules. tests/render-cost-timeline.mjs
// compares it with the real engine in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {projectCostTimeline, HYBRID_PRESETS, fxCost, hybridCost} from '../src/synthesis.mjs';
import {LEGACY_PRESETS} from '../src/synthesis/legacy-presets.mjs';
import {instantiate, editInstance, getPreset, DEFAULT_PRESET_ID} from '../src/instruments.mjs';
import {FX_IDLE, fxSections, reverbCost, FX_COST} from '../src/synthesis/hybrid/fx.mjs';
import {HYBRID_STOP_MARGIN} from '../src/synthesis/hybrid/engine.mjs';

const dry = HYBRID_PRESETS.find(p => !['fx.drive', 'fx.chorus.mix', 'fx.delay.mix', 'fx.reverb.mix'].some(k => p.values[k] > 0) && p.values['fx.trim'] === 1);
const NOFX = {'fx.drive': 0, 'fx.chorus.mix': 0, 'fx.delay.mix': 0, 'fx.reverb.mix': 0, 'fx.trim': 1};
const REVERB = {'fx.reverb.mix': 0.3, 'fx.reverb.size': 2, 'fx.reverb.preDelay': 0.02};
const make = (id, changes = {}) => editInstance(instantiate(dry, {instanceId: id}), {...NOFX, ...changes});
const note = (id, instrument, on, off, extra = {}) => ({voiceId: id, onsetAudioSeconds: on, releaseAudioSeconds: off, frequencyHz: 220, dynamic: 0.1, instrument, ...extra});
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, a + ' != ' + b);

test('an oscillator voice costs 1 OVE from onset − lookahead to release + 70 ms (+ margin)', () => {
  const r = projectCostTimeline([{voiceId: 'a', onsetAudioSeconds: 1, releaseAudioSeconds: 2, frequencyHz: 440}], null, {steps: true});
  assert.equal(r.peak.ove, 1);
  close(r.peak.at, 0.75); assert.equal(r.peak.onset, 1); assert.equal(r.peak.voiceId, 'a');
  close(r.end, 2 + 0.07 + 0.01);
  assert.deepEqual(r.steps.map(s => s.ove), [1, 0]);
});

test('a hybrid voice holds costPerVoice until release + amp.release + stop margin', () => {
  const i = make('a');
  const r = projectCostTimeline([note('n', i, 0.5, 1.5)], null, {lookahead: 0.1, margin: 0});
  close(r.peak.ove, hybridCost(i.values), 1e-6);
  close(r.peak.at, 0.4);
  close(r.end, 1.5 + i.values['amp.release'] + HYBRID_STOP_MARGIN + 256 / 48000);
  assert.equal(r.peak.racks, 0); assert.equal(r.peak.rackShare, 0);
});

test('voices overlap and sum; peak names the note that brings it', () => {
  const i = make('a'), c = hybridCost(i.values);
  const r = projectCostTimeline([note('x', i, 0, 1), note('y', i, 0.5, 1), note('z', i, 3, 4)], null);
  close(r.peak.ove, 2 * c, 1e-6);
  assert.equal(r.peak.voiceId, 'y'); assert.equal(r.peak.activeVoices, 2);
});

test('a rack is charged once while it lives, and retires tail + FX_IDLE after its last voice', () => {
  const i = make('a', REVERB), voice = hybridCost(i.values), rack = reverbCost(2.02);
  close(fxCost(i.values), rack, 1e-9);
  const end = 1 + i.values['amp.release'] + HYBRID_STOP_MARGIN + 256 / 48000;
  const r = projectCostTimeline([note('x', i, 0, 1), note('y', i, 0.2, 1)], null, {margin: 0, steps: true});
  close(r.peak.ove, 2 * voice + rack, 1e-6);
  close(r.peak.racks, rack, 1e-6); assert.equal(r.peak.sections, 1);
  close(r.peak.rackShare, rack / (2 * voice + rack), 1e-6);
  close(r.end, end + 2.02 + FX_IDLE);
  // A later voice before the section retires keeps it (charged once); after, it is charged again.
  const gap = t => projectCostTimeline([note('x', i, 0, 1), note('y', i, t, t + 0.1)], null, {margin: 0, lookahead: 0, steps: true});
  const keep = gap(end + 2.02 + FX_IDLE - 0.01), reopen = gap(end + 2.02 + FX_IDLE + 0.01);
  assert.equal(keep.steps.filter(s => s.racks === 0).length, 1, 'one section life');
  assert.equal(reopen.steps.filter(s => s.racks === 0).length, 2, 'two section lives');
});

test('instances with equal delay and reverb settings and destination share one section (G-4.1)', () => {
  const a = make('a', REVERB), b = make('b', {...REVERB, 'fx.drive': 0.3}), c = make('c', {...REVERB, 'fx.reverb.size': 3});
  const shared = reverbCost(2.02), at = (list, opts) => projectCostTimeline(list, null, opts).peak;
  // a and b share the reverb; b adds its own instance section (drive).
  let p = at([note('a', a, 0, 1), note('b', b, 0, 1)]);
  close(p.racks, shared + FX_COST.drive, 1e-6); assert.equal(p.sections, 2);
  // Different settings: a second shared section.
  p = at([note('a', a, 0, 1), note('c', c, 0, 1)]);
  close(p.racks, shared + reverbCost(3.02), 1e-6);
  // Same settings, different destination: one each.
  p = at([note('a', a, 0, 1, {busId: 'bus1'}), note('b', a, 0, 1, {busId: 'bus2'})]);
  close(p.racks, 2 * shared, 1e-6);
  // The keys are the engine's: two instances of one patch get separate instance sections (chorus).
  const ch = {'fx.chorus.mix': 0.4};
  const [s1] = fxSections({...make('x').values, ...ch}, 'x', 'd'), [s2] = fxSections({...make('y').values, ...ch}, 'y', 'd');
  assert.notEqual(s1.key, s2.key); assert.equal(s1.cost, FX_COST.chorus); assert.equal(s1.tail, 0.05);
});

test('lookahead moves charges earlier; mixer is a constant reservation; over is the first crossing', () => {
  const i = make('a', REVERB), voice = hybridCost(i.values), rack = reverbCost(2.02);
  const events = Array.from({length: 6}, (_, k) => note('n' + k, i, k * 0.1, 3));
  const r = projectCostTimeline(events, null, {lookahead: 0.25, mixer: 10, budget: 10 + rack + 3.5 * voice});
  close(r.peak.ove, 10 + rack + 6 * voice, 1e-6);
  assert.equal(r.peak.mixer, 10);
  assert.equal(r.over.voiceId, 'n3'); close(r.over.at, 0.05); close(r.over.ove, 10 + rack + 4 * voice, 1e-6);
  assert.equal(projectCostTimeline(events, null, {budget: 1e6}).over, null);
  // Without a budget there is no crossing to report.
  assert.equal(projectCostTimeline(events, null).over, null);
});

test('synced delays: the section tail follows the slowest tempo on the voice beat clock', () => {
  const v = {'fx.delay.mix': 0.3, 'fx.delay.sync': '1/4', 'fx.delay.feedback': 0.5};
  const i = make('a', v);
  const ramp = {age: 0, projectSeconds: 0, beats: {t: [0, 10, 20], b: [0, 10, 40]}};   // 60 bpm, then 120 bpm
  const [slow] = fxSections(i.values, 'a', 'd', ramp), [fixed] = fxSections(i.values, 'a', 'd', {age: 0, projectSeconds: 0, bpm: 120});
  close(slow.tail, 2 * fixed.tail, 1e-9);
});

test('instruments by id, legacy definitions and per-event overrides resolve as the engine does', () => {
  const i = make('a', REVERB);
  const byId = projectCostTimeline([note('n', 'a', 0, 1)], new Map([['a', i]])).peak.ove;
  close(byId, projectCostTimeline([note('n', i, 0, 1)]).peak.ove);
  assert.throws(() => projectCostTimeline([note('n', 'zz', 0, 1)], [i]), /Unknown instrument/);
  // An override that switches the reverb off removes the rack for that voice.
  const off = projectCostTimeline([note('n', i, 0, 1, {expression: {overrides: {'fx.reverb.mix': 0}}})]).peak;
  assert.equal(off.racks, 0);
  // The built-in oscillator: 1 OVE, no rack.
  const basic = instantiate(getPreset(DEFAULT_PRESET_ID), {instanceId: 'b'});
  assert.equal(projectCostTimeline([note('n', basic, 0, 1)]).peak.ove, 1);
  // A retired definition plays (and costs) as its hybrid conversion.
  for (const legacy of LEGACY_PRESETS.slice(0, 6)) {
    const r = projectCostTimeline([note('n', instantiate(legacy, {instanceId: 'l'}), 0, 1)]);
    assert.ok(r.peak.ove > 0, legacy.presetId);
  }
});

test('invalid input is rejected', () => {
  assert.throws(() => projectCostTimeline(null), TypeError);
  assert.throws(() => projectCostTimeline([{voiceId: 'a', onsetAudioSeconds: 1, releaseAudioSeconds: 1}]), RangeError);
  assert.throws(() => projectCostTimeline([], null, {lookahead: -1}), RangeError);
  assert.throws(() => projectCostTimeline([], null, {budget: NaN}), RangeError);
  assert.equal(projectCostTimeline([]).peak.ove, 0);
});
