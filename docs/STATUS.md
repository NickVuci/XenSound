# XenSound status

Last updated 2026-12-12 (0.2.0). This page is the current truth. The B.05 records in
[history](history/README.md) describe how the engine was built.

## Ready to build on

| Area | State | Evidence |
|---|---|---|
| Voice lifecycle (groups, revisions, atomic batches, Stop, resume races, suspend) | Verified | Node suites (mocked graphs); real-time Stop in lab and Spectral Studio |
| Tuning accuracy | Verified: static ≤ 0.0001 c, glides ≤ 0.04 c, every hybrid source ≤ 0.1 c from 30 Hz to 4 kHz | `render.mjs`, `render-hybrid.mjs`, `hybrid.test.mjs` |
| Synthesis engines (hybrid, additive, subtractive, FM, PM, sample) | Verified in PCM | `render-instruments.mjs`, `render-xensound.mjs`, `render-hybrid.mjs` |
| Output stage (look-ahead limiter, protector) | Verified | `render-limiter.mjs`, `limiter.test.mjs` |
| Factory bank (93 hybrid patches): −23 LUFS previews, ≤ −1 dBTP | Verified | `calibrate-hybrid.mjs` |
| Public API (five entry points, frozen surface) | Enforced | `tests/api.test.mjs` |
| Offline rendering (`renderOffline`) | Verified | `render-limiter.mjs` §7 |
| Portable single-file pages (`file://`, worklets via data URL) | Verified | `lab.mjs`, `studio.mjs` portable runs |
| CI | Unit tests on every push; all browser suites in Chromium, Firefox and WebKit | `.github/workflows/verify.yml` |

## Open

- **Listening.** No one has listened systematically yet. Use the factory bank listening pack (all
  hybrid presets at XenStudio's default level) and flag loudness jumps, clicks and harsh chords.
- **Physical devices.** Desktop Safari, iPhone Safari and Android Chrome are untested. iPhone Safari
  is the main AudioWorklet risk.
- **Engine surface.** Seven definitions and three preset sets remain. Recommended: XenStudio's
  pickers offer the hybrid bank (plus the basic oscillator as the plain reference); the other engines
  stay available to the labs. Owner decision.
- **Small sound issues.** The PM paths can carry a few per cent DC (PM Brass, Growl). Percussive
  patches reach the preview peak ceiling by design of the −1 dBTP rule; the limiter now catches them.
- **Owner review** of D-037 to D-048.

## Using XenSound from an app

1. Pin it by commit (`git+https://github.com/NickVuci/XenSound.git#<commit>`) and stage
   `packages/xen-audio` with XenCore's `packages/xen-math` beside it.
2. Import only `index.mjs`, `instruments.mjs`, `synthesis.mjs`, `offline.mjs`, `analysis.mjs`.
3. One engine per page: `createXenAudioEngine({onError})`, `prepare()` in a user gesture, one voice
   group per sound source (`live`, `preview`, `transport`, …) so each can stop its own sound.
4. Exports and measurements: `renderOffline()`.
