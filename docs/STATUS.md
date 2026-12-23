# XenSound status

Last updated 2026-12-23 (0.4.1). This page is the current truth. The B.05 records in
[history](history/README.md) describe how the engine was built; the performance audit is on branch
`audit/performance-2026-12-13` (`docs/audit-2026-12-13/`).

## Scope (owner, 2026-12-14)

- **No new features.** A feature is added only when an app needs it. Apps: XenStudio (first), the
  lessons (second, next).
- **Kept from the audit:** chunked export, shared effects sections and tempo tables, cost accounting
  (OVE by owner, measured effect costs, prediction before Play) and the performance benchmark.
- **Removed:** the voice pool (no live gain on the reference laptop; D-056 withdrawn).
- **Calibration and profiles stay**, because XenStudio playback still overloads without them (rule:
  park them unless it does). Tidal Prism-equivalent fixture at the 512 OVE default, every fix in:
  1 651 notes stop at 0.88 s needing 554 OVE (song peak 1 610 OVE, 62% effects racks); 399 notes stop
  at 2.32 s needing 537 OVE (peak 992 OVE, 89% racks). They only partly help: a calibrated Balanced
  budget on the reference laptop (about 922 OVE) is still below those peaks, and Mobile keeps playing by
  skipping notes and ending releases early (every one shown in XenStudio). What remains is mostly
  reverb and delay.

## Ready to build on

| Area | State | Evidence |
|---|---|---|
| Voice lifecycle (groups, revisions, atomic batches, Stop, resume races, suspend) | Verified | Node suites (mocked graphs); real-time Stop in lab and Spectral Studio |
| Tuning accuracy | Verified: static ≤ 0.0001 c, glides ≤ 0.04 c, every hybrid source ≤ 0.1 c from 30 Hz to 4 kHz | `render.mjs`, `render-hybrid.mjs`, `hybrid.test.mjs` |
| One synthesis engine (hybrid: wavetable, additive ≤ 256 partials, PM, sample) | Verified in PCM | `render-hybrid.mjs`, `render-xensound.mjs`, `hybrid.test.mjs`, `hybrid-sources.test.mjs` |
| Retired instruments (subtractive, additive, FM, PM, sample) convert to hybrid | Verified: every preset within 0.5 dB and 12 % timbre of the retired engines | `render-convert.mjs`, `tests/fixtures/legacy-reference.json` |
| Envelopes, filter, key tracking (hybrid) | Verified: ADSR oracle ≤ 0.3 %, boundaries within 1 sample, filter within 0.001 dB of the analytic response | `render-convert.mjs` |
| Output stage (look-ahead limiter, protector) | Verified | `render-limiter.mjs`, `limiter.test.mjs` |
| Factory bank (114 hybrid patches, Classic and Spectral included): −23 LUFS previews, ≤ −1 dBTP | Verified by measurement; **not yet by ear** | `calibrate-hybrid.mjs` |
| Public API (six entry points, frozen surface) | Enforced | `tests/api.test.mjs` |
| Playing and rendering XenCore projects (`project.mjs`) | Verified: XenCore's 25 sample projects open, play and save back byte for byte; a WAV starts within 3 ms and is in tune within 0.2 c | `render-project.mjs`, `project-*.test.mjs`; nightly `render-long-export.mjs` |
| Offline rendering, upfront and chunked | Verified: chunked = upfront within float summation order; renders wait for their voices' processors (D-058), repeated renders identical, a late voice is an error | `render-limiter.mjs` §7, `render-chunked.mjs` |
| Cost accounting (OVE by owner, O(1), breakdown in errors; measured effect costs) | Verified | `budget-racks.test.mjs`, `lifecycle.test.mjs`, `bench/fx-cost.mjs` |
| Cost prediction before Play (`projectCostTimeline`) | Verified: never below the engine at any scheduling window; Tidal Prism 1 651 notes predicted 554.48 OVE, engine rejected at 554.48 | `render-cost-timeline.mjs`, `cost-timeline.test.mjs`; nightly `render-forecast.mjs` |
| Effects sections (instance + shared, IR cache, release on cancel, silence bypass, synced delays on the tempo map) | Verified | `render-racks.mjs`, `render-chunked.mjs`, `budget-racks.test.mjs` |
| Shared tempo tables (one per tempo map, evicted when unused, D-059) | Verified | `tempo-tables.test.mjs`, `render-racks.mjs` |
| Overload policies (`'stop'` default; opt-in `'admit-and-report'`, `'steal-releases'`; budget and voice limit, D-060; every affected voice reported) | Verified: Tidal Prism 1 651 notes plays to the end at 512 OVE under both | `budget-racks.test.mjs`; XenStudio shows them (`cost-forecast-browser.mjs` verifyAppOverload) |
| Live load meter (`getStatus().load`) | Working | `budget-racks.test.mjs` |
| Device calibration (`calibrateDevice`) and profiles | Working, approximate: reference laptop probes 128–192 voices against a ceiling of 192, 5–8 s (the audit asked for ±25% and < 6 s) | `render-calibrate.mjs`, `profiles.test.mjs`, `bench/results/laptop-check-2026-12-14.json` |
| Portable single-file pages (`file://`, worklets via data URL) | Verified | `lab.mjs`, `studio.mjs` portable runs |
| CI | Unit tests and all browser suites in Chromium, Firefox and WebKit, on every pull request and on `main`; the long renders every night, in Chromium | `.github/workflows/verify.yml`, `nightly.yml` |
| Published lab and one-file library (`https://nickvuci.github.io/XenSound/`), only from a `main` that passed everything (D-061) | Verified: the library renders what the source renders within 1e-6 | `library.mjs`, `scripts/build-site.mjs` |
| Performance regressions | Nightly offline benchmark (presets, effects, export) against committed baselines, Chromium and Firefox; runs from `main` | `.github/workflows/bench.yml`, `bench/perf.mjs`, `bench/compare.mjs` |

