# B.05.3 — Additive and spectral synthesis: implementation brief

Status: **Prepared; implementation not started.** Depends on B.05.2 integrated automated verification. Listening and physical acceptance remain open. This document elaborates the approved B.05 architecture; it does not approve new persistence or workstation integration.

## 1. Scope and invariants
- Add a versioned additive instrument definition and an isolated pure spectrum module. Preserve all B.05.2 definitions, existing public audio APIs, nominal continuous Hz trajectory, event identity, v1–v5 compatibility, rhythmic scheduling, cancellation and legacy PCM.
- Relative partial frequencies derive from the nominal pitch; never mutate the event's pitchCurve. Optional symbolic provenance is separate from evaluated numerical ratios. Derivations are frozen snapshots by default (D-010); no implicit tuning lookup, live link implementation or stored schema in this stage.
- Keep the lab separate from the workstation. No transport/xen-music resolveSound wiring, automation persistence, or new production dependency.
- Bound and validate partial counts, ratios, gains, total energy, data size, and finite numeric inputs before scheduling. Reuse atomic OVE admission and 60 ms cancellation; never silently truncate a spectrum to meet a CPU budget.

## 2. Implementation increments
| Increment | Deliverable | Gate |
|---|---|---|
| B.05.3a | Pure immutable spectrum functions S1–S7 and validation | deterministic unit tests, documented normalization/phase/tie policies, explicit exact versus numerical provenance |
| B.05.3b | Native additive bank for bounded small spectra | measured pitch/amplitude, continuous glides, envelopes, cancellation, atomic admission |
| B.05.3c | Shared AudioWorklet feasibility (Q3), then large bank if supported | real http and file-origin operation in Chromium, Firefox and WebKit; explicit unavailable state and approved fallback, no silent quality reduction |
| B.05.3d | Smooth per-partial anti-alias taper and cost model | native versus worklet comparison, upward/downward glides, Nyquist-boundary tests, cost curves and capacity |
| B.05.3e | Model predictions and standalone lab | named roughness weighting, published-model checks, spectral visualisation, tuning-specific numerical experiments |
| B.05.3f | Integrated automated audit and acceptance record | full regression, two independent builds, native PCM, portable and all three browser engines; physical/listening results separately recorded |

## 3. Spectrum functions
Use the S1–S7 definitions in [research §3.3](B05_1B_SYNTHESIS_RESEARCH.md#33-methods-for-tuning-associated-spectra).
- S1 harmonic and S2 selected harmonic series: preserve integer-ratio provenance.
- S3 stretched/compressed: explicit beta, numerical results; test beta=1 identity.
- S4 nearest tuning interval: explicit reference, log-distance, deterministic ties, adequate search bounds; test non-octave periods and duplicate mappings.
- S5 tempered harmonic series: use approved B.03.2d exact subgroup mapping and realization; reject out-of-subgroup partials explicitly rather than inventing monzos or depending on the retained phase-8a branch.
- S6 optimization: deterministic seeded search, bounded iterations, explicit objective/constraints and convergence diagnostics. Report local optima; do not promise a global optimum.
- S7 physical/measured spectra: explicit model and source, separate measured ratios from modeled stiff-string/free-bar parameters.

## 4. PCM and computational verification
Use the existing plan thresholds: static partial frequency error <=0.1 cent, amplitude error <=0.25 dB; smooth per-partial Nyquist culling during glides with discontinuity ratio <=1.05. Measure at 44.1 and 48 kHz where supported, at representative nominal frequencies, with phase-aware measurements and sufficient FFT window length. Check cancellation, release, revision, interruption, held voices, clipping, capacity rejection and no stuck voices. Compare isolated voices and polyphonic variation against the legacy oracle. Document any unavailable measurements without calling them passes.

Investigate a smooth gain taper ending by 0.45 sample rate, with an explicit transition width and continuity on ascending and descending glides. Specify the exact taper, limits and phase semantics after experiments; do not silently change existing subtractive oscillator behavior. Benchmark partial counts (e.g. 8, 16, 32, 64, 128) across voice counts and report scheduling, render cost and memory. Treat offline throughput as relative, not mobile real-time certification.

## 5. Roughness model study
Implement pairwise and total roughness for explicitly named Sethares 1993 product weighting and later minimum-amplitude weighting (D-014). Keep within-tone and across-tone terms explicit; specify whether minima are local or global and avoid double counting. Compare numerical minima against the same analytic model (within 1 cent); report the harmonic reference minima listed in XENSOUND_PLAN.md, including failures rather than forcing a match. Evaluate S4/S5 for 5, 7, 10, 11, 13, 22edo, 13edt and two regular temperaments using documented mappings and generator tunings. Report minima depth, location, width, target error, amplitudes and nominal Hz; distinguish mathematical predictions, PCM measurements and listener judgments. No claim of musical preference without listening data.

References already documented in the research record: Sethares (1993), JASA 94, 1218–1228, https://sethares.engr.wisc.edu/papers/consance.html; Harrison & Pearce (2020), https://pmc.ncbi.nlm.nih.gov/articles/PMC7032667/; Marjieh et al. (2024), https://doi.org/10.1038/s41467-024-45812-z.

## 6. Lab and delivery
Expose editable ratios/amplitudes, spectrum method and provenance, nominal Hz, glide/chord audition, theoretical versus measured partials, named roughness curves and cost estimate. Show limitations and unavailable runtime states. Preserve served and portable lab operation. Do not add workstation controls.

Exit only when all existing B.05.3 criteria and regression gates have evidence linked to the exact commit. Record any method deviations for review. Physical-device and subjective acceptance remain separate.
