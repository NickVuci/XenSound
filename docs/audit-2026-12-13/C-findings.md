# C. Root-cause analysis

Every finding is labelled **[M] measured** (number from `results/`), **[S] source observation** (file:line), **[H] hypothesis** or **[P] projection**. Line references are to XenSound `38306bc` (= `main` content), XenStudio `a845940` and XenCore `fd693ed` (the pinned revisions). Severity is judged against the brief's goals: **Critical** blocks them outright, **High** has a large measured cost, **Medium** is a correctness or consistency problem with moderate cost, **Low** is minor or hygiene.

Each finding is also classified as an **artificial software limit (A)**, an **actual computational limit (C)** or an **implementation defect (D)**.

---

### F-01 — Effects racks are charged per instrument instance against a budget sized for voices · Critical · XenSound (+ XenStudio usage) · A + D

- **Where.** `hybrid/fx.mjs:20` (`FX_COST`, reverb 18 OVE per second of IR), `:34-41` (`fxCost`), `:194-234` (one rack per instance, fx settings and destination), `:200` (reservation), `:222-229` (held until the last voice plus the tail). `index.mjs:507-516` (preflight adds the pending rack cost to the window).
- **Evidence.**
  - [S] 51 of 114 presets build a rack. Their model costs sum to **1 907.8 OVE**, 3.7× the 512 budget, before any voice sounds (`results/kernel-presets.json`).
  - [M] The brief's figures are confirmed exactly: Cathedral Organ 81.36, Glass Field 72.36, Ratio Drone 72.36, Air Choir 63.36, Ring Cloud 59.36 OVE. They are `18 × (size + preDelay)`, plus 5 for Ring Cloud's delay.
  - [M] Tidal-equivalent fixture, live, production engine (`results/browser-tidal.json`). 1 651 events: rejected at 0.82 s, "needs 551.42 OVE", with 19 voices live. 399 events: rejected at 2.21 s, "needs 547.18 OVE", with 10 voices live. 399 events with effects off and release ≤ 0.25 s: finished, peak 143 OVE.
  - [M] Breakdown at the rejection instant, from the engine's own cost functions (`bench/rejection-breakdown.mjs`, which matches the engine's 547.18 exactly). 399 events: 11 voices = 127.5 OVE, **8 racks = 419.7 OVE (77%)**. 1 651 events: 20 voices = 223.7 OVE, 9 racks = 345.5 OVE (61%).
- **Reproduction.** `node bench/browser/run.mjs tidal` and `node bench/rejection-breakdown.mjs 399 2.21`.
- **Root cause.** A project that uses many presets owns many racks. Each rack is a full ConvolverNode chain held for its entire tail and charged at a linear-in-IR-length coefficient. The rack cost scales with the number of **distinct instruments in use**, not with polyphony. The brief's goal of hundreds of independent instruments therefore collides with a budget designed around voices.
- **User-facing consequence.** A diverse arrangement is rejected at a low note count. In the brief's reduced test, disabling effects was what made playback pass.
- **Recommendation.** G-0.2 (breakdown), G-2.1 (IR cache), G-2.4 (recalibrate), G-4.1 (deduplicate identical linear racks [=]), G-4.2 (silence bypass [=]), G-4.3 (opt-in shared sends [Δ]).
- **Regression risk.** Low for G-2.x and G-4.1/4.2, which are bit-identical by construction. G-4.3 changes routing and is opt-in only.
- **Acceptance.** Rack OVE in the 114-instance fixture falls to the number of distinct reverb/delay settings × the measured per-rack cost. The 1 651-event fixture plays under a calibrated budget without disabling effects.

### F-02 — The OVE budget is a fixed, uncalibrated number enforcing a real-time constraint with offline-calibrated coefficients · High · XenSound · A + C

