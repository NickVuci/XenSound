# D. Benchmark suite: scripts, fixtures, raw data, reproduction

This folder adds documentation and benchmark scripts only. No production code was changed. Experimental variants (higher budgets, chunked export, one node for many voices) live in `bench/` and reach the production modules only through their public options, or by embedding the kernel source the engine itself embeds.

## Layout

| Path | What it measures | Output |
|---|---|---|
| `bench/kernel-presets.mjs` | Per-preset hybrid **kernel** CPU in Node/V8 (same source the worklet runs): 16 held voices × 2 s, 5 trials, median. | `results/kernel-presets.json` |
| `bench/scheduling.mjs` | Main-thread cost of XenCore + XenStudio: project realization, `toAudioEvents`, `resolveSound` (beat clocks), transport pump with a mock engine; 100 to 100 000 events; controlled xen variables at 10 000 events. | `results/scheduling.json`, `.log` |
| `bench/fixtures/tidal-prism.mjs` | Deterministic **Tidal Prism equivalent** built from XenStudio's own document modules (options: events, beats, effects, maxRelease, tuning, grids, tempo, curves, presets). | used by the scripts |
| `bench/browser/run.mjs` + `bench.mjs` + `server.mjs` | Real Web Audio in an **installed** Chrome through Playwright (no browser download). Suites: `ref`, `presets`, `centralized`, `fx`, `sched`, `cycles`, `ceiling`, `controls`, `headedcheck` (with `--headed`), `release`, `tidal`, `export`, `export-tidal`. `bench/rejection-breakdown.mjs` splits a rejection into voice and rack OVE. | `results/browser-<suite>.json` |
| `bench/make-catalogue.mjs` | Builds the instrument catalogue from the raw results. | `E-instrument-catalogue.{md,csv}` |

## Reproduce

Run these from a folder that holds both clones (`XEN_REPOS`), with this audit present in the XenSound checkout (branch `audit/performance-2026-12-13`, or after it is merged).

```powershell
git clone https://github.com/NickVuci/XenSound; git clone https://github.com/NickVuci/XenStudio
```

```powershell
cd XenSound; npm ci; cd ..\XenStudio; npm ci; cd ..
```

```powershell
$env:XEN_REPOS = (Get-Location).Path
```

```powershell
node XenSound/docs/audit-2026-12-13/bench/kernel-presets.mjs 16 2 5
```

```powershell
node --max-old-space-size=8192 XenSound/docs/audit-2026-12-13/bench/scheduling.mjs
```

```powershell
node XenSound/docs/audit-2026-12-13/bench/browser/run.mjs ref presets centralized fx sched cycles --channel=chrome
```

```powershell
node XenSound/docs/audit-2026-12-13/bench/browser/run.mjs ceiling controls tidal release export export-tidal --channel=chrome
```

```powershell
node XenSound/docs/audit-2026-12-13/bench/make-catalogue.mjs
```

Run the live suites (`ceiling`, `tidal`) on an otherwise idle machine. They measure whether the audio clock keeps up with wall time.

## Method

- **1 OVE is measured.** It is the cost of the shell's basic oscillator voice (OscillatorNode → gain → gate), 64 voices × 10 s offline, minus an empty render, 5 trials.
- **Offline cost** = (render time with N voices − render time of the same engine with 0 voices) / (N × seconds). The engine's real path is used: `createXenAudioEngine` + `offlineAdapter` + `scheduleInstrumentVoices`. The output limiter is off when measuring instruments.
- **Real-time stability** = Δ`AudioContext.currentTime` / Δ`performance.now()` over 3 s after a 1.2–1.5 s settle. A ratio below 0.99 means the render thread has missed deadlines. Chrome 158 also exposes `AudioContext.playbackStats` (cumulative `underrunEvents`, `underrunDuration`), which is recorded per step. A step counts as **unstable** when the clock ratio falls below 0.97 or more than 2 new underruns appear in the 3 s window. `renderCapacity` is not available. Output is muted with `--mute-audio`; the audio thread still renders.
- **Controls.** Note timing, polyphony, amplitude and pitch are held constant between conditions. Only the named variable changes. Xen variables are compared at 10 000 events over the same 896 beats.
- **Statistics.** Warm-up run first, then 3–5 trials, median reported. Raw trials are in the JSON files.
- **Variance.** This is a laptop CPU (i7-14650HX, hybrid P/E cores, turbo). Identical 256-voice renders varied between 3.2 and 5.2 s across runs (`results/browser-cycles.json`, and `browser-centralized.json` vs `browser-cycles.json`). **Ratios measured inside one run are reliable. Absolute numbers carry about ±30%.**

## Environment (all measurements)

| Item | Value |
|---|---|
| CPU | Intel Core i7-14650HX (16 cores / 24 threads), 15.7 GB RAM, Windows 11 (10.0.26300) |
| Browser | Google Chrome 158.0.8127.109 (installed), headless, `--mute-audio` |
| Node | 22.16.0 (V8) |
| Sample rate | 48 000 Hz everywhere |
| Not available | **Firefox** (Microsoft Store install, not drivable by Playwright here), **WebKit/Safari** (would need a Playwright browser download, not done), **mobile devices** (none attached). The project's own CI histories (`XenSound/docs/history/b05-xensound-cost-ci-{chromium,firefox,webkit}.json`) are cited where cross-browser evidence is needed and labelled as historical CI-container data. |

## Coverage against the brief's matrix

| Dimension | Covered | Not covered and why |
|---|---|---|
| Project size 100 to 100 000 events | `scheduling.mjs`: all sizes. Above 16 384 events, XenCore refuses the project (`MAX_EVENTS`), so 50 000 and 100 000 use a time-tiled synthetic list through the downstream layers only. | Audio rendering above 4 096 events: XenStudio's export refuses more than 4 096 notes. |
| Polyphony 1 to 1 024 | `ceiling` steps 8 to 1 024, `centralized` 16/64/256, `cycles` 256 | — |
| Instrument diversity | `presets` covers all 114. The Tidal fixtures use 114 instances. | Instance-count sweep (4/8/16/32/64) at fixed polyphony was not run. Rack cost dominates this dimension and is measured directly in `fx`. |
| Effects conditions | `fx`: reverb 0.5–8 s, silent input, delay, chorus, drive, 8 racks. Tidal with original and disabled effects. | A shared-bus configuration is not available in the current preset model. It is evaluated analytically (F-05). |
| Musical complexity | `scheduling.mjs` xen variants (12edo vs mixed, 4/beat vs xen grids, constant vs ramped tempo, static vs curves) | Pitch-curve cost on the audio thread: the hybrid frequency param is a-rate either way, so curves add AudioParam events, not per-sample work. |
| Offline | `export` (synthetic 100 to 4 000 notes, upfront vs chunked, plus an equivalence check), `export-tidal` (real `renderSong` vs chunked) | WAV encode measured only as part of the total. |
