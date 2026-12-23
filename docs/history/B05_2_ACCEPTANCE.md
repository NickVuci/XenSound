# B.05.2 — Fundamental synthesis: acceptance record

Stage state: **CI verified** (Chromium, Firefox, WebKit; Linux, headless). Run IDs are in [PROGRESS.md](PROGRESS.md). Acceptance is the owner's decision.
**Listening evaluation: not performed. Physical-device testing: not performed.** Preset names such as "reed" and "brass" describe design intentions, not listening results.

Scope: [proposal §13](B05_1CDE_ARCHITECTURE_PROPOSAL.md#13-proposed-b052-increment-first-implementation-after-approval), approved by the owner on 2026-12-05 ("continue using your recommendations"), with the implementation details in decisions D-017 to D-019.

## 1. What was built

| Part | Files | Notes |
|---|---|---|
| Pure sound modules (Node and browser, no Web Audio) | `packages/xen-audio/sound/` (`params`, `envelope`, `waves`, `definitions`, `instrument`, `presets`, `index`) | Parameter specs reject out-of-range values rather than clamping. Instances carry a complete resolved snapshot (D-006). No MIDI, key, scale or tuning assumptions. |
| Definitions | `xs.legacy-oscillator@1`, `xs.subtractive@1` | Subtractive: 3 oscillators (sine, triangle, sawtooth, square, pulse, custom harmonics), ratio [1/64, 64] and detune ±1200¢ relative to the nominal pitch; seeded noise; ADSR with curvature; LP/HP/BP/notch biquad with resonance, key tracking and a filter envelope in cents; output level. |
| Engine | `packages/xen-audio/engines/subtractive.mjs`; additions to `index.mjs` | `scheduleInstrumentVoices`, `startInstrumentVoice`, `prepareInstruments`, `getInstrumentInfo`, `setHeadroomGain`/`getHeadroomGain`, `budget` option and `getStatus().budget/budgetUsed`. Every existing method, signature and default is unchanged. |
| Presets | `sound/presets.mjs` | Reference sine (the legacy voice), soft sine, triangle, reed, organ, pluck, bass, brass, strings, soft pad. |
| Lab | `packages/xen-audio/lab/` (`index.html`, `lab.css`, `lab.mjs`); `scripts/build-lab.mjs` → `dist/xensound-lab/index.html` | Standalone page: audition presets at any reference Hz, a chord of ratios or cents, a glide; offline measurement of peak, RMS and the lowest partial. Not part of the workstation (proposal §13.7). |
| Shared helper | `packages/xen-audio/offline-context.mjs` | OfflineAudioContext adapter used by tests, benches and the lab. |
| Tests | `tests/sound.test.mjs` (9), `tests/instrument.test.mjs` (13, two added by the D-021 review fixes), `tests/render-instruments.mjs` (native PCM), `tests/lab.mjs` (browser) | Mocked-graph tests run under `npm --prefix packages/xen-audio test`. |
| Bench | `bench/instrument-cost.mjs` → [b05-2-instrument-cost-chromium.json](b05-2-instrument-cost-chromium.json) | |
| CI | `.github/workflows/xensound-verification.yml` | Chromium, Firefox and WebKit matrix; runs on pushes to `master` and `feature/xen-sound` and on pull requests that touch `packages/xen-audio`. |

## 2. Exit criteria

Criteria from [XENSOUND_PLAN.md](XENSOUND_PLAN.md#b052--fundamental-synthesis-and-expressive-control-current-acceptance-record). Local results: Chromium 158 headless, 48 kHz OfflineAudioContext, 2026-12-05.

| # | Criterion | Result | Status |
|---|---|---|---|
| 1 | Pre-existing suites pass unmodified | Core vitest 359/359; xen-audio legacy suites and native PCM audit pass; xen-music 72/72; xen-rhythm 60/60; xen-transport 12/12; workstation `verify --unit` passes. No pre-existing test was edited. `tests/render.mjs` and `bench/baseline.mjs` now load the package through a virtual origin instead of a data URL (needed once `index.mjs` has relative imports); their assertions are unchanged and give the same numbers (317.25 Hz static error 0.00003¢) | Met |
| 2 | `legacy-oscillator@1` sample-identical to the existing API, including a 64-event randomized fixture | 66 voices (randomized Hz, curves, onsets) rendered one at a time: bit-identical (max difference 0). The full polyphonic mix differs by 4.77e-7, which equals the variation of the legacy API against itself (D-019) | Met per voice; mix amended as D-019 |
| 3a | Oscillator frequency ≤ 0.1¢, 15 Hz – 8 kHz | Worst −0.028¢ (15 Hz); 0.025¢ (55 Hz × 3/2); ≤ 0.006¢ from 220 Hz up | Met |
| 3b | Custom `PeriodicWave` harmonics ±0.5 dB | Custom: 0.00004 dB; pulse 25 %: 0.00006 dB; absent harmonics ≤ −120 dB | Met |
| 3c | Alias floor ≤ −80 dB for f0 ≤ 4 kHz | Sawtooth, square, pulse at 1000 Hz ≈ −92 dB; at 3520 Hz ≤ −110 dB | Met |
| 3d | ADSR stage boundaries within 1 sample | Measured as the whole-envelope error against the pure oracle instead of boundary detection: linear 0.00005, curved 0.0007, release during attack 0.00016 (fraction of peak). The oracle's boundaries are unit-tested exactly in `sound.test.mjs` | Met in substance; method differs from the wording |
| 3e | Release below −120 dBFS by the declared tail | Exactly 0 after the tail in all three envelope fixtures | Met |
| 3f | Discontinuity ratio ≤ 1.05 at onset and cancellation | Onset 0.99992; cancellation 0.99985; cancelled voice exactly 0 after 70 ms | Met |
| 3g | Filter within ±0.5 dB of the analytic biquad to 0.4·fs | LP 0.00003, HP 0.00001, BP 0.00007, notch 0.000003 dB | Met |
| 3h | Key-tracked cutoff follows the nominal pitch within 1 % | Key-tracked band-pass centred on the expected frequency within 0.0003 dB (≪ 1 %); filter envelope in cents on the cutoff: error 2e-6¢ | Met |
| 4 | Cancellation, revision, interruption, capacity for the instrument path (mocked and PCM) | Mocked: atomic batch validation, capacity and budget preflight, rollback, Stop and group cancellation, revision cancellation and stale revisions, interruption, held voices. PCM: cancellation fade and silence | Met |
| 5 | Cost per preset in OVE; atomic budget preflight | See §4. Preflight rejects the whole batch; tested | Met |
| 6 | Ten presets plus the neutral reference, each with a recorded normalisation factor and measured RMS | See §3. The reference sine is one of the ten (the legacy voice), so there are ten presets in total, not eleven | Met, with that reading |
| 7 | Lab works served over http and as the portable single file in CI Chromium, Firefox and WebKit | 16/16 checks, served and portable, in all three engines (CI). Real-time checks use a virtual PulseAudio sink, as the workstation suite does | Met |
| 8 | CI green; acceptance record written | All workflows green on 092a050 on both branches, Xen Workstation included (47477602801, 47477600279); this record | Met |

### 2.1 Other engines (CI)

All instrument PCM checks pass in Firefox and WebKit with the same thresholds. Differences worth recording:

| Measure | Chromium | Firefox | WebKit |
|---|---|---|---|
| Worst oscillator error | −0.028¢ (15 Hz) | 0.031¢ (55 Hz × 3/2) | −0.028¢ (15 Hz) |
| Legacy polyphonic mix, across / self | 4.77e-7 / 4.77e-7 | 0 / 0 | 5.36e-7 / 5.36e-7 |
| Envelope oracle, linear | 0.00005 | 0.0007 | 0.00005 |
| Absent harmonics | ≤ −120 dB | ≤ −110 dB | ≤ −124 dB |
| Peak-capped presets' peak | 0.2800 | 0.2778–0.2825 | 0.2800 |
| Cancellation discontinuity and silence | pass | **not measurable**: Firefox has no `OfflineAudioContext.suspend()`, so a mid-render cancel cannot be staged. Reported as SKIP with that reason; the onset check still runs | pass |

The calibration was made in Chromium, so Firefox's peak-capped presets land within ±0.003 of the cap rather than on it.

## 3. Loudness calibration

Rule (D-008 with D-018): match the RMS of the sine reference (dynamic 0.14, 220 Hz, sustain window), unless that would put the peak above 0.28; then set the peak to 0.28. Measured in Chromium after calibration:

| Preset | `output.level` | RMS vs reference | Peak | Rule |
|---|---|---|---|---|
| Reference sine | 1 | 0 dB | 0.140 | reference |
| Soft sine | 1.0233 | 0.00 dB | 0.143 | RMS |
| Triangle | 1.57 | 0.00 dB | 0.218 | RMS |
| Reed | 0.7564 | 0.00 dB | 0.151 | RMS |
| Organ | 1.1897 | 0.00 dB | 0.179 | RMS |
| Pluck | 1.2163 | −8.08 dB | 0.280 | peak cap |
| Bass | 0.9804 | −1.91 dB | 0.280 | peak cap |
| Brass | 1.319 | −1.19 dB | 0.280 | peak cap |
| Strings | 1.2527 | −0.96 dB | 0.280 | peak cap |
| Soft pad | 1.2589 | −1.93 dB | 0.280 | peak cap |

Pluck's RMS is low by design: most of its energy is in a decaying onset, which a sustain-window RMS does not capture. Equal RMS is not equal loudness; a perceptual loudness model or listening is needed (B.05.7, B.05.9).

## 4. Cost

64 voices × 10 s offline, median of 5, relative to the legacy sine voice in the same run. Chromium in this container; throughput, not real-time capacity on any device. The model (`COST`) is a deliberate upper bound because timing noise in the container was about ±15 %.

| Preset | Measured OVE | Model OVE |
|---|---|---|
| Reference sine | 0.98 | 1 |
| Soft sine | 1.16 | 1.7 |
| Triangle | 1.18 | 1.7 |
| Reed | 4.36 | 5.9 |
| Organ | 2.22 | 2.9 |
| Pluck | 4.08 | 5.4 |
| Bass | 4.36 | 5.4 |
| Brass | 4.33 | 5.4 |
| Strings | 5.26 | 6.6 |
| Soft pad | 6.26 | 6.6 |

Scheduling 64 instrument voices took 3.5–14 ms. The default budget is 512 OVE, so the most expensive preset allows 77 simultaneous voices (also capped by `maxVoices`, 512).

## 5. Limitations and open items

- **Listening:** not performed. The presets' character, the curvature constants and the loudness rule all need the listening protocol in the plan.
- **Physical devices:** not tested. Offline rendering may differ from device output; real-time CPU cost on phones is unknown.
- **Firefox and WebKit:** pass with Chromium's thresholds (§2.1). Firefox cancellation PCM is not measurable offline; cancellation there is covered only by the mocked tests and by the lab's real-time Stop check.
- **Nyquist handling:** oscillators above 0.45·fs at their highest pitch are excluded when the voice is created. A glide that rises past the limit keeps that oscillator; smooth per-partial culling is B.05.3.
- **Pulse width** is static (from a `PeriodicWave`); modulation waits for the worklet runtime (B.05.3/4).
- **Not yet in B.05.2:** instrument buses and effects (B.05.7), automation lanes (B.05.6, rejected explicitly with a message), `resolveSound` in xen-music and the transport (B.05.8), persistence (B.05.8, after schema approval).
- **The lab** imports the FFT helper from `tests/pcm-helpers.mjs`; the helper is plain browser code. It loads fonts from Google Fonts when online and falls back to system faces offline.

## 6. Manual listening check for the owner

Open `dist/xensound-lab/index.html` (build with `node packages/xen-audio/scripts/build-lab.mjs`), or serve the repository and open `packages/xen-audio/lab/index.html`.

1. Reference sine, chord `1/1 5/4 3/2 7/4`: a smooth harmonic seventh chord with no beating.
2. Change the chord to `1/1 400c 700c 1000c`: the major third (400¢ against 5/4 at 386.31¢) and the minor seventh should beat clearly.
3. Pluck, then soft pad, then brass on the same chord: each should be roughly as loud as the others; pluck may sound quieter (its peak is capped).
4. Strings, Glide from `1/1` to `9/8`: one smooth rise of a major whole tone (9/8, 203.91¢), no steps or clicks.
5. Press Stop during a long soft-pad chord: the sound should end within about a twentieth of a second, without a click.
