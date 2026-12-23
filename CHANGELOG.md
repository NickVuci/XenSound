# Changelog

## 0.4.1

- **Shorter folders** (D-064). The library is in `src/`: one file per entry point, with its parts in the folder of
  the same name. `lab/`, `bench/`, `scripts/` and `tests/` are at the top. The names that apps import, what they
  export and every sound are the same. The engine's guide is [docs/ENGINE.md](docs/ENGINE.md).
- XenCore is pinned by its version tag, v0.1.1, instead of a commit.

## 0.4.0 — 2026-12-23

- **XenSound plays XenCore projects** (D-062). A sixth entry point, `@nickvuci/xensound/project`, has what
  XenStudio kept for itself: `soundPlayback` for XenCore's transport, `renderSong` for WAV files,
  `createTrackMix`, what a project will lose on this build, and the instrument edits that need to know what a
  parameter means. Importing it gives XenCore the rules for instruments, automation, mixes and samples.
  `renderSong(document, options)` and `soundPlayback(engine, getDocument, options)` now take an options object,
  and `renderSong` plays any recorded audio the app hands it instead of knowing about XenStudio's microphone.
- **XenCore is an ordinary package** (D-063), a peer dependency called `xencore`. The script that copied its
  files in is gone, and so are the `prepare` and `build` scripts (`build:lab` now), so installing XenSound from
  Git builds nothing. The published one-file library is unchanged.
- **Version tags.** A merge that changes a file apps install is tagged `v0.4.0`, `v0.4.1` and so on.
- New browser suite `render-project.mjs`: XenCore's sample projects through the transport, and WAV timing,
  pitch, track levels and recordings. New nightly run with the long renders that XenStudio used to do.
- **XenSound has its own site** (D-061). `npm run build:site` builds the lab, the Spectral Studio and the
  whole library as one ES module; CI publishes them at `https://nickvuci.github.io/XenSound/` once every
  test has passed on `main`. The library used to be built and served by XenCore; that address forwards
  here. A browser test checks that the published file exports the same names and renders the same audio
  as the source.
- The lab and the Spectral Studio link to each other.
- CI runs once per change (pull requests and `main`), not twice.
- `AGENTS.md`: what belongs here, what it may import, how to test and ship.

## 0.3.0 — 2026-12-14: performance audit and readiness Stage 1

### Performance audit (2026-12-13)

From the 2026-12-13 audio performance audit (`docs/audit-2026-12-13`, branch `audit/performance-2026-12-13`).

- **Chunked offline rendering** (G-1.1). `createOfflineRender().render({window, chunkSeconds, leadSeconds})`
  and `renderOffline({scheduleWindow})` schedule each second of the song while the render is suspended
  just before it, so export cost grows with the number of notes instead of notes × song length. In
  Chrome a 300-note song matched the upfront render to 4.8 × 10⁻⁷ and rendered 3–4× faster. Without
  `OfflineAudioContext.suspend()` it falls back to upfront scheduling. New helper `eventsInWindow(events, from, to)`.
- **OVE breakdown** (G-0.2). `getStatus().budgetBreakdown` = `{voices, racks, mixer}`. Budget errors
  name the shares (`… (voices 190.3, racks 337.1, mixer 24).`) and carry `error.budgetBreakdown`.
  `reserveAudioCost(cost, owner)` takes an optional owner, `'mixer'` (default) or `'racks'`.
- **Live load meter** (G-0.1). `getStatus().load` = `{supported, underrunsPerMinute, clockRatio, seconds}`,
  sampled every 500 ms from `AudioContext.playbackStats` (where the browser has it) and the audio clock.
- **Racks are released on cancel** (G-1.2). `cancelGroup` / `cancelRevision` (pause, seek) retire, with
  the 60 ms fade, every effects rack that only the cancelled voices used. Their cost is released at
  once instead of after the reverb or delay tail. This also cuts the tail on pause and seek, as Stop already did.
