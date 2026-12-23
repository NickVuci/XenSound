// Voice graph, bounded output, independent smooth fades, Stop and cleanup for Hz voices.
import assert from 'node:assert/strict';
import {createXenAudioEngine, isAudibleFrequency, outputCurve} from '../src/engine.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture({pending = false, fallback = false} = {}) {
  const oscillators = [],
    gains = [],
    shapers = [],
    waiters = [],
    errors = [];
  let contexts = 0;
  const param = () => {
    const events = [],
      p = {value: 1, events};
    for (const name of [
      'setValueAtTime',
      'linearRampToValueAtTime',
      'exponentialRampToValueAtTime',
      'setValueCurveAtTime',
      'setTargetAtTime',
      'cancelScheduledValues',
      'cancelAndHoldAtTime'
    ])
      p[name] = (...args) => events.push([name, ...args]);
    if (fallback) delete p.cancelAndHoldAtTime;
    return p;
  };
  const context = {
    state: pending ? 'suspended' : 'running',
    currentTime: 5,
    sampleRate: 48000,
    destination: {},
    resume: () => (pending ? new Promise(resolve => waiters.push(resolve)) : Promise.resolve()),
    createOscillator() {
      const o = {
        frequency: param(),
        starts: [],
        stops: [],
        disconnected: false,
        connect(node) {
          this.envelope = node;
        },
        disconnect() {
          this.disconnected = true;
        },
        start(at) {
          this.starts.push(at);
        },
        stop(at) {
          this.stops.push(at);
        },
        end() {
          this.onended();
        }
      };
      oscillators.push(o);
      return o;
    },
    createGain() {
      const g = {
        gain: param(),
        connect(node) {
          this.target = node;
        },
        disconnect() {
          this.disconnected = true;
        }
      };
      gains.push(g);
      return g;
    },
    createWaveShaper() {
      const s = {
        connect(node) {
          this.target = node;
        }
      };
      shapers.push(s);
      return s;
    }
  };
  const engine = createXenAudioEngine({
    createContext: () => {
      contexts++;
      return context;
    },
    onError: e => errors.push(e)
  });
  return {
    engine,
    oscillators,
    gains,
    shapers,
    errors,
    context,
    contexts: () => contexts,
    resume: () => { context.state = 'running'; waiters.splice(0).forEach(resolve => resolve()); }
  };
}
const curves = o => o.envelope.target.gain.events.filter(e => e[0] === 'setValueCurveAtTime');
const note = (voiceId, frequencyHz, onsetAudioSeconds, releaseAudioSeconds) =>
  ({voiceId, frequencyHz, onsetAudioSeconds, releaseAudioSeconds});

for (const n of [NaN, Infinity, -Infinity, 0, 14.99, 16001])
  assert.equal(isAudibleFrequency(n), false);
for (const n of [15, 220, 16000]) assert.equal(isAudibleFrequency(n), true);

// One context; scheduled voices are silent until their attack; natural release is a smooth fade.
const f = fixture();
await f.engine.prepare();
f.engine.scheduleFrequencyVoices([note('a', 220, 5.02, 5.72), note('b', 440, 5.02, 5.72)],
  {groupId: 'transport'});
assert.equal(f.contexts(), 1);
assert.deepEqual(f.oscillators.map(o => o.frequency.value), [220, 440]);
const first = f.oscillators[0];
assert.deepEqual(first.starts, [5.02]);
assert.equal(first.envelope.gain.value, 0, 'New voices are silent before any scheduled attack.');
assert.ok(Math.abs(first.stops[0] - 5.79) < 1e-9);
const natural = curves(first)[0];
assert.ok(Math.abs(natural[2] - 5.72) < 1e-9);
assert.equal(natural[3], 0.06);
assert.equal(natural[1][0], 1);
assert.equal(natural[1].at(-1), 0);
// Bounded output: attenuated input into a monotone soft clipper.
assert.equal(f.gains[0].gain.value, 0.25);
assert.equal(f.shapers[0].curve, outputCurve);
assert.equal(outputCurve[16384], 0);
assert.ok(outputCurve.every(v => Number.isFinite(v) && Math.abs(v) <= 0.95));
for (let i = 1; i < outputCurve.length; i++) assert.ok(outputCurve[i] >= outputCurve[i - 1]);
for (let i = 14500; i < 18200; i++) {
  const x = ((i / 32768) * 2 - 1) * 4;
  if (Math.abs(x) < 0.6)
    assert.ok(Math.abs(outputCurve[i] - x) < 1e-7, 'Ordinary output is unchanged.');
}

// A held voice starts at once in a running context, glides in place, and fades once.
const held = f.engine.startVoiceHz(440, {wave: 'sawtooth', gain: 0.018});
const live = f.oscillators.at(-1);
assert.equal(live.type, 'sawtooth');
assert.equal(live.frequency.value, 440);
assert.deepEqual(live.starts, [5], 'a running context starts a live voice at once, with no lead');
assert.equal(live.envelope.gain.events[1][1], 0.018);
assert.ok(Math.abs(live.envelope.gain.events[1][2] - 5.004) < 1e-9, 'live notes use a short attack');
held.retuneHz(880);
assert.deepEqual(live.frequency.events.at(-1), ['setTargetAtTime', 880, 5, 0.008]);
assert.equal(live.stops.length, 0);
f.context.currentTime = 5.01;
held.release();
held.release();
assert.equal(curves(live).length, 1, 'a second release is ignored');
assert.ok(Math.abs(live.stops[0] - 5.08) < 1e-9);
const stoppingCount = live.stops.length;
f.engine.stopAll();
assert.equal(live.stops.length, stoppingCount, 'An active fade is never restarted.');
for (const o of f.oscillators) o.end();
assert.ok(
  f.oscillators.every(
    o => o.disconnected && o.envelope.disconnected && o.envelope.target.disconnected
  ),
  'ended voices release every node'
);

// A held voice requested before the context runs starts at its latest pitch.
const early = fixture({pending: true});
early.engine.startVoiceHz(220).retuneHz(440);
early.resume();
await tick();
assert.equal(early.oscillators[0].frequency.value, 440);
const pending = fixture({pending: true});
pending.engine.startVoiceHz(220).release();
pending.resume();
await tick();
assert.equal(pending.oscillators.length, 0, 'released before resume: never starts');

// Stopping never edits attack/decay automation, with or without cancelAndHoldAtTime.
for (const fallback of [false, true])
  for (const when of [5.026, 5.3, 5.725]) {
    const sample = fixture({fallback});
    await sample.engine.prepare();
    sample.engine.scheduleFrequencyVoices([note('n', 220, 5.02, 5.72)], {groupId: 'transport'});
    const o = sample.oscillators[0];
    const before = structuredClone(o.envelope.gain.events);
    sample.context.currentTime = when;
    sample.engine.stopAll();
    assert.deepEqual(
      o.envelope.gain.events,
      before,
      'Releasing never edits attack/decay automation in either browser path.'
    );
    assert.ok(!o.envelope.gain.events.some(e => e[0].startsWith('cancel')));
  }

// An unavailable audio device reports through onError.
let errorCount = 0;
const broken = createXenAudioEngine({
  createContext: () => {
    throw Error('Unavailable');
  },
  onError: () => errorCount++
});
broken.startVoiceHz(220);
await tick();
assert.equal(errorCount, 1);
await assert.rejects(broken.prepare());
console.log('Voice graph, bounded output, independent smooth fades, Stop and cleanup passed.');