- **Where.** `index.mjs:63` (`maxVoices = 512, budget = 512`). `hybrid/definition.mjs:346-371` (coefficients; the comment cites `bench/hybrid-cost.mjs`, which is **not in the repository**). `docs/history/DECISIONS.md` D-013 ("default 512 … accepted"), D-015 (container CPU, relative only).
- **Evidence.**
  - [M] 1 OVE = **364 µs of CPU per voice-second** on the audited laptop in Chrome 158 (`browser-ref.json`). One audio thread therefore has about 2 750 OVE of *offline throughput*, and 512 OVE is 19% of that.
  - [M] Per-voice model accuracy is acceptable: measured/model = 0.50–1.25, median 0.80, across all 114 presets (`browser-presets.json`). 25 presets are under-charged by up to 25%. **The per-voice coefficients are not the main source of conservatism.**
  - [M] **Live capacity is far below offline throughput.** On the same machine, light voices (`xss.init`, `xss.lead-saw`) produced repeated underruns at 64 voices = 410–499 OVE, *inside* the production budget. `xs.pm-keys` underran at 32 voices = 1 002 OVE and was stable at 16 = 501 OVE. `xss.pad-warm` held 64 voices = 717 OVE (`browser-ceiling.json`). Last stable step ≈ 9–28% of one core's offline throughput.
  - [M] **Controls** (`browser-controls.json`, `browser-headedcheck.json`). Native OscillatorNode voices (the OVE unit) were stable at 256 and underran at 512, both headless and in a foreground window. Do-nothing worklet nodes underran at 256. A second session was worse for the engine (`xss.init` underran at 32), which shows session-to-session variance in live headroom on this laptop. **On this device, the live limit is a platform/device property.** It holds even for native nodes, and 512 OVE sits close to it. Calibration per device, not a different constant, is the fix.
  - [M] Tidal-equivalent fixture with the budget lifted to 10⁶ (`browser-tidal.json`): with effects, it finished with 554 underruns (5.7 s of dropouts), peak 1 983 OVE. Effects off, it finished with 10 underruns (0.10 s), peak 591 OVE. The budget prevented real glitches in the first case and was mildly conservative in the second.
  - [M, historical CI] Coefficients do not transfer across browsers. 32 native additive partials cost 31.9 OVE in Chromium CI and **318.5 OVE in Firefox CI** (`docs/history/b05-xensound-cost-ci-*.json`). The PM worklet costs 2.96 OVE in WebKit vs 9.00 in Chromium.
  - [S] The coefficients were measured offline (`OfflineAudioContext`, D-015). The project's own record states 24 heavy voices (1 084 OVE) at 50.2% of real time in a container (`XENSOUND_STUDIO_ACCEPTANCE.md` §4). That is throughput, not deadline headroom.
- **Root cause.** One global number, measured as offline throughput in a Linux CI container, is used as a live admission limit on every device and browser. On the audited machine it is roughly right for some voice-only material, too permissive for light per-node voices, and far too strict for effects-heavy material (F-01). It is mis-targeted rather than simply conservative.
- **Consequence.** Unpredictable behavior: glitches below the budget, and rejections far above what the machine could have played.
- **Recommendation.** G-0.1 (live meter), G-0.5 (calibration probe), G-3.3 (profiles). Do **not** raise the default blind.
- **Acceptance.** On the reference machine, the calibrated budget admits the bench's last stable step and rejects the first unstable one, for 4 presets ±1 step.

### F-03 — Offline export schedules every event before rendering, so cost grows with N × song length · High · XenStudio · D