- **Rack preflight matches rack identity** (G-1.3). A voice routed to a second destination is charged
  its own rack before admission. An engine's `insertCost` may now return `{cost, key}`.
- **O(1) budget accounting** (G-1.6): totals are kept by owner as voices start and end.
- **Reverb impulse cache** (G-2.1): one impulse per context and (size, damping, pre-delay), shared by
  racks and rebuilds (up to 16 per context).
- `npm test` runs the package tests on Windows too (G-1.5).
- **Synced delays follow the tempo map** (G-1.4). An effects rack's tempo-synced delay time is now
  automated along the voices' beat clocks instead of being fixed at the tempo when the rack was built,
  so export and playback agree on tempo ramps (chunked vs upfront export: max difference 4 × 10⁻⁵, was
  0.09). Echoes glide in pitch while the tempo ramps. Racks agree exactly where their voices' clock
  samples coincide, otherwise within the clock's 0.1 s tempo sampling. The engine's `insert` hook
  now also receives `at`, the audio time the voice starts.
- **Shared effects sections** (G-4.1). A rack is now an instance section (drive, chorus, trim) and a
  shared section (delay, reverb). Instruments with the same delay and reverb settings and destination
  share one shared section, charged once. In Chrome, two instruments through one shared section equal
  each rendered alone and summed (4.8 × 10⁻⁷); moving trim ahead of delay and reverb changes the output
  by 5 × 10⁻⁷. Across the bank's 51 rack presets: 34 sections instead of 51 racks.
- **Measured effect costs** (G-2.4). New `bench/fx-cost.mjs` measures each stage against an oscillator
  voice in the same session (results in `bench/results/`). Rack costs are now drive 14 OVE (was 2),
  chorus 5 (was 3), delay 5, and reverb 4 + 19 per second of impulse (was 18 per second); every stage
  is within 0.8–1.25 of its measurement on Chrome, pinned by a test. With sharing, the 51 rack presets
  together are charged 1 215 OVE (was 1 908). The mixer's reverb keeps its CI calibration (D-034,
  9 OVE per second): the two were measured on different machines and are not yet unified.

- **Predictive cost timeline** (G-0.3). New `projectCostTimeline(events, instruments, {lookahead,
  budget, mixer, margin, sampleRate, steps})` in `synthesis.mjs` sweeps a run's events before any
  audio starts: each voice from when the transport schedules it (onset − lookahead, 0.25 s) until its
  sound ends, each effects section once (same instance and shared keys as the engine) until its tail
  and idle time after its last voice, and the mixer's reservation. It returns the peak OVE, when it
  occurs and which note brings it, the first moment the total exceeds `budget`, and the share of
  effects racks in each. Engines gain two optional pure hooks for it, `voiceEnd` and
  `insertSections`; `fx.mjs` exports `fxSections` and `FX_IDLE`. In Chrome, against the real engine
  scheduled like the transport, it is never below what the engine holds at any window, and on four
  fixtures it predicted every rejection's first crossing within 2.1% (0% on three of five).
- **Silence bypass** (G-4.2). While an effects section has no voices, a small meter worklet
  (`xs-silence`) watches its output and retires it once the output has stayed below −120 dBFS for
  50 ms plus the section's memory (longest delay time and pre-delay, so the gaps between echoes never
  count as silence). The section and its cost go before the modelled tail; the next voice rebuilds it
  from the cached impulse. The tail timer remains the fallback. In Chrome: a quiet reverb section
  retired 1.7 s before its tail timer with the output unchanged (9.5 × 10⁻⁷); a 0.9 s feedback delay
  kept every echo (identical output). Loud reverbs usually reach the modelled tail (−60 dB) before
  −120 dBFS, so for them this changes little: the gain is for quiet, sparse and short material.
