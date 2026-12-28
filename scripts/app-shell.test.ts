import { existsSync, readFileSync } from "node:fs"
import { Package } from "../PACKAGE.ts"
import { dirname, join, matchesGlob } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { HomeView } from "../app/src/components/HomeView.tsx"
import type { UiFactorySnapshot } from "../app/src/data/FactorySnapshot.ts"

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..", "app")

describe("app shell", () => {
  it("keeps the simulator separate from the published CLI", () => {
    const read = (name: string) => readFileSync(join(appDir, "..", name), "utf8")
    expect(JSON.parse(read("package.json")).private).toBe(true)
    expect(read(".github/workflows/smithers-mirror-release.yml")).not.toMatch(/npm publish|NPM_TOKEN/)
    const home = read("app/src/components/HomeView.tsx")
    expect(home).toContain("Factory simulator")
    expect(home).toContain("https://ci.smithers.sh/docs/getting-started/quickstart")
    expect(read("SKILL.md")).toBe(read("skills/smithers-ci/SKILL.md"))
    for (const text of [home, read("README.md"), read("SKILL.md")]) {
      expect(text).not.toMatch(/(?:bunx|npx) smithers-ci\b/)
    }
  })

  it("offers maintainers a local branch disclosure without claiming a write or shortcut", () => {
    const snapshot = {
      audit: { gate: {}, execution: {}, policy: {}, categories: [] },
      commitSha: "abc", pulls: [], todos: [], wiki: { pages: [] }, history: { commits: [] }
    } as unknown as UiFactorySnapshot
    const html = renderToStaticMarkup(createElement(HomeView, {
      snapshot, role: "maintainer", onNavigate: () => {}, onRequestWaitlist: () => {}
    }))
    expect(html).toMatch(/<details[^>]*><summary[^>]*>Preview new branch<\/summary>.*Local preview.*No branch was created or saved\.<\/p><\/details>/)
    expect(html).not.toMatch(/New branch \(B\)|Branch workspace ready|Prepared branch/)
  })

  // Without a declared icon, browsers request /favicon.ico, which the worker answers with 404
  // and a console error on every fresh load of the public site.
  it("declares an icon that ships in the public directory", () => {
    const html = readFileSync(join(appDir, "index.html"), "utf8")
    const href = /<link\s+rel="icon"[^>]*\shref="\/([^"]+)"/.exec(html)?.[1]
    expect(href).toBeDefined()
    expect(existsSync(join(appDir, "public", href as string))).toBe(true)
  })
})

it("declares the source inputs consumed by snapshot generation, tests and package verification", () => {
  const { test, typecheck, buildUi, checkPackage, ci } = Package.targets
  const covers = (inputs: readonly string[], path: string) => inputs.some((pattern) => matchesGlob(path, pattern))
  for (const path of ["verify/property.ts", "verify/replay-flags.txt", ".agents/skills/example/SKILL.md", ".smithers/flows/ci-verify/flow.mdx",
    "app/index.html", "app/public/favicon.svg", "app/vite.config.ts", "PACKAGE.ts"]) {
    expect(covers(test.inputs, path), path).toBe(true)
  }
  for (const path of ["SKILL.md", "skills/smithers-ci/SKILL.md", "history/mythical-history.json", "wiki/index.md"]) {
    for (const target of [test, typecheck, buildUi, checkPackage]) expect(covers(target.inputs, path), path).toBe(true)
  }
  expect(ci.deps).toContain("checkPackage")
  expect(covers(checkPackage.inputs, "scripts/clean-package.mjs")).toBe(true)
})