- **Where.** XenStudio `apps/workstation/audio-export.mjs:39` (`run.schedule(run.events, …)` with all events). XenSound `hybrid/kernel.mjs:593` (a voice before its start frame zero-fills but is still processed).
- **Evidence [M]** (`browser-export.json`, 8 voices concurrent, 0.4 s notes, `xss.lead-saw`, no effects):

  | Notes | Song s | Upfront (today) | Chunked (1 s windows via `suspend`) | Speed-up |
  |---|---|---|---|---|
  | 100 | 5.9 | 0.50 s (11.8× RT) | 0.27 s (21.6× RT) | 1.8× |
  | 500 | 25.9 | 9.76 s (2.7× RT) | 1.37 s (18.9× RT) | 7.1× |
  | 1 000 | 50.9 | 31.5 s (1.6× RT) | 3.76 s (13.6× RT) | 8.4× |
  | 2 000 | 100.9 | **234.2 s (0.43× RT)** | 7.0 s (14.3× RT) | **33.6×** |
  | 4 000 | 200.9 | not run (projected > 20 min) | 13.6 s (14.8× RT) | — |

  Upfront time grows about 470× for 20× the notes. Chunked grows linearly: the live voice count stays at 36 throughout (`browser-release.json`). **Equivalence:** at 400 notes, upfront vs chunked max |Δ| = **4.77 × 10⁻⁷**, one float32 step, the same as Chromium's own summation-order noise (D-019).

  **XenStudio's real `renderSong` on the Tidal-equivalent fixtures** (`browser-export-tidal.json`):

  | Fixture | `renderSong` (today) | Chunked prototype | Speed-up |
  |---|---|---|---|
  | 399 events, effects off, release ≤ 0.25 s | 17.6 s (3.8× RT) | 1.8 s (37× RT) | 9.8× |
  | 399 events, original effects | 100.7 s (0.67× RT) | 22.4 s (3.0× RT) | 4.5× |
  | 1 651 events, original effects | **249.5 s (0.27× RT)**, reproducing the brief's > 220 s timeout | 59.2 s (1.14× RT) | 4.2× |

  After chunking, the effects-heavy exports are dominated by offline convolution (F-05/F-06), which is the next target.
- **Root cause.** Every AudioWorkletNode in the song exists and is pulled every 128-frame quantum from t = 0 until its stop time. An idle worklet node costs about 1.1 OVE (`browser-ref.json` `workletOverhead`). Racks built at t = 0 also convolve silence for the whole song (F-06).
- **Consequence.** Dense exports take minutes. This matches the brief's observation that the dense export exceeded a 220 s timeout.
- **Recommendation.** G-1.1 (chunked scheduling inside the same OfflineAudioContext; same graph, same voices), then G-6.1.
- **Regression risk.** Low. Rack lifetimes then follow live playback, which *improves* consistency (see F-11).
- **Acceptance.** Bench `export`: ≥ 5× at 500 notes; Tidal-equivalent export faster than real time; equivalence ≤ 1e-6.

### F-04 — One AudioWorkletNode per voice: fixed per-voice overhead and weak live scaling · High · XenSound · C (architecture)

- **Where.** `hybrid/engine.mjs:187` (a node per voice), `:197` (a ConstantSource per voice), `index.mjs:622` (a gate per voice), `worklets.mjs:25-30` (5 AudioParams, 3 a-rate).
- **Evidence.**
  - [M] An empty worklet node with its lifetime source costs 380–440 µs per node-second ≈ **1.1–1.2 OVE** (`browser-ref.json`).
  - [M] The Chrome engine path minus the same kernel in Node is a median of **2.2 OVE per voice** of graph overhead (`browser-presets.json` vs `kernel-presets.json`).
  - [M] Prototype: the same kernel with K voices inside **one** worklet node is **1.15–1.9× cheaper per voice offline** (pad-warm 256 voices: 3 221 vs 6 053 µs/voice-s; init 64: 1 845 vs 2 647; pm-keys 64: 6 683 vs 7 584) (`browser-centralized.json`).
  - [M] Live, same session (`browser-controls.json`). Last stable step for the one-node prototype vs the per-node engine: `xss.init` **64 vs 16**; `xss.lead-saw` **32 vs 16**. `xs.pm-keys` at 16 voices: prototype 21 underruns (clock 0.98) vs engine 151 underruns (clock 0.81). Consolidation raises the live ceiling 2–4× for light voices on this device. It does not remove the device's own live limit (native oscillators: 256 stable, 512 not).
