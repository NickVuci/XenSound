# B.05 — XenSound development plan and acceptance criteria

Authoritative tracker: [PROGRESS.md](PROGRESS.md). Decisions: [DECISIONS.md](DECISIONS.md).

## Relationship to B.04 (MVP release)

- XenSound branched from `4fcbdf8` and developed independently until the B.04 MVP was ready; it was never merged into the B.04 release candidate.
- **Superseded 2026-12-05 (D-020):** the owner's condition for merging XenSound was that XenCore's MVP be ready. The MVP merged to `master` (#5), so XenSound now merges into `master` through a pull request with green CI. `master` has been merged into `feature/xen-sound`; readiness is in [PROGRESS.md](PROGRESS.md#merge-readiness-into-master). B.05.3–B.05.9 continue on short-lived branches off `master`.
- Shared interfaces that B.04 could touch, to be watched on every B.04 sync: `packages/xen-audio/index.mjs`, `packages/xen-music/audio-events.mjs`, `packages/xen-music/model.mjs` (event schema), `packages/xen-transport/index.mjs`, `apps/workstation/app.mjs` (audio and transport wiring), the persistence envelopes (`pitch-envelope.mjs`, `project-file.mjs`), `scripts/verify.mjs`, and the CI workflows.
- To minimise conflicts, XenSound uses new files wherever possible and makes only additive edits to shared files.

## Stage protocol (every stage)

Requirements → rationale → implementation docs → unit, integration and regression tests → native PCM tests → performance measurements vs baseline → GitHub CI → known limitations → acceptance record (`docs/xensound/B05_n_*.md`). Existing tests are never weakened. Failures are resolved before acceptance and before dependent stages start.

## Stages and exit criteria

### B.05.1 — Architecture (approved 2026-12-05)
Exit: audit plus baseline (done locally), research (done), and the proposal approved by the owner with an answer to every decision in proposal §14. Baseline bench run in CI. Firefox/WebKit baseline numbers recorded, or explicitly deferred by the owner.

### B.05.2 — Fundamental synthesis and expressive control (current; [acceptance record](B05_2_ACCEPTANCE.md))
Scope: proposal §13.
Exit criteria:
1. All pre-existing suites pass unmodified.
2. `legacy-oscillator@1` produces sample-identical Chromium PCM to the existing API for the existing render fixtures, plus a 64-event randomized fixture.
3. Subtractive engine PCM: oscillator ratios ≤ 0.1 cents error at 15 Hz–8 kHz; custom `PeriodicWave` harmonic amplitudes within ±0.5 dB; alias floor ≤ −80 dB re total for f0 ≤ 4 kHz (Chromium); ADSR stage boundaries within 1 sample (a-rate); release reaches < −120 dBFS by the declared tail; discontinuity ratio ≤ 1.05 at onset and cancellation; filter magnitude within ±0.5 dB of the analytic biquad response up to 0.4·fs; key-tracked cutoff follows the nominal-pitch ratio within 1 %.
4. Cancellation, revision, interruption and capacity tests duplicated for the instrument path (mocked and PCM).
5. Cost per preset measured in OVE; budget preflight rejects atomically.
6. Ten presets plus the neutral reference exist, each with a recorded normalisation factor and measured RMS. **Listening evaluation is recorded as not performed until it is performed.**
7. Lab page works from `http` and the portable single-file build in CI Chromium, Firefox and WebKit.
8. CI green. Acceptance record written.

### B.05.3 — Additive and spectral synthesis
Exit: partial frequencies ≤ 0.1 c and amplitudes ±0.25 dB in PCM; smooth per-partial Nyquist culling during glides (no step > discontinuity ratio 1.05); spectra methods S1–S7 implemented as pure functions with exact or tolerance unit tests; dissonance-curve tool reproduces published Sethares harmonic-spectrum minima (unison, 6:5, 5:4, 4:3, 3:2, 5:3, 2:1) within ±1 cent of the model's own analytic minima; numerical study of S4/S5 for 5, 7, 10, 11, 13, 22 EDO, 13 EDT and two regular temperaments, reported as model predictions; partial-count and voice limits measured (native vs worklet bank).

### B.05.4 — FM and PM
Exit: Bessel sideband amplitudes ±0.5 dB for k ≤ 5; constant index along glides; carrier nominal pitch ≤ 0.1 c; FM vs PM distinction documented with PCM demonstrations (DC offset, glide index); aliasing limits per register; worklet runtime verified on `file:` in three engines (Q3).

### B.05.5 — Sample-based instruments
Exit: Hz-zone selection; transposition error ≤ 0.5 c static and measured staircase error for glides (native k-rate vs worklet); loop points click-free; licence manifest per asset; core bundle size unchanged by default.

### B.05.6 — Modulation and expression
Exit: interpolation oracle equal to PCM within tolerance for every law; LFO/envelope/random (seeded, deterministic) modulators; automation transformation rules (move, duplicate, scale, tempo, split, resize, pitch transform) unit-tested; nominal `pitchCurve` byte-identical after any timbral automation edit.

### B.05.7 — Mixing and effects
Exit: routing order documented and tested; effect latency reported to the clock; tails included in end-of-playback and cut by Stop; pitch-affecting effects (chorus/delay modulation) labelled; output protection regression; feedback-safe limits.

### B.05.8 — Editor, presets, workstation integration
Gate (D-023): starts with the audit and an integration proposal ([B05_8](B05_8_INTEGRATION_PROPOSAL.md)); implementation waits for owner approval of that proposal.
Exit: approved persistence schema implemented with loss reports (no migrations before the first versioned release, D-022); instrument switching leaves the 4000-operation oracle byte-identical; missing-instrument fallback visible; basic workflow usable without synthesis knowledge; advanced editor separated; measured vs theoretical visualisations labelled.

### B.05.9 — Integrated acceptance
Exit: mathematical/acoustic verification list (brief B.05.9) passes in CI; musical project set (12-EDO, 22-EDO, JI, MOS, temperament, non-octave, freeform, concurrent references, polyphony, variable tempo, Xen Rhythm, multi-instrument, automation, harmonic/inharmonic mixes); listening protocol executed and recorded; performance budgets vs baseline; physical Safari/iOS/Android tested or explicitly marked not tested; full regression.

## Listening-test protocol (outline, for B.05.2 onward)

Blind A/B or ABX where possible; fixed playback level (record device and output); counterbalanced order; rate instrument quality, articulation, pitch stability, timbre consistency across register, polyphonic clarity and tuning–timbre fit on separate scales. Record participants (count, experience), conditions and raw scores. Report separately from PCM measurements. Small-sample results are reported as descriptive, not as general findings.
