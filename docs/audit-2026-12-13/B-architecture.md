# B. Architecture audit — signal path, scheduling lifecycle, ownership, resource management

Audited revisions (2026-12-13):

| Repository | Default branch HEAD | Pinned by XenStudio | Difference |
|---|---|---|---|
| XenSound | `main` `e49fedf` (merge of PR #1, v0.2.0) | `38306bc` | **None in content.** `e49fedf` is a merge commit whose tree equals `38306bc` (`git diff 38306bc e49fedf` is empty). |
| XenCore | `master` `0bab682` | `fd693ed` (XenStudio and XenSound both) | Docs, CI and a library-site build script only (7 files, +91/−10). No change under `packages/` or `src/`. |
| XenStudio | `main` `a845940` | — | Live app at nickvuci.github.io/XenStudio is built from this. |

So the tested build's engine is the current engine. The preliminary observations still apply to the current code.

XenStudio consumes the other two as **staged source copies** (`scripts/stage-dependencies.mjs` copies `node_modules/<pkg>/packages/*` into `packages/`). `packages/xen-audio` inside XenStudio is XenSound's `packages/xen-audio`. `packages/xen-music`, `xen-rhythm` and `xen-transport` come from XenCore.

---

## 1. Ownership boundaries (as implemented)

```mermaid
flowchart LR
  subgraph XenCore["XenCore (math, music, rhythm, transport)"]
    XM["xen-math<br/>exact ratios, EDO/MOS, frequency"]
    XMU["xen-music<br/>projects, anchored events,<br/>realizeAnchoredProject, toAudioEvents"]
    XR["xen-rhythm<br/>tempo maps (BigRational exact +<br/>cached float numeric data)"]
    XT["xen-transport<br/>lookahead pump 250 ms / 25 ms,<br/>maxBatch 256"]
  end
  subgraph XenStudio["XenStudio (workstation)"]
    APP["app.mjs / documents / editors"]
    SP["sound-playback.mjs<br/>resolveSound, beatClock,<br/>expression lanes, routing"]
    EX["audio-export.mjs<br/>renderSong (OfflineAudioContext)"]
    TM["track-mix.mjs<br/>per-track gain"]
  end
  subgraph XenSound["XenSound (synthesis, DSP)"]
    SH["index.mjs voice shell<br/>groups, revisions, capacity,<br/>OVE budget, output stage"]
    HY["hybrid engine<br/>1 AudioWorkletNode per voice"]
    FX["hybrid/fx.mjs<br/>per-instance effects racks"]
    MX["mixer.mjs buses/sends"]
    LIM["limiter worklet + protector"]
  end
  APP --> XMU --> XT
  XT -- "prepareRun / schedule(batch)" --> SP
  SP -- "scheduleVoiceWindow" --> SH
  EX -- "same soundPlayback, all events at once" --> SH
  SH --> HY --> FX --> MX --> LIM
  TM -. "voiceInput gain per (track, destination)" .-> SH
  XR --> SP
```

Boundary check against the principles in §14 of the brief:

| Principle | Status | Evidence |
|---|---|---|
| XenSound owns synthesis and DSP | **Holds** | All node construction is in `packages/xen-audio`. XenStudio builds only per-track `GainNode`s (`track-mix.mjs:22`) and passes nodes through the documented `voiceInput` hook. |
| XenStudio owns composition and workflow | **Holds**, with one policy leak | `audio-export.mjs:28` hard-codes export limits (300 s, 4096 notes) and `:31` overrides the engine's budget (100 000 OVE). Resource policy lives in two repositories with two different numbers. |
| XenCore owns math, music and transport | **Holds** | XenCore realizes exact beat positions and tempo ramps to floats once per run (`realizeAnchoredProject`, `numericData` cache in `tempo-map.mjs:121`). XenSound sees only Hz curves and seconds. |
| Engine-level timing knowledge | **Partial leak** | XenStudio samples the tempo map into a 0.1 s, ≤1024-knot beat clock **per voice** (`sound-playback.mjs:31-35, 57`) so the worklet can restore LFO/sync phase on seek. XenSound should own a shared, per-run tempo representation instead. |

No violation of exact-math preservation was found: the exact representations stay in XenCore documents. Only derived float playback data crosses into XenSound.

---

## 2. Audio signal path (live playback)

```mermaid
flowchart LR
  subgraph PerVoice["per voice (×N)"]
    CS["ConstantSourceNode<br/>(lifetime)"] --> AW["AudioWorkletNode 'xs-hybrid-voice'<br/>5 AudioParams (frequency, detune a-rate;<br/>cutoff, index k-rate; gate a-rate)<br/>kernel: 2 slots + sub + noise → SVF →<br/>drive(1–2× OS) → amp env"]
    AW --> MG["(expression) modGain"] --> G["gate GainNode<br/>(60 ms cancel fade)"]
  end
  G --> TI["track input GainNode<br/>(per track × destination)"]
  TI --> RK
  subgraph PerInstance["per instrument instance × fx settings × destination"]
    RK["rack input"] --> DR["drive WaveShaper 4×"] --> CH["chorus 2 delays + LFO"] --> DL["ping-pong delay 2×(delay+biquad)"] --> RV["ConvolverNode<br/>seeded stereo IR, size+preDelay s"] --> TR["trim"] --> RG["rack gate"]
  end
  RG --> BUS["mixer bus (optional) / direct"]
  BUS --> IN["mix input gain 0.25×headroom"] --> L["limiter AudioWorklet<br/>(look-ahead)"] --> P["WaveShaper protector<br/>(32 769-point tanh curve)"] --> M["master gain"] --> DEST["destination"]
```

Facts that matter for cost:

- **Every hybrid voice is its own AudioWorkletNode** (`hybrid/engine.mjs:187`), with a `ConstantSourceNode` input that only marks its lifetime (`:197`) and a gate `GainNode` (`index.mjs:622`). The processor returns `false` once its input disappears (`worklets.mjs:42`), so ended voices are collected.
- **Effects are per instrument instance, not per voice**, keyed by `instanceId | fx settings | destination` (`hybrid/fx.mjs:197`). Two instances with identical reverb settings get two convolvers. A project with 114 instances can hold up to 51 live racks (51 of 114 presets have effects).
- Each rack's impulse response is **generated on the main thread at build time** (`fx.mjs:61-79, 146`): 3–6 ms per build here. It is not cached across racks. A rack is rebuilt whenever an instance returns after an idle gap longer than its tail.
- The output stage is a look-ahead limiter worklet followed by a WaveShaper protector, one per context.

## 3. Scheduling lifecycle

```mermaid
sequenceDiagram
  participant UI as XenStudio app
  participant T as xen-transport
  participant SP as soundPlayback
  participant E as XenSound shell
  participant W as audio thread
  UI->>T: play(project)
  T->>E: prepare() (resume context)
  T->>T: toAudioEvents(project) — once per run, O(N log N)
  T->>SP: prepareRun(events)
  SP->>SP: resolveSound: per event instrument, expression lanes,<br/>beatClock (≤1024 knots, ~28 µs)
  SP->>E: prepareInstruments (worklet module, wavetables → store)
  SP->>E: reserveAudioCost(mix) ; createMixer
  loop every 25 ms (setTimeout)
    T->>T: collect events with onset ≤ now + 250 ms (≤256)
    T->>SP: schedule(batch)
    SP->>E: scheduleVoiceWindow(batch)
    E->>E: preflight: Σ live voice cost + Σ batch cost + pending rack cost ≤ budget?
    alt over budget
      E-->>T: throw RangeError (whole window)
      T->>UI: halt('error') — playback stops
    else admitted
      E->>W: per voice: new AudioWorkletNode(cfg + clock), params, gate, rack insert
    end
  end
  W-->>E: source 'ended' → voice removed, rack voiceOut → retire after tail
```

- **Lookahead** is 250 ms with a 25 ms pump and at most 256 events per window (`xen-transport/index.mjs:10`). More than 256 onsets inside one 250 ms window halts playback with "too many notes in the scheduling window" (`:91-93`). That is a hard simultaneous-onset ceiling, separate from the OVE budget.
- **Seek** cancels the group and calls `play()` again. `toAudioEvents` is recomputed with `fromSeconds`, which costs about 6 ms at 10 000 events. `cancelGroup` silences voices but does **not** retire effects racks (`index.mjs:338-343` does not call `notifyStop`). Racks wait out their tail, keeping their reserved OVE for up to about 9 s after a pause or seek.
- **Context suspension** (`statechange` to non-running) invalidates every voice and the transport halts with `interrupted` (`index.mjs:170-179`; `xen-transport/index.mjs:63`). Nothing resumes on its own. This is safe, if blunt.
- **Background tabs:** the pump uses `setTimeout(25 ms)`. Chromium throttles timers in hidden tabs to at least 1 s, which is longer than the 250 ms lookahead. A hidden tab therefore reaches "scheduler missed a note" (`:85-89`) and pauses. This is a source-code observation; it was not measured, because the benchmarks disable background throttling.

## 4. Offline export lifecycle (`renderSong`)

1. `OfflineAudioContext(2, (end + 32 s) × 48 kHz)` with an engine at `maxVoices 4096, budget 100 000` (`audio-export.mjs:29-31`).
2. `soundPlayback` resolves every event, then **schedules every event in a single call before rendering** (`:39`).
3. Result: every AudioWorkletNode in the song exists from t = 0. Each one is processed every render quantum from t = 0 until its lifetime source stops. The kernel zero-fills until its start frame (`kernel.mjs:593`), but Chromium still pays the full per-node cost: the processor call, five parameter arrays and graph traversal. That is about 1.1 OVE for an empty node (measured, results/browser-ref.json). Racks built at t = 0 also live for the whole song, and a ConvolverNode keeps convolving silence (measured at 59% of its full cost).

The cost of an upfront export therefore grows as **N_events × song length** instead of the sum of note lengths. Chunked scheduling inside the same OfflineAudioContext (`suspend()`/`resume()`) removes this. See finding F-03 and results/browser-export*.json.

## 5. Resource management

| Resource | Admission | Release | Notes |
|---|---|---|---|
| Voice count | `maxVoices` 512 (`index.mjs:63`), window preflight `live + voices.size` (`:505`) | voice removed on lifetime `ended` | Voices in the 250 ms lookahead count from scheduling time. |
| OVE (voices) | `hybridCost(values)` per voice, preflight per window, re-checked per voice (`:612`) | at lifetime end (musical release + `amp.release` + 10 ms) | Release tails are charged in full. That is correct, because the kernel runs until then. |
| OVE (racks) | `pendingFxCost` once per instance per window (`:509-515`), `reserveAudioCost` at build (`fx.mjs:200`) | after last voice + rack tail + 50 ms (`fx.mjs:223-229`), or on `stopAll` | Charged per instance, not per shared bus. Not released on pause or seek. |
| OVE (mixer) | `reserveAudioCost(mixReport.costOVE)` per run (`sound-playback.mjs:92`) | run dispose | Mixer reverb is charged at 9 OVE/s, half the rack's 18 OVE/s, for the same kind of ConvolverNode. |
| Muted tracks | none | — | A muted track is a gain of 0 (`track-mix.mjs:8`). Its voices and racks are synthesized and charged anyway. |
| Wavetables | posted once per context to the `xs-store` worklet | context lifetime | Shared by all voices. Good. |
| Impulse responses | built per rack on the main thread | rack retire | Not cached or shared. |
| Beat clocks | built per voice on the main thread, cloned into each processor | voice end | About 11 KB of JSON-equivalent per voice (results/scheduling.json). |

`usedBudget()` (`index.mjs:107`) walks every live voice. It is called once per window and again for every voice created (`:602, :612, :729`), so creating V voices costs O(V²). At export scale (4096 voices) that is about 16.7 M iterations. This doesn't matter much today, but it is a quadratic.
