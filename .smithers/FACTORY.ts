/**
 * The coding factory that develops smithersai/smithers-ci on Smithers Cloud
 * (https://smithers.sh/smithersai/smithers-ci), mirroring to GitHub
 * (https://github.com/smithersai/smithers-ci).
 *
 * Projected into .smithers/factory.json and .smithers/home.json.
 */
export const factory = {
  summary:
    "Smithers CI Factory simulator for incremental replay, Lighthouse previews, Cloud MCP, the wiki and Mythical History.",
  maintainers: ["roninjin10"],
  mcpEndpoint: "https://smithers.sh/smithersai/smithers-ci/mcp",
  objectStore: "https://build.smithers.sh",
  trustPolicy: {
    trustedTiers: ["trusted:maintainer", "trusted:sandbox"],
    encourageUntrustedCommunityRuns: true,
    untrustedCanReadCache: true,
    untrustedCanWriteCache: false,
    untrustedCanSatisfyGates: false,
    personOnlyActions: [
      "pr/merge",
      "todo/commit",
      "todo/drop",
      "release/publish",
      "secrets/write",
      "policy/update",
      "maintainer/add"
    ]
  },
  mirror: {
    source: "https://smithers.sh/smithersai/smithers-ci",
    github: "https://github.com/smithersai/smithers-ci",
    onMergeToMain: ["ci", "docs-publish"]
  },
  flows: [
    {
      id: "ci",
      path: ".smithers/flows/ci/flow.ts",
      featured: true,
      summary: "Run fast-check, validate the wiki, home page and history, and generate a Lighthouse preview."
    },
    {
      id: "audit",
      path: ".smithers/flows/audit/flow.ts",
      featured: true,
      summary: "Generate a six-category Lighthouse preview in the local object store."
    },
    {
      id: "release",
      path: ".smithers/flows/release/flow.ts",
      featured: true,
      summary: "Run full-check and inspect the simulator package with an npm pack dry run."
    },
    {
      id: "docs-publish",
      path: ".smithers/flows/docs-publish/flow.ts",
      featured: true,
      summary: "Validate the wiki, history and home page, then build the Factory UI."
    },
    {
      id: "wiki",
      path: ".smithers/flows/wiki/flow.ts",
      featured: true,
      summary: "Check wiki freshness, verify zero broken wikilinks and visual-first diagrams, and update llms.txt."
    },
    {
      id: "mythical-history",
      path: ".smithers/flows/mythical-history/flow.ts",
      featured: true,
      summary: "Verify the existing history and export its deterministic manifest."
    },
    {
      id: "pr-triage",
      path: ".smithers/flows/pr-triage/flow.mdx",
      featured: true,
      summary: "Triage pull requests from diff and untrusted preview receipts without running untrusted code on maintainer hosts."
    },
    {
      id: "untrusted-replay",
      path: ".smithers/flows/untrusted-replay/flow.mdx",
      featured: true,
      summary: "Simulate cache reuse and run an untrusted audit in an isolated Cloudflare Sandbox."
    },
    {
      id: "ci-accelerate",
      path: ".smithers/flows/ci-accelerate/flow.mdx",
      featured: true,
      summary: "Drive a 10x or better CI acceleration campaign while preserving 0 mismatches and strict user-happiness guardrails."
    },
    {
      id: "ci-review-gates",
      path: ".smithers/flows/ci-review-gates/flow.mdx",
      featured: true,
      summary: "Convert recurring human code review catches into fast cached CI gates and report the exact review issues eliminated."
    },
    {
      id: "ci-verify",
      path: ".smithers/flows/ci-verify/flow.mdx",
      featured: true,
      summary: "Verify initialized skills and workflows, untrusted PR security boundaries, 0-mismatch replay, and Lighthouse backpressure scores."
    },
    {
      id: "gardening",
      path: ".smithers/workflows/gardening.ts",
      featured: true,
      summary: "Daily repository gardening: verify prompt, fast-check, WorkflowInventory audit, init/wiki/home/history parity, and Lighthouse audit."
    },
    {
      id: "security-audit",
      path: ".smithers/workflows/security-audit.ts",
      featured: true,
      summary: "Daily WorkflowInventory untrusted-PR security audit and full-check (typecheck, tests, UI build, tarball smoke)."
    }
  ]
} as const
