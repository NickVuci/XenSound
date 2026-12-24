// Group isolation, revisions, global stop, token cancellation, resume races and clock snapshots
// for the Hz voice API (scheduleFrequencyVoices and startVoiceHz).
import assert from 'node:assert/strict';
import {createXenAudioEngine} from '../src/engine.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture({pending = false, outputTimestamp = null} = {}) {
  const oscillators = [],
    waiters = [];
  let contexts = 0;
  const param = () => {
    const events = [],
      p = {value: 1, events};
    for (const n of [
      'setValueAtTime',
      'linearRampToValueAtTime',
      'exponentialRampToValueAtTime',
      'setValueCurveAtTime',
      'setTargetAtTime',
      'cancelScheduledValues'
    ])
      p[n] = (...a) => events.push([n, ...a]);
    return p;
  };
  const context = {
    state: pending ? 'suspended' : 'running',
    currentTime: 10,
    sampleRate: 48000,
    destination: {},
    resume: () =>
      pending
        ? new Promise(r =>
            waiters.push(() => {
              context.state = 'running';
              r();
            })
          )
        : Promise.resolve(),
    createOscillator() {
      const o = {
        frequency: param(),
        starts: [],
        stops: [],
        connect(n) {
          this.envelope = n;
        },
        disconnect() {},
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
      return {
        gain: param(),
        connect(n) {
          this.target = n;
        },
        disconnect() {}
      };
    },
    createWaveShaper() {
      return {
        connect(n) {
          this.target = n;
        }
      };
    },
    ...(outputTimestamp ? {getOutputTimestamp: () => outputTimestamp} : {})
  };
  const errors = [];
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
    context,
    errors,
    contexts: () => contexts,
    resume: () => waiters.splice(0).forEach(f => f())
  };
}
const gateEvents = o => o.envelope.target.gain.events;
// A scheduled voice ends naturally with one stop() at release + fade + margin.
const naturalOnly = (o, release) =>
  o.stops.length === 1 && Math.abs(o.stops[0] - (release + 0.06 + 0.01)) < 1e-9;
const silenced = (o, at) =>
  gateEvents(o).some(e => e[0] === 'setValueAtTime' && e[1] === 0 && e[2] === at) &&
  o.stops.includes(at);
const voice = (id, hz, onset, release, extra = {}) => ({
  voiceId: id,
  frequencyHz: hz,
  onsetAudioSeconds: onset,
  releaseAudioSeconds: release,
  ...extra
});

// Scheduling needs a prepared, running context and a group.
{
  const f = fixture();
  assert.throws(
    () => f.engine.scheduleFrequencyVoices([voice('a', 220, 11, 12)], {groupId: 'transport'}),
    /prepare/
  );
  assert.throws(() => f.engine.scheduleFrequencyVoices([], {}), /groupId/);
  await f.engine.prepare();
  assert.equal(
    f.engine.scheduleFrequencyVoices([], {groupId: 'transport'}).length,
    0,
    'empty sequences are fine'
  );
}

// Timing is exact; past voices never burst; late voices are clamped to now.
{
  const f = fixture();
  await f.engine.prepare();
  const tokens = f.engine.scheduleFrequencyVoices(
    [
      voice('a', 330, 11, 12),
      voice('b', 660, 11.5, 12.5),
      voice('old', 220, 8, 9.5), // ended before now: skipped
      voice('late', 220, 9, 10.5) // started before now, still sounding: clamped to now
    ],
    {groupId: 'transport'}
  );
  assert.deepEqual(
    tokens.map(t => t.voiceId),
    ['a', 'b', 'late']
  );
  const [a, b, late] = f.oscillators;
  assert.equal(a.frequency.value, 330);
  assert.equal(b.frequency.value, 660);
  assert.deepEqual(a.starts, [11]);
  assert.deepEqual(b.starts, [11.5]);
  assert.deepEqual(
    late.starts,
    [10],
    'a note already started is clamped to now, not replayed from the start'
  );
  assert.ok(
    Math.abs(late.stops[0] - (10.5 + 0.06 + 0.01)) < 1e-9,
    'and still ends at its scheduled release'
  );
}

// Group isolation: live auditions and scheduled groups cancel independently.
{
  const f = fixture();
  await f.engine.prepare();
  f.engine.scheduleFrequencyVoices([voice('t1', 220, 12, 14), voice('t2', 233, 12, 14)], {
    groupId: 'transport'
  });
  const transport = [...f.oscillators];
  const held = f.engine.startVoiceHz(300, {groupId: 'draw'});
  const live = f.oscillators.at(-1);
  f.engine.scheduleFrequencyVoices([voice('p1', 220, 10.05, 10.7), voice('p2', 277, 10.05, 10.7)], {
    groupId: 'preview'
  });
  const preview = f.oscillators.slice(3);
  assert.equal(preview.length, 2);
  // Replacing a preview cancels the earlier preview only.
  f.context.currentTime = 10.2;
  f.engine.cancelGroup('preview');
  assert.ok(
    preview.every(o => o.envelope.target.gain.events.some(e => e[0] === 'setValueCurveAtTime')),
    'earlier preview ended'
  );
  assert.ok(
    transport.every(
      o => !gateEvents(o).some(e => e[0] === 'setValueAtTime' && e[1] === 0 && e[2] === 10.2)
    ),
    'transport untouched by preview'
  );
  assert.ok(
    transport.every(o => naturalOnly(o, 14)),
    'no early stop on transport voices'
  );
  assert.equal(live.stops.length, 0, 'live voice untouched by preview');
  // Cancelling the transport group silences its future notes but not live sound.
  f.engine.cancelGroup('transport');
  assert.ok(
    transport.every(o => silenced(o, 10.2)),
    'future transport notes never start'
  );
  assert.equal(live.stops.length, 0, 'live voice not cut by a transport cancel');
  held.release();
  assert.equal(live.stops.length, 1);
}

