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

1. Runs `bun run full-check` and reports the audit preview. A successful job can still show an unsatisfied gate.
2. Stages the audit reports, history manifest, UI and package for GitHub Actions artifact upload.
3. Deploys the Factory UI, wiki and MCP Worker when the Cloudflare job is enabled and configured.
4. Uses the simulator audit and history for a GitHub demo release on a `v*` tag.

Keep this package private. Only [the monorepo release flow](https://github.com/smithersai/smithers/actions/workflows/release.yml) publishes `smithers-ci` to npm.
