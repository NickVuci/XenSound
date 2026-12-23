# XenSound engine (packages/xen-audio)

Public entry points: `index.mjs` (engine), `instruments.mjs`, `synthesis.mjs`, `offline.mjs`,
`analysis.mjs`. Everything else here is internal. See the repository README.

## Voice shell (B.01.3)

Standalone ES-module audio library, extracted from [TemperamentExplorer audio.mjs](https://github.com/NickVuci/TemperamentExplorer/blob/fa84853aaddf9c396231ef6693a50e31c973d109/src/ui/audio.mjs).
Uses XenCore frequency bounds. The voice shell works independently of the editor and project schema.
It uses Web Audio and accepts physical frequency and audio-clock seconds.

```js
import {createXenAudioEngine} from './packages/xen-audio/index.mjs';
const audio = createXenAudioEngine({onError: console.error});
// Call from a user gesture, e.g. Play.
await audio.prepare();
const held = audio.startVoiceHz(317.25, {groupId:'draw', wave:'sine', gain:.12});
held.retuneHz(440.17);
held.release();

const t = audio.currentTime() + .05;
audio.scheduleFrequencyVoices([
  {voiceId:'flat', frequencyHz:330, onsetAudioSeconds:t, releaseAudioSeconds:t+1},
  {voiceId:'curve', onsetAudioSeconds:t, releaseAudioSeconds:t+2,
   pitchCurve:[{offsetSeconds:0,hz:220},{offsetSeconds:1,hz:440},{offsetSeconds:2,hz:330}]}
], {groupId:'transport'});
// audio.cancelGroup('transport'); or audio.stopAll();
```

## Contract

- `prepare()`: resolve after the context is ready. One shared audio context per instance;
  inject createContext for testing. Default uses interactive browser AudioContext.
- `startVoiceHz(hz, {groupId='live', wave='sine', gain=.14})`: returns a handle
  with retuneHz, release and cancel. Retunes the existing oscillator with an 8 ms
  time constant. Release/cancel are idempotent. Pending context starts are invalidated
  by release, group/revision cancellation or global Stop.
- `scheduleFrequencyVoices(events, {groupId, revision?})`: schedules polyphonic
  sustained events using the audio clock. Supply a single frequencyHz OR a pitchCurve,
  beginning at offset 0 with strictly increasing seconds within the event's duration;
  the final value holds until release. Each segment is exponential in Hz (linear in
  logarithmic pitch/cents), using native AudioParam ramps. Already expired events are
  skipped; partially elapsed events start at their interpolated position.
  Returns individual cancellation tokens. Entire batch is validated before scheduling.
- `currentTime()`: audio seconds, null before context creation.
  `getClockSnapshot()`, `outputLatency()`: inherited clock/latency information.
- `groupRevision(id)`, `cancelGroup(id)`, `cancelRevision(id, revision)`:
  isolated cancellation; callers can capture groupRevision and pass it when scheduling
  to reject stale work. cancelRevision cancels existing/pending matching voices, not
  subsequent scheduling; use cancelGroup to invalidate a scheduler.
- `stopAll()`: cancels all groups, including pending resumes.
  Sounding voices fade for 60 ms; future voices are silent. Normal notes sustain
  until release time and then fade, so envelope tails are not part of the pitch curve.
- Four built-in oscillator waves, gain in [0,1] before the inherited protected output.
  Frequency bounds 15–16000 Hz (and below Nyquist when sample rate is known).
  Bounds are engineering policy inherited from the donor, not musical quantization.
  Curve point limit 16384; no fixed semitone, scale, tonic, period or MIDI assumption.

## Verification

`npm --prefix packages/xen-audio test` runs the voice graph, fade, group, revision and
resume-race tests plus direct-Hz and instrument contract tests. The donor-specific HexBoard UI
integration tests are not copied. `npm --prefix packages/xen-audio run test:render`
runs native Chromium OfflineAudioContext PCM tests with Playwright installed separately
(or PLAYWRIGHT_MODULE pointing at its index.mjs). The CI workflow runs both.
Tests cover off-grid frequency accuracy, exponential curves, live retuning,
32 simultaneous voices, output protection, short notes, cancellation and silence.

## Scope

The donor application is untouched. This package is a candidate shared library;
consumer migration, real-device listening/latency measurements, transport and
canvas are separate milestones. Browser/device audio output may differ from
offline rendering. No new production dependency or audio effects added.

## B.01.8a lifecycle

`getStatus()` reports context state, clock revision, allocated voice count and
capacity. `dispose()` permanently invalidates pending work, disconnects graphs
and closes the context; repeated calls return the same promise. Resume requests
share one promise; a running context that becomes suspended/interrupted/closed
invalidates groups and disconnects all voices. `maxVoices` defaults to 512,
configurable from 1 to 4096; scheduled Hz batches preflight capacity and reject
rather than silently steal voices. Allocated voices include scheduled and fading
voices until cleanup. Failed Hz scheduling rolls back created graphs. The default
synthesis envelopes, gains, waves and frequency policy are unchanged.

## Output stage

Every voice and bus feeds one mix input, then: input gain (0.25 × headroom) → **output limiter** →
**protector** (static soft clipper: identity up to 0.6, ceiling 0.95) → master volume → device.

- The limiter (`limiter.mjs`, AudioWorklet) is a linked-stereo peak limiter with a 3 ms look-ahead,
  threshold 0.6 (the protector's linear limit), 40 ms hold and 0.25 s release. Below the threshold it
  is a pure delay (gain exactly 1); above it the gain is already down when the peak arrives, so the
  protector never bends the waveform. Measured in Chromium: a 6-voice chord peaking near 2.0 has
  −40 dB residual distortion through the limiter against −14 dB through the protector alone.
- Its delay (145 frames at 48 kHz) is reported: `getStatus().outputStage` (`'limiter'` or
  `'protector'`), `getStatus().outputStageLatencyMs`, and it is included in `outputLatency()` and
  `audibleTime()`. Scheduling on the audio clock is unchanged.
- `createXenAudioEngine({outputLimiter})`: `true` (default), `false` (protector only) or
  `{threshold, lookahead, hold, release}`. Without AudioWorklet the chain stays protector-only.
- Offline renders: use `renderOffline()` from `offline.mjs`. It removes the delay, so an export is
  aligned to the audio clock and sounds like playback. Measurements of an instrument itself pass
  `engineOptions: {outputLimiter: false}`.

Master volume: setMasterVolume(value) / getMasterVolume() use a separate post-protection gain in [0,1], default 1. Changes are smoothed with an 8 ms time constant and do not modify voice amplitudes or project data.

Audio preparation has a configurable resumeTimeoutMs (default 5000 ms). A blocked
browser resume fails visibly and a subsequent explicit user gesture can retry;
no permission bypass or automatic retry is attempted. Output timestamps more
than one second away from the current performance clock are rejected in favor of
reported latency. A native real-time audio prerequisite probe runs before the
unified browser suite; Linux CI provisions a virtual PulseAudio output device.

The audible clock conservatively selects the earlier of a valid output-timestamp projection and the processing clock minus reported base/output buffering. No latency is deducted twice. Timestamp age outside -100 to +250 ms falls back to reported buffering. `setAdditionalOutputDelayMs(0..1000)` adjusts only `audibleTime()`, not `currentTime()` or scheduled sound. Default zero; consumers should change calibration only while stopped/paused. Real device delay may differ from browser estimates.

## Instruments

Instrument voices go through the same voice shell as the Hz API: groups, revisions, Stop,
interruption, capacity and the output stage behave the same way. Pitch stays in Hz and is never
rounded to a scale; timbre comes from an instrument instance.

```js
import {instantiate} from './packages/xen-audio/instruments.mjs';
import {bankEntry} from './packages/xen-audio/synthesis.mjs';   // importing registers the hybrid engine
const brass = instantiate(bankEntry('xs.brass').preset, {instanceId: 'brass-1'});
await audio.prepareInstruments([brass]);
audio.scheduleInstrumentVoices([{voiceId: 'a', instrument: brass, dynamic: .14,
  onsetAudioSeconds: t, releaseAudioSeconds: t + 1, frequencyHz: 317.25}], {groupId: 'transport'});
const held = audio.startInstrumentVoice(220, brass);   // release() plays the instrument's release tail
```

- **One synthesis engine (D-049).** `xs.hybrid@1`: two sources (wavetable, additive up to 256
  partials, four-operator PM with feedback, fixed Hz offsets and exponential decays, or sample),
  sub oscillator, noise, a state-variable filter (low-pass, band-pass, high-pass, notch),
  saturation, a modulation matrix and per-instrument effects. `xs.basic-oscillator@1` (the
  "Reference sine") is the plain tone path, sample-identical to the Hz API per voice, at 1 OVE.
- **Retired definitions still load.** `xs.subtractive`, `xs.additive`, `xs.fm`, `xs.pm` and
  `xs.sample` instruments validate as before and play through the hybrid engine: the synthesis
  layer converts them (`toHybrid`, `convertValues`; losses are reported). Their presets are bank
  entries with the same IDs (families Classic and Spectral). Measured against the retired engines'
  own renders: loudness within 0.5 dB and timbre within 12 % at three registers, every preset.
- `instruments.mjs` holds pure modules (parameter specs, envelopes, definitions, instances, the
  reference preset) that run in Node and browsers without Web Audio.
- `scheduleInstrumentVoices(events, {groupId, revision})`: the `scheduleFrequencyVoices` event
  contract plus `instrument`, `dynamic` in [0, 1], optional `expression` (overrides, lanes,
  modulators) and `seed`. The batch is validated (parameters, curves, capacity and cost) before any
  node is created. Voices above the Nyquist limit return a silent token. Call
  `prepareInstruments(instances)` first: it loads the worklet, wavetables and samples.
- Cost (OVE), admission over budget, effects sections and device limits: see
  [Cost, overload and device limits](#cost-overload-and-device-limits). Shared beat clocks and offline
  exports: see [Tempo tables](#tempo-tables) and [Offline rendering](#offline-rendering).
- Instances from `instantiate()` are frozen and validated once; a mutable instance object is
  revalidated on every use, so editing it after first use cannot bypass validation.
- `setHeadroomGain(0..1]` scales the protector input; default 1 leaves the output unchanged.

## Cost, overload and device limits

Cost is counted in **OVE** (one basic oscillator voice = 1). The engine admits work per scheduling
window: the window's voices plus any effects sections they need that are not built yet.

- `budget` (default 512 OVE) and `maxVoices` (default 512) are checked before any node is created.
  `getStatus()` reports `budget`, `budgetUsed`, `budgetBreakdown` (`{voices, racks, mixer}`),
  `activeVoices`, `maxVoices`, `overload`, `load` and `latencyHint`. A budget error names
  the shares (`… (voices 190.3, racks 337.1, mixer 24).`) and carries `error.budgetBreakdown`.
- `reserveAudioCost(cost, owner = 'mixer')` reserves cost outside voices (`owner` `'mixer'` or
  `'racks'`) and returns a release function.
- **Effects sections.** A hybrid patch's effects are an instance section (drive, chorus, trim) per
  instrument instance and destination, and a shared section (delay, reverb) per settings and
  destination, shared across instances. Costs (`FX_COST`, measured): drive 8, chorus 5, delay 5,
  reverb 4 + 19 per second of impulse. A section retires after its tail, earlier once its output has
  been silent (below −120 dBFS), and at once (60 ms fade) when `cancelGroup` / `cancelRevision` cancel
  every voice that used it.
- **Overload policies.** `overloadPolicy` (option, `setOverloadPolicy`, `getOverloadPolicy`):
  `'stop'` (default) rejects a window over the budget or the voice limit. `'admit-and-report'` admits
  its voices in onset order while they fit; `'steal-releases'` first ends the oldest voices already in
  their release (60 ms fade). Skipped events still return a token (`{voiceId, skipped: true, silent:
  true}`) so a transport keeps going. Every skipped or stolen voice is reported to `onOverload(entry)`
  and kept for `getOverloadReport()` (up to 10 000 entries; `clearOverloadReport()`); counts are in
  `getStatus().overload`. Entries: `{kind: 'skipped', voiceId, at, onset, limit: 'budget' | 'voices',
  neededOVE, budget, windowRequiredOVE, maxVoices, policy}` (`neededOVE` null for windows not charged
  OVE) or `{kind: 'stolen', voiceId, at, onset, freedOVE, forVoiceId, policy}`. Apps must show them:
  nothing is removed silently.
- **Prediction before Play.** `projectCostTimeline(events, instruments, {lookahead, budget, mixer})`
  (synthesis.mjs) returns the OVE a run will hold: voices from their scheduling (onset − lookahead) to
  the end of their sound, effects sections once each under the engine's own keys, plus the mixer. It
  returns the peak, the first moment above `budget` (`over`), and the racks' share of each. It is an
  upper bound of what the engine holds (`tests/render-cost-timeline.mjs`).
- **Live load meter.** `getStatus().load` = `{supported, underrunsPerMinute, clockRatio, seconds}`,
  sampled every 500 ms in live contexts: underruns over the last minute from
  `AudioContext.playbackStats` (null where the browser has none) and audio seconds per wall second over
  the last 2 s.
- **Device calibration.** `calibrateDevice(options)` (synthesis.mjs, from a user gesture) measures how
  many light voices this device plays live without dropouts, on a muted context, in about 5–11 s.
  The result (`{capacityVoices, capacityOVE, capacityMicrosPerSecond, stable, steps, …}`) is stored per
  browser under `CALIBRATION_KEY`; `loadCalibration()` reads it back. It is measured, not applied: only
  calibrated profiles use it. On the reference laptop repeated probes read 128–192 voices, so treat a
  single calibration as approximate.
- **Playback profiles.** `PLAYBACK_PROFILES` (`standard`, `balanced`, `max-fidelity`, `low-latency`,
  `mobile`, `offline`), `profileSettings(id, calibration)` → `{profile, budget, latencyHint,
  overloadPolicy, calibrated, note}`, and `applyProfile(engine, settings)`. Profiles change the budget
  (a fraction of the calibrated capacity, 512 OVE without one), the latency hint and the overload
  policy, never synthesis. `setBudget(ove)` applies at once; `setLatencyHint(hint)` (also an option,
  `getLatencyHint()`) is refused while voices sound and replaces the context at the next `prepare()`.

## Tempo tables

Voices that restore their state on a seek carry a beat clock (`timing.beats`). Pass one shared table
per run: `const table = await engine.prepareTempoTable({t, b})` (project seconds, strictly increasing;
beats, nondecreasing; at most 65 536 knots), then `timing: {age, projectSeconds, beats: table, until}`.
A table is named by its content, so preparing the same tempo map on every Play costs nothing. Tables
no voice uses are deleted from the audio thread once four newer ones exist; a handle stays usable
afterwards (and before it is prepared in a new context): its voices then carry the knots they can
reach, which sound the same.

## Offline rendering

All in `offline.mjs`. Renders go through the whole engine, output stage included, and are aligned to
the audio clock (the limiter's delay is removed).

- `renderOffline({seconds, schedule, scheduleWindow, chunkSeconds, leadSeconds, sampleRate, channels,
  engineOptions})` → `{channels, sampleRate, status}`. `schedule(engine)` schedules everything before
  rendering; `scheduleWindow(fromSeconds, toSeconds, engine)` schedules a song a window at a time
  (needed for dense songs: cost grows with the number of notes instead of notes × song length).
- `createOfflineRender({seconds, sampleRate, channels, engineOptions, clock})` → `{engine, context,
  render({window, chunkSeconds = 1, leadSeconds = 0.25})}` when the caller needs the engine between
  calls. `eventsInWindow(events, from, to, {sorted})` picks a window's events.
- Chunked renders wait for the audio processors of each window's voices before resuming
  (`engine.processorsReady()`): processors are built asynchronously and the render runs far faster
  than real time. An app with its own loop on an `OfflineAudioContext` must do the same before every
  `resume()` and before `startRendering()`:

  ```js
  ctx.suspend(t).then(async () => {
    engine.scheduleInstrumentVoices(eventsInWindow(events, t + 0.25, t + 1.25), {groupId: 'export'});
    await engine.processorsReady();   // resolves false after its timeout where a browser never answers
    armNextSuspend();
    await ctx.resume();
  });
  ```

  A voice that still starts after its onset in an offline render is reported through `onError`, so
  the render fails instead of writing a late note.

The synthesis layer also holds spectra S1–S7 with frozen tuning derivations (D-010), Sethares
dissonance curves (D-014), expression lanes and modulators (D-030), and a mixer with buses, sends
and effects (D-031).

Tests: `npm test` (Node) and `npm run test:browser` (real browsers; `tests/render-convert.mjs`
compares every converted preset with `tests/fixtures/legacy-reference.json`). The lab and Spectral
Studio are in `lab/`; `npm run build:lab` writes their portable files to `dist/xensound-lab/`.
