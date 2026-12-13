# XenSound status

Last updated 2026-12-12 (0.2.0). This page is the current truth. The B.05 records in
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

## Open

- **Listening.** No one has listened systematically yet. Use the factory bank listening pack (all
  hybrid presets at XenStudio's default level) and flag loudness jumps, clicks and harsh chords.
- **Physical devices.** Desktop Safari, iPhone Safari and Android Chrome are untested. iPhone Safari
  is the main AudioWorklet risk.
- **Small sound issues.** PM patches with feedback can carry a few per cent DC (PM Brass, Growl).
- **Conversion losses** (reported by `toHybrid`, none in the factory presets): a third subtractive
  oscillator that is neither a sub-octave nor a detuned copy, FM operator bias, FM fixed-Hz index
  tracking during glides.
- **Owner review** of D-037 to D-050.

## Using XenSound from an app

1. Import `synthesis.mjs` once (it registers the hybrid engine). Instruments come from its factory
   bank (`HYBRID_BANK`, `bankEntry(id)`) or the reference sine (`instruments.mjs`).
2. Pin it by commit (`git+https://github.com/NickVuci/XenSound.git#<commit>`) and stage
   `packages/xen-audio` with XenCore's `packages/xen-math` beside it.
3. Import only `index.mjs`, `instruments.mjs`, `synthesis.mjs`, `offline.mjs`, `analysis.mjs`.
4. One engine per page: `createXenAudioEngine({onError})`, `prepare()` in a user gesture, one voice
   group per sound source (`live`, `preview`, `transport`, …) so each can stop its own sound.
5. Exports and measurements: `renderOffline()`.
