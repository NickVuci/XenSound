# G. Implementation-ready task list

Effort: S ≤ 1 day, M 2–4 days, L 1–2 weeks, XL > 2 weeks (one engineer who knows the code). Paths are relative to each repository. "Bench" means this audit's `bench/` suite. The completion criteria are measurable with it.

## Phase 0 — Measurement and observability

| ID | Task | Repo / files | Depends | Effort | Tests | Done when |
|---|---|---|---|---|---|---|
| G-0.1 | **Live DSP load meter.** Sample `AudioContext.playbackStats` (underrunEvents/Duration where present) and the audio-clock/wall-clock ratio every 500 ms. Expose `getStatus().load = {underrunsPerMinute, clockRatio, supported}`. | XenSound `packages/xen-audio/index.mjs` | — | S | Unit test with a fake context; bench `ceiling` shows `load` rising before underruns | Meter reports at least one underrun in the step where the bench sees one, on Chrome, and reports `supported:false` on browsers without `playbackStats` |
| G-0.2 | **OVE breakdown.** Track `reservedOVE` by owner (`voices`, `racks`, `mixer`) and expose it in `getStatus().budgetBreakdown`. Include the breakdown in the rejection error. | XenSound `index.mjs:107,516,727`; `hybrid/fx.mjs:200` | — | S | Extend `lifecycle.test.mjs`: breakdown sums to `budgetUsed` | The Tidal-equivalent rejection message names the rack share |
| G-0.3 | **Predictive cost timeline.** A pure function `projectCostTimeline(events, instruments, {lookahead})` that sweeps onset and release + tail and returns peak OVE, where it occurs, and the rack share. XenStudio shows a warning before Play. | XenSound (new `cost-timeline.mjs`, exported from `synthesis.mjs`); XenStudio `sound-playback.mjs`, UI | G-0.2 | M | Property test: predicted peak ≥ engine's observed peak for the bench fixtures | For the 1 651-event fixture, the prediction is within 5% of the observed rejection value and is shown before audio starts |
| G-0.4 | **Benchmarks in CI.** Port `bench/` into XenSound `bench/`. Nightly job on Chromium and Firefox stores JSON artifacts. | XenSound `.github/workflows/verify.yml`, `bench/` | — | M | The job itself | Nightly artifacts exist; a >25% per-preset regression fails the job |
| G-0.5 | **Device calibration probe.** On first use (and on demand), 3–5 s of the live ceiling routine on a muted context: ramp light kernel voices until underruns, record a stable capacity in µs per second for this device and browser, and store it locally. | XenSound (new `calibrate.mjs`); XenStudio settings UI | G-0.1 | M | Bench comparison: probe capacity vs bench `ceiling` | The probe's capacity is within ±25% of the bench ceiling on the reference machine, and it finishes in < 6 s |

## Phase 1 — Correctness defects and leaks

| ID | Task | Repo / files | Depends | Effort | Tests | Done when |
|---|---|---|---|---|---|---|
| G-1.1 | **Chunked offline scheduling.** `renderSong` schedules windows of about 1 s (+250 ms lead) from `OfflineAudioContext.suspend(t)` instead of all events at once. Fall back to upfront scheduling where `suspend` is missing. Expose it as `createOfflineRender({chunked:true})` in XenSound so other apps get it too. | XenStudio `apps/workstation/audio-export.mjs:39`; XenSound `offline.mjs` | — | S | New test: upfront and chunked renders of the same 400-note fixture differ by ≤ 1e-6 peak (bench `exportEquivalence`) | Bench `export`: 500 notes ≥ 5× faster than upfront. `export-tidal` 1 651 events completes and is faster than real time |
| G-1.2 | **Release racks on cancel.** `cancelGroup`/`cancelRevision` retire, or at least fade, racks whose voices were all in the cancelled group (or ref-count racks per group). Pause and seek then do not hold rack OVE for a tail length. | XenSound `index.mjs:338-351`, `hybrid/fx.mjs:206-229` | G-0.2 | M | Lifecycle test: after `cancelGroup`, `budgetBreakdown.racks` returns to 0 within 100 ms (offline clock) | 20 rapid seeks on the 399-event fixture never reject and never exceed the peak OVE of a single play |
| G-1.3 | **Preflight matches rack identity.** `pendingFxCost` must use the same key as `insertFx` (instance + fx settings + destination). | XenSound `hybrid/fx.mjs:182-188`; `index.mjs:509-515` | — | S | Unit test: a voice routed to a second destination is charged a rack | No admission failure inside a window after a passing preflight |
| G-1.4 | **One synced-delay policy.** Racks currently freeze the tempo at build time (`fx.mjs:202`). Export builds racks at t = 0 and keeps them, while playback rebuilds them, so the two diverge on tempo ramps. Pick one: a per-voice-onset tempo (rack keyed by bpm), or the tempo map driving `delayTime` automation. Make export and playback agree. | XenSound `hybrid/fx.mjs` | G-1.1 | M | Render test on a ramped project: export == live-equivalent offline render | Export and the chunked renderer produce the same delay times on the bench Tidal fixture |
| G-1.5 | **Portable test glob.** Use `node --test tests/` or a Node script, not a single-quoted glob. | XenSound `packages/xen-audio/package.json:10` | — | S | `npm test` on Windows runs 92 tests | Same count on Linux and Windows |
| G-1.6 | **O(1) budget.** Maintain `usedOVE` incrementally on add and remove instead of `usedBudget()` scans. | XenSound `index.mjs:107` and callers | — | S | Existing lifecycle tests | Scheduling 4 096 voices offline performs O(V) budget work |

