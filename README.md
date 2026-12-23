# XenSound

XenSound is the sound engine for every Nick Vuci xenharmonic app, starting with
[XenStudio](https://github.com/NickVuci/XenStudio). It owns the Web Audio voice lifecycle, instrument
definitions, one synthesis engine (hybrid: wavetable, additive, PM and sample sources, filter,
modulation matrix and effects) plus a plain oscillator for reference tones, the factory bank,
modulation, mixing, the output stage and offline rendering. Pitch is always physical frequency in Hz on
the audio clock, so any tuning works. Frequency limits, exact spectral maths and the project file come from
[XenCore](https://github.com/NickVuci/XenCore). Where it stands: [docs/STATUS.md](docs/STATUS.md).

- **Hear it:** the [XenSound Lab](https://nickvuci.github.io/XenSound/) and the
  [Spectral Studio](https://nickvuci.github.io/XenSound/studio.html).
- **Use it without a build step:** `https://nickvuci.github.io/XenSound/lib/xensound.browser.js` is the
  whole library as one ES module, always the latest `main` that passed every test (`lib/version.json`
  names the commit). The engine is at the top level; the other entry points are the exports
  `instruments`, `synthesis`, `offline` and `analysis`.

## Public API

An app imports XenSound through these six entry points and nothing else. Their exports are frozen by
`tests/api-surface.json`; every other file is internal and can change.

| Import | File | What it gives you |
|---|---|---|
| `@nickvuci/xensound/engine` | `src/engine.mjs` | `createXenAudioEngine`: voices, groups, scheduling, Stop, clock, output stage, cost budget and overload policies, load meter, shared tempo tables |
| `…/instruments` | `src/instruments.mjs` | definitions, presets, `instantiate`, validation |
| `…/synthesis` | `src/synthesis.mjs` | the hybrid engine, its 114-patch factory bank, conversion of retired instruments, spectra, modulation, mixer, cost prediction (`projectCostTimeline`), device calibration, playback profiles |
| `…/offline` | `src/offline.mjs` | `renderOffline` and `createOfflineRender` (chunked, for dense songs) for exports and measurements, `eventsInWindow` |
| `…/analysis` | `src/analysis.mjs` | spectrum, frequency, loudness and true-peak measurement |
| `…/project` | `src/project.mjs` | XenCore projects: `soundPlayback` for Play, `renderSong` for WAV, track levels, and the rules for a project's instruments. Not in the one-file library |

`@nickvuci/xensound` by itself is what the one-file library has: the engine at the top level, and the next four
as `instruments`, `synthesis`, `offline` and `analysis`.

Install a [version tag](https://github.com/NickVuci/XenSound/tags) of it and of XenCore as ordinary packages.
Nothing has to be built:

```json
"xencore": "git+https://github.com/NickVuci/XenCore.git#v0.1.0",
"@nickvuci/xensound": "git+https://github.com/NickVuci/XenSound.git#v0.4.0"
```

A page that loads the modules without a bundler needs an import map for `xencore`, as the lab pages have.

```js
import {createXenAudioEngine} from '@nickvuci/xensound/engine';
import {instantiate} from '@nickvuci/xensound/instruments';
import {HYBRID_PRESETS} from '@nickvuci/xensound/synthesis';   // importing registers the hybrid engine

const audio = createXenAudioEngine({onError: console.error});
await audio.prepare();                       // in a user gesture handler
const keys = instantiate(HYBRID_PRESETS[0], {instanceId: 'keys'});
await audio.prepareInstruments([keys]);
const t = audio.currentTime() + 0.05;
audio.scheduleInstrumentVoices([5 / 4, 3 / 2, 7 / 4].map((r, i) => ({
  voiceId: 'n' + i, instrument: keys, frequencyHz: 261.63 * r, dynamic: 0.14,
  onsetAudioSeconds: t, releaseAudioSeconds: t + 1.5})), {groupId: 'demo'});
```

Playing a project, and rendering it:

```js
import {createXenTransport} from 'xencore/transport';
import {realizePitchContourProject} from 'xencore/music';
import {decodePitchDocument} from 'xencore/project';
import {soundPlayback, renderSong} from '@nickvuci/xensound/project';   // import before opening a project

const doc = decodePitchDocument(text);
const transport = createXenTransport({audio, prepareRun: soundPlayback(audio, () => doc)});
await transport.play(realizePitchContourProject(doc.project));
const wav = await renderSong(doc);           // the bytes of a stereo WAV file
```

Everything the engine can do: [docs/ENGINE.md](docs/ENGINE.md).

## Development

`src/` has one file per entry point, with its parts in the folder of the same name. `lab/` has the two pages,
and `tests/`, `bench/` and `scripts/` are what they say.

Node.js 22 or newer. `npm ci`, then:

- `npm test`: Node suites (mocked Web Audio graphs, maths, API surface).
- `npm run build:lab`: the portable lab and Spectral Studio in `dist/xensound-lab/`.
- `npm run build:site`: the same two pages plus the one-file library, as published, in `dist/pages/`.
- `npx playwright install chromium` once, then `npm run test:browser`: every real-browser suite.
  `XEN_BROWSERS=chromium,firefox,webkit` runs all three engines.
- `npm run test:nightly`: long exports, cost forecasts and random sound edits, a few minutes. CI runs it
  every night.

CI runs the unit tests and all three browsers on every pull request, and again on `main` before it
publishes. How to work here: [AGENTS.md](AGENTS.md).

XenCore is a peer dependency, and the version used here is pinned under `devDependencies`. To move to a newer
[tag](https://github.com/NickVuci/XenCore/tags), change it and run `npm install`, then commit both manifests
together.

Decisions: [docs/DECISIONS.md](docs/DECISIONS.md). Changes: [CHANGELOG.md](CHANGELOG.md).
Development record before the split from XenCore: [docs/history](docs/history/README.md).
