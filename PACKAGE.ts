import { Smithers } from "@smthrs/targets"

export const rootJSDocConfig = Smithers.file("//eslint.jsdoc.js")
export const rootInvariantsConfig = Smithers.file("//eslint.invariants.js")
export const docsWriter = Smithers.Agent.ClaudeCode({ model: "opus" })
export const referenceStyle = Smithers.file("//apps/site/prompts/reference-style.md")

// These scripts read the checked-out workspace and toolchain. Their results stay local.
const script = (
  name: string,
  inputs: readonly string[],
  deps: Parameters<typeof Smithers.ToolBuild>[0]["deps"] = [],
  outputs: readonly string[] = []
) => Smithers.ToolBuild({
  tool: "bun",
  command: "bun",
  args: ["run", name],
  inputs: inputs.map((path) => path.includes("*") ? Smithers.glob(path) : Smithers.file(path)),
  outputs,
  deps,
  env: {},
  cache: false
})

const typecheck = script("typecheck", ["tsconfig.json", "src/**/*.ts", "app/src/**/*.{ts,tsx}", "worker/**/*.ts", "scripts/**/*.ts"])
const test = script("test",
  [".gitignore", ".github/workflows/*.yml", ".smithers/*.json", ".smithers/WORKSPACE.ts", "PACKAGE.ts", "package.json", "tsconfig.json", "vitest.config.ts", "README.md", "CONTRIBUTING.md", "MAINTAINERS.md", "bin/smithers-ci.mjs", "src/**/*.ts", "worker/**/*.ts", "scripts/**/*.ts", "app/src/**/*.{ts,tsx}", "wiki/**/*", "history/**/*.json"])
const wikiCheck = script("wiki:check", ["wiki/**/*.md", "src/wiki/WikiEngine.ts", ".smithers/coding-project.json"])
const homeCheck = script("home:check", [".smithers/home.json", "src/factory/Audience.ts"])
const historyVerify = script("history:verify", ["history/mythical-history.json", "src/history/MythicalHistory.ts"])
const audit = script("audit", [], [typecheck, test, wikiCheck, homeCheck, historyVerify], [".smithers/reports/lighthouse-audit.json", ".smithers/reports/lighthouse-audit.html"])
const buildUi = script("build:ui", ["app/**/*", "scripts/generate-snapshot.ts"], [audit], ["dist/ui"])
const ci = Smithers.Suite({ tests: [typecheck, test, wikiCheck, homeCheck, historyVerify, audit, buildUi] })

export const Package = Smithers.Package({ targets: { typecheck, test, wikiCheck, homeCheck, historyVerify, audit, buildUi, ci } })
