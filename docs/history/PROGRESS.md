# XenSound progress tracker (authoritative)

States: Planned → Researched → Architecturally approved → Implemented → Locally verified → CI verified → Physically verified → Accepted; or Blocked.
A stage is **not** complete because code exists. Physical-device and listening states require actual tests.

Last updated: 2026-12-05 (B.05.8 workstation integration implemented, B.05.9 automated acceptance added).

Listening checks are acceptance items, not merge gates: a stage can be CI verified and mergeable while its listening and physical-device checks are recorded as **not performed**.

| Stage | Title | State | Evidence | Next action / blocker |
|---|---|---|---|---|
| B.05.1a | Existing audio engine audit | **CI verified** (Chromium baseline; regression suites on all three CI engines) | [Audit](B05_1A_AUDIO_AUDIT.md); [baseline JSON](baseline-chromium.json); bench script `packages/xen-audio/bench/baseline.mjs` | Firefox/WebKit baseline numbers (owner may defer); acceptance after proposal approval |
| B.05.1b | Synthesis and instrument research | **Researched** | [Research](B05_1B_SYNTHESIS_RESEARCH.md) | Q1–Q6 experiments during B.05.2–B.05.4 |
| B.05.1c | Instrument definition and identity | **Architecturally approved** (owner, 2026-12-05) | [Proposal §2](B05_1CDE_ARCHITECTURE_PROPOSAL.md#2-concepts-and-identity-b051c); [Decisions](DECISIONS.md) | Implemented in B.05.2 for the in-memory model; persistence awaits B.05.8 |
| B.05.1d | Voice and parameter architecture | **Architecturally approved** (owner, 2026-12-05) | [Proposal §3–§6](B05_1CDE_ARCHITECTURE_PROPOSAL.md#3-time-bases-and-interpolation-semantics-b051d) | — |
| B.05.1e | Architectural review and approval | **Accepted** (owner, 2026-12-05: "continue using your recommendations") | [Proposal §14](B05_1CDE_ARCHITECTURE_PROPOSAL.md#14-decisions-requested); [Decisions](DECISIONS.md) D-002, D-004–D-016 | D-017–D-019 recorded during B.05.2, open to owner review |
| B.05.2 | Fundamental synthesis and expressive control | **CI verified** (Chromium, Firefox, WebKit) | [Acceptance record](B05_2_ACCEPTANCE.md); [cost JSON](b05-2-instrument-cost-chromium.json) | Owner listening check (record §6); acceptance; review of D-017–D-019, D-021 |
| B.05.3 | Additive and spectral synthesis | **CI verified** (PCM and Spectral Studio, Chromium, Firefox, WebKit; `057cdc1`) | [Acceptance record](B05_3_ACCEPTANCE.md); [study](B05_3_DISSONANCE_STUDY.md); cost JSON (local + three-engine CI) | Owner: D-027/D-034 (runtime default, cost models); listening check; acceptance |
| B.05.4 | Frequency and phase modulation | **CI verified** (PCM in three engines after D-033; `057cdc1`) | [Acceptance record](B05_4_ACCEPTANCE.md) | Owner: review D-028, D-033; listening |
| B.05.5 | Sample-based instruments | **Implemented; CI verified** (PCM, three engines); generated CC0 tone only, nothing bundled | [Record §1](B05_5_7_ACCEPTANCE.md#1-b055-samples) | Optional packs need licence confirmation (D-012) |
| B.05.6 | Modulation and musical expression | **Implemented in memory; CI verified** (PCM, three engines); no persistence | [Record §2](B05_5_7_ACCEPTANCE.md#2-b056-modulation-and-expression) | Workstation storage and editor in B.05.8 |
| B.05.7 | Mixing, effects and output | **Implemented; CI verified** (PCM, three engines); workstation compensation in B.05.8 | [Record §3](B05_5_7_ACCEPTANCE.md#3-b057-mixing-effects-and-output) | B.05.8 (latency, tails, effect budget) |
| B.05.8 | Editor, presets, workstation integration | **Implemented** under D-035, including transport, picker and advanced editor | [Proposal](B05_8_INTEGRATION_PROPOSAL.md) | Browser, PCM and project acceptance in B.05.9 |
| B.05.9 | Integrated acceptance | Automated checks and eleven project fixtures added | [Acceptance](B05_9_ACCEPTANCE.md) | Owner listening and physical devices outstanding |

## Verification log

| Date | Commit | Check | Result |
|---|---|---|---|
| 2026-12-05 | 4fcbdf8 (+ docs/bench only) | Core vitest | 56 files / 359 tests pass |
| 2026-12-05 | same | typecheck | pass |
| 2026-12-05 | same | xen-audio unit | legacy suites + 15/15 pass |
| 2026-12-05 | same | xen-audio native PCM (Chromium 158 headless, Playwright 1.63) | pass |
| 2026-12-05 | same | xen-music unit / model-to-PCM | 72/72; PCM pass |
| 2026-12-05 | same | workstation `verify --unit` | pass |
| 2026-12-05 | same | workstation `verify --browser` | **not completed locally**: Chromium audio probe pass; Firefox/WebKit not installed in container (environment, not a product failure). Relies on CI |
| 2026-12-05 | same | `npm run lint` | 4 pre-existing errors at the branch point (`src/temperament/mapping.ts`, its `dist`/bundle outputs, `test/tuningReference.phaseB032b.test.ts`); identical without XenSound files; lint is not a CI gate. Not changed (B.04 scope) |
| 2026-12-05 | same | XenSound baseline bench (Chromium) | recorded in `baseline-chromium.json` |
| 2026-12-05 | 4a0d103 | GitHub CI | all success: Core 47473682376 (+ 47473684615 on feature/xen-sound), Xen Audio 47473682393, Xen Music 47473682346, Xen Workstation 47473682481 (unit + Chromium/Firefox/WebKit browser suite), XenSound baseline 47473682432 (artifact `xensound-baseline-chromium`, Playwright 1.51.1) |
| 2026-12-05 | B.05.2 working tree | xen-audio unit | legacy suites + 35/35 pass (9 sound, 11 instrument, 15 existing) |
| 2026-12-05 | same | xen-audio native PCM, existing (`tests/render.mjs`) | pass, unchanged numbers |
| 2026-12-05 | same | XenSound instrument PCM (`tests/render-instruments.mjs`, Chromium 158) | 45/45 checks pass; metrics in [B05_2 record §2](B05_2_ACCEPTANCE.md#2-exit-criteria) |
| 2026-12-05 | same | XenSound lab (`tests/lab.mjs`, Chromium, served and portable) | 16/16 each |
| 2026-12-05 | same | Core vitest; xen-music; xen-rhythm; xen-transport; workstation `verify --unit` | 359/359; 72/72; 60/60; 12/12; pass |
| 2026-12-05 | same | Firefox / WebKit instrument PCM and lab | not run locally (browsers not installed in the container); CI matrix added |
| 2026-12-05 | 30fcb9e | GitHub CI | Xen Workstation 47477183129 success (unit + three-engine browser suite with the B.05.2 xen-audio). XenSound verification failed in Firefox: the PCM test called `OfflineAudioContext.suspend()`, which Firefox lacks (test harness, not engine) |
| 2026-12-05 | f5cdcaa | GitHub CI | Firefox PCM passes (cancellation checks reported as not measurable); Firefox lab real-time check timed out: no audio device in CI |
| 2026-12-05 | 092a050 | GitHub CI | XenSound verification 47477602822 success: PCM and lab (served and portable) in Chromium, Firefox, WebKit; Core 47477602836, Xen Audio 47477602711, Xen Music 47477602703, XenSound baseline 47477602820, Xen Workstation 47477602801 success (feature/xen-sound); same set green on claude/friendly-shannon-xni1sc |
| 2026-12-05 | (this commit) | Merge prep | B.04 MVP merged to `master` (#5). The XenSound workflows now run on `master` and on pull requests instead of the retired mirror branch. A trial merge onto the MVP head had no conflicts; workstation `verify --unit` passed on it, including xen-audio 35/35 |
| 2026-12-05 | merge of `master` `3be829a` + D-021 review fixes | typecheck; `npm run lint` | pass; lint **clean** (was 4 pre-existing errors: generated bundles ignored, intentional loop annotated, test `let`→`const`; rebuilt browser bundle byte-identical) |
| 2026-12-05 | same | `verify --unit`: core 359 (twice), xen-music 72, xen-audio legacy + 37/37, xen-transport 12, xen-rhythm 60, workstation 95, persistence capacity | pass |
| 2026-12-05 | same | xen-audio and xen-music native PCM; XenSound instrument PCM 45/45; lab served + portable (Chromium) | pass |
| 2026-12-05 | same | workstation browser suite and portable build (Chromium) | Chromium pass; Firefox/WebKit not installed in the container (environment). CI covers them |
| 2026-12-05 | pre-release consolidation (D-022) | `verify --unit`; Chromium browser suite ×3; xen-audio and xen-music PCM; portable (Chromium) | pass. The baseline before the change passed 4/4; the first runs after it failed intermittently because a save briefly re-wrapped the toolbar and moved the canvas, fixed by reserving the recovery indicator width. Firefox/WebKit not installed in the container |
| 2026-12-05 | 32c3257, c032a88 | D-025 extension points; CI byte-identity anchor (D-024) | B.05.2 PCM suite and `tests/render.mjs` identical numbers; CI green on `c032a88` |
| 2026-12-05 | 07c6e5c | Local (Chromium): xen-audio unit 60/60 (23 xensound); XenSound PCM `render-xensound.mjs` all checks; studio served + portable; lab; `render-instruments`; `render.mjs`; `verify --unit`; lint clean | pass |
| 2026-12-05 | 07c6e5c | GitHub CI | Core, Xen Audio, Xen Music, integrated reproducibility success. XenSound verification 47547185783 **failed**: Firefox and WebKit output-protector peak 0.9500000477 vs `≤ 0.95` (float32 ceiling; `tests/render.mjs` already uses 0.951); Firefox FM keys −2.96 dB |
| 2026-12-05 | acd3b57 | GitHub CI | Protector fixed. XenSound verification 47547635295 **failed**: Firefox FM keys −2.96 dB (diagnostic attributes it to integer-ratio FM phase; D-033); WebKit studio 324 px overflow at 360 px. Xen Workstation 47547635265 success; XenSound baseline 47547635333 success, including the first three-engine cost job (D-034) |
| 2026-12-05 | 9e67eb7 | Local (Chromium): PCM 67 checks; studio served + portable; lab; unit 60/60. Counts reconciled by running each suite: xen-transport 17, xen-music 69, xen-rhythm 60, workstation 74, core 359 (56 files); `verify --unit` and lint pass | pass |
| 2026-12-05 | 9e67eb7 | GitHub CI | XenSound verification 47548248197: Chromium and Firefox **pass** (PCM, studio served + portable); WebKit PCM **pass**, studio **failed** once on a real-time wait (Escape → 0 voices within 5 s), a step that passed in WebKit on `acd3b57`. Waits now report engine state on timeout (10 s) |
| 2026-12-05 | 4ded16f | GitHub CI | Core, Xen Audio, Xen Music, Xen Workstation, integrated reproducibility, baseline success. XenSound verification 47548707950: Chromium and Firefox pass; WebKit PCM pass, studio **failed** again with the new diagnostics: after Stop, status "Stopped.", context running, 1 voice still active. Cause: the mixer discarded old chains on a wall-clock timer, which can run ahead of a slow audio clock and orphan a voice before its sources stop; WebKit never renders an orphaned voice to `ended`. Fixed in the next commit (cleanup on the audio clock; regression unit test) |
| 2026-12-05 | 3d8a7e0 | GitHub CI | Core, Xen Audio, Xen Music, Xen Workstation, integrated reproducibility, baseline success. XenSound verification 47549467199: Chromium and Firefox pass; WebKit PCM pass and the Stop fix confirmed (every real-time studio step passes, served and portable). One WebKit failure remains: the studio scrolls horizontally by 324 px at 360 px (served and portable); the B.05.2 lab with the same stylesheet does not. Cause not yet identified (WebKit not available locally); the check now reports the furthest-right boxes and text runs |
| 2026-12-05 | 215a02d, a6f55fa | GitHub CI (diagnosis) | XenSound verification 47550094731, 47550372316: Chromium and Firefox pass; WebKit studio overflow located by elimination: `select#model` (294 px box, 650 px scroll width) — WebKit lets a select's long option text overflow the control. CSS clipping (`6d0de46`, run 47550630820) did **not** fix it in WebKit; the next commit shortens the option text (full model label stays in the caption and the option tooltip, D-014) |
| 2026-12-05 | 057cdc1 | GitHub CI | **All seven workflows green**: XenSound verification 47551200104 (unit, PCM, lab and Spectral Studio served + portable in Chromium, Firefox and WebKit), Xen Workstation 47551200157, Core 47551200160, Xen Audio 47551200120, Xen Music 47551200097, integrated reproducibility 47551200069, XenSound baseline 47551200308 (including the three-engine cost job) |
| 2026-12-05 | 5392ecc | D-034/D-035 | Approvals recorded; three-engine cost bounds and worklet additive default; unit 62/62 (every model checked against the three CI JSON files); PCM 67 checks; studio served + portable; lab (Chromium) |
| 2026-12-05 | B.05.8a commit | Local: `sound` section (`apps/workstation/sound-document.mjs`): sound-document tests 7/7 (byte-identical files without sound, canonical round trip with sound, 17 rejection cases, unknown definitions kept verbatim, loss report, recovery); workstation unit 81/81; persistence capacity; portable build; workstation browser suite and portable (Chromium; Firefox/WebKit not installed locally). Generated MVP projects byte-identical to the `32c3257` baseline's; `INTEGRATED_ORACLE` line identical (D-036) | pass |
| 2026-12-05 | B.05.8b local | Sound follows its events inside every musical transaction (`carrySound` in `finish`, the reference-dependency path and resize, D-030 left-edge rule); `editSound` session transaction (one history entry per sound edit, music unchanged); fix: `mapLanes` now shifts only event-time lanes (rhythmic lanes follow the tempo map), unit test added (xensound 63/63). Seeded sound oracle (`sound-oracle.test.mjs`, 3000 steps, seed 0x5d0b): after every step music bytes equal a sound-free twin's, sound equals an independent model, undo/redo walks one shared history, refused commands change nothing; 63 left resizes with expression. `npm run verify -- --unit` and lint pass; `INTEGRATED_ORACLE` line identical to baseline | pass |
| 2026-12-05 | c6f14c8 CI | All verification workflows pass. `XenSound baseline measurements` Firefox cost job failed: the bench still measured native additive at 32+ partials, which D-034 now refuses in Firefox. Bench fixed to record budget-refused configurations as `refused` (not measured), and its "16 decaying partials" native row now sets `runtime:'native'` explicitly (it had silently become worklet under the new default). Local Chromium bench: 29 rows, 0 refused, models ≥ measured | fail → fixed |
| 2026-12-05 | B.05.8c–e | Workstation transport, picker and advanced controls; existing sound-free project fixtures and 4,000-operation oracle match D-036 baseline; dedicated sound playback unit tests and browser checks added | See [acceptance](B05_9_ACCEPTANCE.md) |
| 2026-12-05 | Stop regression | Spectral Studio's prior WebKit portable run could retain a cancelled glide if Escape arrived before onset. Stop now tears down the unstarted instrument graph immediately and keeps sounding fades on the audio clock. Audio unit tests and the served and portable WebKit Studio checks pass locally | pass |
| — | — | Physical devices / listening | **not performed** |

## Merge readiness into master

The owner's condition (D-020) was that XenCore's MVP be ready first; it merged to `master` on 2026-12-05 (#5).

| Item | State |
|---|---|
| `master` merged in | `3be829a` merged into `feature/xen-sound` without conflicts; the pull request is a plain merge |
| Code review of B.05.2 | Two defects fixed with regression tests (D-021): held legacy-instrument voices bypassed the OVE budget; the instance validation cache trusted mutable objects |
| CI | XenSound verification runs on `master`, `feature/xen-sound` and pull requests touching `packages/xen-audio`, its workflow or the lockfile |
| Lint | Clean |
| Workstation impact | None: instruments and the `xensound/` layer are additive library APIs the workstation does not import (D-025); the workstation still plays through the Hz API. Its portable build changed only by the D-025 shell extension points (D-024 baseline `32c3257`) |
| Merge gate | Green CI on the pull request (all workflows, three engines) |
| Not merge-blocking | Owner listening checks and acceptance of B.05.2–B.05.7; review of D-017–D-019, D-021, D-024–D-034; physical devices; stages B.05.8 (approval gate) and B.05.9 |


## B.04.3 / B.05.2 integrated candidate

- B.04.3 merged via [#9](https://github.com/NickVuci/XenCore/pull/9), master `69b9e6d`.
- Master synchronized into XenSound via [#10](https://github.com/NickVuci/XenCore/pull/10), merge `97055a9`.
- The previously reported 12 transport tests are historical counts; the reconciled suite discovers 17 tests. The current integrated run must verify all 17. Earlier results are not rewritten.
- Independent integrated reproducibility gate added in `5fbaf8a`: two clean builds, generated acceptance projects and portable lab; no historical B.04 assertions removed.
- PR #7 remains gated on fresh full verification of the combined candidate. No physical-device, listening, or owner musical acceptance has been performed. No persistence or workstation integration is approved by this merge.

## B.06 guided evaluation

B.05.8–9 are integrated on master via [PR #13](https://github.com/NickVuci/XenCore/pull/13). [B.06](https://github.com/NickVuci/XenCore/blob/v0.1.1/docs/B06_INTEGRATED_EVALUATION.md) carries the acceptance tasks into workstation Test Mode. It adds controlled, level-matched listening comparisons with recorded A/B assignment and distinct subjective ratings. The existing B.05.9 native PCM and cost checks remain objective evidence. Owner listening and physical-device runs remain open.

## XenSound Studio (release candidate)

| Date | Stage | Result |
|---|---|---|
| 2026-12-07 | M1–M5 | `xs.hybrid@1` engine, factory bank (Init + 12 reference + 80 originals, calibrated), Instrument panel, four composition projects, Testing Centre cases. Chromium gates pass; Firefox/WebKit in CI; listening and physical devices **not performed**. Record: [XENSOUND_STUDIO_ACCEPTANCE.md](XENSOUND_STUDIO_ACCEPTANCE.md); decisions D-037–D-042 |
