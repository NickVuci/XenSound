# H. Final architecture recommendation

## Recommendation in one paragraph

**Keep the hybrid kernel, Web Audio and the current ownership split. Do not rewrite.** Fix export scheduling now (F-03). Make the budget device-calibrated and observable (F-02). Stop paying separately for identical, idle effects racks (F-01, F-05, F-06). Then consolidate voices from one AudioWorkletNode per voice into **one polyphonic processor per instrument instance** (F-04). Add WASM SIMD inside that processor only where profiling shows heavy patches dominate. Build the offline renderer from the same kernel in Workers. Every one of these steps keeps the exact XenCore representations and the D-009 frequency law, because none of them touches pitch or time semantics.

## Evaluation of alternatives

Expected improvements are **[M] measured in this audit** or **[P] projections** from those measurements. Effort uses the scale in G.

| # | Alternative | Expected improvement | Evidence | Complexity / maintenance | Browser / mobile | Audio quality | Determinism | Back-compat | Risks | Effort | Verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **Optimized native Web Audio** (move voices back to native nodes) | Native oscillator voices are cheap (1 OVE = 364 µs/voice-s [M]), but the hybrid kernel (wavetable morph, PM with feedback, D-009 a-rate f0, seek restore) cannot be expressed in native nodes without many nodes per voice. The project already measured native additive at 31.9–318 OVE for 32 partials (Chromium/Firefox CI) vs 8.7–16.7 for the worklet. | [M] history CI JSON | High; two engines again (D-049 just unified them) | Firefox's native graph costs up to 10× more | Different aliasing behavior | — | Breaks D-049 | Regression of the single-engine decision | L | **Reject** |
| 2 | **Consolidated AudioWorklet** (fewer nodes: kernel voices pooled inside one processor) | Offline 1.15–1.9× per voice [M]; live ceiling 2–4× for light voices in the same session [M] | `browser-centralized.json`, `browser-controls.json` | Medium. The voice shell must schedule by messages, not AudioParams; a per-voice expression path is needed | Same as today (AudioWorklet everywhere it runs now) | Identical kernel, so identical sound [=] | Sample-accurate if onsets carry frame stamps | Public API unchanged (the shell hides it) | Seek/restore and expression must be ported; one bad voice can fail the instance | XL | **Adopt (Phase 5)** |
| 3 | **Centralized polyphonic voice management** (pool, admission, optional stealing in the processor) | Enables reported overload policies and O(1) accounting; pairs with 2 | [S] | Medium | ✓ | Default unchanged | ✓ | ✓ | Policy must never be silent (brief §14) | L (with 2) | **Adopt with 2** |
| 4 | **WebAssembly DSP** (scalar) | [P] 1.0–1.5× over V8-JIT JS for this branchy, already-preallocated kernel. V8 runs the kernel at 1.6–8.3 ms/voice-s in Node [M]; WASM's advantage is mainly predictability (no JIT deopt, no GC) | [M] kernel bench; general V8 vs WASM experience [H] | High: two kernels (JS reference + WASM) or a build step | ✓ in all evergreen browsers | [=] if ported exactly | Better (no JIT tiering) | ✓ | Toolchain; numerical drift vs JS reference | XL | **Defer**; only if 5 justifies it |
| 5 | **WebAssembly SIMD** | [P] 2–4× on additive partial banks, unison stacks and PM operator loops when laid out as SoA across voices (needs 2 first) | [H] no prototype in this audit | High | Chrome, Firefox, Safari 16.4+ | [=] within float tolerance | ✓ | ✓ | Same as 4 | XL | **Adopt after 2**, for heavy paths only |
| 6 | **SharedArrayBuffer communication** | Removes per-event `postMessage` allocation | [S] | Medium | Needs cross-origin isolation (COOP/COEP). GitHub Pages cannot set headers, so a service-worker shim or another host is needed | — | ✓ | ✓ | Hosting constraint | M | **Optional**, after 2 |
| 7 | **Reusable voice pools** | Removes node construction (0.1–0.2 ms/voice main thread [M]) and processor construction on the audio thread | `browser-sched.json` | Low inside 2 | ✓ | [=] | ✓ | ✓ | State reset bugs | (part of 2) | **Adopt with 2** |
| 8 | **Compiled synthesis graphs** (specialize the kernel per patch, e.g., generated code without unused stages) | [P] 1.1–1.4×: the kernel already skips off slots and silent stages at control rate | [S] `kernel.mjs:621-623` | High | ✓ | [=] | ✓ | ✓ | Code-generation complexity | L | **Defer** |
| 9 | **Shared effects infrastructure** (LTI rack dedup, IR cache, silence bypass) | Rack OVE ∝ distinct reverb/delay settings instead of instances. Idle convolution −59% → ~0 [M]. IR builds −3–6 ms main thread [M] | `browser-fx.json`, F-01, F-06 | Low–medium | ✓ | [=] for dedup and bypass | ✓ | ✓ | Rack keying must include destination and synced tempo | M | **Adopt (Phase 2/4)** |
| 10 | **Track freezing** | A frozen track becomes one AudioBufferSourceNode (≈ native cost) | [P] from G-6.1 | Medium | ✓ (memory: 48 kHz stereo float = 23 MB per 60 s per track) | [=] if rendered by the same kernel | ✓ | New, opt-in state | Memory on mobile; invalidation correctness | L | **Adopt (Phase 6)** |
| 11 | **Background prerendering** | Smooth playback of unchanged regions | [P] | High (invalidation, UI) | Worker-based ✓ | [=] | ✓ | ✓ | Staleness bugs during editing | XL | **Later** |
| 12 | **Cached musical regions** | Same as 10 at region granularity | [P] | High | ✓ | [=] | ✓ | ✓ | Same | XL | **Later** |
| 13 | **Hybrid real-time + prerendered** | Raises the effective ceiling to "what fits live + everything frozen" | [P] | High | ✓ | [=] | ✓ | ✓ | Complexity | XL | **Long-term goal**, built from 10 and 12 |
| 14 | **Dedicated offline synthesis** (Worker, direct to buffer) | Kernel-only throughput 1.6–8.3 ms/voice-s per core [M] → [P] ≥ 10× real time for the Tidal fixture on a multi-core laptop | `kernel-presets.json`, `browser-export.json` | Medium: `hybrid/render.mjs` already exists | Workers everywhere | [=] for voices if the parameter laws match (`render.mjs` already mirrors them); racks kept in Web Audio | ✓ (better than Web Audio's unordered summation, D-019) | ✓ | Expression and seek-state parity with the worklet | L | **Adopt (Phase 6)** |
| 15 | **Multithreaded rendering** | Live: Web Audio has one render thread per context, so multi-context splitting is not viable (no sample-accurate cross-context sync). Offline: per-instance Workers parallelize [P] near-linearly | [S] platform | High live; medium offline | Offline ✓ | [=] | ✓ offline | ✓ | — | — | **Offline only**, via 14 |

## Is WebAssembly justified?

**Not yet as a first step.** The measurements say the largest losses are architectural:

1. Upfront export: 7–34× [M].
2. Racks charged and run per instance, convolving silence at 59% of full cost [M].
3. Per-voice node overhead: 2.2 OVE per voice, 1.15–1.9× [M].
4. An uncalibrated limit [M].

None of these is helped by WASM. Once voices are pooled in one processor (alternative 2), the kernel's inner loops become the dominant term. That is where SIMD across voices pays off, and the bench suite (G-0.4) can confirm it before investing. Scalar WASM alone is unlikely to beat V8's JIT on this kernel by enough to justify maintaining two kernels.

## How much of the ceiling is software, implementation, or hardware?

| Source of the ceiling | Share and character on the audited machine |
|---|---|
| **Artificial software limits** | The fixed 512 OVE budget, which ignores device and browser. The rack charge model (1 907.8 OVE of racks in the bank, linear reverb law, coefficients off by up to 10×). Whole-window rejection. Caps at 256 onsets per window, 16 384 events per project and 4 096 notes per export. These decide **when playback stops**. In effects-heavy, instrument-diverse projects like Tidal Prism, they are what stops it. |
| **Inefficient implementation** | Upfront export (quadratic). One worklet node per voice (≈ 2.2 OVE overhead per voice, weak live scaling). Private rack per instance with an uncached IR and no silence bypass. Muted tracks rendered. Per-voice beat clocks. These decide **how much work is done per note**. |
| **Genuine hardware and browser limits** | One audio render thread per context; deadline jitter in live rendering. Measured on this laptop, live stability ends far below offline throughput even for native oscillators: 256 stable and 512 underrunning, in both headless and foreground Chrome (`browser-controls.json`, `browser-headedcheck.json`). The live limit is about 10–20% of offline throughput here. Firefox and WebKit costs differ from Chromium by up to 10× for some node types (historical CI). These cap what **any** browser engine can do, and they are why calibration (not a bigger constant) is the correct response. |