- **Root cause.** Chromium pays per-node costs every quantum: processor invocation across the C++/JS boundary, preparing parameter arrays (three a-rate), and graph pull and summing. The heavier the voice, the smaller the share (PM keys 1.15×). The lighter the voice, the larger the share (init 1.45–1.6×).
- **Recommendation.** G-5.1 (centralized polyphonic worklet per instrument instance), gated on G-0.1 evidence across devices.
- **Acceptance.** Bench `controls`: live ceiling ≥ 2× the per-node path on the reference machine; offline per-voice ≤ 0.75×.

### F-05 — Effect cost coefficients are mis-calibrated in both directions and duplicated inconsistently · Medium · XenSound · D

- **Where.** `hybrid/fx.mjs:20` (`drive 2, chorus 3, delay 5, reverbPerSecond 18`); `mixer.mjs:38` (mixer `reverbPerSecond 9`, the same ConvolverNode kind).
- **Evidence [M]** (`browser-fx.json`, offline, Chrome 158, OVE = 364 µs):

  | Stage | Model OVE | Measured OVE per rack (offline) |
  |---|---|---|
  | Drive (WaveShaper 4×) | 2 | ≈ 20.0 |
  | Chorus | 3 | ≈ 9.5 |
  | Delay (ping-pong) | 5 | ≈ 7.0 |
  | Reverb 0.5 s | 9.4 | ≈ 19.5 |
  | Reverb 1 s | 18.4 | ≈ 26.5 |
  | Reverb 2 s | 36.4 | ≈ 46.0 |
  | Reverb 3 s | 54.4 | ≈ 59.9 |
  | Reverb 4.5 s | 81.4 | ≈ 124.9 |
  | Reverb 8 s | 144.4 | ≈ 271.5 |

  Live (`browser-ceiling.json` `fx`): 8 racks of 4.5 s were stable and 16 were not; 32 racks of 1 s were stable and 64 were not; 64 drive racks were stable and 96 were not. Relative to voices, live reverb is cheaper than its offline cost suggests, because Chromium moves later convolution partitions to a background thread when running live [S, Chromium design; consistent with the measurement]. **No single per-second coefficient fits both modes.**
- **Root cause.** No recorded measurement exists for `FX_COST`. The reverb law is assumed linear. The mixer and rack coefficients were set separately.
- **Recommendation.** G-2.4 (measure, fit, unify, record provenance), G-4.5 (drive).
- **Acceptance.** Measured/model within 0.8–1.25 per stage on Chromium; one shared function for mixer and rack reverb.

### F-06 — No silence detection: idle racks keep convolving · Medium · XenSound · D

- **Where.** `hybrid/fx.mjs:223-229` (the rack lives until the modelled tail ends); ConvolverNode has no bypass.
- **Evidence [M].** A 4.5 s reverb fed exact silence costs 26.6 ms per rack-second vs 45.5 ms with signal: **59% of full cost for no output change** (`browser-fx.json`). During upfront export (F-03), every rack runs for the whole song.
- **Recommendation.** G-4.2. **Acceptance.** Idle rack CPU ≈ 0; render identity at the −120 dBFS threshold.

### F-07 — Pause, seek and cancel do not retire effects racks; their OVE lingers for a tail length · Medium · XenSound · D

- **Where.** `index.mjs:338-351` (`cancelGroup`/`cancelRevision` silence voices but do not call `notifyStop`); `fx.mjs:174-175` (racks retire only on Stop or invalidation); `xen-transport/index.mjs:50-51` (pause and seek use `cancelGroup`).
- **Evidence [S].** After a seek, the rack's reservation persists until the last cancelled voice ends, plus the rack tail plus 50 ms (up to 8.74 s for Ring Cloud). A rack whose key matches is reused, which is correct. A destination change (a new mixer per run, `sound-playback.mjs:95`) creates new racks while the old ones are still reserved. [H] Repeated seeks in a dense, effects-heavy project can therefore reject a play that a cold start admits.
- **Recommendation.** G-1.2. **Acceptance.** 20 rapid seeks never exceed the single-play peak OVE.

