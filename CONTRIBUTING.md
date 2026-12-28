# Contributing to Smithers CI

We welcome public contributions on [smithers.sh/smithersai/smithers-ci](https://smithers.sh/smithersai/smithers-ci) and our GitHub mirror at [github.com/smithersai/smithers-ci](https://github.com/smithersai/smithers-ci).

```mermaid
flowchart LR
  Fork["1. Run Untrusted Locally (Warm Cache Reads!)"] --> Preview["2. Inspect Lighthouse Preview Score"]
  Preview --> PR["3. Open Focused PR / Stacked Changeset"]
  PR --> Verify["4. Controlled Sandbox or Maintainer Certifies Gate"]
  Verify --> Credit["5. Maintainer Merges Under Your Name -> Unlock Contributor View"]
```

## Untrusted Community Runs Are Encouraged

You do not need special credentials to test, replay, or audit changes.

```sh
bun install
bun run fast-check
bun run audit:untrusted
```

`bun run fast-check` starts with the same two measurements as the hosted
Uphill workflow. Run `bun run measure` alone with Bash, Python 3 and Node
26.15.1 or newer. Expect both `audit SAFETY.md pass` and `dag PACKAGE.ts pass`.
For a stale inventory, review each reported change and its tests before
updating the corresponding row in `SAFETY.md`. For a graph failure, check
the named dependency and its rank in `verify/graph.ts`. Both measurements
run even when one fails. Either failure stops the local check before compilation.

- **Fast warm cache reads:** Community runs read trusted cache hits from `https://build.smithers.sh`.
- **Safe isolation by construction:** Untrusted runs store artifacts in `untrusted/<actor>/<sha>/` and cannot write to the shared cache or satisfy merge gates.
- **Contributor personalization:** As soon as your first commit, pull request, or accepted issue lands (`contributions >= 1`), the Smithers CI factory automatically upgrades your workspace from Viewer to Contributor.

## Bring Your Own Agent via Cloud MCP

Connect Claude Code, Codex, Antigravity, or Cursor to:

```text
https://smithers.sh/smithersai/smithers-ci/mcp
```

Agents can inspect the repo, run Lighthouse previews, search the wiki, read Mythical History, draft TODOs, open issues, and propose stacked changesets. People review and merge. Agents never approve or merge.
