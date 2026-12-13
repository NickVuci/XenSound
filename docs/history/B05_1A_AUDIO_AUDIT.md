# B.05.1a — Existing audio engine audit and quantitative baseline

Status: **Locally verified** (Chromium, development container). Not yet CI verified. Measurement and documentation only: no synthesis, scheduling, envelope, gain or schema behaviour was changed.

Audited executable: `packages/xen-audio/index.mjs` at branch point `4fcbdf8` (product code identical to accepted executable `ff0037e`; see [README](README.md#branch-point)). Baseline data: [`baseline-chromium.json`](baseline-chromium.json), produced by [`packages/xen-audio/bench/baseline.mjs`](../../packages/xen-audio/bench/baseline.mjs).

## 1. Integration map (who actually makes sound)

| Consumer | API used | Timbre actually heard | Amplitude source |
|---|---|---|---|
| Transport playback (`xen-transport`) | `scheduleFrequencyVoices` via `toAudioEvents` (`xen-music/audio-events.mjs`) | **sine** (no `wave` field supplied; `directSettings` default) | `event.amplitude` ∈ [0,1] used directly as oscillator gain |
| Metronome (`xen-transport/metronome.mjs`) | same, as frequency events | sine, 880 / 1320 Hz accent, 35 ms | stream gain, default 0.10 |
| Live draw audition (`apps/workstation/app.mjs:640`) | `startVoiceHz(hz,{groupId:'draw',gain:.10})` | sine | 0.10 |
| Master volume (`app.mjs:1063`) | `setMasterVolume` | — | post-protection gain |
| Position display | `audibleTime`, `outputLatency`, additional delay | — | — |
| Legacy cents API (`createAudioEngine` `startVoice`, `scheduleVoices`, `preview*`, `play*`) | not used by the workstation | `getSettings().wave` (triangle default) | fixed shares (0.14 / 0.06 sawtooth) / √chord |

Consequence: **every sound the accepted workstation produces is a sine voice** with a 4 ms linear attack, flat sustain and 60 ms raised-cosine release. This exact behaviour is the regression reference that the legacy instrument must reproduce bit-for-bit where practicable (see proposal §8).

`MIN_FREQUENCY` (15 Hz) and `MAX_FREQUENCY` (16 000 Hz) are imported by `apps/workstation/reference.mjs`, `precision.mjs` and `viewport.mjs`. They bound the *musical pitch domain* of the workstation as well as the oscillator. XenSound must not change these exports; partial-level frequency limits must be a separate concept.

## 2. Component audit

| # | Component | Current behaviour (source) | Assessment | Disposition |
|---|---|---|---|---|
| 1 | Context lifecycle | One lazily created context; shared resume promise with timeout (5 s); `statechange` away from running invalidates every group and voice; `dispose()` idempotent | Correct, well tested (lifecycle tests 1–6) | **Preserve** unchanged; XenSound graphs attach beneath it |
| 2 | Output protection | voices → input gain 0.25 → `WaveShaper` (curve domain ×4, i.e. net unity; linear to \|0.6\|, tanh knee to ±0.95) → master gain → destination. `oversample` is `'none'` | Prevents hard clipping; but the knee is reached by **5 coherent voices at default amplitude 0.14**, and clipping harmonics are not oversampled (can alias) | **Preserve** as final safety stage; insert mixer/headroom stage *before* it; evaluate `oversample:'2x'` and a look-ahead limiter in B.05.7 |
| 3 | Voice graph | `OscillatorNode → GainNode (envelope) → GainNode (gate/release) → input`. Three nodes per voice | Minimal, efficient. The separate gate is what makes cancellation click-free and independent of the envelope | **Abstract**: becomes the `legacy-oscillator` engine; keep the "envelope gain + independent gate" pattern for all engines |
| 4 | Waveforms | Built-in `sine/triangle/square/sawtooth` only; no `PeriodicWave`; no pulse width, noise, multiple oscillators | Built-ins are band-limited by the browser (measured below) | **Extend** with `PeriodicWave`, AudioWorklet oscillators |
| 5 | Pitch trajectory | `frequency` a-rate AudioParam: `setValueAtTime` + `exponentialRampToValueAtTime` per segment = piecewise linear in log-frequency. Seek enters mid-segment by log interpolation (`remainingCurve`) | Mathematically exact to < 0.04 cents in PCM | **Preserve** as the canonical "nominal pitch trajectory" representation and test oracle |
| 6 | Live retune | `setTargetAtTime(hz, now, 0.008)` | Exponential approach *in Hz*, not log pitch. Over 8 ms the difference is inaudible; recorded as a semantic note | Preserve; XenSound live retune should be defined in log pitch |
| 7 | Envelopes | Hz API: linear attack 4 ms to `gain`; flat sustain; release = 60 ms raised-cosine curve on the gate (`setValueCurveAtTime`); oscillator stops at release + 70 ms. Legacy cents API: 18 ms attack, exponential decay to 0.001 over the note | Click-free (see §3.4), deterministic, but no per-instrument ADSR, no curvature, release fixed | **Extend**: ADSR with curvature; release tail **after** event release (as now) |
| 8 | Event timing | Release time = musical event end; tail of 60 ms follows | Correct separation of musical duration vs acoustic tail | **Preserve**; instrument release tails extend beyond event end and must be counted by transport end-of-playback and cancellation |
| 9 | Groups / revisions / cancellation | Per-group revision counters; `cancelGroup`, `cancelRevision`, global `stop`; pending held voices cancelled before resume; future voices silenced (gate → 0, never start) | Precise, deterministic, extensively tested | **Preserve semantics exactly**; generalise to multi-node voices via one gate per voice |
| 10 | Capacity | `maxVoices` default 512 (1–4096); batch preflight rejects whole batch; ended voices free capacity | Counts *voices*, not cost. A 32-partial voice is ~32× a sine | **Extend** with cost-weighted budget (proposal §6.6); keep the reject-not-steal rule |
| 11 | Frequency policy | 15–16 000 Hz and below Nyquist, applied to the *fundamental*; violations throw | Correct for sine. For rich spectra, partials above Nyquist must be omitted per partial, not rejected | **Isolate** fundamental (musical) bound from partial (acoustic) bound |
| 12 | Gain semantics | `gain` ∈ [0,1] linear, = `event.amplitude`. Same number means different loudness for different waves (RMS sine 0.099 vs square 0.118 vs sawtooth at 0.06: 0.029) | Amplitude is acoustic, not a perceptual dynamic | Define `dynamic` (musical) separately from instrument output level; legacy mapping stays linear |
| 13 | Clock & latency | `audibleContextTime` conservative estimate; additional output delay only affects display | Correct; extensively tested | **Preserve unchanged**; effects latency must be reported to it (B.05.7) |
| 14 | Transport scheduling | 250 ms look-ahead, 25 ms pump, 50 ms lead, `maxBatch` 256; underrun pauses rather than drops | Robust; batch construction is O(events) on main thread | Preserve; XenSound voice construction cost must fit inside the pump budget (§3.6) |
| 15 | Browser constraints | Requires user gesture (`prepare`); main-thread node construction; no AudioWorklet; no `AudioBuffer` use | — | AudioWorklet needs module loading from a URL / Blob: must be verified in the portable single-file release (proposal §10) |
| 16 | Tests | Mocked graph unit tests (15 node tests + two legacy suites) and native Chromium `OfflineAudioContext` PCM (`tests/render.mjs`). The offline adapter exposes only `createGain/createOscillator/createWaveShaper` | Strong regression reference | **Preserve**; adapter must be extended *additively* for new node types |

## 3. Quantitative baseline (native Chromium PCM)

Environment: HeadlessChrome 158.0.8127.88 (Playwright 1.63 build, `/opt/pw-browsers/chromium-1243`), Linux x86-64, 4 vCPU Intel Xeon 2.3 GHz container, `OfflineAudioContext` 48 kHz mono. CPU numbers are **container-relative** and are not a statement about user hardware.

### 3.1 Absolute frequency accuracy (sine; FFT, 4-term Blackman–Harris, parabolic peak)

| Target Hz | 15 | 27.5 | 61.7354 | 317.25 | 1000 | 4186.009 | 12000 | 15999 |
|---|---|---|---|---|---|---|---|---|
| Error (cents) | −0.028 | +0.034 | −0.021 | +0.006 | −0.002 | −0.0004 | 0.000 | −0.0001 |

The residual at low frequencies is dominated by the FFT estimator (bin width 0.37 Hz). The existing zero-crossing test measured 317.25 Hz at 0.00003 cents and a 220→880 Hz glide at ≤ 0.035 cents per cycle.

### 3.2 Band-limiting and aliasing of built-in waves

Alias metric: energy farther than ±8 bins from any harmonic below Nyquist, relative to total. The sine rows are the measurement floor.

| Wave | 110 Hz | 1000 Hz | 3520 Hz | 7040 Hz | 12000 Hz |
|---|---|---|---|---|---|
| sine (floor) | −101 dB | −92 dB | −115 dB | −111 dB | −127 dB |
| triangle | −101 dB | −92 dB | −114 dB | −111 dB | −126 dB |
| square | −83 dB | −92 dB | −112 dB | −111 dB | −147 dB |
| sawtooth | −81 dB | −92 dB | −110 dB | −108 dB | −147 dB |

Highest harmonic within 80 dB of the fundamental: sawtooth 203 of 218 possible at 110 Hz, 20 of 24 at 1 kHz, 6 of 6 at 3520 Hz; square 203 / 19 / 5.

Findings: Chromium's built-in oscillators are effectively band-limited wavetables (aliasing at or near the measurement floor; at most ~20 dB above it for sawtooth at 110 Hz). They roll off the top ~10–20 % of harmonics. **Firefox and WebKit use different implementations; this has not been measured in those engines.** Custom `PeriodicWave` tables inherit the same browser-side band-limiting, which is the main argument for using them (research §2.1).

### 3.3 Envelope timing (scheduled Hz voice, 1 kHz sine, gain 0.2)

| Quantity | Value |
|---|---|
| First nonzero sample after scheduled onset | +0.021 ms (one sample) |
| Attack to 90 % | 3.73 ms (linear 4 ms ramp) |
| Release tail after event release | 59.96 ms (60 ms raised cosine) |
| Envelope at mid-release | 0.507 (cosine half-point expected 0.5) |
| Silence after tail | exact zeros (existing tests assert) |

### 3.4 Discontinuity (click proxy; 80 Hz sine, gain 0.3)

Largest sample-to-sample step at onset ÷ steady-state largest step: 0.9999; at release: 0.9998. Onset and release never exceed the slope of the steady waveform; no step discontinuity.

### 3.5 Gain staging and output protection

| Wave, gain | Output peak | Output RMS |
|---|---|---|
| sine 0.14 | 0.140 | 0.099 |
| triangle 0.14 | 0.139 | 0.081 |
| square 0.14 | 0.138 | 0.118 |
| sawtooth 0.06 | 0.059 | 0.029 |
| sine 0.10 (live draw) | 0.100 | 0.071 |

Protection: net unity gain, linear until the summed signal reaches |0.6|, ceiling 0.95. Coherent (in-phase, same-frequency) sine stacks at 0.14 each, 500 Hz:

| Coherent voices | Summed gain | Output peak | THD |
|---|---|---|---|
| 1 | 0.14 | 0.140 | 0.0001 % |
| 8 | 1.12 | 0.916 | 7.3 % |
| 17 | 2.38 | 0.950 | 26.8 % |
| 32 | 4.48 | 0.950 | 36.6 % |

Coherent stacking is the worst case; ordinary chords sum incoherently. But XenSound timbres will have higher crest factors and more energy per voice than the sine reference. **Headroom management before the protector is therefore a prerequisite for richer instruments**, not an optional effect (proposal §7).

### 3.6 Cost

Offline render, 10 s, triangle voices with three-point logarithmic curves (inaudible gain):

| Voices | Schedule (main thread) | Render | Real-time factor | µs CPU per voice-second |
|---|---|---|---|---|
| 1 | 1.1 ms | 22 ms | 455× | — (fixed overhead) |
| 32 | 3.6 ms | 395 ms | 25× | 1236 |
| 128 | 8.9 ms | 1505 ms | 6.6× | 1176 |
| 512 | 27 ms | 8160 ms | 1.2× | 1594 |
| 1024 | 51 ms | 15 700 ms | 0.64× | 1533 |

Curve scheduling, 16 voices: 2 points 2.9 ms, 64 points 3.2 ms, 1024 points 11.8 ms, 16 384 points 163 ms.

Interpretation: about **1.2–1.6 ms of render CPU per voice-second** for a single oscillator voice with a-rate automation on this container. Offline rendering is single-threaded and not deadline-bound, so it measures throughput. Real-time capacity is lower because of the render-quantum deadline (128 frames ≈ 2.67 ms at 48 kHz). The current default `maxVoices` 512 is near this container's offline real-time limit. Dense curves (16 384 points × 16 voices) take 163 ms of main thread, which is less than the transport's 250 ms look-ahead but not free. These are the budgets against which XenSound engines will be compared.

### 3.7 Pre-existing verification on this branch point (local re-run)

| Suite | Result |
|---|---|
| Core vitest | 56 files, 359 tests pass |
| Typecheck | pass |
| xen-audio unit (`npm --prefix packages/xen-audio test`) | 2 legacy suites pass + 15/15 node tests |
| xen-audio native PCM (`test:render`, Chromium) | pass — static 317.25 Hz error 0.00003 c; glide ≤ 0.035 c; polyphony peak 0.95 |
| xen-music unit | 72/72 |
| xen-music model-to-PCM (Chromium) | pass |
| Workstation `verify --unit` (incl. persistence capacity tiers) | pass |
| Workstation `verify --browser` | **Not run locally**: Chromium native-audio probe passed; Firefox and WebKit are not installed in this container, so the prerequisite gate stopped. Their evidence relies on GitHub CI (B.04.1 record: success on ff0037e). |

## 4. Preserve / extend / abstract / isolate summary

- **Preserve unchanged:** context lifecycle, resume timeout, clock/latency, group/revision cancellation semantics, reject-not-steal capacity rule, logarithmic pitch-curve scheduling and its PCM oracle, `MIN/MAX_FREQUENCY` exports, the whole public API of `createXenAudioEngine` (all existing tests stay green unmodified).
- **Extend:** waveforms, envelopes, per-voice parameter trajectories, capacity accounting, offline test adapter.
- **Abstract:** the voice graph becomes one engine implementation (`legacy-oscillator`) behind an instrument/voice interface.
- **Isolate:** musical frequency bounds vs per-partial acoustic limits; musical dynamics vs acoustic gain; voice output vs mixer vs final protection.

## 5. Known limitations of this audit

- Only Chromium was measured. Firefox, WebKit and physical Safari baselines are required before B.05.2 acceptance (proposal §11).
- Offline rendering does not measure real-time dropouts, device latency or main-thread contention.
- No listening evaluation was performed. Nothing here asserts how the instruments sound.
