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

## B.05.2 XenSound instruments (additive)

Instrument voices go through the same voice shell as the Hz API: groups, revisions, Stop,
interruption, capacity and the output protector behave the same way. Pitch stays in Hz
and is never rounded to a scale; timbre comes from an instrument instance.

```js
import {instantiate, getPreset} from './packages/xen-audio/sound/index.mjs';
const brass = instantiate(getPreset('xs.brass'), {instanceId: 'brass-1'});
await audio.prepareInstruments([brass]);
audio.scheduleInstrumentVoices([{voiceId: 'a', instrument: brass, dynamic: .14,
  onsetAudioSeconds: t, releaseAudioSeconds: t + 1, frequencyHz: 317.25}], {groupId: 'transport'});
const held = audio.startInstrumentVoice(220, brass);   // release() plays the instrument's release tail
```

- `sound/` holds pure modules (parameter specs, envelopes, wave tables, definitions,
  instances, presets) that run in Node and browsers without Web Audio.
- `scheduleInstrumentVoices(events, {groupId, revision})`: the `scheduleFrequencyVoices`
  event contract plus `instrument`, `dynamic` in [0, 1], optional `expression.overrides`
  and `seed`. The batch is validated (parameters, curves, capacity and cost) before any
  node is created. Voices above the Nyquist limit return a silent token.
- Cost is counted in OVE (one basic oscillator voice = 1); `budget` (default 512) is preflighted and
  rejects rather than steals, for scheduled and held voices alike (held voices report a
  budget error through `onError`). `getStatus()` reports `budget` and `budgetUsed`.
- Instances from `instantiate()` are frozen and validated once; a mutable instance object
  is revalidated on every use, so editing it after first use cannot bypass validation.
- `setHeadroomGain(0..1]` scales the protector input; default 1 leaves the output unchanged.
- `xs.basic-oscillator@1` (the "Reference sine" preset) takes the Hz voice path and
  is sample-identical to the Hz API per voice.

Tests: `npm --prefix packages/xen-audio test` (unit); `node tests/render-instruments.mjs`
and `node tests/lab.mjs` (browser, `XEN_BROWSERS=chromium,firefox,webkit`). The lab is in
`lab/`; `node packages/xen-audio/scripts/build-lab.mjs` (from the repository root, after
`npm ci`) writes the portable `dist/xensound-lab/index.html`. Results and limitations:
`docs/history/B05_2_ACCEPTANCE.md`. No listening or physical-device testing has been done.

## B.05.3–B.05.7 XenSound layer (`xensound/`)

A separate layer that the workstation does not import (D-025). It registers engines with the
voice shell and adds pure tools:

- Spectra S1–S7, with frozen tuning derivations (D-010), and Sethares dissonance curves (D-014).
- Engines: additive (native or worklet), FM (native), PM (worklet) and sample (Hz zones, hashed and licensed assets).
- Expression: lanes and modulators (in memory only, D-030).
- A mixer with buses, sends and effects (D-031).

```js
import * as X from './xensound/index.mjs';  // importing registers the engines and expression handler
import {instantiate} from './sound/index.mjs';
const bell = instantiate(X.getXensoundPreset('xs.fm-bell'), {instanceId: 'b'});
await audio.prepareInstruments([bell]);
audio.scheduleInstrumentVoices([{voiceId: 'a', instrument: bell, dynamic: .14,
  onsetAudioSeconds: t, releaseAudioSeconds: t + 1, frequencyHz: 261.63}], {groupId: 'g'});
```

Tests: unit (`tests/xensound.test.mjs`, part of `npm test`); PCM `node tests/render-xensound.mjs`;
Spectral Studio `node tests/studio.mjs` (with `XEN_STUDIO_PORTABLE=dist/xensound-lab/studio.html`
for the portable file); cost bench `node bench/xensound-cost.mjs --browser chromium`.
Records: `docs/history/B05_3_ACCEPTANCE.md`, `B05_4_ACCEPTANCE.md`, `B05_5_7_ACCEPTANCE.md`.
Not connected to the workstation until the B.05.8 proposal is approved. No listening or
physical-device testing has been done.
