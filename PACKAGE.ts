// Smithers 1.0 incremental build graph for smithersai/smithers-ci.
// Stratifies fast-check (seconds), medium-check (audit + wiki + home + history),
// and full-check (UI build + full bundle) so unchanged targets replay from
// https://build.smithers.sh without rerunning.
//
// The Factory UI snapshot is generated, never tracked. `snapshot` declares the
// four generated files as outputs, so they are products of the graph and not
// source inputs. The worker and the UI import the generated module, so every
// target that compiles or runs them depends on `snapshot`, and each command
// also regenerates it so the scripts work alone from a fresh checkout.
const SNAPSHOT_OUTPUTS = [
  "app/src/data/generatedSnapshot.ts",
  "app/public/lighthouse-audit.json",
  "app/public/lighthouse-audit.html",
  "app/public/llms.txt"
] as const

// Everything scripts/generate-snapshot.ts and the audit it runs read from the tree.
const SNAPSHOT_INPUTS = [
  "scripts/generate-snapshot.ts",
  "app/src/data/FactorySnapshot.ts",
  "src/**/*.ts",
  "wiki/**/*",
  "history/**/*.json",
  ".smithers/WORKSPACE.ts",
  ".smithers/coding-project.json",
  ".smithers/factory.json",
  ".smithers/home.json",
  ".github/workflows/*.yml",
  ".gitignore",
  "PACKAGE.ts",
  "package.json",
  "README.md",
  "CONTRIBUTING.md",
  "MAINTAINERS.md"
] as const

export const Package = {
  name: "smithers-ci",
  targets: {
    snapshot: {
      kind: "build",
      command: "bun run snapshot:generate",
      inputs: SNAPSHOT_INPUTS,
      outputs: SNAPSHOT_OUTPUTS
    },
    typecheck: {
      kind: "check",
      command: "bun run typecheck",
      deps: ["snapshot"],
      inputs: [
        "package.json",
        "tsconfig.json",
        "src/**/*.ts",
        "app/src/**/*.{ts,tsx}",
        "worker/**/*.ts",
        "scripts/**/*.ts"
      ]
    },
    test: {
      kind: "test",
      command: "bun run test",
      deps: ["snapshot"],
      // scripts/generate-snapshot.test.ts builds a fresh jj checkout from the
      // snapshot inputs, renders app/src components, and runs the real CLI.
      inputs: [
        ...SNAPSHOT_INPUTS,
        "vitest.config.ts",
        "tsconfig.json",
        "bin/smithers-ci.mjs",
        "scripts/**/*.ts",
        "app/src/**/*.{ts,tsx}",
        "worker/**/*.ts"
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
    audit: {
      kind: "audit",
      command: "bun run audit",
      deps: ["typecheck", "test", "wikiCheck", "homeCheck", "historyVerify"],
      outputs: [".smithers/reports/lighthouse-audit.json", ".smithers/reports/lighthouse-audit.html"]
    },
    buildUi: {
      kind: "build",
      command: "bun run build:ui",
      deps: ["snapshot", "audit"],
      inputs: ["package.json", "app/**/*", "src/**/*.ts", "scripts/generate-snapshot.ts"],
      outputs: ["dist/ui/**"]
    },
    ci: {
      kind: "group",
      deps: ["snapshot", "typecheck", "test", "wikiCheck", "homeCheck", "historyVerify", "audit", "buildUi"]
    }
  }
} as const
