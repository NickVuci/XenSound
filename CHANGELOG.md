# Changelog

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