## Phase 2 — Low-risk optimizations (identical output)

| ID | Task | Repo / files | Depends | Effort | Tests | Done when |
|---|---|---|---|---|---|---|
| G-2.1 | **IR cache.** Cache `stereoImpulse` → `AudioBuffer` per (context, size, damping, preDelay) and reuse it across racks and rebuilds. Optionally generate it in a Worker during `prepareInstruments`. | XenSound `hybrid/fx.mjs:61-79,143-152` | — | S | Render identity test (same buffer) | A rack rebuild costs < 0.5 ms of main thread (it costs 3–6 ms now) |
| G-2.2 | **Muted-track culling.** Don't schedule voices for muted tracks (or a soloed-out set). Unmute takes effect at the next window, documented. | XenStudio `sound-playback.mjs`, `track-mix.mjs` | — | S | Test: muted track adds 0 OVE | A muted heavy track contributes nothing to `budgetUsed` |
| G-2.3 | **Shared tempo table.** Post the run's beat clock once per run to the `xs-store`. Voices reference it by id plus their onset instead of carrying up to 1 024 knots each. | XenStudio `sound-playback.mjs:31-57`; XenSound `hybrid/engine.mjs:170-184`, `worklets.mjs` | — | M | Seek-restore tests (D-037) unchanged | Per-voice payload < 1 KB (it is about 11 KB now); `resolveSound` < 5 µs per event |
| G-2.4 | **Recalibrate effects coefficients.** Measure each stage and IR length per browser (bench `fx` and `realtimeFx`). Fit a non-linear reverb law. Make mixer and rack reverb share one function. Record the provenance and add the missing `bench/hybrid-cost.mjs` that `definition.mjs:348` cites. | XenSound `hybrid/fx.mjs:20`, `mixer.mjs:38`, `hybrid/definition.mjs:351` | G-0.4 | M | A test pins the coefficient table to the latest measurement within tolerance | Measured/model ratio between 0.8 and 1.25 for every effect stage on Chromium |

## Phase 3 — Scheduling and voice management

| ID | Task | Repo / files | Depends | Effort | Tests | Done when |
|---|---|---|---|---|---|---|
| G-3.1 | **Overload policy.** Keep the default `'stop'` (D-013). Add opt-in `'admit-and-report'` (admit voices one by one; skipped voices listed in a visible report with times and ids) and `'steal-releases'` (end the oldest voices already in release first, with the 60 ms fade, and report them). No silent removal. | XenSound `index.mjs:493-542`; XenCore `xen-transport/index.mjs:98-111`; XenStudio UI | G-0.2 | L | New lifecycle tests per policy; no unreported skip | With a policy enabled, the 1 651-event fixture plays to the end at the production budget and the report lists every affected note |
| G-3.2 | **Transport window cap.** Derive `maxBatch` from `maxVoices` (or remove it), so a dense chord at high tempo does not halt with "capacity". | XenCore `packages/xen-transport/index.mjs:10,91-93` | — | S | Transport test with 300 simultaneous onsets | 300-note cluster plays when the engine admits it |
| G-3.3 | **Profiles.** Maximum Fidelity / Balanced / Low Latency / Mobile / Offline map to {budget from G-0.5 × factor, latencyHint, oversampling policy, overload policy}. Offline uses no live budget. | XenSound engine options; XenStudio settings | G-0.5, G-3.1, G-4.4 | M | Settings persistence tests | Each profile documents what it changes; nothing changes sound without the user selecting it |

## Phase 4 — Effects and synthesis

