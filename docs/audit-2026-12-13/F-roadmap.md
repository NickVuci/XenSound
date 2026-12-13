# F. Optimization roadmap

The brief proposed eight phases. The evidence supports **the same phases in a slightly different order**. The order changes in two places:

1. **Offline export chunking moves from Phase 6 to Phase 1.** It is a correctness-class defect (F-03): cost grows with N × song length. The fix is about 30 lines in one XenStudio file, preserves output (measured, F-03), and is the largest single measured speedup in this audit.
2. **Device calibration and load monitoring (Phase 0) must come before any budget change.** The 512 default is *not* uniformly conservative. On the audited machine, light voices glitch below it in live playback, while effects-heavy projects are rejected far below any real limit (F-01, F-02). Raising the number without measuring would trade rejections for dropouts.

Legend: **[=]** identical output (bit-exact or within float summation-order noise, D-019); **[≈]** perceptually equivalent but not bit-identical, needs a listening check; **[Δ]** changes sound or routing semantics, so it must be opt-in and disclosed.

| Phase | Goal | Contents (finding → task) | Output | Expected effect (evidence) |
|---|---|---|---|---|
| **0 — Measurement and observability** | Know the real ceiling per device; stop guessing | Engine load meter from `playbackStats` underruns + clock ratio (G-0.1); an OVE breakdown in `getStatus` (voices / racks / mixer) (G-0.2); a predictive project cost timeline before Play (G-0.3); this benchmark suite in CI, Chromium and Firefox, run nightly (G-0.4); device calibration probe (G-0.5) | [=] | Turns "rejected at 513.6 OVE" into "effects racks use 1 412 OVE at 41 s; voices 286". Enables every later decision. |
| **1 — Correctness defects and resource leaks** | Remove defects that make cost worse than the work done | Chunked offline scheduling (F-03 → G-1.1); retire or release racks on pause, seek and cancel (F-07 → G-1.2); preflight rack key includes destination (F-19 → G-1.3); one tempo-synced delay policy shared by export and playback (F-11 → G-1.4); fix the Windows test glob (F-16 → G-1.5); O(1) budget accounting (F-14 → G-1.6) | [=] except G-1.4 [Δ for synced delays under tempo ramps, intended] | Export: 7× at 500 notes, 34× at 2 000 (results/browser-export.json); real `renderSong` on the 1 651-event fixture 249.5 s → 59.2 s. No budget lingering after a seek. |
| **2 — Low-risk computational optimizations** | Cheaper without changing sound | IR cache per (sampleRate, size, damping, preDelay) shared across racks (F-05 → G-2.1); muted-track culling (F-09 → G-2.2); shared per-run tempo table in the worklet store instead of per-voice beat clocks (F-10 → G-2.3); recalibrate FX_COST and mixer EFFECT_COST from measurements and unify them (F-05 → G-2.4) | [=] | Main thread: −3 to −6 ms per rack build, −28 µs and −11 KB per voice. Budget stops mis-charging drive (2 → ≈20 OVE) and reverb. |
| **3 — Scheduling and voice management** | Fewer hard stops; degradation that is transparent | Replace whole-window rejection with per-voice admission plus a visible report when the user enables an overload policy (F-08 → G-3.1); raise or derive the transport's 256-onset window cap (F-12 → G-3.2); calibrated budget profiles (Maximum Fidelity / Balanced / Low Latency / Mobile) (G-3.3) | [=] by default. Policies other than "stop" are [Δ], opt-in. | Removes "one extra voice stops the song". |
| **4 — Effects and synthesis optimization** | Large constant-factor wins inside the current architecture | Deduplicate linear time-invariant racks (reverb, delay) with identical settings across instances (G-4.1 [=]); silence detection and rack bypass when input and tail are silent (G-4.2 [=]); optional shared send-reverb buses (G-4.3 [Δ routing, opt-in]); adaptive PM and drive oversampling (G-4.4 [≈]); cheaper rack drive (4× → 2× or ADAA) (G-4.5 [≈]); algorithmic reverb option (G-4.6 [Δ]) | mixed | With 51 of 114 presets carrying racks, rack dedup and silence bypass target the term that dominated the Tidal Prism rejection. |
| **5 — Advanced DSP architecture** | Raise the real-time ceiling itself | Centralized polyphonic AudioWorklet: one processor per instrument instance (or per engine) running pooled kernel voices, with parameters delivered as events instead of AudioParams per voice (G-5.1); SoA kernel and WASM SIMD for additive, PM and unison paths (G-5.2); SharedArrayBuffer control ring where cross-origin isolation is available (G-5.3) | [=] if the kernel and parameter laws are kept | Offline: 1.15–1.9× per voice measured for the consolidation alone (results/browser-centralized.json). Live: 2–4× more light voices before underruns, same session (results/browser-controls.json). |
| **6 — Offline rendering acceleration** | Export much faster than real time, consistent with playback | Already chunked in Phase 1. Then: a direct-to-buffer renderer running the same kernel in Workers, one per instrument instance, with racks rendered by the same Web Audio graph or by a JS/WASM port, mixed deterministically (G-6.1); track freeze and cached regions reusing it (G-6.2) | [=] for the voice path; racks [=] if they stay in Web Audio | Kernel throughput in Node is 1.6–8.3 ms per voice-second (results/kernel-presets.json), parallel across cores. |
| **7 — Large-scale validation and regression** | Keep it fast | Performance budgets in CI (per-preset µs/voice-second within ±25% of baseline, export real-time factor, live ceiling on a reference runner); 10 000-event projects; real phones (G-7.x) | [=] | Prevents regressions. Gives the mobile evidence this audit could not collect. |

## Sequencing and dependencies

```mermaid
flowchart LR
  P0[Phase 0<br/>meter, breakdown,<br/>prediction, calibration] --> P3[Phase 3<br/>admission policy,<br/>profiles]
  P1[Phase 1<br/>chunked export,<br/>rack release on seek] --> P6[Phase 6<br/>Worker offline renderer]
  P2[Phase 2<br/>IR cache, muted culling,<br/>tempo table, FX recalibration] --> P4[Phase 4<br/>rack dedup, silence bypass,<br/>adaptive oversampling]
  P0 --> P5[Phase 5<br/>centralized worklet,<br/>SIMD]
  P4 --> P5
  P5 --> P6
  P0 --> P7[Phase 7<br/>CI perf gates]
```

Phases 0, 1 and 2 are independent of one another and can proceed in parallel. Phase 5 should start only after Phase 0 delivers a live load meter, because the decision to consolidate depends on live-ceiling evidence on more than one device.