- **Cheaper rack drive** (G-4.5). The effects-rack drive oversamples 2× instead of 4×. Its harmonics
  below 16 kHz stay within 0.19 dB of the 4× output (sines 220–5500 Hz, drive 0.5–1; no oversampling
  was 2.86 dB off). Measured in-session, 2× costs 0.57× of 4×, so drive is now charged 8 OVE (was
  14): the reference 4× measurement × that ratio (`bench/results/fx-drive-2x-2026-12-13.json`;
  `bench/fx-cost.mjs` now also measures a `drive-4x` reference row).
- **Device calibration probe** (G-0.5). `calibrateDevice()` (synthesis.mjs) measures this device's
  live capacity in about 4 s, muted: the probe voice's offline cost (µs per voice-second), then held
  light voices added in doubling steps on a live context through the real engine until the audio clock
  falls behind (ratio < 0.97) or underruns appear. It returns the last stable step as voices, OVE and
  µs of render work per audio second, and stores it in localStorage per browser; `loadCalibration()`
  reads it back. Run it from a user gesture. Headless Chromium on a Linux container: 4.2 s,
  128 voices = 819 OVE stable, 256 behind (clock 0.82). Whether it matches the bench ceiling within
  ±25% is to be checked on the reference laptop. The budget does not use it yet (G-3.3 profiles).
  Revised after a same-session comparison with the audit's ceiling routine: Chrome updates its
  underrun counter about once a second, so 0.4 s steps missed underruns and the probe read 4× high.
  The probe now ramps on the audio clock, then holds levels for 1.2 s each, stepping down by halves
  and trying 1.5× the verified level once. Container: 96 voices vs the routine's 128 (0.75), in
  about 7.2 s (the audit asked for < 6 s).
- Reference laptop (i7-14650HX, Chrome 158, 2026-12-14, `bench/results/laptop-check-2026-12-14.json`):
  the audit's ceiling routine held 192 light voices (1 229 OVE) per-node, against 32–64 in the audit's
  session; the probe read 192 and 128
  (and 3 in a first run whose audio clock had not started: the probe now waits for the clock); drive
  2×/4× ratio 0.545 (8 OVE charged is within 5%).
- `bench/laptop-check.mjs`: the reference-machine checks in one run (probe vs ceiling routine, drive
  2×/4× cost ratio), written to `bench/results/laptop-check-<date>.json`.
- **Overload policies** (G-3.1). `createXenAudioEngine({overloadPolicy, onOverload})` and
  `setOverloadPolicy()`. `'stop'` stays the default (D-013): a window over budget is rejected whole.
  Opt-in `'admit-and-report'` admits the window's voices in onset order while they fit (effects
  sections counted once) and skips the rest; `'steal-releases'` first ends the oldest voices already
  past their musical release (60 ms fade, cost released at once) and skips only what still does not
  fit. Every skipped or stolen voice is reported: `onOverload(entry)`, `getOverloadReport()` (id,
  time, onset, OVE), `clearOverloadReport()`, and counts in `getStatus().overload`. Skipped events
  still get a token (`skipped: true`), so the transport keeps playing. On the 1 651-event Tidal Prism
  fixture at 512 OVE both policies play to the end (peak 512): admit-and-report skips 609 notes,
  steal-releases ends 902 releasing voices early and skips 472, all reported.
- **Shared tempo table** (G-2.3). `await engine.prepareTempoTable({t, b})` validates a run's beat clock
  once (up to 65 536 knots), posts it to the worklet store, and returns a frozen handle. Voices pass it
  as `timing.beats` with `timing.until` (the project time their clock must cover) instead of carrying
  up to 1 024 knots each: a hybrid voice's processor configuration falls from 23.2 KB to 1.0 KB (JSON,
  1 024-knot clock). The kernel reads the shared table offset by the voice's onset; synced delays read
  only the knots the voice covers. Inline clocks still work. In Chrome a shared table sounds like the
  same knots inline (4.8 × 10⁻⁷, tempo-synced LFO and delay on a ramp).
