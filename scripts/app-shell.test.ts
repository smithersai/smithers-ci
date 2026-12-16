import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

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

  // Without a declared icon, browsers request /favicon.ico, which the worker answers with 404
  // and a console error on every fresh load of the public site.
  it("declares an icon that ships in the public directory", () => {
    const html = readFileSync(join(appDir, "index.html"), "utf8")
    const href = /<link\s+rel="icon"[^>]*\shref="\/([^"]+)"/.exec(html)?.[1]
    expect(href).toBeDefined()
    expect(existsSync(join(appDir, "public", href as string))).toBe(true)
  })
})
