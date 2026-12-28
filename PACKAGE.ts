// Smithers 1.0 incremental build graph for smithersai/smithers-ci.
// Stratifies fast-check (seconds), medium-check (audit + wiki + home + history),
// and full-check (UI build + full bundle) so unchanged targets replay from
// https://build.smithers.sh without rerunning.
const runtimeInputs = ["package.json", "bun.lock", "bin/smithers-ci.mjs", "src/**/*.ts"]
const snapshotInputs = [
  ...runtimeInputs, "scripts/generate-snapshot.ts", "PACKAGE.ts", "tsconfig.json",
  ".github/workflows/*.yml", ".github/workflows/*.yaml", ".smithers/*.json", ".smithers/WORKSPACE.ts",
  "README.md", "CONTRIBUTING.md", "MAINTAINERS.md", "SKILL.md", "skills/**/*.md", "wiki/**/*.md",
  "history/**/*.json", "app/src/data/FactorySnapshot.ts"
]
const initInputs = [
  ...runtimeInputs, "PACKAGE.ts", "WORKSPACE.ts", ".smithers/WORKSPACE.ts", ".smithers/WORKSPACE.smithers",
  ".smithers/*.json", ".agents/skills/**/*.md", ".smithers/flows/**/*.mdx", ".github/workflows/*.yml",
  ".github/workflows/*.yaml", "tsconfig*.json", "wiki/index.md"
]
const appInputs = ["app/index.html", "app/public/favicon.svg", "app/src/**/*", "app/vite.config.ts"]
const checkInputs = [
  ...snapshotInputs, ...initInputs, ...appInputs, ".gitignore", ".github/**/*.yml", "worker/**/*.ts",
  ".smithers/FACTORY.ts", ".smithers/flows/**/*.ts", ".smithers/workflows/**/*.ts",
  "scripts/**/*.ts", "verify/property.ts", "verify/replay-flags.txt", "vitest.config.ts", "bench/**/*.ts",
  ".uphill/measure.sh", "scripts/check-safety-audit.py", "verify/graph.ts"
]

export const Package = {
  name: "smithers-ci",
  targets: {
    typecheck: {
      kind: "check",
      command: "bun run typecheck",
      inputs: checkInputs
    },
    test: {
      kind: "test",
      command: "bun run test",
      inputs: checkInputs
    },
    wikiCheck: {
      kind: "docs",
      command: "bun run wiki:check",
      inputs: [...runtimeInputs, "wiki/**/*.md", ".smithers/coding-project.json"]
    },
    homeCheck: {
      kind: "check",
      command: "bun run home:check",
      inputs: [...runtimeInputs, ".smithers/home.json"]
    },
    historyVerify: {
      kind: "check",
      command: "bun run history:verify",
      inputs: [...runtimeInputs, "history/mythical-history.json"]
    },
    initCheck: {
      kind: "check",
      command: "bun run init:check",
      inputs: initInputs
    },
    audit: {
      kind: "audit",
      command: "bun run audit",
      inputs: snapshotInputs,
      deps: ["typecheck", "test", "initCheck", "wikiCheck", "homeCheck", "historyVerify"],
      outputs: [".smithers/reports/lighthouse-audit.json", ".smithers/reports/lighthouse-audit.html"]
    },
    benchSmoke: {
      kind: "bench",
      command: "bun run bench -- --smoke",
      inputs: [...snapshotInputs, "bench/**/*.ts", "worker/**/*.ts"]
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
      inputs: [...appInputs, ...snapshotInputs],
      outputs: ["dist/ui/**"]
    },
    checkPackage: {
      kind: "check",
      command: "bun run check:package",
      inputs: [
        ...runtimeInputs, "scripts/*.mjs", "tsconfig.json", "tsconfig.package.json", "LICENSE", "README.md",
        "SKILL.md", "skills/**/*.md", ".smithers/flows/**/*.mdx", ".smithers/home.json",
        ".smithers/factory.json", "wiki/**/*.md", "history/**/*.json"
      ],
      outputs: ["dist/npm/*.tgz"]
    },
    ci: {
      kind: "group",
      deps: ["typecheck", "test", "initCheck", "wikiCheck", "homeCheck", "historyVerify", "audit", "buildUi", "checkPackage"]
    }
  }
} as const
