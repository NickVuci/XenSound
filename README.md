# XenSound

XenSound is the sound engine for every Nick Vuci xenharmonic app, starting with
[XenStudio](https://github.com/NickVuci/XenStudio). It owns the Web Audio voice lifecycle, instrument
definitions, one synthesis engine (hybrid: wavetable, additive, PM and sample sources, filter,
modulation matrix and effects) plus a plain oscillator for reference tones, the factory bank,
modulation, mixing, the output stage and offline rendering. Pitch is always physical frequency in Hz on
the audio clock, so any tuning works. Frequency limits and exact spectral maths come from
[XenCore](https://github.com/NickVuci/XenCore). Status: [docs/STATUS.md](docs/STATUS.md).

- **Hear it:** the [XenSound Lab](https://nickvuci.github.io/XenSound/) and the
  [Spectral Studio](https://nickvuci.github.io/XenSound/studio.html).
- **Use it without a build step:** `https://nickvuci.github.io/XenSound/lib/xensound.browser.js` is the
  whole library as one ES module, always the latest `main` that passed every test (`lib/version.json`
  names the commit). The engine is at the top level; the other entry points are the exports
  `instruments`, `synthesis`, `offline` and `analysis`.

## Public API

An app imports XenSound through these five files and nothing else. Their exports are frozen by
`tests/api-surface.json`; every other file is internal and can change.

| Entry point | Package export | What it gives you |
|---|---|---|
| `packages/xen-audio/index.mjs` | `@nickvuci/xensound/engine` (also the top level of `.`) | `createXenAudioEngine`: voices, groups, scheduling, Stop, clock, output stage, cost budget and overload policies, load meter, shared tempo tables |
| `packages/xen-audio/instruments.mjs` | `./instruments` | definitions, presets, `instantiate`, validation |
| `packages/xen-audio/synthesis.mjs` | `./synthesis` | the hybrid engine, its 114-patch factory bank, conversion of retired instruments, spectra, modulation, mixer, cost prediction (`projectCostTimeline`), device calibration, playback profiles |
| `packages/xen-audio/offline.mjs` | `./offline` | `renderOffline` and `createOfflineRender` (chunked, for dense songs) for exports and measurements, `eventsInWindow` |
| `packages/xen-audio/analysis.mjs` | `./analysis` | spectrum, frequency, loudness and true-peak measurement |

Browser apps that load modules without a bundler stage `packages/xen-audio` (with XenCore's
`packages/xen-math` beside it) and import those files by path, as XenStudio does.

```js
import {createXenAudioEngine} from './packages/xen-audio/index.mjs';
import {instantiate} from './packages/xen-audio/instruments.mjs';
import {HYBRID_PRESETS} from './packages/xen-audio/synthesis.mjs';   // importing registers the hybrid engine

const audio = createXenAudioEngine({onError: console.error});
await audio.prepare();                       // in a user gesture handler
const keys = instantiate(HYBRID_PRESETS[0], {instanceId: 'keys'});
await audio.prepareInstruments([keys]);
const t = audio.currentTime() + 0.05;
audio.scheduleInstrumentVoices([5 / 4, 3 / 2, 7 / 4].map((r, i) => ({
  voiceId: 'n' + i, instrument: keys, frequencyHz: 261.63 * r, dynamic: 0.14,
  onsetAudioSeconds: t, releaseAudioSeconds: t + 1.5})), {groupId: 'demo'});
```

Engine reference: [packages/xen-audio/README.md](packages/xen-audio/README.md).

## Development

Node.js 22 or newer. `npm ci`, then:

- `npm test`: Node suites (mocked Web Audio graphs, maths, API surface).
- `npm run build`: the portable lab and Spectral Studio in `dist/xensound-lab/`.
- `npm run build:site`: the same two pages plus the one-file library, as published, in `dist/pages/`.
- `npx playwright install chromium` once, then `npm run test:browser`: every real-browser suite.
  `XEN_BROWSERS=chromium,firefox,webkit` runs all three engines.

CI runs the unit tests and all three browsers on every pull request, and again on `main` before it
publishes. How to work here: [AGENTS.md](AGENTS.md).

XenCore is pinned by Git commit in `package.json` (`git+https://…/XenCore.git#<commit>`). To update
it, change the commit and run `npm install`, then commit both manifests together. Installation
stages XenCore's maths entry points at ignored paths so native ES modules resolve.

Decisions: [docs/DECISIONS.md](docs/DECISIONS.md). Changes: [CHANGELOG.md](CHANGELOG.md).
Development record before the split from XenCore: [docs/history](docs/history/README.md).
