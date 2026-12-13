# A. Executive summary

**Scope.** XenSound `main` `e49fedf` (its content is identical to `38306bc`, the commit XenStudio pins and the brief tested), XenStudio `main` `a845940`, and XenCore `fd693ed` (pinned; `master` differs only in docs and CI). All existing tests pass: XenStudio 208/208, XenSound 3 + 92 (the 92 run 0 on Windows through `npm test`, F-16). Measurements were taken on an i7-14650HX laptop in installed Chrome 158 and Node 22. Firefox, WebKit and mobile were not available, so where cross-browser evidence is needed the project's own CI histories are cited and labelled as such.

## The answer to the fundamental question

> How much of the ceiling is conservative software restriction, how much inefficient implementation, how much genuine hardware/browser limit?

1. **What stopped Tidal Prism was the budget's effects-rack term, and lifting the budget shows those racks really are too expensive live, because of how they are built.** Voices were not the problem. Reproduced on an equivalent deterministic fixture:

   | Run (production engine, live) | Result | Voices live | OVE at stop | of which racks |
   |---|---|---|---|---|
   | 1 651 events, original effects | rejected at 0.82 s, **551.42 OVE** (brief: 513.60) | 19–20 | 551–569 | **≈ 61%** (9 racks) |
   | 399 events, original effects | rejected at 2.21 s, **547.18 OVE** (brief: 557.24) | 10–11 | 547.18 | **77%** (8 racks, 419.7 OVE) |
   | 399 events, effects off, release ≤ 0.25 s | **finished**, peak 143 OVE, no deadline misses | 10 | — | 0 |
   | 1 651 events, original effects, **budget lifted to 10⁶** (experiment) | finished, but **554 underruns, 5.7 s of dropouts**; peak 1 983 OVE | 44 | — | majority |
   | 1 651 events, effects off, budget lifted to 10⁶ (experiment) | finished, 10 underruns (0.10 s total); peak **591 OVE** | 44 | — | 0 |

   At the moment of rejection, 10–20 voices accounted for only 127–224 OVE. The rest was per-instrument reverb racks. Those racks are charged at 18 OVE per second of impulse response, held for their whole tail, and built separately for every instrument instance (F-01). With the budget lifted, the full-effects piece glitched heavily, so in this case the rejection protected the user. With effects off, the piece needed 591 OVE (more than the budget) and played almost cleanly, so there the budget was mildly conservative. **The limiting cost is the effects implementation: private, never-idle convolvers per instrument. It is not the CPU's capacity for synthesis.** 51 of the 114 presets carry such a rack, worth 1 907.8 OVE together. The brief's figures (Cathedral Organ 81.36, Glass Field 72.36, Ratio Drone 72.36, Air Choir 63.36, Ring Cloud 59.36 OVE) are exactly what the code charges.

2. **The 512 OVE budget is not simply "too conservative". It is uncalibrated.** Per voice, the model is reasonably accurate: measured/model is 0.50–1.25, median 0.80, over all 114 presets in Chrome, and 25 presets are under-charged. But the number 512 was never tied to a device. On the audited laptop, live playback of the lightest presets produced audible underruns at **64 voices = 410–499 OVE, inside the budget**, while effects-heavy projects are rejected long before the CPU is busy. Controls on the same machine show why. Even **native OscillatorNode voices, the OVE unit itself, underrun between 256 and 512 voices live**, headless or in a foreground window. Live, Chrome's render thread sustained only about 10–20% of the throughput the same CPU reaches offline. 512 OVE is therefore close to this laptop's real live ceiling for the unit it is defined in. Other devices will differ, in either direction. Raising 512 would therefore trade rejections for dropouts on some material. The right response is device calibration plus a live load meter (F-02).

3. **The largest inefficiencies are in the implementation, and they are fixable without a rewrite.**
   - **Offline export is quadratic** (F-03). XenStudio schedules every note before rendering, so every voice's AudioWorkletNode runs from t = 0. Same notes, same graph, scheduled in 1 s windows with `OfflineAudioContext.suspend()`: **1.8× faster at 100 notes, 7.1× at 500, 8.4× at 1 000, 33.6× at 2 000** (234 s → 7.0 s). Chunked export stays 14–22× faster than real time and is linear to 4 000 notes; upfront export falls below real time at 2 000 notes. The two outputs differ by at most 4.8 × 10⁻⁷, one float32 summation-order step (D-019). **XenStudio's actual `renderSong` on the 1 651-event fixture took 249.5 s**, reproducing the brief's >220 s timeout. Chunked, it took 59.2 s (4.2×). The remaining time is offline convolution: reverbs cost more offline than live because Chromium runs every partition on the render thread. On the reduced fixture, chunking cut export from 17.6 s to 1.8 s (37× real time).
   - **One AudioWorkletNode per voice** costs about 2.2 OVE of graph overhead per voice. A prototype running the same kernel for many voices in one node is **1.15–1.9× cheaper per voice** offline (F-04). Live, in the same session, the one-node prototype held **2–4× more light voices** before underrunning (`xss.init` 64 vs 16; `xss.lead-saw` 32 vs 16). On `xs.pm-keys` at 16 voices it degraded far less: 21 underruns vs 151, clock ratio 0.98 vs 0.81.
   - **Effects racks are private, uncached and never idle.** One per instrument instance, each impulse response regenerated on the main thread (3–6 ms), and a reverb fed pure silence still costs 59% of its full price (F-05, F-06). Charges are wrong in both directions: drive 2 OVE charged vs ≈ 20 measured, chorus 3 vs ≈ 9.5; reverb 4.5 s 81 vs ≈ 125 offline, but cheaper than that live.
   - Smaller items: racks keep their budget after pause or seek (F-07), muted tracks are rendered (F-09), and every voice carries an 11 KB beat clock (F-10).

