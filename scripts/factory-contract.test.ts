import { readFileSync } from "node:fs"
import { matchesGlob } from "node:path"
import { describe, expect, it } from "vitest"
import { factory } from "../.smithers/FACTORY.ts"
import manifest from "../.smithers/factory.json" with { type: "json" }
import { Package } from "../PACKAGE.ts"

const { triggers } = manifest.contributes
const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8")

describe("Smithers factory projection", () => {
  it("resolves each trigger to one declared flow and its checked-in implementation", () => {
    expect(manifest.summary).toBe(factory.summary)
    const ids = manifest.flows.map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.toSorted()).toEqual(factory.flows.map(({ id }) => id).sort())
    for (const { flow } of triggers) expect(ids, flow).toContain(flow)

    for (const { id, path, kind } of manifest.flows) {
      expect(factory.flows.find(flow => flow.id === id), id).toMatchObject({ path })
      expect(path, id).toMatch(/^\.smithers\/(flows|workflows)\//)
      expect(path.endsWith("." + kind), path).toBe(true)
      // Read the declarations without executing a sandbox job.
      const source = read(path)
      const declaredId = kind === "mdx"
        ? /^id:\s*([\w-]+)\s*$/m.exec(source)?.[1]
        : /export\s+default\s+Flow\.make\(\s*["']([^"']+)["']/.exec(source)?.[1]
      expect(declaredId, path).toBe(id)
    }
  })

  it("invalidates cached checks when the factory or a flow changes", () => {
    for (const path of [".smithers/FACTORY.ts", ".smithers/factory.json", ...manifest.flows.map(flow => flow.path)]) {
      expect(Package.targets.test.inputs.some(pattern => matchesGlob(path, pattern)), path).toBe(true)
    }
  })

  it("keeps main pushes separate from manual and version-tag release rehearsals", () => {
    const main = triggers
      .filter(t => t.on === "github.push" && (t.branches?.some(pattern => matchesGlob("main", pattern)) ?? !t.tags))
      .map(t => t.flow)
      .sort()
    expect(main).toEqual(factory.mirror.onMergeToMain.toSorted())
    expect(main).toEqual(["ci", "docs-publish"])
    const releases = triggers.filter(t => t.flow === "release")
    expect(releases).toHaveLength(2)
    expect(releases).toContainEqual({ on: "github.push", flow: "release", tags: ["v*"] })
    expect(releases.find(t => t.on === "manual")?.title).toMatch(/dry run/i)
    expect(factory.trustPolicy.personOnlyActions).toContain("release/publish")
  })

  it("describes the simulator's dry run and build without promising publication", () => {
    for (const id of ["release", "docs-publish"]) {
      const flow = manifest.flows.find(flow => flow.id === id)!
      expect(flow.summary).toBe(factory.flows.find(flow => flow.id === id)?.summary)
      expect(flow.summary).toMatch(id === "release" ? /dry run/i : /build/i)
      expect(flow.summary + " " + flow.description).not.toMatch(/\b(publishes|publish|deploys|deploy|trusted gate)\b/i)
      expect(read(flow.path)).not.toMatch(/npm publish|gh release create|wrangler deploy/)
    }
    expect(read(".smithers/flows/release/flow.ts")).toContain("npm pack --dry-run")
  })

  it("requests simulation evidence separately from the untrusted audit", () => {
    const guide = read(".smithers/flows/untrusted-replay/flow.mdx")
    expect(guide).toContain("bun run replay:untrusted -- --json")
    expect(guide).toContain("bun run audit:untrusted")
    expect(guide).toContain("comparisons")
    expect(guide).toContain("mismatches")
  })
})
