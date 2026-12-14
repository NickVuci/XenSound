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
- Cost is counted in OVE (one basic oscillator voice = 1); `budget` (default 512) is preflighted and
  rejects rather than steals, for scheduled and held voices alike (held voices report a budget
  error through `onError`). `getStatus()` reports `budget` and `budgetUsed`.
- Beat clocks for seek-restoring voices (`timing.beats`): pass one shared table per run from
  `await prepareTempoTable({t, b})` (with `timing.until`) instead of a copy per voice. The same knots
  give the same table, so preparing it on every Play costs nothing; tables no voice uses are deleted
  from the audio thread once four newer ones exist (their handles stay usable: voices then carry their
  own knots).
- Offline renders that schedule while suspended (chunked export) must `await engine.processorsReady()`
  before each `resume()`: processors are built asynchronously and the render outruns real time.
  `createOfflineRender().render({window})` does this itself. A voice that starts after its onset in an
  offline render is reported through `onError`.
- `voicePool: true` (opt-in) runs scheduled hybrid voices in one worklet node per destination in live
  contexts: same sound, about two thirds of the CPU per voice (measured offline with `'always'`).
- Over budget, the default `overloadPolicy: 'stop'` rejects the whole window. Opt-in
  `'admit-and-report'` and `'steal-releases'` keep playing and report every skipped or stolen voice
  (`onOverload`, `getOverloadReport()`, `getStatus().overload`); nothing is removed silently.
- `projectCostTimeline(events, instruments, {lookahead, budget, mixer})` (synthesis.mjs) predicts,
  before Play, the OVE a run will hold: voices from their scheduling (onset − lookahead) to the end of
  their sound, effects sections once each under the engine's own keys, plus the mixer. It returns the
  peak, the first moment above `budget` (`over`), and the effects racks' share of each. It is an upper
  bound of what the engine holds (tests/render-cost-timeline.mjs).
- Instances from `instantiate()` are frozen and validated once; a mutable instance object is
  revalidated on every use, so editing it after first use cannot bypass validation.
- `setHeadroomGain(0..1]` scales the protector input; default 1 leaves the output unchanged.

The synthesis layer also holds spectra S1–S7 with frozen tuning derivations (D-010), Sethares
dissonance curves (D-014), expression lanes and modulators (D-030), and a mixer with buses, sends
and effects (D-031).

Tests: `npm test` (Node) and `npm run test:browser` (real browsers; `tests/render-convert.mjs`
compares every converted preset with `tests/fixtures/legacy-reference.json`). The lab and Spectral
Studio are in `lab/`; `npm run build` writes their portable files to `dist/xensound-lab/`.
