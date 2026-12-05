---
title: 10x+ CI Acceleration Skills, Workflows, and Review Gates
summary: How smithers-ci init adds a coordinated suite of skills and workflows to any repository to target 10x+ CI speedups and eliminate recurring code review issues.
owner: smithers-ci
---

# 10x+ CI Acceleration Skills, Workflows, and Review Gates

```mermaid
flowchart LR
  Init["bunx smithers-ci init"] --> Analyze["Read-Only Repo & Workflow Analysis"]
  Analyze --> Skills[".agents/skills/ (smithers-ci-10x + review-gates)"]
  Analyze --> Flows[".smithers/flows/ (ci-accelerate + ci-review-gates + ci-verify)"]
  Analyze --> Plan[".smithers/ci-acceleration.json"]
  Skills --> Accel["10x+ Speedup Campaign (0 Mismatches + User Guardrails)"]
  Flows --> Gates["Recurring Code Review Issues -> Fast Cached CI Gates"]
  Accel --> Audit["Lighthouse Backpressure Audit + Replay Parity"]
  Gates --> Audit
```

Running `bunx smithers-ci init` adds the entire Smithers CI skill and workflow suite to a repository in one idempotent step without executing untrusted code or overwriting hand-edited files.

## What `smithers-ci init` Installs

- **`.agents/skills/smithers-ci-10x/SKILL.md`:** Hyper-ambitious CI acceleration skill targeting **10x or better** speedup across seven layers (kernel-recorded caching, cache-buster elimination, monolith and import-cycle demolition, LPT test sharding, slow-test surgery, local-vs-remote cache economics, and toolchain acceleration).
- **`.agents/skills/smithers-ci-review-gates/SKILL.md`:** Turns recurring human code review comments into fast, deterministic, cached CI gates and produces an explicit report pointing to the exact code review issues that will no longer happen.
- **`.smithers/flows/ci-accelerate/flow.mdx`:** Five-phase execution workflow that profiles baseline CI, plans a clean linear commit stack, iterates until >= 10x speedup (or the proven physical floor), and verifies 0 mismatches.
- **`.smithers/flows/ci-review-gates/flow.mdx`:** Mines repo history and configs, wires deterministic cached gates with negative proofs, and updates the review-prevention ledger.
- **`.smithers/flows/ci-verify/flow.mdx`:** Guards initialized files (`smithers-ci init --check`), PR workflow trust boundaries (`smithers-ci inventory`), 0-mismatch replay (`smithers-ci replay`), and Lighthouse scores (`smithers-ci audit`).
- **`.smithers/ci-acceleration.json`:** Deterministic, repo-relative acceleration blueprint and live list of eliminated code review issues.

## User Happiness Contract

Speedups never come at the expense of developer trust:

- Never delete, skip, or weaken tests, strict typechecks, lint rules, security scans, or coverage floors.
- Preserve 0 mismatches and exact test-count / test-name parity on every commit.
- Preserve public APIs and re-exports when extracting packages to cut import cycles.
- Deliver graph refactors as a clean stack of small, buildable, single-concern commits.
- Keep local commands fast, simple, and offline-capable.
- Always propose first with measured numbers before changing what CI checks (moving 60s+ stress tests to opt-in tiers, swapping major toolchains, enabling predictive fast mode, or changing branch protection).

## Pointing Directly to Eliminated Code Review Issues

Every `smithers-ci init` run inspects the repository statically and emits a **Code Review Issues That Will No Longer Happen** report covering:

- Untrusted PR secret leaks and missing `persist-credentials: false` flags.
- Superseded PR runs clogging CI queues without `concurrency: cancel-in-progress`.
- Stale cache false-greens, missing lockfiles, and undeclared file reads.
- Strict TypeScript and unchecked-index regressions.
- Circular dependencies and monolith drift that ruin incremental builds.
- Skipped `.skip`/`.only` tests, flaky `setTimeout`/`sleep` waits, and coverage drops.
- Broken wiki/docs links, stale generated files, and public copy drift.
- Untrusted cache poisoning and agent merge-gate bypasses.

## Related Pages

- [[index]]
- [[incremental-replay]]
- [[lighthouse-backpressure]]
- [[trust-and-isolation]]
- [[mcp-and-one-time-auth]]
