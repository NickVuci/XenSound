# XenSound development record (B.05, XenCore era)

**Historical.** These records were written while XenSound lived inside the XenCore monorepo, before the December 2026 split. Paths such as `apps/workstation`, `packages/xen-music`, `scripts/verify.mjs` and branch names refer to that repository, `packages/xen-audio` is `src/` here (its `index.mjs`, `sound/` and `xensound/` are now `engine.mjs`, `instruments/` and `synthesis/`), and some relative links point to XenCore documents that are not in this repository. Decisions D-001 to D-042 are here; later decisions continue in [../DECISIONS.md](../DECISIONS.md). Current state: [../STATUS.md](../STATUS.md).

XenSound extends `packages/xen-audio` with a tuning-independent instrument and synthesis framework.

| Document | Purpose |
|---|---|
| [XENSOUND_PLAN.md](XENSOUND_PLAN.md) | Stages, B.04 relationship, exit and acceptance criteria |
| [PROGRESS.md](PROGRESS.md) | Authoritative progress tracker and verification log |
| [DECISIONS.md](DECISIONS.md) | Decision log (recorded / proposed / accepted) |
| [B05_1A_AUDIO_AUDIT.md](B05_1A_AUDIO_AUDIT.md) | Existing engine audit and quantitative baseline |
| [B05_1B_SYNTHESIS_RESEARCH.md](B05_1B_SYNTHESIS_RESEARCH.md) | Synthesis, instrument and tuning–timbre research |
| [B05_1CDE_ARCHITECTURE_PROPOSAL.md](B05_1CDE_ARCHITECTURE_PROPOSAL.md) | Architecture proposal for approval |
| [baseline-chromium.json](baseline-chromium.json) | Raw baseline measurements |
| [B05_2_ACCEPTANCE.md](B05_2_ACCEPTANCE.md) | B.05.2 fundamental synthesis: results, limitations, listening check |
| [B05_3_IMPLEMENTATION_PLAN.md](B05_3_IMPLEMENTATION_PLAN.md) | Prepared B.05.3 implementation and verification brief |
| [b05-2-instrument-cost-chromium.json](b05-2-instrument-cost-chromium.json) | Raw per-preset cost measurements |
| [B05_3_ACCEPTANCE.md](B05_3_ACCEPTANCE.md) | B.05.3 additive and spectral synthesis: results, numerical study, costs |
| [B05_3_DISSONANCE_STUDY.md](B05_3_DISSONANCE_STUDY.md) | Generated dissonance study tables (model predictions); data `b05-3-dissonance-study.json` |
| [B05_4_ACCEPTANCE.md](B05_4_ACCEPTANCE.md) | B.05.4 FM and PM: results, aliasing limits, integer-ratio finding |
| [B05_5_7_ACCEPTANCE.md](B05_5_7_ACCEPTANCE.md) | B.05.5 samples, B.05.6 expression, B.05.7 mixing: results |
| [B05_8_INTEGRATION_PROPOSAL.md](B05_8_INTEGRATION_PROPOSAL.md) | Lab audit and workstation integration proposal (**awaiting owner approval**) |
| [XENSOUND_STUDIO_ACCEPTANCE.md](XENSOUND_STUDIO_ACCEPTANCE.md) | XenSound Studio (`xs.hybrid@1` engine, factory bank, Instrument panel): gates, calibration, costs, open owner checklist |
| [b05-3-xensound-cost-chromium.json](b05-3-xensound-cost-chromium.json), `b05-xensound-cost-ci-{chromium,firefox,webkit}.json` | Raw XenSound cost measurements (local Chromium; three-engine CI) |

Re-run the baseline (needs Playwright with Chromium):

```
node bench/baseline.mjs --out docs/history/baseline-chromium.json
# or PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node packages/xen-audio/bench/baseline.mjs
```

## Branch point

| Item | Value |
|---|---|
| Authoritative source branch | `claude/gifted-thompson-kif4ek` |
| Branch point (its tip on 2026-12-05) | `4fcbdf85…` "B.04.1: run reproducibility, project generation and Chromium evidence gates" |
| Accepted executable contained | `ff0037eee3df777a91a971b5e6da9694161d6bf5` (B03.6g) — verified ancestor |
| Acceptance record contained | `60d2591f8931e1f642f6af66a7c631efbad23918` — verified ancestor |
| Commits after the accepted record | 4 B.04.1 commits; files changed: `.github/workflows/b04-release-evidence.yml`, `apps/workstation/tests/b04-chromium-probe.mjs`, `apps/workstation/tests/generate-mvp-projects.mjs`, `docs/B04_1_RELEASE_CANDIDATE_AUDIT.md`. **No product code changed** |
| master | `e52a23d`; ancestor of the branch point (unchanged) |
| XenSound branch | `feature/xen-sound`. The mirror `claude/friendly-shannon-xni1sc` had the same commits and was retired at the B.04 MVP merge (2026-12-05). XenSound merges into `master` by pull request. |

The [development and CI policy](https://github.com/NickVuci/XenCore/blob/fd693ed5260cdcd7e234dca5b1e921ba3cf848a1/docs/DEVELOPMENT_AND_CI_POLICY.md) defines when XenCore CI runs XenSound browser verification, integrated reproducibility and B.04 release evidence. The branch-point data above records the earlier synchronization through #10.