## Open

- **Listening pass, including an iPhone.** No one has listened systematically yet, so the factory bank
  is verified by measurement only. Audition every factory preset in XenStudio's instrument panel (and
  a few dense projects) on a desktop and on an iPhone, and flag loudness jumps, clicks, harsh chords,
  and the 2× rack drive (more aliasing above 16 kHz than 4×, D-053). There is no listening pack yet.
- **Physical devices.** Desktop Safari, iPhone Safari and Android Chrome are untested. iPhone Safari is
  the main AudioWorklet risk.
- **Small sound issues.** PM patches with feedback can carry a few per cent DC (PM Brass, Growl).
- **Conversion losses** (reported by `toHybrid`, none in the factory presets): a third subtractive
  oscillator that is neither a sub-octave nor a detuned copy, FM operator bias, FM fixed-Hz index
  tracking during glides.
- **Known issue: an export is sometimes wrong by one note.** On the Tidal Prism fixture a
  chunked render sometimes differs from the upfront render by one note, from its onset to the end of its
  release (121 to 11 561 LSB; about 1 in 4 to 1 in 10 renders under load). The chunked render is the one
  that differs. Waiting for processors before each resume (D-058) did not fix it: it recurred on
  2026-12-14 with no late-voice error. An upfront render may not be safe either: on 2026-12-23, in
  XenStudio's first nightly run on GitHub (Chromium), a second upfront export and a chunked export both
  differed from the first upfront export by the same 1 730 LSB, which points at that first one. Ten
  upfront renders in a row on another machine under load were equal. Cause unknown; effects sections and
  the mixer are ruled out (none are built in the failing case). `renderSong` renders upfront until it is
  fixed (slower on dense songs, and wrong far less often). XenSound's own chunked-render tests pass, on
  lighter songs.
- **Owner review** of D-037 to D-060, D-062 and D-063.
- **Not started, and parked by scope:** shared send buses (G-4.3), adaptive oversampling (G-4.4),
  SIMD (G-5.2), the SharedArrayBuffer control ring (G-5.3), the Worker offline renderer and freezing
  (G-6.x), the transport window cap (G-3.2, XenCore), the real-device matrix and 10 000-event
  regression projects (G-7.x).

## Using XenSound from an app

1. Import `@nickvuci/xensound/synthesis` once (it registers the hybrid engine). Instruments come from its factory
   bank (`HYBRID_BANK`, `bankEntry(id)`) or the reference sine (`instruments.mjs`).
2. Install it and XenCore by version tag (`git+https://github.com/NickVuci/XenSound.git#v0.4.0`). The app must
   have one copy of XenCore, which npm checks: it is XenSound's peer dependency.
3. Import only the six entry points (`@nickvuci/xensound/engine`, `instruments`, `synthesis`, `offline`,
   `analysis`, `project`). To play or export a XenCore project, use `project` and skip points 5 to 7: it does them.
4. One engine per page: `createXenAudioEngine({onError})`, `prepare()` in a user gesture, one voice
   group per sound source (`live`, `preview`, `transport`, …) so each can stop its own sound.
5. Seek-restoring voices: one `prepareTempoTable({t, b})` per run, passed as `timing.beats`.
6. Exports and measurements: `renderOffline()`; for songs, `createOfflineRender().render({window})`
   (chunked scheduling, O(notes)). A custom suspend loop must `await engine.processorsReady()` before
   every resume.
7. Before Play: `projectCostTimeline(events, null, {budget, mixer})` predicts the peak and where the
   budget would be exceeded. Over budget, the engine stops by default; `overloadPolicy` opts in to
   reported admission instead, and the app must show what `onOverload` reports.
