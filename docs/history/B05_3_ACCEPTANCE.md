# B.05.3 — Additive and spectral synthesis: acceptance record

Status: **CI verified in Chromium, Firefox and WebKit** (PCM and Spectral Studio, served and portable, commit `057cdc1`, run 47551200104; history in [PROGRESS](PROGRESS.md#verification-log)). Owner listening and physical-device checks: **not performed.** Commit: `07c6e5c` (implementation), records in the following commit.

Authorisation: D-023. Plan: [B05_3_IMPLEMENTATION_PLAN.md](B05_3_IMPLEMENTATION_PLAN.md). Decisions: D-025, D-026, D-027 (default runtime **proposed**).

## 1. What was built

| Part | Where | Notes |
|---|---|---|
| Extension points in the shared voice shell | `sound/registry.mjs`, `sound/params.mjs` (`data` unit), `sound/instrument.mjs`, `index.mjs` (`setVoiceRouter`, `addStopListener`, `getMixInput`) | Commit `32c3257` (D-025). Additive only; B.05.2 PCM and the legacy render suite give identical numbers |
| Spectrum construction S1–S7 | `xensound/spectra.mjs` | Pure, immutable, validated (rejects, never clamps): ≤ 256 partials, ratios 1/64–1024, amplitudes [0, 1], phases canonical in [0, 2π), decay ≤ 60 s, distinct ratios. Exact provenance as xen-math interval-value keys, checked against the evaluated ratio |
| Frozen derivations (D-010) | `mappedSpectrum`, `temperedSpectrum`, `isDerivationStale`, `rederive` | The tuning/temperament description is copied into the spectrum; changing the tuning never changes a spectrum unless `rederive` is called explicitly |
| Dissonance models (D-014) | `xensound/dissonance.mjs` | Sethares 1993 parameterisation, product weighting a1·a2 and min(a1, a2), named on every curve; within/across-tone terms explicit; local minima with golden-section refinement, depth (prominence), half-depth width and boundary flags |
| S6 optimisation | `xensound/optimise.mjs` | Seeded pattern search, bounded iterations, ±100 c per partial, fundamental fixed; returns diagnostics and states that results are local optima |
| Nyquist taper (D-026) | `xensound/trajectory.mjs` | Raised cosine of each partial's frequency between 0.40·fs and 0.45·fs |
| Additive engine | `xensound/engines/additive.mjs`, `xensound/worklets.mjs` | `native`: one phase-offset OscillatorNode (+ taper gain, optional decay) per partial on the exact exponential trajectory. `worklet`: one sine-bank AudioWorkletNode per voice (4096-point table, error < 3e−7). Same envelope, cancellation and admission as B.05.2 |
| Presets | `xensound/presets.mjs` | 7 additive presets (harmonic, Sethares reference, odd, stretched, 10-EDO mapped, free bar, stiff string), calibrated from PCM (§3) |
| Spectral Studio (lab) | `lab/studio.html`, `lab/studio.mjs` | Editable partial table, S1–S5/S7 sources and presets, derivation status with explicit re-derive, waveform, measured vs theoretical spectrum, dissonance curve with tuning targets and minima table, interval audition with harmonic comparison, runtime choice, measurement readouts. Portable single file `dist/xensound-lab/studio.html` |

## 2. Exit criteria

Measured in real browser `OfflineAudioContext` PCM by `tests/render-xensound.mjs` (Chromium 158 locally; the CI matrix runs the same file in Chromium, Firefox and WebKit).

| Criterion (plan) | Threshold | Chromium result | Status |
|---|---|---|---|
| Partial frequencies, native / worklet (5 inharmonic partials, 48 kHz) | ≤ 0.1 c | 0.0091 c / 0.0090 c | pass |
| Partial amplitudes, native / worklet | ±0.25 dB | 2.6e−6 dB / 2.3e−7 dB | pass |
| 44.1 kHz partial frequencies and alias energy (16 harmonics of 1700 Hz) | ≤ 0.1 c; ≤ −90 dB | 0.0011 c; −92.2 dB (both runtimes) | pass |
| Native vs worklet waveform with a non-zero phase | ≤ −40 dB difference | −91.1 dB | pass |
| Taper during a glide (partial 15 → 26 kHz): discontinuity ratio vs the analytic bound | ≤ 1.05 | 1.000 native / 1.00006 worklet | pass |
| Silence once the partial is past the taper end | ≤ 1e−4 | 0 / 0 | pass |
| Alias energy, 16 harmonics of 1900 Hz (partials beyond Nyquist) | ≤ −90 dB | −92.8 dB / −92.8 dB | pass |
| Cancellation (60 ms shared gate, clock-shifted method, every engine) | silent 70 ms after Stop | 0 after; 0.33 before | pass |
| Decaying partial time constant (S7 modal) | 0.4 s ± 2 % | 0.399999 s | pass |
| Pure functions S1–S7 | exact or tolerance unit tests | `tests/xensound.test.mjs` (23 tests) | pass |
| Sethares harmonic minima (1/1, 6/5, 5/4, 4/3, 3/2, 5/3, 2/1) vs the model's analytic minima | ±1 c | 0.0000 c, both weightings (unit test) | pass |
| Dissonance minima refinement vs an independent 0.01 c grid of the same curve | ≤ 1 c | ≤ 0.0063 c over all 40 study curves | pass |
| Numerical study S4/S5 | reported as model predictions | §4 | done |
| Partial-count and voice limits, native vs worklet | measured | §5 | done |
| Worklet runtime from `file:` in three engines (Q3) | works or explicit unavailable state | Portable studio passes with the worklet runtime in Chromium, Firefox and WebKit (CI `057cdc1`) | pass |

Studio browser test (`tests/studio.mjs`, Chromium, served and portable): measured partial frequencies 0.024 c and amplitudes 8e−7 dB in both runtimes; S4 frozen derivation and explicit re-derivation; harmonic curve minimum at 701.955 c; partial editing; FM/PM/sample measurements; real-time audition with Stop; mixer routing; no horizontal scroll at 360 px; no page errors.

## 3. Loudness calibration (D-008/D-018 rule)

RMS of a 1 s note at 220 Hz, dynamic 0.14, matched to the reference sine unless the single-voice peak would exceed 0.28; then peak = 0.28. Chromium measurements after calibration (`LEVELS` line of the PCM suite):

| Preset | output.level | RMS vs reference | Peak |
|---|---|---|---|
| xs.additive-harmonic | 0.8009 | −0.0007 dB | 0.194 |
| xs.additive-sethares | 0.5214 | −0.0010 dB | 0.263 |
| xs.additive-odd | 0.9137 | −0.0005 dB | 0.119 |
| xs.additive-stretched | 0.7907 | −0.15 dB | 0.280 (peak-limited) |
| xs.additive-10edo | 0.4964 | −0.09 dB | 0.280 (peak-limited) |
| xs.additive-bar | 0.9818 | −5.63 dB | 0.280 (peak-limited; percussive) |
| xs.additive-stiff-string | 0.8679 | −4.75 dB | 0.280 (peak-limited; percussive) |

## 4. Numerical study

Full tables: [B05_3_DISSONANCE_STUDY.md](B05_3_DISSONANCE_STUDY.md) (generated by `scripts/dissonance-study.mjs`; data `b05-3-dissonance-study.json`).

Setup: harmonics 1–9 (13-EDT: odd harmonics 1–13; temperaments: 5-smooth harmonics 1, 2, 3, 4, 5, 6, 8, 9, 10) with amplitudes 0.88^(i−1); derived spectrum = S4 nearest-pitch mapping (EDOs, EDT) or S5 tempered realisation (¼-comma meantone, magic with pure 3/1, porcupine with pure 4/3, all through the B.03.2d exact API); comparison = the same harmonics unmapped. Curves at f0 = 261.626 Hz, 1 c grid with golden-section refinement, minima of relative depth ≥ 0.01, "on target" = within ±5 c of a tuning interval.

Product weighting (min weighting gives the same picture, see the full tables):

| Tuning | Derived: minima on target / all | Derived: intervals matched | Harmonic: intervals matched |
|---|---|---|---|
| 5edo | 6 / 8 | 5 / 5 | 1 / 5 |
| 7edo | 8 / 8 | 7 / 7 | 1 / 7 |
| 10edo | 10 / 10 | 9 / 10 | 1 / 10 |
| 11edo | 9 / 10 | 8 / 11 | 2 / 11 |
| 13edo | 12 / 12 | 11 / 13 | 2 / 13 |
| 22edo | 13 / 13 | 12 / 22 | 4 / 22 |
| 13edt | 11 / 12 | 10 / 13 | 5 / 13 |
| ¼-comma meantone | 9 / 10 | 10 / 13 tempered 5-limit intervals | 3 / 13 |
| magic (pure 3/1) | 9 / 10 | 9 / 13 | 4 / 13 |
| porcupine (pure 4/3) | 7 / 8 | 7 / 13 | 4 / 13 |

What these numbers are, and are not:
- **Mathematical facts.** On-target minima of derived spectra lie exactly (error 0.000 c) on tuning intervals, because mapping partials onto tuning pitches makes partials of the two tones coincide at those intervals. This is the expected property of the method (Sethares 1993), confirmed numerically, not a discovery.
- **Model predictions.** Depths and widths say how strongly the Sethares roughness model predicts each interval to be locally smoother than its neighbours. Some derived spectra still produce off-target minima (5-EDO: 359 c and 853 c, shallow: relative depth 0.02 and 0.01); 22-EDO derived spectra match 12 of 22 steps because nine partials cannot make all 22 intervals locally smooth.
- **Acoustic facts** are only the PCM checks in §2: the synthesis realises the spectra exactly. The study's curves are not acoustic measurements.
- **Perceptual claims: none.** Roughness models are one factor of consonance (Harrison & Pearce 2020; Marjieh et al. 2024). No listening test has been performed; nothing here says a timbre sounds better in a tuning.

## 5. Cost and limits

`bench/xensound-cost.mjs` renders 16 gliding voices for 6 s offline and takes the median of 3. OVE is relative to the reference sine in the same browser and the same run.
- Local Chromium data: [b05-3-xensound-cost-chromium.json](b05-3-xensound-cost-chromium.json).
- Three-engine CI data (non-gating `xensound-cost` job, run 47547635333, Playwright 1.51.1): [Chromium 134](b05-xensound-cost-ci-chromium.json), [Firefox 135](b05-xensound-cost-ci-firefox.json), [WebKit 18.4](b05-xensound-cost-ci-webkit.json).

| Partials | Native: Chromium / Firefox / WebKit | Native model | Worklet: Chromium / Firefox / WebKit | Worklet model |
|---|---|---|---|---|
| 1 | 1.18 / 3.30 / 1.19 | 1.95 | 1.60 / 1.77 / 1.09 | 1.80 |
| 8 | 7.14 / 27.3 / 7.85 | 11.4 | 3.08 / 4.93 / 2.27 | 3.90 |
| 16 | 15.0 / 64.0 / 15.8 | 22.2 | 4.89 / 8.57 / 3.59 | 6.30 |
| 32 | 31.8 / 318.5 / 31.3 | 43.8 | 8.71 / 16.7 / 6.38 | 11.1 |
| 64 | 65.1 / 571.4 / 62.4 | 87.0 | 16.9 / 43.7 / 14.0 | 20.7 |
| 128 | 134.7 / 1460.9 / 121.4 | 173.4 | 36.4 / 161.9 / 34.7 | 39.9 |
| 16 decaying (native) | 19.1 / 57.8 / 18.3 | 30.2 | — | — |

Findings:
- **Chromium and WebKit.** The models (`ADDITIVE_COST`) bound every additive measurement in both engines. With the default 512 OVE budget, a 64-partial voice admits 5 native or 24 worklet voices.
- **Firefox.** The models do **not** bound Firefox.
  - Native additive is superlinear in the partial count: 3.3 OVE per partial at 1 partial, 11.4 at 128.
  - The Firefox worklet exceeds its model by 1.2–4×.
  - Part of this is the reference: Firefox renders the reference sine in 30 ms, against 74–78 ms in Chromium and WebKit, and OVE is relative to it. In absolute render time, 32 native partials still take 9.5 s in Firefox against 2.35 s in Chromium.
  - The worklet is the cheaper runtime in Firefox at every partial count.
- **Consequence.** In Firefox, the OVE budget as calibrated does not prevent overload for native additive voices. The correction is proposed in D-034 (awaiting owner approval, with B.05.8 Q9). Until then the earlier claim "models are upper bounds of every measurement" holds for Chromium and WebKit only.
- **Worklet optimisation.** The first worklet implementation cost 2.7 OVE per partial in Chromium, more than native. Restructuring the loops (partial-outer, per-quantum constants when the pitch is static) reduced it to 0.21 OVE per partial, with identical PCM results: every check unchanged.
- **Scope.** Offline throughput on CI and container machines is relative, not real-time capacity on any device (D-015).

## 6. Limitations and open items

- Default runtime (`native`) is a proposal (D-027). The three-engine data make the worklet the cheaper runtime above 1 partial in Chromium and WebKit and at every count in Firefox; D-034 proposes changing the default and the cost models.
- Real-time held voices keep every partial (for retuning); scheduled voices skip partials above the taper end for their whole trajectory, and admission counts every partial anyway (no silent reduction).
- Studio levels for constructed spectra use a formula (RMS vs a unit sine, peak-capped), not a measurement; presets carry measured levels.
- Not performed: listening evaluation, physical devices (Safari/iOS/Android), mobile real-time capacity.
