# Daily Gardening Prompt - `smithersai/smithers-ci`

Run a thorough, maintainer-grade daily gardening pass on `smithersai/smithers-ci`. Act as an owner of the repository: verify every claim against live code and tests, land small high-signal improvements cleanly on `main` via isolated `jj` workspaces (never touch default `@` or invoke `git` directly), and clearly flag blockers that need human judgment.

## 1. Dead Code, Stray Artifacts & Loose Ends
- Audit `src/`, `worker/`, `app/`, `scripts/`, and `.smithers/` for unused exports, stale snapshot artifacts, dead helpers, and CLI `--help` drift.
- Keep `src/index.ts` root barrel exports aligned with every subpath export in `package.json` and verify `bun run check:package` (tarball install + 11-entrypoint smoke test).
- Ensure `.smithers/reports` and `.smithers/object-store` remain untracked and clean.

## 2. Unblocked Open Issues & Pull Requests
- Respect `AGENTS.md`: never approve or merge pull requests autonomously; triage open PRs with factual status reports.
- Track active work items:
  - **PR #7 (`Consolidate incremental CI, Build packages, and the Bazel site`)**: Track merge conflicts against `main`, `build-cli` 100% coverage gate gaps, `ci-program`/`replay` failures, and coordinated `1.0.0-rc.24` publication with `smithersai/smithers`.
  - **Version split**: Keep npm `staging` (`1.0.0-rc.23`) vs `main` (`1.0.0-rc.20`) and downstream `smithersai/smithers-ci-example` parity in view.

## 3. Strict Docs, Wiki, Home & History Parity
- Run `bun run init:check`, `bun run wiki:check`, `bun run home:check`, `bun run history:verify`, and `bun run audit`.
- Verify zero broken `[[wikilinks]]`, visual-first diagrams across `wiki/`, zero em dashes in public prose, and exact parity between `skills/` and `.agents/skills/`.
- Keep `README.md`, `CONTRIBUTING.md`, `MAINTAINERS.md`, and `bin/smithers-ci.mjs --help` strictly in sync with `src/cli/main.ts`.

## 4. Tests, Replay Determinism & Security Hardening
- Run `bun run full-check` (typecheck, Vitest suite, init/wiki/home/history/audit checks, Vite UI build, npm tarball `check:package`).
- Run `bun run inventory` (`WorkflowInventory` untrusted-PR audit) asserting `0 security findings` and `untrustedSafe: true`.
- Add regression and property tests for YAML workflow parsing (`src/ci/WorkflowInventory.ts`), action-cache replay parity (`src/ci/ReplayEngine.ts`), CLI flag validation, and Worker `FactoryHubDO` search parity.

## 5. Graduated Deterministic Smithers Cloud Crons
The following recurring checks have already graduated into deterministic Smithers Cloud workflows in `.smithers/workflows/` (registered in `.smithers/factory.json`):
- **`gardening`** (`10 8 * * *` America/Los_Angeles + manual): Daily gardening verification (prompt check, `bun run fast-check`, `init:check`, `wiki:check`, `home:check`, `history:verify`, `inventory`, and `audit`).
- **`security-audit`** (`55 5 * * *` America/Los_Angeles + manual): Runs `WorkflowInventory` untrusted-PR security audit (`bun run inventory --json` + `bun run inventory`) and `bun run full-check`.
- **`audit`** (`0 6 * * *` America/Los_Angeles + manual): Daily 6-category Lighthouse backpressure audit report.

## 6. Report & Flag Blockers
End every gardening run with:
1. Exact pushed commit SHAs and full verification output (`bun run full-check` + `bun run inventory`).
2. PRs/issues triaged with factual evidence.
3. Major blockers (such as PR #7 consolidation or release cutover) clearly flagged for Will.
