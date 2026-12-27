import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it, onTestFinished } from "vitest"
import { generateLlmsTxt, loadWikiGraph, searchWiki } from "./WikiEngine.ts"

const diagram = "```text\nsource -> output\n```\n"

function graph(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "wiki-publishing-"))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  return loadWikiGraph(dir)
}

it("removes frontmatter from prose and uses a quoted description when summary is absent", () => {
  const doc = graph({ "start.md": `---\ndescription: "Plan: build"\nowner: Tools\n---\n${diagram}Hello` })
  expect(doc.pages[0]).toMatchObject({ summary: "Plan: build", owner: "Tools", markdown: `${diagram}Hello` })
  expect(searchWiki(doc, "Tools")).toEqual([])
})

it("uses a lowercase filename for an untitled page without changing the published source path", () => {
  expect(graph({ "Setup.md": diagram }).pages[0]).toMatchObject({
    slug: "setup", title: "setup", filePath: "wiki/Setup.md"
  })
})

it("accepts a multiline SVG as the first illustration after the heading", () => {
  const doc = graph({ "plan.md": "# Plan\n\n<svg viewBox=\"0 0 1 1\">\n<circle r=\"1\"/>\n</svg>" })
  expect(doc.pagesWithoutDiagrams).toEqual([])
})

it("ignores link syntax inside fenced examples while retaining the next real link", () => {
  const doc = graph({ "code.md": diagram + "\n```js\nconst sample = \"[[demo]]\"\n```\n[[actual]]" })
  expect(doc.brokenLinks).toEqual([{ from: "code", target: "actual" }])
})

it("coalesces references to distinct sections into one backlink per source in slug order", () => {
  const doc = graph({
    "zeta.md": diagram + "[[index#B]] [[Index#A|Start]]",
    "alpha.md": diagram + "[[index]]",
    "index.md": diagram
  })
  expect(doc.pages.find((page) => page.slug === "index")?.backlinks).toEqual(["alpha", "zeta"])
})

it("includes only levels one through three in the navigation outline", () => {
  const doc = graph({ "spec.md": `# Spec\n${diagram}## Phase\n### Work\n#### Details\n` })
  expect(doc.pages[0]?.headings).toEqual(["Spec", "Phase", "Work"])
})

it("keeps the page digest stable when generated non-Markdown files are present", () => {
  const original = graph({ "start.md": diagram })
  expect(graph({ "start.md": diagram, "llms.txt": generateLlmsTxt(original) }).digest).toBe(original.digest)
  expect(graph({ "start.md": diagram + "Revised" }).digest).not.toBe(original.digest)
})

it("publishes title fallbacks and summaries at the requested documentation base", () => {
  const doc = graph({
    "intro.md": "# Welcome\n" + diagram,
    "usage.md": "---\nsummary: Try locally\n---\n# Usage\n" + diagram
  })
  expect(generateLlmsTxt(doc, "https://docs.invalid/project")).toContain(
    "- [Welcome](https://docs.invalid/project/wiki/intro): Welcome\n- [Usage](https://docs.invalid/project/wiki/usage): Try locally\n"
  )
})
