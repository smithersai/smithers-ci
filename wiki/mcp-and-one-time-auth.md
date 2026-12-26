---
title: Cloud MCP Server and One-Time Sandbox Auth
summary: Bring-Your-Own-Agent Streamable HTTP MCP server with OAuth 2.1 PKCE discovery and single-use smo_ sandbox bootstrap tokens.
owner: smithers-ci
---

# Cloud MCP Server and One-Time Sandbox Auth

```mermaid
sequenceDiagram
  participant Maintainer as Maintainer / Control Plane
  participant Sandbox as Sandbox or External Agent
  participant MCP as Cloud MCP (smithers.sh/smithersai/smithers-ci/mcp)
  Maintainer->>Sandbox: Print single-use smo_<64hex> token (mode-600 file, TTL 300s)
  Sandbox->>MCP: POST /mcp/exchange { token, pkceVerifier }
  MCP-->>Sandbox: Burn smo_ atomically -> return scoped sms_<64hex> lease
  Sandbox->>MCP: POST /mcp (Bearer sms_...) -> artifacts, todos, issues, prs, changesets
```

Every coding agent (Claude Code, Codex, Antigravity, Cursor) can interact with `smithers-ci` in three ways:

1. **Agent Skills (raw Markdown):** Install all three skills (`smithers-ci`, `smithers-ci-10x`, `smithers-ci-review-gates`) via `npx skills add smithersai/smithers-ci`, or fetch directly from the Factory Worker at `/SKILL.md`, `/skills/smithers-ci/SKILL.md`, `/skills/smithers-ci-10x/SKILL.md`, and `/skills/smithers-ci-review-gates/SKILL.md`.
2. **Local Stdio MCP (`smithers-ci mcp`):** Zero-HTTP-port JSON-RPC 2.0 server over stdin/stdout exposing 15 read tools directly against the current repository (`repo_tree`, `repo_read_file`, `ci_init_plan`, live `audit_run`, wiki, history, and trust policy).
3. **Remote Streamable HTTP MCP:** Public endpoint at `https://smithers.sh/smithersai/smithers-ci/mcp` and `https://smithers-ci-factory.willcory10.workers.dev/mcp` with 18 tools. Local `smithers-ci mcp serve --port 7440` supports all 21 tools and scoped audit storage.

## One-Time-Use Authentication for Sandboxes

Long-lived static API keys leak easily inside ephemeral containers. Instead, Smithers Cloud prints a **single-use, scope-attenuated bootstrap token** (`smo_<64hex>`) for every sandbox or agent session:

- **Stored as SHA-256 digest only:** Raw tokens never touch persistent storage, audit tables, or logs.
- **Atomic burn on redemption:** The first exchange marks `redeemedAt` before issuing a short-lived `sms_` session lease. Any replay returns `already_redeemed`.
- **Automatic scope intersection:** Requesting `cache:write` on an `untrusted:community` token or requesting any person-only action (`pr/merge`, `todo/commit`, `release/publish`, `secrets/write`) automatically strips those scopes at mint time.
- **Local handoff** uses `smithers-ci mcp serve --mint-bootstrap`. Exchange at the printed address while that same process is running. Keep its output private. Standalone `auth mint --demo` is a non-redeemable example.

## Related Pages

- [[trust-and-isolation]]
- [[shared-object-store]]
- [[release-and-mirror]]
- [[index]]
