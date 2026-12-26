# Maintainer Guide

Maintainers (`roninjin10`) operate the public Smithers Cloud factory, certify trusted sandbox runs, mint one-time sandbox tokens, and merge stacked changesets to trigger automated docs publishing and releases.

```mermaid
flowchart LR
  Triage["Review Public TODOs & PRs"] --> Mint["Mint One-Time smo_ Token for Sandbox"]
  Mint --> Certify["Controlled Sandbox Runs Trusted Lighthouse Audit (>= 90)"]
  Certify --> Merge["Maintainer Merges in Person (pr/merge)"]
  Merge --> Auto["GitHub Mirror Auto-Deploys Docs, Wiki, UI & Releases"]
```

## Minting One-Time Sandbox Authentication

Never hand long-lived credentials to a container or external agent. Mint a single-use `smo_` token that burns atomically on first exchange:

```sh
node --experimental-strip-types bin/smithers-ci.mjs mcp serve --mint-bootstrap --subject sandbox:cfbox-01
```

Keep this loopback server running and use the printed exchange URL. Keep bootstrap output private. The separate `auth mint --demo` command produces non-redeemable samples. Person-only actions (`pr/merge`, `todo/commit`, `release/publish`, `secrets/write`) are stripped automatically at mint time and refused with JSON-RPC code `-32003` at runtime.

## Automated Mirror Releases

Merging on Smithers Cloud pushes to GitHub `main`, which triggers `.github/workflows/smithers-mirror-release.yml`:

1. Runs `bun run full-check` with trusted cache credentials.
2. Uploads the Lighthouse Backpressure Audit report to GitHub Actions and the shared object store.
3. Builds and deploys the personalized Factory UI, Obsidian wiki, and Cloud MCP Worker to Cloudflare.
4. Attaches the simulator audit and history to a GitHub Release for a `v*` tag.

Keep this package private. Only [the monorepo release flow](https://github.com/smithersai/smithers/actions/workflows/release.yml) publishes `smithers-ci` to npm.
