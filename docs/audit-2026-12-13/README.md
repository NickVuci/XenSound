# XenSound & XenStudio — audio performance and architecture audit (2026-12-13)

| Deliverable | File |
|---|---|
| A. Executive summary | [A-executive-summary.md](A-executive-summary.md) |
| B. Architecture audit (signal path, lifecycle, ownership, resources) | [B-architecture.md](B-architecture.md) |
| C. Root-cause analysis (F-01 … F-18) | [C-findings.md](C-findings.md) |
| D. Benchmark suite (scripts, fixtures, method, reproduction) | [D-benchmark-suite.md](D-benchmark-suite.md), [bench/](bench/), raw data in [results/](results/) |
| E. Instrument performance catalogue | [E-instrument-catalogue.md](E-instrument-catalogue.md), [E-instrument-catalogue.csv](E-instrument-catalogue.csv) |
| F. Optimization roadmap | [F-roadmap.md](F-roadmap.md) |
| G. Implementation-ready task list | [G-tasks.md](G-tasks.md) |
| H. Final architecture recommendation | [H-architecture-recommendation.md](H-architecture-recommendation.md) |

Audit-only: this folder is the only addition (docs and benchmark scripts); no production code was changed, nothing was merged, published or deployed. Measurements were taken against XenSound `38306bc` (= `main` `e49fedf`), XenStudio `a845940` and XenCore `fd693ed`. Experiments run against the pinned production modules through their public options (for example `budget`) or by embedding the same kernel source the engine embeds.
