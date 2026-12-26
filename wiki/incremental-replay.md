---
title: Incremental Replay Pipeline
summary: Four-stage pipeline that inventories existing GitHub Actions, splits workspace steps, generates Smithers targets, and verifies zero-mismatch replay.
owner: smithers-ci
---

# Incremental Replay Pipeline

```mermaid
flowchart LR
  A["1. Inventory (.github/workflows/*.yml)"] --> B["2. Decompose & Split Workspace Steps"]
  B --> C["3. Generate .smithers/WORKSPACE.smithers"]
  C --> D["4. Replay Past N Commits (Cold vs Warm)"]
  D --> E["5. Verify 0 Mismatches + Speedup Report"]
```

Before adopting Smithers CI, a team can inspect its existing workflows with `bunx smithers-ci inventory` and run content-addressed incremental replay with `bunx smithers-ci replay` (`bun run replay` or `bun run replay:untrusted` in this repository) without mutating source files. The replay command simulates cache reuse for a fixed set of example targets. It hashes files and compares cached payloads with the expected model outputs. Its timings are estimates. JSON output identifies the simulation and counts comparisons. A cold run can exit successfully with zero comparisons. To measure CI parity and speed, execute the actual baseline and candidate suites on the same inputs and compare test names, outcomes and elapsed times.

## Measured Real-World Proof

- **smithersai/smithers-ci-example:** 4 commits replayed with 0 mismatches. Docs-only edits drop from 12.9s to 2.9s (4.4x faster, 4 of 4 steps reused). Multi-package code edits drop from 53.3s to 40.6s (1.3x faster).
- **smithersai/needlefish:** 25 jobs inventoried, 0 apply refusals, 0 replay mismatches under native `smthrs-observe`.
- **elizaOS/eliza (untrusted Cloudflare Sandbox):** Executed exclusively inside an isolated `cfbox` microVM with zero host clone, zero host secrets, and zero shared caches. Exited 0 with 0 mismatches under `6.18.64-cloudflare-microvm` and `bwrap 0.8.0`.

## Related Pages

- [[kernel-observer]]
- [[trust-and-isolation]]
- [[lighthouse-backpressure]]
- [[index]]
