# Smithers CI Factory simulator

This Factory demo simulates replay targets. Its timings and audit scores describe
the demo. See [the CLI quickstart](https://ci.smithers.sh/docs/getting-started/quickstart)
and [the CLI source](https://github.com/smithersai/smithers/tree/main/packages/ci)
for the published `smithers-ci` package.

To try the simulator, run `bun install --frozen-lockfile` in a checkout of this
repository. Replace `/path/to/factory` below with its absolute path.

```text
  Maintainer / Contributor / Viewer  -->  smithers.sh/smithersai/smithers-ci
  BYOA Agent (Claude / Codex / AGY)  -->  Cloud MCP (/mcp + single-use smo_)
                                                |
                                                v
                                     Execution Trust Policy
                     +--------------------------+--------------------------+
                     |                                                     |
        Trusted Sandbox / Maintainer                           Untrusted Community Run
        build.smithers.sh R/W + Gates                          Warm Read-Only Cache Hits
        trusted/<sha>/ + Auto Release                          untrusted/<actor>/<sha>/
```

## How Smithers CI fits in the Smithers ecosystem

Smithers CI is the general-purpose incremental CI, replay, and backpressure layer of the [Smithers ecosystem](https://smithers.sh) (`smithersai/*`):

- **Smithers ([smithers.sh](https://smithers.sh), `smithersai/smithers`):** Core durable TypeScript and VibeLang workflow engine, build-system cache graph (`smthrs` CLI, `WORKSPACE.ts`, `PACKAGE.ts`), approvals, and Cloud MCP. Smithers CI decomposes existing GitHub Actions workflows into cached Smithers targets and grades every commit with a Lighthouse backpressure report.
- **Smithers Action ([`smithersai/action`](https://github.com/smithersai/action)):** Official GitHub Action that delegates GitHub CI jobs to Smithers Cloud workflows and mirrors verified run verdicts back into GitHub status checks.
- **VibeLang ([vibelang.sh](https://vibelang.sh), `smithersai/vibelang`) & Hub ([`smithersai/hub`](https://github.com/smithersai/hub)):** Power the domain language layer for `.vibe` workflows and the Layer 1 content-addressed VCS and sandbox storage substrate underneath Smithers Cloud.
## Use Purely as an Agent Skill or MCP Server

You can use Smithers CI directly from Claude Code, Codex CLI, Cursor, or Antigravity as plain Markdown **Agent Skills** or over **local stdio / remote Streamable HTTP MCP**.

### Install the Agent Skills

```sh
# Install all 3 skills (smithers-ci, smithers-ci-10x, smithers-ci-review-gates)
npx skills add smithersai/smithers-ci

# Or fetch raw Markdown directly from the live Factory Worker
curl -fsSL https://smithers-ci-factory.willcory10.workers.dev/SKILL.md
curl -fsSL https://smithers-ci-factory.willcory10.workers.dev/skills/smithers-ci-10x/SKILL.md
curl -fsSL https://smithers-ci-factory.willcory10.workers.dev/skills/smithers-ci-review-gates/SKILL.md
```

### Connect local stdio MCP

Run 15 public read tools over stdin/stdout JSON-RPC 2.0 in any local repository with zero HTTP server (`repo_tree`, `repo_read_file`, `ci_init_plan`, live `audit_run`, wiki, history, trust policy):

- **Claude Code:** `claude mcp add smithers-ci -- node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp`
- **Codex CLI:** `codex mcp add smithers-ci -- node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp`
- **Cursor (`.cursor/mcp.json`) / Antigravity (`mcp_config.json`):**
  ```json
  {
    "mcpServers": {
      "smithers-ci": {
        "command": "node",
        "args": ["--experimental-strip-types", "/path/to/factory/bin/smithers-ci.mjs", "mcp"]
      }
    }
  }
  ```

### Connect Remote Streamable HTTP MCP

- **Factory Worker endpoint:** `https://smithers-ci-factory.willcory10.workers.dev/mcp` (and `/smithersai/smithers-ci/mcp`)
- **Claude Code:** `claude mcp add --transport http smithers-ci https://smithers-ci-factory.willcory10.workers.dev/mcp`
- **Codex CLI:** `codex mcp add smithers-ci --url https://smithers-ci-factory.willcory10.workers.dev/mcp`

The Worker has 18 tools. It serves a precomputed audit, and filesystem reads and initialization planning require a local checkout. Local HTTP supports all 21 tools including scoped writes. Restart the local server after changing revision or history.

See [`SKILL.md`](./SKILL.md) for the complete 21-tool catalog, `smo_` PKCE auth flow, and person-only boundaries.

## Simulator quickstart

```sh
# Initialize 10x+ CI acceleration skills, workflows, and review-gate plan in any repo
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init

# Preview the 10x+ brief and code review issues eliminated without writing files
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init --print

# Install dependencies and run strict checks
bun install
bun run fast-check

# Verify initialized skills, workflows, and acceleration plan
bun run init:check

# Inventory GitHub Actions workflows and simulate incremental replay
bun run inventory
bun run replay

# Run the 6-category Lighthouse backpressure audit
bun run audit

# Run an untrusted community preview (isolated)
bun run audit:untrusted

# Run performance benchmarks (warmup + p50/p95/p99 + ops/sec)
bun run bench -- --smoke
bun run bench

# Verify the Lean 4 formal specification (26 in-repo theorems, 0 sorry, 0 custom axioms)
bun run formal:check

# Start a loopback server that issues and redeems its own bootstrap
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp serve --mint-bootstrap

# Start the local Cloud MCP server or UI
bun run mcp:serve
bun run dev:ui
```

Keep the issuing process running and exchange the bootstrap at the loopback URL it prints. Keep its output private. Standalone `auth mint --demo` only demonstrates issuance and file formatting. Its output cannot be redeemed. For an explicitly local browser simulation, open `/factory?preview=1` or `/mcp?preview=1`. Live writes require confirmation from the Worker.

Audit JSON and HTML share one store transaction. The `--out` directory holds a separate export. On a verified checkout, `store prune-audits` removes the current local actor's untrusted audit pairs for other revisions. Keep any needed reports before pruning. All local clients sharing a store should be upgraded together.

### Generated snapshot

The Factory UI and the worker read `app/src/data/generatedSnapshot.ts`. That module, and the three files under `app/public/`, are generated from an untrusted audit of your checkout and are ignored by version control. Only the shape, `app/src/data/FactorySnapshot.ts`, is tracked.

`bun run typecheck`, `bun run test`, `bun run dev:ui`, and `bun run build:ui` each run `bun run snapshot:generate` first, so a fresh checkout needs no extra step. Generating the snapshot never changes the working copy, so the next `bun run audit` reports the same commit and the same clean state.

### UI size limits

Run `bun run build:ui` to regenerate the snapshot, build the production UI and check its size. CI runs this through `bun run full-check`. To inspect an existing build, run `node scripts/ui-size.ts` from the repository root.

| Files in `dist/ui` | Raw byte limit | Gzip byte limit |
| --- | ---: | ---: |
| JavaScript, including lazy chunks | 400,000 | 118,000 |
| CSS | 14,000 | 3,900 |
| HTML, including the generated audit report | 48,000 | 9,500 |

The check adds up each file's byte length and its separate Node gzip size. It requires a nonempty `index.html` and output in all three groups. It excludes source maps, images, JSON and text. These totals cover the build, including pages and chunks a visitor might never request. Snapshot content can change between checkouts.

If a limit fails, compare the output against the parent revision with the same Node version. Check whether generated data, a dependency or a new chunk explains the change. When an intentional increase merits a new limit, record both measurements and update the table and `scripts/ui-size.ts` together.

## Core Architecture

- **10x+ CI Initialization, Skills & Workflows (`src/init/InitEngine.ts` + `skills/`):** `node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init` inspects any repository statically, installs the `smithers-ci-10x` and `smithers-ci-review-gates` skills alongside `.smithers/flows/ci-accelerate`, `ci-review-gates`, and `ci-verify`, targets **10x or better** CI speedup under a strict User Happiness Contract, and points directly to recurring code review issues that will no longer happen.
- **Shared Smithers Cloud Object Store (`src/store/ObjectStore.ts`):** Content-addressed `/ac` and `/cas` remote cache (`https://build.smithers.sh`) plus R2 artifact storage (`http://artifacts.smithers.internal`). Every read verifies SHA-256 integrity.
- **Three-Tier Execution Trust (`src/trust/ExecutionTrust.ts`):** Accepts gate-clearing results and shared cache writes only from verified maintainers (`roninjin10`) or attested Smithers sandboxes (`cfbox-*`, `gate-*`, `nyc-01-*`, `nyc-02-*`). Community contributors are actively encouraged to run untrusted checks locally and on PRs with full warm-cache reads, while structurally prevented from poisoning the cache or skipping gates.
- **Lighthouse Backpressure Audit (`src/audit/AuditEngine.ts` + `LighthouseHtml.ts`):** Grades every run from 0 to 100 across six weighted categories (Correctness, Cache & Speed, Security & Trust, Formal & Fuzz Assurance, Wiki & Docs Freshness, and Release & Cloud Readiness) with animated SVG gauges, timing waterfalls, and root-input tracing.
- **Authenticated Cloud MCP & One-Time Sandbox Auth (`src/auth/OneTimeToken.ts` + `src/mcp/McpServer.ts`):** Exposes 21 local Streamable HTTP MCP tools for 10x CI init planning, artifacts, TODOs, issues, PRs, stacked changesets, wiki, and mythical history. Mints single-use `smo_` tokens stored strictly as SHA-256 digests with PKCE S256 and hard person-only boundaries.
- **Personalized Coding Factory UI (`app/` + `.smithers/home.json`):** Tailored as a product manager for Maintainers, Contributors (anyone with at least 1 contribution), and Viewers.
- **Obsidian Wiki & Mythical History (`wiki/` + `history/`):** Ten visual-first wiki pages with verified backlinks plus a deterministic linear Mythical History folding real commits.
- **Lean 4 Formal Verification (`formal/SmithersCiFormal.lean`):** 26 machine-checked Lean 4.32.0 theorems (`bun run formal:check` / `cd formal && lake build`, zero `sorry`, zero custom axioms) proving untrusted pull-request trigger isolation (no privileged secrets or cache-write grants on `pull_request` / `pull_request_target`, universal `persist-credentials: false` on every `actions/checkout` step, and fail-closed `ExecutionTrust` downgrade).
- **Reproducible Benchmarks (`bench/run.ts`):** Measures `WorkflowInventory` YAML parsing and security auditing, content-addressed cache-key hashing and CAS verification, warm incremental replay diffing, and `FactoryHubDO` `wiki_search` throughput with warmup, p50/p95/p99 latency, and ops/sec (`bun run bench`, `bun run bench -- --smoke`, `bun run bench -- --json`).

## Documentation

- [Architecture Wiki](wiki/index.md)
- [10x+ CI Acceleration Skills, Workflows, and Review Gates](wiki/ci-acceleration-and-review-gates.md)
- [Execution Trust & Isolation](wiki/trust-and-isolation.md)
- [Lighthouse Backpressure Audit](wiki/lighthouse-backpressure.md)
- [Cloud MCP & One-Time Auth](wiki/mcp-and-one-time-auth.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Maintainer Guide](MAINTAINERS.md)

## Check the npm package

The tarball includes the compiled CLI and library. The UI ships separately with the Worker. Run `bun install --frozen-lockfile` and `bun run check:package` to build and test the tarball in `dist/npm/`. The check installs it in a fresh project, verifies each public export and its declarations, and runs CLI help and inventory. It also runs the wiki, history and home checks in that project, which has none of those files, and runs the bin straight from the unpacked tarball. Add `--offline` to `node scripts/check-package.mjs` to install from the npm cache.

## Check replay accounting

Run these commands after installing dependencies and the Lean toolchain pinned in `verify/lean`.

```sh
(cd verify/lean && lake build)
verify/lean/.lake/build/bin/Oracle replay | diff -u verify/replay-flags.txt -
PROPERTY_SEED=20261224 PROPERTY_CASES=32 bun run test -- ReplayEngine.property.test.ts
```

Lean proves that hits and misses partition any list of outcomes, written and blocked entries partition misses, and mismatches never exceed hits or occur with parity disabled. The diff should be empty. The property test uses those same 20 flag rows to check production replay against temporary stores, including differing payloads and nonzero exit codes. The proof assumes the cache outcomes and write policy as inputs. Runtime tests check how the engine classifies and reports them.

To replay a failing random case, keep the printed seed and replace `PROPERTY_CASES` with `PROPERTY_CASE` set to its zero-based index. Fixed examples always run first.

## Verification and replay measurements

Both benchmark commands require cold writes for every default target and a successful parity check for every warm hit. The factory hub benchmark compares ordered page slugs with local wiki search results computed before timing. Each query must match at least one page. If the snapshot is stale, run `bun run snapshot:generate` before rerunning `bun run bench -- --smoke`.

Cloudflare Linux sample from the verification run on December 6, 2026. Timings measure local object-store replay with alternating fresh and populated stores. They exclude target execution and network latency.

| Check | Command | Observed result |
| --- | --- | --- |
| Application and package | `bun run full-check` | 74 tests passed in 18 files. The consumer check verified 11 public imports. |
| Lean policy and TypeScript oracle | `bash verify/check.sh` | 4,096 generated cases passed |
| SMT and source drift | `python3 verify/smt/run_smt_suite.py --check` | Both models had witnesses and no counterexamples. The suite rejected a modified trust module. |
| Safety inventory | `python3 scripts/check-safety-audit.py` | 53 reviewed file hashes matched [SAFETY.md](SAFETY.md) |
| Cold replay | `node verify/bench.ts` | Median 1.993 ms, p95 2.683 ms, p99 3.079 ms, IQR 0.417 ms |
| Warm replay | `node verify/bench.ts` | Median 1.178 ms, p95 1.838 ms, p99 2.116 ms, IQR 0.306 ms |

The Lean cache theorem assumes a collision-free hash on canonical input records. The dependency check validates the rank order in PACKAGE.ts. The oracle compares write permissions after claim verification. Run `bun run full-check` for the application tests and packaging checks.

## Checking the documented behavior

In an empty project, `init --print` and `init --dry-run` leave the directory empty.
The CLI tests check that `init --check` fails there and succeeds after `init` writes the skills and workflows.
Asking for `init --force --help` preserves a hand-written workflow.

After installing dependencies, run `bun run full-check` from the repository root.

See [consumer-project.test.ts](src/cli/consumer-project.test.ts).
Update this page in the same change as a [linked test](.smithers/doc-tests.json).
