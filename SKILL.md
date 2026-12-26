---
name: smithers-ci
description: Use the Smithers CI Factory simulator and its MCP tools.
---

# Smithers CI Factory simulator

This Factory demo simulates replay targets. Its timings and audit scores describe
the demo. See [the CLI quickstart](https://ci.smithers.sh/docs/getting-started/quickstart)
and [the CLI source](https://github.com/smithersai/smithers/tree/main/packages/ci)
for the published `smithers-ci` package.

To try the simulator, run `bun install --frozen-lockfile` in a checkout of this
repository. Replace `/path/to/factory` below with its absolute path.

```text
  Any Coding Agent (Claude Code / Codex / Cursor / Antigravity)
       |
       +--> Skill Markdown (GET /SKILL.md or npx skills add smithersai/smithers-ci)
       |      |-- skills/smithers-ci/SKILL.md               (this unified entrypoint)
       |      |-- skills/smithers-ci-10x/SKILL.md           (10x+ CI speedup playbook)
       |      +-- skills/smithers-ci-review-gates/SKILL.md  (recurring review -> CI gates)
       |
       +--> Local Stdio MCP (node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp)
       |      +-- 15 read tools over stdin/stdout JSON-RPC 2.0 (zero HTTP server)
       |          Includes repo_tree, repo_read_file, ci_init_plan, live audit_run
       |
       +--> Remote / Local HTTP MCP (/mcp + /smithersai/smithers-ci/mcp)
              +-- Public reads work anonymously
              +-- Scoped writes burn a single-use smo_ token via PKCE S256 -> sms_ lease
              +-- Person-only actions (pr/merge, todo/commit, release/publish, secrets/write)
                  are structurally blocked (-32003)
```

## 1. Companion Skills in This Package

Load the specialized skill that matches the task in front of you:

- **`smithers-ci-10x`** (`skills/smithers-ci-10x/SKILL.md` or `https://smithers-ci-factory.willcory10.workers.dev/skills/smithers-ci-10x/SKILL.md`): Hyper-ambitious 7-layer CI acceleration skill targeting 10x or better speedup while honoring the non-negotiable User Happiness Contract (zero skipped tests, zero loosened strictness, 0-mismatch replay parity, small reviewable commits, propose-first on scope changes).
- **`smithers-ci-review-gates`** (`skills/smithers-ci-review-gates/SKILL.md` or `https://smithers-ci-factory.willcory10.workers.dev/skills/smithers-ci-review-gates/SKILL.md`): Mines real repository history, PR review comments, and workflow configs, turns recurring human review comments into fast deterministic cached CI gates, and emits a concrete "Code Review Issues That Will No Longer Happen" report.

Install all skills into your agent or repository with one command:

```sh
# Install via the Agent Skills CLI
npx skills add smithersai/smithers-ci

# Scaffold skills, .smithers/flows/, and .smithers/ci-acceleration.json in a repo
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init

# Fetch the raw unified skill from the live docs Worker
curl -fsSL https://smithers-ci-factory.willcory10.workers.dev/SKILL.md
```

Live Markdown endpoints embedded in the docs Worker:

- `GET /SKILL.md` and `GET /skill.md` (this unified skill)
- `GET /skills/smithers-ci/SKILL.md`
- `GET /skills/smithers-ci-10x/SKILL.md`
- `GET /skills/smithers-ci-review-gates/SKILL.md`
- `GET /llms.txt` (machine-readable index of skills, MCP endpoints, and architecture wiki)

## 2. Connect Smithers CI as an MCP Server

Choose local stdio when analyzing a repository on disk (gives you 15 read tools with zero HTTP port), or Streamable HTTP when connecting to a shared Smithers Cloud factory.

### Local Stdio MCP (Zero HTTP Server, 15 Read Tools)

Run `node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp` (or `node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp --stdio`) inside any repository directory. It speaks newline-delimited JSON-RPC 2.0 over stdin and stdout (MCP protocol `2025-11-25`) directly against `SmithersCloudMcpServer`.

- **Claude Code:** `claude mcp add smithers-ci -- node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp`
- **Codex:** `codex mcp add smithers-ci -- node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp`
- **Cursor (`.cursor/mcp.json`):**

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

- **Antigravity (`mcp_config.json`):**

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

### Remote Streamable HTTP MCP

Live endpoints:

- Factory Worker MCP: `https://smithers-ci-factory.willcory10.workers.dev/mcp` (and `/smithersai/smithers-ci/mcp`)
- Smithers Cloud MCP: `https://smithers.sh/smithersai/smithers-ci/mcp`
- Local Streamable HTTP MCP: `node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp serve --port 7440`

Quick client setup:

- **Claude Code:** `claude mcp add --transport http smithers-ci https://smithers-ci-factory.willcory10.workers.dev/mcp`
- **Codex:** `codex mcp add smithers-ci --url https://smithers-ci-factory.willcory10.workers.dev/mcp`
- **Cursor (`.cursor/mcp.json`):** `{ "mcpServers": { "smithers-ci": { "url": "https://smithers-ci-factory.willcory10.workers.dev/mcp" } } }`
- **Antigravity (`mcp_config.json`):** `{ "mcpServers": { "smithers-ci": { "serverUrl": "https://smithers-ci-factory.willcory10.workers.dev/mcp" } } }`

## 3. Complete MCP Tool Catalog (21 Tools)

Local HTTP has 21 tools. Stdio has the 15 public reads. The Worker has 18 tools, excluding `repo_tree`, `repo_read_file` and `ci_init_plan`. Only local HTTP supports `audit_run` with artifact storage. The 6 write tools require a scoped bearer lease (`Authorization: Bearer sms_...`) redeemed from a single-use `smo_` token.

| Tool | Required Scope | Arguments | Availability & Purpose |
| --- | --- | --- | --- |
| `repo_tree` | public read | `prefix?` | Local MCP (stdio / `mcp serve`). Lists safe repository paths with symlink and secret exclusions. |
| `repo_read_file` | public read | `path` | Local MCP (stdio / `mcp serve`). Reads a UTF-8 file inside repo root with strict symlink containment and 512 KiB cap. |
| `ci_init_plan` | public read | `targetSpeedupFactor?` | Local MCP (stdio / `mcp serve`). Analyzes repo workflows, lockfiles, and tsconfig for 10x+ acceleration levers and eliminated code review issues. |
| `audit_run` | public read (`artifact:write:*` if `storeArtifacts: true`) | `storeArtifacts?` | Runs the 6-category Lighthouse backpressure audit (live on local MCP, latest snapshot on remote Worker). |
| `artifacts_list` | public read (trusted `artifact:read` for private) | `trustedOnly?` | Lists artifacts stored in the shared Smithers Cloud object store. |
| `artifact_put` | `artifact:write:untrusted` (or `artifact:write:trusted`) | `name`, `content`, `contentType?`, `visibility?` | Uploads a named artifact (`trusted/<sha>/` requires both trusted tier and trusted scope, otherwise isolated under `untrusted/<actor>/<sha>/`). |
| `cache_stats` | public read | none | Inspects shared `/ac`, `/cas`, and artifact storage metrics. |
| `todos_list` | public read | none | Lists the public repository TODO stack. |
| `todo_draft` | `todo:draft` | `title`, `body`, `priority?`, `linkedIssue?` | Drafts a TODO onto the stack. Committing TODOs remains person-only. |
| `issues_list` | public read | none | Lists public repository issues and triage states. |
| `issue_get` | public read | `number` | Reads one issue and its comment thread by number. |
| `issue_create` | `issue:create` | `title`, `body`, `labels?` | Opens a public issue attributed to the agent identity. Policy `smithers:*` labels are stripped. |
| `issue_comment` | `issue:comment` | `number`, `body` | Appends an agent-attributed comment to an existing issue. |
| `pulls_list` | public read | none | Lists pull requests with trust tier, Lighthouse score, and merge gate status. |
| `pull_draft` | `pr:draft` | `title`, `body`, `branch`, `baseBranch?`, `changesetIds?` | Drafts a pull request linked to stacked changesets. Merging remains person-only. |
| `changesets_stack_list` | public read | none | Lists the linear stack of changesets with parent links and trust status. |
| `changeset_propose` | `changeset:propose` | `title`, `branch`, `parentId?`, `diffSummary` | Proposes a new stacked changeset onto the repository stack. |
| `wiki_search` | public read | `query?` | Searches the Obsidian-compatible repository wiki pages, outgoing links, and backlinks. |
| `wiki_read` | public read | `slug` | Reads one wiki page by slug with its outgoing links and backlinks. |
| `mythical_history_outline` | public read | `query?` | Reads deterministic Mythical History epics, linear commits, folded real SHAs, and manifest. |
| `trust_policy_explain` | public read | none | Explains the caller's verified trust tier, cache and gate capabilities, person-only actions, and root-input tracing table. |

## 4. Core CLI Commands

When running directly in a shell or sandbox, use the `smithers-ci` CLI:

```sh
# 1. Inspect CI workflows and preview 10x+ plan + eliminated code review issues (read-only)
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init --print
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs inventory --json

# 2. Scaffold skills, Smithers flows, and .smithers/ci-acceleration.json (idempotent)
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init --agents all --target-speedup 10
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init --agents all --target-speedup 10 --check

# 3. Run incremental replay and 6-category Lighthouse backpressure audit
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs replay --json
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs audit --out .smithers/reports

# 4. Run local MCP (stdio or Streamable HTTP)
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs mcp serve --port 7440 --mint-bootstrap

# 5. Demonstrate the file format only. No server can redeem this sample.
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs auth mint --demo \
  --subject sandbox:cfbox-01 \
  --tier trusted:sandbox \
  --ttl 300 \
  --out .smithers/tokens/bootstrap.token

# 6. Verify repository docs, home manifest, history, and object store stats
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs wiki check
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs home check
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs history verify
node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs store stats
```

## 5. One-Time `smo_` Auth & Execution Trust Boundaries

Never pass long-lived API keys into sandboxes or pass secrets on `argv`. Smithers CI uses single-use bootstrap tokens and fail-closed trust tiers:

1. **Discover OAuth metadata:**
   - `GET /.well-known/oauth-protected-resource` (RFC 9728)
   - `GET /.well-known/oauth-authorization-server` (RFC 8414, PKCE `S256`)
2. **Mint a single-use `smo_<64hex>` token:**
   - Stored strictly as a SHA-256 digest with short TTL (default 300s).
   - For a local server use `mcp serve --mint-bootstrap`. Keep the issuing process running, keep its output private and use the printed loopback exchange URL.
   - Public browser or unverified callers are always capped at `untrusted:community` and privileged scopes (`cache:write`, `artifact:write:trusted`, `gate:satisfy`) are stripped automatically.
3. **Redeem once atomically:**
   - `POST /smithersai/smithers-ci/mcp/exchange` with `{ "token": "smo_...", "pkceVerifier": "..." }`.
   - First redemption burns the `smo_` token and returns a scoped `sms_<64hex>` session lease. Any replay returns `401 already_redeemed`.
4. **Hard trust and person-only boundaries:**
   - Three trust tiers: `untrusted:community` (warm read-only cache hits, isolated `untrusted/` artifacts, preview-only audits), `trusted:sandbox`, and `trusted:maintainer`.
   - Local CLI `audit` and `replay` default to `untrusted:community` and refuse self-signed elevation without an external trust-receipt verifier.
   - Four person-only actions (`pr/merge`, `todo/commit`, `release/publish`, `secrets/write`) are never callable by agents and always return JSON-RPC error `-32003`.

## 6. Recommended Agent Workflow

1. Start by calling `ci_init_plan` over local stdio MCP (or running `node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init --print` and `node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs inventory --json`).
2. Follow `skills/smithers-ci-10x/SKILL.md` to measure baseline timings, remove cache busters, break monoliths and import cycles, shard slow suites, and verify 0-mismatch replay.
3. Follow `skills/smithers-ci-review-gates/SKILL.md` to turn recurring human code review catches into fast cached CI gates and emit the eliminated review issues report.
4. Run `audit_run` (or `node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs audit`) and `node --experimental-strip-types /path/to/factory/bin/smithers-ci.mjs init --check` before handing off to a human reviewer. Never approve or merge as an agent.
