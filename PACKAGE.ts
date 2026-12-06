// Smithers 1.0 incremental build graph for smithersai/smithers-ci.
// Stratifies fast-check (seconds), medium-check (audit + wiki + home + history),
// and full-check (UI build + full bundle) so unchanged targets replay from
// https://build.smithers.sh without rerunning.
export const Package = {
  name: "smithers-ci",
  targets: {
    typecheck: {
      kind: "check",
      command: "bun run typecheck",
      inputs: ["tsconfig.json", "src/**/*.ts", "bench/**/*.ts", "app/src/**/*.{ts,tsx}", "worker/**/*.ts", "scripts/**/*.ts"]
    },
    test: {
      kind: "test",
      command: "bun run test",
      inputs: [
        ".gitignore", ".github/workflows/*.yml", ".smithers/*.json", ".smithers/WORKSPACE.ts",
        "PACKAGE.ts", "package.json", "tsconfig.json", "vitest.config.ts", "README.md", "CONTRIBUTING.md", "MAINTAINERS.md",
        "bin/smithers-ci.mjs", "src/**/*.ts", "worker/**/*.ts", "scripts/**/*.ts", "app/src/**/*.{ts,tsx}", "wiki/**/*", "history/**/*.json"
      ]
    },
    wikiCheck: {
      kind: "docs",
      command: "bun run wiki:check",
      inputs: ["wiki/**/*.md", "src/wiki/WikiEngine.ts", ".smithers/coding-project.json"]
    },
    homeCheck: {
      kind: "check",
      command: "bun run home:check",
      inputs: [".smithers/home.json", "src/factory/Audience.ts"]
    },
    historyVerify: {
      kind: "check",
      command: "bun run history:verify",
      inputs: ["history/mythical-history.json", "src/history/MythicalHistory.ts"]
    },
    initCheck: {
      kind: "check",
      command: "bun run init:check",
      inputs: [
        "src/init/**/*.ts",
        ".agents/skills/**/*.md",
        ".smithers/flows/**/*.mdx",
        ".smithers/ci-acceleration.json",
        ".github/workflows/*.yml",
        "package.json",
        "tsconfig.json"
      ]
    },
    audit: {
      kind: "audit",
      command: "bun run audit",
      deps: ["typecheck", "test", "initCheck", "wikiCheck", "homeCheck", "historyVerify"],
      outputs: [".smithers/reports/lighthouse-audit.json", ".smithers/reports/lighthouse-audit.html"]
    },
    benchSmoke: {
      kind: "bench",
      command: "bun run bench -- --smoke",
      inputs: ["bench/**/*.ts", "src/ci/**/*.ts", "src/store/**/*.ts", "src/trust/**/*.ts", "worker/FactoryHubDO.ts", "scripts/generate-snapshot.ts"]
    },
    formalCheck: {
      kind: "check",
      command: "bun run formal:check",
      inputs: ["formal/lean-toolchain", "formal/lakefile.toml", "formal/lake-manifest.json", "formal/**/*.lean"]
    },
    buildUi: {
      kind: "build",
      command: "bun run build:ui",
      deps: ["audit"],
      inputs: ["app/**/*", "scripts/generate-snapshot.ts"],
      outputs: ["dist/ui/**"]
    },
    ci: {
      kind: "group",
      deps: ["typecheck", "test", "initCheck", "wikiCheck", "homeCheck", "historyVerify", "audit", "buildUi"]
    }
  }
} as const