// Stale revision: schedulers holding an old revision cannot start sound after a cancel.
{
  const f = fixture();
  await f.engine.prepare();
  const first = f.engine.scheduleFrequencyVoices([voice('a', 220, 11, 12)], {
    groupId: 'transport',
    revision: 0
  });
  assert.equal(first.length, 1);
  f.engine.cancelGroup('transport');
  assert.deepEqual(
    f.engine.scheduleFrequencyVoices([voice('b', 220, 11, 12)], {groupId: 'transport', revision: 0}),
    [],
    'old revision is ignored'
  );
  assert.equal(
    f.engine.scheduleFrequencyVoices([voice('c', 220, 11, 12)], {groupId: 'transport', revision: 1})
      .length,
    1,
    'current revision works'
  );
  assert.equal(
    f.engine.scheduleFrequencyVoices([voice('d', 220, 11, 12)], {groupId: 'other', revision: 0})
      .length,
    1,
    'other groups unaffected'
  );
}

// Global stop cancels every group and invalidates their revisions.
{
  const f = fixture();
  await f.engine.prepare();
  f.engine.scheduleFrequencyVoices([voice('a', 220, 12, 13)], {groupId: 'transport', revision: 0});
  f.engine.scheduleFrequencyVoices([voice('b', 220, 12, 13)], {groupId: 'other', revision: 0});
  f.engine.stopAll();
  assert.ok(
    f.oscillators.every(o => silenced(o, 10)),
    'all scheduled voices cancelled'
  );
  for (const groupId of ['transport', 'other'])
    assert.deepEqual(
      f.engine.scheduleFrequencyVoices([voice('c', 220, 12, 13)], {groupId, revision: 0}),
      []
    );
}

// Token cancel affects only its own voice and is safe twice or after the voice ended.
{
  const f = fixture();
  await f.engine.prepare();
  const [one, two] = f.engine.scheduleFrequencyVoices(
    [voice('one', 220, 12, 13), voice('two', 233, 12, 13)],
    {groupId: 'transport'}
  );
  one.cancel();
  one.cancel();
  assert.ok(silenced(f.oscillators[0], 10));
  assert.ok(naturalOnly(f.oscillators[1], 13), 'the other voice is untouched');
  f.oscillators[1].end();
  two.cancel();
  assert.ok(naturalOnly(f.oscillators[1], 13), 'cancelling an ended voice does nothing');
}

// cancelRevision targets one revision of one group.
{
  const f = fixture();
  await f.engine.prepare();
  f.engine.scheduleFrequencyVoices([voice('r0', 220, 12, 13)], {groupId: 'transport', revision: 0});
  f.engine.cancelGroup('transport'); // revision becomes 1 (silences r0)
  f.engine.scheduleFrequencyVoices([voice('r1', 220, 12, 13)], {groupId: 'transport', revision: 1});
  f.engine.cancelRevision('transport', 0);
  assert.ok(naturalOnly(f.oscillators[1], 13), 'revision 1 voice survives cancelling revision 0');
  f.engine.cancelRevision('transport', 1);
  assert.ok(silenced(f.oscillators[1], 10));
}

// Pending AudioContext.resume(): cancelling first means a held voice never starts later.
{
  const f = fixture({pending: true});
  f.engine.startVoiceHz(220, {groupId: 'draw'});
  f.engine.cancelGroup('draw');
  f.resume();
  await tick();
  assert.equal(f.oscillators.length, 0, 'scoped cancel during resume');
  const g = fixture({pending: true});
  g.engine.startVoiceHz(220, {groupId: 'draw'});
  g.engine.stopAll();
  g.resume();
  await tick();
  assert.equal(g.oscillators.length, 0, 'global stop during resume');
  const h = fixture({pending: true});
  const prep = h.engine.prepare();
  assert.throws(
    () => h.engine.scheduleFrequencyVoices([voice('a', 220, 11, 12)], {groupId: 'transport'}),
    /prepare/,
    'not running yet'
  );
  h.resume();
  await prep;
  assert.equal(
    h.engine.scheduleFrequencyVoices([voice('a', 220, 11, 12)], {groupId: 'transport'}).length,
    1
  );
}

// Clock snapshots.
{
  const f = fixture();
  assert.deepEqual(
    {...f.engine.getClockSnapshot(), performanceMs: 0},
    {audioSeconds: null, performanceMs: 0, state: 'none', clockRevision: 0}
  );
  await f.engine.prepare();
  const s = f.engine.getClockSnapshot();
  assert.equal(s.audioSeconds, 10);
  assert.equal(s.state, 'running');
  assert.equal(s.clockRevision, 1);
  assert.equal(s.anchor.audioSeconds, 10);
  assert.ok(Number.isFinite(s.performanceMs));
  const g = fixture({outputTimestamp: {contextTime: 9.9, performanceTime: 5000}});
  await g.engine.prepare();
  assert.deepEqual(
    g.engine.getClockSnapshot().anchor,
    {audioSeconds: 9.9, performanceMs: 5000},
    'uses the output timestamp when the browser provides one'
  );
  const h = fixture({outputTimestamp: {contextTime: 0, performanceTime: 0}});
  await h.engine.prepare();
  assert.equal(
    h.engine.getClockSnapshot().anchor.audioSeconds,
    10,
    'an unset output timestamp falls back to current time'
  );
}

console.log('voice-groups: ok');