- **Playback profiles** (G-3.3). `PLAYBACK_PROFILES`, `profileSettings(id, calibration)` and
  `applyProfile(engine, settings)` (synthesis.mjs): Standard (the defaults, unchanged), Balanced (75% of
  the calibrated capacity, `balanced` latency), Maximum fidelity (60%, `playback` latency), Low latency
  (50%, `interactive`), Mobile (50%, `playback`, `steal-releases` over budget) and Offline (no live
  budget). Calibrated profiles fall back to 512 OVE without a calibration. Profiles change admission,
  buffering and the overload policy, never synthesis (adaptive oversampling, G-4.4, is not built). The
  engine gains `setBudget(ove)`, `setLatencyHint(hint)` (replaces the context at the next `prepare()`;
  refused while voices sound), a `latencyHint` option, and passes `{latencyHint}` to `createContext`.
- **Browser CI fixed.** Since the first audit merge, Firefox and WebKit CI failed: three new suites
  called `OfflineAudioContext.suspend()`, which Firefox lacks; they now skip what needs it, saying so.
- **Performance benchmark in CI** (G-0.4). `bench/perf.mjs` measures every factory preset (16 voices ×
  1 s), the effects stages and a 500-note chunked export, all relative to
  one oscillator voice in the same session. `bench/compare.mjs` fails on a preset > 25% more expensive
  than its baseline in two full runs, presets > 10% more expensive on average, or an effects stage
  > 25% worse. Baselines (`bench/baselines/<browser>.json`) are the median of three runs on
  GitHub's runners: on one machine a single run read up to 1.33× high for a few presets on identical
  code, against a median-of-3 baseline at most 1.08×. `.github/workflows/bench.yml` runs nightly and on
  demand in Chromium and Firefox and keeps the results as artifacts; `mode=baseline` (or a push to a
  `bench/**` branch) writes a new baseline.

### Stage 1 of the readiness plan

- **Tempo tables no longer accumulate on the audio thread** (1.2). `prepareTempoTable` now names a
  table by its content, so preparing the same tempo map again (every Play and seek) reuses one table
  instead of posting a new one. Tables no voice uses are deleted from the audio thread once four newer
  ones have been prepared; a table in use is kept until its last voice ends. A handle stays valid after
  its table is deleted (or before it is prepared in a context): its voices carry the knots they can
  reach, which sound the same. Scheduling with such a handle no longer throws.
- **Offline renders wait for their voices' processors** (1.1). AudioWorklet processors are constructed
  asynchronously, and an offline render runs far faster than real time, so the 0.25 s lead of chunked
  rendering is only milliseconds of wall time. New `engine.processorsReady({timeoutMs})` resolves once
  every processor the engine created in an offline context has announced itself; `createOfflineRender`
  awaits it before rendering and before each chunk resumes. Apps with their own chunked loop (XenStudio's
  WAV export) should await it too.
- **A late voice in an offline render is an error** (1.1). A hybrid voice whose processor starts after
  its onset frame in an offline render reports `… started N ms after its onset in an offline render`
  through `onError` (so `render()` rejects) instead of playing the note late.
- **The voice limit follows the overload policy** (1.3). Under `'admit-and-report'` and
  `'steal-releases'`, a window that would exceed `maxVoices` now admits voices in onset order up to the
  limit (stealing releasing voices first under `'steal-releases'`) and reports the rest, instead of
  rejecting the whole window. Report entries gain `limit` (`'budget'` or `'voices'`) and `maxVoices`;
  `neededOVE` is null for windows that are not charged OVE. `'stop'` is unchanged.
- **The voice pool is removed** (owner, 2026-12-14). It was built (G-5.1, opt-in) and measured: same
  sound, about two thirds of the CPU per voice offline, but no live gain on the reference laptop (192
  voices either way), where live capacity is what limits playback. D-056 is withdrawn.
- **Docs** (1.5): the engine README documents every API added since 0.2.0 (cost, overload policies,
  load meter, calibration, profiles, tempo tables, offline rendering); decisions D-058 to D-060.

**Known issue.** Chunked rendering (`render({window})`, `renderOffline({scheduleWindow})`) can
intermittently render one note differently from an upfront render on dense songs; D-058 did not fix
it. XenStudio exports upfront until it is found. See `docs/STATUS.md`.

