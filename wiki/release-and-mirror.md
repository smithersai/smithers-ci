---
title: GitHub Mirror, Automated Releases, and Docs Publishing
summary: How merging on Smithers Cloud mirrors to GitHub main and triggers simulator checks, optional deployments and GitHub demo releases.
owner: smithers-ci
---

# GitHub Mirror, Automated Releases, and Docs Publishing

```mermaid
flowchart LR
  Merge["Maintainer Merges on smithers.sh"] --> Mirror["Mirror Push to github.com/smithersai/smithers-ci main"]
  Mirror --> Gate["Full checks and audit preview"]
  Gate --> Docs["Build & Deploy Factory UI + Wiki + Docs (ci.smithers.sh)"]
  Gate --> History["Verify history and export manifest"]
  Gate --> Release["Tagged GitHub demo release"]
```

Smithers Cloud is the home where TODOs, stacked changesets, Lighthouse backpressure audits, and agent workflows live publicly. GitHub remains a first-class synchronized mirror so every open-source user and package consumer gets seamless updates.

## Automated Post-Merge Pipeline

1. On pushes to `main` and `v*` tags, `.github/workflows/smithers-mirror-release.yml` runs `bun run full-check` and a benchmark smoke test. It reports the audit score and gate status. A successful preview can have an unsatisfied gate.
2. History verification exports the manifest from the existing seed. Folding real commits is a separate operation.
3. The workflow requests a bundle containing the reports, UI, package and history. Cloudflare deployment depends on configuration.
4. The tag job creates a GitHub demo release with the reports and history manifest. This private simulator checks the tarball in a consumer project. The published CLI comes from the monorepo.

## Community Pull Requests

Pull requests from forks trigger `.github/workflows/untrusted-pr-check.yml`, which never accesses write tokens or deploy secrets. It runs with read-only cache access, labels its audit report `UNTRUSTED COMMUNITY`, and invites a maintainer to run a controlled sandbox verification before merging.

## Related Pages

- [[trust-and-isolation]]
- [[shared-object-store]]
- [[lighthouse-backpressure]]
- [[index]]