| ID | Task | Repo / files | Depends | Effort | Tests | Done when |
|---|---|---|---|---|---|---|
| G-4.1 | **Linear-rack deduplication [=].** Instances whose reverb and delay settings (and synced tempo) are identical and that route to the same destination share one reverb/delay tail section. Their drive and chorus stay per instance, because those stages are nonlinear or phase-dependent. | XenSound `hybrid/fx.mjs` (split rack into per-instance pre-section + shared LTI section) | G-1.3, G-2.1 | M | Render test: mix of two instances equals the dedup render within 1e-6 | Racks in the 114-instance fixture drop to the number of distinct reverb/delay settings |
| G-4.2 | **Silence bypass [=].** When a rack has no voices and its output stays below −120 dBFS for 50 ms, disconnect it early instead of waiting for the modelled tail. Restore on the next voice (IR is cached). | XenSound `hybrid/fx.mjs:222-229` (an analyser-free envelope tap in the limiter worklet or a small meter worklet) | G-2.1 | M | Render identity at −120 dB threshold | Idle Convolver time falls to ~0 (it is 59% of full cost now on silent input) |
| G-4.3 | **Shared send buses [Δ, opt-in].** Offer a project-level reverb send that instances can use instead of private racks; convert on request, never automatically. | XenSound `mixer.mjs`; XenStudio instrument panel | G-2.4 | L | Persistence round-trip; old projects unchanged | Opt-in only; old projects render byte-identically |
| G-4.4 | **Adaptive oversampling [≈].** PM 2× only when f0 × max modulation index risks aliasing; voice drive oversampling only while the drive amount is above 0. Gate it behind the profile (Maximum Fidelity keeps 2×). | XenSound `hybrid/kernel.mjs` | G-3.3 | M | Aliasing measurement (spectral) per preset; listening check | ≥ 30% cost reduction on PM presets in Balanced with alias energy below −90 dB |
| G-4.5 | **Rack drive cost [≈].** The 4× oversampled WaveShaper measures ≈ 20 OVE vs 2 modelled. Use 2× or polynomial ADAA. | XenSound `hybrid/fx.mjs:102-106` | G-2.4 | S | THD and alias comparison | Within 0.5 dB of the original spectrum below 16 kHz |

## Phase 5 — Advanced DSP architecture

| ID | Task | Repo / files | Depends | Effort | Tests | Done when |
|---|---|---|---|---|---|---|
| G-5.1 | **Centralized polyphonic worklet.** One `xs-hybrid-poly` processor per instrument instance (or per engine) owning a voice pool. Voices are started, released and retuned by sample-accurate messages (or an SAB ring) carrying frame stamps and trajectory segments, instead of one AudioWorkletNode with five AudioParams each. Keep the kernel and the D-009 frequency law. Keep the per-voice node path for one release as a fallback. | XenSound `hybrid/engine.mjs`, `worklets.mjs`, `index.mjs` voice shell | G-0.1, G-0.4 | XL | All existing render and lifecycle tests on both paths; sample-accurate onset test | Live ceiling (bench `controls`) ≥ 2× the per-node path on the reference machine; offline per-voice cost ≤ 0.75× |
| G-5.2 | **SIMD kernel paths.** Structure-of-arrays voice state; WASM SIMD for additive partial banks, unison stacks and PM operators; JS fallback. | XenSound `hybrid/kernel.mjs` (+ build) | G-5.1 | XL | Bit-tolerance tests vs JS kernel | ≥ 2× on additive and unison-heavy presets in Chromium and Firefox |
| G-5.3 | **SAB control ring** where `crossOriginIsolated` (GitHub Pages cannot set COOP/COEP headers, so this needs a service-worker shim or a different host). Fall back to `port.postMessage`. | XenSound | G-5.1 | M | — | No main-thread allocation per voice event |

## Phase 6 — Offline acceleration

| ID | Task | Repo / files | Depends | Effort | Tests | Done when |
|---|---|---|---|---|---|---|
| G-6.1 | **Worker direct-to-buffer renderer.** For each instrument instance, render its voices with the kernel (as `hybrid/render.mjs` already does) in a Worker pool. Then feed the per-instance stems through the existing rack/mixer graph in one OfflineAudioContext (or a JS port of the racks). | XenSound `offline.mjs`, `hybrid/render.mjs`; XenStudio `audio-export.mjs` | G-1.1 | L | Null test vs chunked Web Audio export ≤ 1e-5 | Export of the 1 651-event fixture ≥ 10× real time on the reference machine |
| G-6.2 | **Freeze and cached regions.** Reuse G-6.1 to render a track or region to an AudioBuffer, invalidated by a content hash of the events, instruments and tempo map. | XenStudio; XenSound | G-6.1 | L | Invalidation tests | Frozen track costs one buffer source live |

## Phase 7 — Validation

| ID | Task | Repo / files | Depends | Effort | Done when |
|---|---|---|---|---|---|
| G-7.1 | Performance gates in CI (per-preset cost, export real-time factor, live ceiling on a pinned runner) | XenSound, XenStudio CI | G-0.4 | M | PRs show a perf diff |
| G-7.2 | Real-device matrix: one mid-range Android, one iPhone, one Mac, one Windows laptop; bench `ref`, `ceiling`, `controls`, `export` | — | G-0.5 | M | Published table per device |
| G-7.3 | 10 000-event and 114-instrument regression projects | XenStudio tests | G-1.1, G-3.1 | S | Play and export complete within the profile's limits |