### F-08 — Whole-window rejection stops playback; there is no prediction and no graceful policy · Medium · XenSound + XenCore · A

- **Where.** `index.mjs:505-516` (throws for the whole batch); `xen-transport/index.mjs:100-111` (the error halts the transport). D-013 makes atomic rejection a deliberate decision.
- **Evidence [S].** One voice over budget at minute 3 stops the song at minute 3. Nothing warns before Play, although the full event list is known at `prepareRun`.
- **Recommendation.** G-0.3 (predict the peak and show where), G-3.1 (opt-in, reported admission policies). Keep `'stop'` as the default to honor D-013 and "no silent removal".
- **Acceptance.** The prediction is shown before audio starts; policies never skip a note without listing it.

### F-09 — Muted tracks are synthesized and charged · Medium · XenStudio · D

- **Where.** `track-mix.mjs:8` (mute = gain 0); `sound-playback.mjs:112` (voices are still scheduled).
- **Evidence [S].** A muted track still creates voices and racks and counts toward OVE.
- **Recommendation.** G-2.2. **Acceptance.** A muted track adds 0 OVE.

### F-10 — Per-voice beat clocks: ~11 KB and ~28 µs of main thread per voice, cloned into every processor · Low · XenStudio (↔ XenSound) · D

- **Where.** `sound-playback.mjs:31-35` (≤ 1 024 knots at 0.1 s over note + 30 s), `:57`; XenSound `hybrid/engine.mjs:170-184` (copied into `processorOptions`).
- **Evidence [M].** `resolveSound` costs 24–28 µs per event, dominated by `beatClock` at 28 µs per voice. The timing payload is **≈ 11 150 bytes per event** (JSON-equivalent) (`results/scheduling.json`). At 1 651 voices that is ≈ 18 MB of structured clones over a song.
- **Recommendation.** G-2.3 (one tempo table per run in the worklet store).

### F-11 — Tempo-synced rack delays freeze their tempo at rack build, so export and playback can differ · Medium · XenSound · D

- **Where.** `hybrid/fx.mjs:9-11` (documented limitation), `:202` (`tempoAt(timing)` of the voice that builds the rack).
- **Evidence [S].** Upfront export builds every rack once at t = 0 and keeps it for the song. Live playback retires idle racks and rebuilds them at later tempos. On a project with tempo ramps (80–156 bpm in Tidal Prism), a synced delay can repeat at different times in the WAV than in playback.
- **Recommendation.** G-1.4. **Acceptance.** Export equals live-equivalent offline render on a ramped fixture.

### F-12 — Transport halts when more than 256 onsets fall in one 250 ms window · Low · XenCore · A

- **Where.** `packages/xen-transport/index.mjs:10` (`maxBatch=256`), `:91-93`.
- **Evidence [S].** A 300-note cluster (e.g., spectral or texture writing) halts with "too many notes in the scheduling window", independent of OVE.
- **Recommendation.** G-3.2.

### F-13 — Hard project and export limits below the scale goal · Low · XenCore + XenStudio · A

- **Where.** XenCore `packages/xen-music/model.mjs:6` (`MAX_EVENTS = 16384`); XenStudio `audio-export.mjs:28` (≤ 300 s and ≤ 4 096 notes per WAV).
- **Evidence [M].** The downstream layers scale linearly to 100 000 events (`results/scheduling.json`: `resolveSound` 24–26 µs per event; transport pump max 1.6 ms). The caps are policy, not computation. The export cap exists because upfront export is quadratic (F-03).
- **Recommendation.** Revisit after G-1.1 and G-2.3. Raise `MAX_EVENTS` only together with editor-performance evidence (out of scope here).