4. **Genuine limits.** Web Audio gives one render thread per context, with deadline jitter. Browsers differ by up to 10× for some node types (Firefox native additive in the project's CI). XenCore and the transport are not a bottleneck: preparation and pumping scale linearly to 100 000 events, and **xenharmonic and xenrhythmic features (JI, EDOs, EDT, MOS, xen grids, curves) have no measurable cost**. Tempo ramps add about 15% to preparation time only. Nothing here argues for weakening exact representations.

## What is achievable

| Goal | Today | After Phases 0–4 (no new architecture) | Needs Phase 5–6 architecture |
|---|---|---|---|
| Thousands to tens of thousands of events | Up to 16 384 per project (XenCore cap); 4 096 per export | Export cap can rise after chunking; scheduling is already linear | — |
| Hundreds of independent instruments | Blocked by per-instance racks against 512 OVE | Rack dedup, IR cache, silence bypass, recalibration | Shared sends (opt-in) for very large counts |
| Hundreds of simultaneous notes | Live on this laptop: 16–64 light voices and < 16–16 heavy (PM) voices before underruns, varying by session; 256 native oscillators | Calibrated limit, honest warnings, muted culling | **Yes**: centralized polyphonic worklet, then SIMD |
| Extensive effects | Limited by per-instance racks | Dedup + bypass + correct charges | — |
| Reliable live playback | Hard stop on one over-budget voice | Prediction before Play; opt-in, reported overload policies | — |
| Fast, faithful offline export | Quadratic; minutes for dense songs | **Chunked: measured 13–22× real time** | Worker renderer from the same kernel for ≥ 10× on dense material |
| Arbitrary tunings, exact identities, xenrhythm | ✓, at no measurable cost | ✓ | ✓ |
| Mobile | Not measured (no device) | Calibration probe makes it measurable | Profiles (Mobile) |

## Top five actions, in order

1. **Chunk the WAV export** (G-1.1, about 30 lines in `audio-export.mjs`, identical output): the largest measured win.
2. **Instrument the budget** (G-0.1 live meter, G-0.2 breakdown, G-0.3 predicted peak before Play, G-0.5 calibration probe).
3. **Fix effects racks:** IR cache, deduplication of identical reverb/delay tails, silence bypass, measured coefficients, release on seek (G-2.1, G-4.1, G-4.2, G-2.4, G-1.2).
4. **Cull muted tracks and share the tempo table** (G-2.2, G-2.3).
5. **Then build the centralized polyphonic worklet** (G-5.1) and let the bench decide whether WASM SIMD follows (G-5.2).

## Limitations and unresolved questions

- **One device.** All live ceilings come from one Windows laptop (i7-14650HX). Its live render thread sustained only about 10–20% of the CPU's offline throughput, even for native oscillators. Whether that is typical (power plan, P/E-core scheduling of Chrome's audio thread, WASAPI buffer size) or specific to this machine is **unknown**. Phones, Macs, Firefox and Safari were not measured. That is why calibration (G-0.5) comes before any budget change, and why the real-device matrix (G-7.2) matters.
- **Run-to-run variance** of ±30% in absolute numbers (laptop turbo and thermals). One 4 000-note export ran 4× slower right after a long session, and the rerun was linear. Ratios within a session are reliable.
- **The original Tidal Prism file was not available.** The fixture reproduces its stated characteristics, and its rejection values (551.42 and 547.18 OVE) are close to the brief's (513.60 and 557.24).
- **Not measured:** background-tab behavior (F-17, a source observation), WASM/SIMD speedups (projections only), mobile memory limits for freezing.

Documents: architecture **B**, findings **C**, benchmarks **D**, catalogue **E**, roadmap **F**, tasks **G**, architecture recommendation **H**.
