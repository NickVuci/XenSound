# XenSound status

Last updated 2026-12-13 (`dev`, after the performance audit's Phases 0–4 XenSound work). This page is the current truth. The B.05 records in
[history](history/README.md) describe how the engine was built.

## Ready to build on

| Area | State | Evidence |
|---|---|---|
| Voice lifecycle (groups, revisions, atomic batches, Stop, resume races, suspend) | Verified | Node suites (mocked graphs); real-time Stop in lab and Spectral Studio |
| Tuning accuracy | Verified: static ≤ 0.0001 c, glides ≤ 0.04 c, every hybrid source ≤ 0.1 c from 30 Hz to 4 kHz | `render.mjs`, `render-hybrid.mjs`, `hybrid.test.mjs` |
| One synthesis engine (hybrid: wavetable, additive ≤ 256 partials, PM, sample) | Verified in PCM | `render-hybrid.mjs`, `render-xensound.mjs`, `hybrid.test.mjs`, `hybrid-sources.test.mjs` |
| Retired instruments (subtractive, additive, FM, PM, sample) convert to hybrid | Verified: every preset within 0.5 dB and 12 % timbre of the retired engines | `render-convert.mjs`, `tests/fixtures/legacy-reference.json` |
| Envelopes, filter, key tracking (hybrid) | Verified: ADSR oracle ≤ 0.3 %, boundaries within 1 sample, filter within 0.001 dB of the analytic response | `render-convert.mjs` |
| Output stage (look-ahead limiter, protector) | Verified | `render-limiter.mjs`, `limiter.test.mjs` |
| Factory bank (114 hybrid patches, Classic and Spectral included): −23 LUFS previews, ≤ −1 dBTP | Verified | `calibrate-hybrid.mjs` |
| Public API (five entry points, frozen surface) | Enforced | `tests/api.test.mjs` |
| Offline rendering (`renderOffline`) | Verified | `render-limiter.mjs` §7 |
| Portable single-file pages (`file://`, worklets via data URL) | Verified | `lab.mjs`, `studio.mjs` portable runs |
| CI | Unit tests on every push; all browser suites in Chromium, Firefox and WebKit | `.github/workflows/verify.yml` |
| Performance regressions | Nightly offline benchmark (presets, effects, voice pool, export) against committed baselines, Chromium and Firefox | `.github/workflows/bench.yml`, `bench/perf.mjs`, `bench/compare.mjs` |
| Cost accounting (OVE by owner: voices, effects sections, mixer; O(1); breakdown in errors) | Verified | `budget-racks.test.mjs`, `lifecycle.test.mjs` |
| Cost prediction before Play (`projectCostTimeline`) | Verified: never below the engine at any scheduling window; Tidal Prism 1 651 events predicted 554.48 OVE, engine rejected at 554.48 | `render-cost-timeline.mjs`, `cost-timeline.test.mjs`; XenStudio `cost-forecast-browser.mjs` |
| Effects sections (instance + shared, IR cache, release on cancel, silence bypass, synced delays on the tempo map) | Verified | `render-racks.mjs`, `render-chunked.mjs`, `budget-racks.test.mjs` |
| Chunked offline rendering (`createOfflineRender().render({window})`) | Verified: equal to upfront within float summation order | `render-chunked.mjs` |
| Live load meter (`getStatus().load`) and device calibration probe (`calibrateDevice`) | Working; probe accuracy not yet checked on the reference laptop | `budget-racks.test.mjs`, `render-calibrate.mjs` |
| Voice pool (`voicePool: true`, opt-in): one worklet node per destination for scheduled hybrid voices | Verified against per-node voices (≤ 1.1e-5) | `render-pool.mjs` |
| Overload policies (`'stop'` default; opt-in `'admit-and-report'`, `'steal-releases'`, every affected voice reported) | Verified: Tidal Prism 1 651 events plays to the end at 512 OVE under both | `budget-racks.test.mjs` |

## Performance audit 2026-12-13: progress

The audit is on branch `audit/performance-2026-12-13` (`docs/audit-2026-12-13/`). Its five top actions:

| # | Action | Tasks | State |
|---|---|---|---|
| 1 | Chunk the WAV export | G-1.1 | XenSound done (`createOfflineRender` windows). XenStudio `renderSong` is on `perf/chunked-export` (and `perf/xensound-audit`), not merged to `main`. Its equivalence test failed twice in earlier runs (dry case, up to 11 561 LSB) but passed in the last six (≤ 1 LSB); cause not found. |
| 2 | Instrument the budget | G-0.1, G-0.2, G-0.3, G-0.5 | XenSound done. XenStudio's warning before Play (G-0.3) is on `perf/xensound-audit`. The calibration settings UI in XenStudio (G-0.5) is not started. |
| 3 | Fix effects racks | G-2.1, G-4.1, G-4.2, G-2.4, G-1.2 | Done (plus G-4.5, a 2× rack drive charged 8 OVE). G-4.2 helps quiet and sparse material; loud reverbs reach their modelled tail first. |
| 4 | Cull muted tracks, share the tempo table | G-2.2, G-2.3 | Done: `prepareTempoTable` (23.2 KB → 1.0 KB per voice); XenStudio sends one table per run and culls muted tracks, on `perf/xensound-audit`. |
| 5 | Centralized polyphonic worklet, then decide on WASM SIMD | G-5.1, G-5.2 | G-5.1 done, opt-in (`voicePool: true`): same sound within 1.1e-5, offline 0.63–0.75× per voice, live 1.3–2× in a container but **1× on the reference laptop** (192 = 192). Stays opt-in; the live bottleneck there is not per-node overhead. G-5.2 (SIMD) only if a bench shows kernel time is what limits. |

Also done: G-1.3, G-1.4, G-1.5, G-1.6 (correctness), G-3.1 (overload policies). Also done: G-3.3 (profiles; XenStudio picker on its branch `perf/playback-profiles`). Also done: G-0.4 (nightly benchmark, `.github/workflows/bench.yml`; it runs on the default branch, so
nightly checks start once `dev` is merged to `main`). Not started: G-4.3 (shared sends), G-4.4 (adaptive oversampling), G-6.x.

## Open

- **Listening.** No one has listened systematically yet. Use the factory bank listening pack (all
  hybrid presets at XenStudio's default level) and flag loudness jumps, clicks and harsh chords.
- **Physical devices.** Desktop Safari, iPhone Safari and Android Chrome are untested. iPhone Safari
  is the main AudioWorklet risk.
- **Small sound issues.** PM patches with feedback can carry a few per cent DC (PM Brass, Growl).
- **Conversion losses** (reported by `toHybrid`, none in the factory presets): a third subtractive
  oscillator that is neither a sub-octave nor a detuned copy, FM operator bias, FM fixed-Hz index
  tracking during glides.
- **Reference-laptop results (2026-12-14, `bench/results/laptop-check-2026-12-14.json`).** Live
  ceiling per-node: 192 light voices (1 229 OVE), against 32–64 in the audit's session on the same
  machine, so live capacity varies a lot between sessions: calibrate, don't fix a constant. Voice
  pool: also 192 — the ≥ 2× live gain did not appear (offline it still costs 0.63–0.75× per voice),
  so it stays opt-in and charged like per-node voices. Probe: 192 and 128 against 192 (one step
  low once); a first run read 3 because the clock had not started, now fixed. Drive 2×/4× ratio
  0.545, consistent with the 8 OVE charge. Rerun with `bench/laptop-check.mjs`.
- **XenStudio.** Its branch `perf/xensound-audit` (on `perf/chunked-export`) pins XenSound `dev`
  `80d1687` and carries the audit's XenStudio work; XenStudio `main` still pins `38306bc` until it
  merges. Its full browser suite passed in Chromium; Firefox and WebKit were not run.
- **Listening:** the rack drive at 2× oversampling (more aliasing than 4× above 16 kHz).
- **Owner review** of D-037 to D-055.

## Using XenSound from an app

1. Import `synthesis.mjs` once (it registers the hybrid engine). Instruments come from its factory
   bank (`HYBRID_BANK`, `bankEntry(id)`) or the reference sine (`instruments.mjs`).
2. Pin it by commit (`git+https://github.com/NickVuci/XenSound.git#<commit>`) and stage
   `packages/xen-audio` with XenCore's `packages/xen-math` beside it.
3. Import only `index.mjs`, `instruments.mjs`, `synthesis.mjs`, `offline.mjs`, `analysis.mjs`.
4. One engine per page: `createXenAudioEngine({onError})`, `prepare()` in a user gesture, one voice
   group per sound source (`live`, `preview`, `transport`, …) so each can stop its own sound.
5. Exports and measurements: `renderOffline()`; for songs, `createOfflineRender().render({window})`
   (chunked scheduling, O(notes)).
6. Before Play: `projectCostTimeline(events, null, {budget, mixer})` predicts the peak and where the
   budget would be exceeded. Over budget, the engine stops by default; `overloadPolicy` opts in to
   reported admission instead. `calibrateDevice()` (from a user gesture) measures the device's live
   capacity and stores it.