### F-14 — `usedBudget()` is O(live voices) and is called per voice · Low · XenSound · D

- **Where.** `index.mjs:107`, called at `:508, :602, :612, :729`. **Evidence [S].** O(V²) per window. About 16.7 M iterations when export schedules 4 096 voices. **Recommendation.** G-1.6.

### F-15 — Cost-model provenance is incomplete · Low · XenSound · D

- **Where.** `hybrid/definition.mjs:347-349` cites `bench/hybrid-cost.mjs` and `XENSOUND_STUDIO_ACCEPTANCE.md §Cost`. The script is absent, and the acceptance record gives ranges, not a derivation. No measurement record exists for `FX_COST`. **Recommendation.** G-2.4.

### F-16 — XenSound's package test script runs zero tests on Windows and reports success · Low · XenSound · D

- **Where.** `packages/xen-audio/package.json:10` (`node --test 'tests/*.test.mjs'`). **Evidence [M].** On Windows, `npm test` printed `# tests 0 … # pass 0`. Running `node --test tests/*.test.mjs` directly: **92/92 pass**. CI runs on Linux, so CI is unaffected. **Recommendation.** G-1.5.

### F-17 — Hidden tabs throttle the 25 ms pump below the 250 ms lookahead · Low · XenCore · C (browser)

- **Where.** `xen-transport/index.mjs:10, 85-89, 110`. **Evidence [S, not measured].** Chromium clamps timers in hidden tabs to ≥ 1 s, so the pump falls behind the lookahead and the transport halts with "scheduler missed a note". **Recommendation.** Keep scheduling in the audio thread for a centralized engine (G-5.1), or extend the lookahead while hidden (larger windows are cheap after G-1.6).

### F-18 — Preflight and rack identity disagree on the destination · Low · XenSound · D

- **Where.** `fx.mjs:185-186` (prefix `instanceId|fxKey|`, any destination) vs `:197` (key includes destination). **Evidence [S].** A rack for a second destination is not preflighted. Its reservation can then throw inside the window, which rolls back correctly but defeats the atomic preflight's purpose. **Recommendation.** G-1.3.

---

## Non-findings (checked, no defect)

- **Expired voices release promptly** [S]. Voice cost is held until the lifetime source ends (musical release + `amp.release` + 10 ms + 256 frames), and the processor returns `false` once its input disappears (`worklets.mjs:42`; `kernel.mjs:661`). Release tails are charged in full, which is correct because the kernel computes them.
- **No main-thread leak across repeated plays** [M]. Eight consecutive 256-voice renders: heap 6.9–11.1 MB, no growth trend (`browser-cycles.json`).
- **Xenharmonic and xenrhythmic arithmetic is not repeated in the real-time path** [M][S]. Exact `BigRational` tempo maps compile once to cached float segments (`tempo-map.mjs:121-140`). `toAudioEvents` runs once per play (O(N log N)). The worklet sees only Hz and seconds. Controlled comparison at 10 000 events (`results/scheduling.json`, `xen`): mixed JI/EDO/EDT/MOS tunings vs 12edo, xen grids vs 4 per beat, and curves vs static change preparation time by less than run-to-run noise. Tempo ramps add about 30% more realized curve points (20 863 vs 16 086) and about 15% to `resolveSound` (305 vs 259 ms). **Tuning, timing and pitch accuracy carry no measurable performance price in the current design. Nothing in this audit argues for weakening XenCore's exact representations.**
- **Scheduling scales linearly** [M]. Transport pump: mean < 2 µs, max 1.6 ms at 100 000 events; `toAudioEvents` 7.7 ms at 10 000; seek recomputation 6.5 ms at 10 000.
- **Scheduled but silent voices in live playback** [S]. At most 250 ms early (lookahead), so this is minor live. It is a problem only in export (F-03).