**Upgrading apps from 0.2.0.** Defaults stay the defaults (512 OVE, `'stop'`, interactive latency),
but some sounds and costs change:

- Effects racks are charged their measured cost (drive 8, chorus 5, delay 5, reverb 4 + 19 OVE per
  second) and identical delay/reverb settings share one section, so a project with effects can be
  admitted or rejected at a different point than before: check it with `projectCostTimeline` before Play.
- The rack drive oversamples 2× instead of 4× (more aliasing above 16 kHz, D-053). Tempo-synced
  delays follow the tempo map, so their echoes glide on tempo ramps. Pause and seek cut effect tails,
  as Stop already did.
- Budget errors name the shares (`… (voices …, racks …, mixer …).`); `needs N OVE` is unchanged.
- Offline exports with their own suspend loop must `await engine.processorsReady()` before every
  `resume()` and before `startRendering()`; a voice that starts late in an offline render is now an
  error. `createOfflineRender().render({window})` and `renderOffline({scheduleWindow})` do this for you.
- Apps that offer `'admit-and-report'` or `'steal-releases'` must show `onOverload` /
  `getOverloadReport()` to the user.
- Engine authors: `insertCost` may return `{cost, key}` (or a list); `insert` also receives `at`,
  `group` and `revision`; optional hooks `prepareTempo`, `releaseTempo`, `settle`, `voiceEnd`
  and `insertSections`; `resources.onCancel`, `resources.forget`; `registeredEngines()`.

## 0.2.0 — 2026-12-12: foundation hardening

- **Output limiter** ahead of the protector (D-043). Dense chords and full-dynamic notes are turned
  down smoothly instead of clipped. Below the threshold nothing changes except a 3 ms delay, which is
  reported in `getStatus().outputStageLatencyMs`, `outputLatency()` and `audibleTime()`.
- **Public API** (D-044): `instruments.mjs`, `synthesis.mjs`, `offline.mjs` and `analysis.mjs` join
  `index.mjs` as the only supported imports; package `exports` map; frozen API surface test.
- **`renderOffline()` and `createOfflineRender()`** (D-045) for exports, tests and measurements, aligned to the audio clock.
- **Worklet failures reach `onError`** (D-046) instead of playing silence.
- XenCore pinned by Git commit; Playwright pinned as a dev dependency (D-047).
- `npm run test:browser` runs every real-browser suite; CI runs it in Chromium, Firefox and WebKit (D-048).
- **One synthesis engine** (D-049). The hybrid engine now plays everything: it gained additive spectra
  up to 256 partials, PM operator offsets and exponential decays, a notch filter and a sample source.
  The subtractive, additive, FM, PM and sample engines are removed; their instruments still load and
  are converted (`toHybrid`), and their 21 presets are hybrid bank entries with the same IDs (families
  Classic and Spectral). Every converted preset matches the retired engine within 0.5 dB.
- Hybrid envelopes and control values are aligned to the sample (D-050): attacks no longer start
  0.33 ms late.
- Expression targets are declared by engines; overrides on a retired instrument apply before conversion.
- Docs: current status page, decisions continued in `docs/DECISIONS.md`, B.05 records moved to `docs/history`.

**Upgrading apps.** `XENSOUND_PRESETS`, `getXensoundPreset` and the engine cost exports are gone:
use `HYBRID_BANK` / `bankEntry(id)` (same preset IDs). `BUILTIN_PRESETS` now holds only the reference
sine. Import only the five entry points (for example `analysis.mjs` instead of
`xensound/hybrid/analysis.mjs` or `tests/pcm-helpers.mjs`, `offline.mjs` instead of
`offline-context.mjs`). Offline renders through `offlineAdapter` now include the limiter's delay at
the start; use `renderOffline()` or pass `outputLimiter: false`.

## 0.1.0 — 2026-12-12

First release as its own repository, split from XenCore.
