import { rmSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, onTestFinished } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { WikiView } from "../../app/src/components/WikiView.tsx"
import type { UiFactorySnapshot } from "../../app/src/data/FactorySnapshot.ts"
import { wikiLink } from "./Links.ts"
import { generateLlmsTxt, loadWikiGraph, searchWiki } from "./WikiEngine.ts"

describe("WikiEngine", () => {
  it("resolves wikilinks, builds backlinks, flags broken links, and generates llms.txt", () => {
    const dir = mkdtempSync(join(tmpdir(), "smithers-ci-wiki-"))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(
      join(dir, "index.md"),
      "---\ntitle: Home\nsummary: Start here\n---\n# Home\n```mermaid\ngraph LR\nA-->B\n```\nInline example `[[not-a-link]]` is ignored. See [[kernel-observer]] and [[missing-page]].\n"
    )
    writeFileSync(
      join(dir, "kernel-observer.md"),
      "---\ntitle: Kernel Observer\nsummary: Seccomp recording\n---\n# Kernel Observer\n```text\nbox -> observe -> cas\n```\nBack to [[index]].\n"
    )

    const graph = loadWikiGraph(dir)
    expect(graph.pages).toHaveLength(2)
    expect(graph.brokenLinks).toEqual([{ from: "index", target: "missing-page" }])
    expect(graph.pagesWithoutDiagrams).toEqual([])

    const obs = graph.pages.find((p) => p.slug === "kernel-observer")
    expect(obs?.backlinks).toEqual(["index"])

    expect(searchWiki(graph, "seccomp")).toHaveLength(1)
    expect(generateLlmsTxt(graph)).toContain("https://ci.smithers.sh/wiki/kernel-observer")
  })
})

it("shares CRLF frontmatter, diagram-first checks, source fallback and anchored links", () => {
  const dir = mkdtempSync(join(tmpdir(), "wiki-anchors-"))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, "new.md"), [
    "---", "title: Fresh", "---", "# Page", "", "```text", "Left -> Right", "```", "See [[next#More Info|alias]]."
  ].join("\r\n"))
  writeFileSync(join(dir, "next.md"), "# Next\nAn introduction.\n```text\nLate\n```\n## More Info")
  writeFileSync(join(dir, "zero.md"), "```text\n   \n```\n\n```text\nLater\n```")
  const wiki = loadWikiGraph(dir)
  expect(wiki.pagesWithoutDiagrams).toEqual(["next", "zero"])
  expect(wiki.pages[0]).toMatchObject({ title: "Fresh", linksOut: ["next"] })
  expect(wikiLink("next#More Info|alias")).toEqual({ slug: "next", anchor: "more-info", label: "alias" })
  const html = renderToStaticMarkup(createElement(WikiView, { snapshot: { wiki } as UiFactorySnapshot, selectedSlug: "new" }))
  expect(html).toContain("Left -&gt; Right")
  expect(html).toContain("[[alias]]")
})

it("finds summary-only matches with a trimmed, case-insensitive query", () => {
  const page = {
    slug: "overview",
    title: "Overview",
    summary: "How Backpressure Works",
    owner: "smithers-ci",
    filePath: "wiki/overview.md",
    sha256: "",
    hasDiagram: false,
    linksOut: [],
    backlinks: [],
    headings: [],
    markdown: "# Overview"
  }
  const graph = {
    pages: [
      page,
      { ...page, slug: "intro", title: "Intro", summary: "Getting started", filePath: "wiki/intro.md", markdown: "# Intro" }
    ],
    brokenLinks: [],
    pagesWithoutDiagrams: ["overview", "intro"],
    digest: ""
  }

  expect(searchWiki(graph, "  bAcKpReSsUrE  ")).toEqual([page])
})

it("resolves escaped aliases in tables and indexes their backlinks", () => {
  const dir = mkdtempSync(join(tmpdir(), "wiki-table-"))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, "index.md"), "| Page |\n| --- |\n| [[next\\|Next page]] |")
  writeFileSync(join(dir, "next.md"), "# Next\n## More Info")
  const graph = loadWikiGraph(dir)
  expect(graph.brokenLinks).toEqual([])
  expect(graph.pages.find((p) => p.slug === "next")?.backlinks).toEqual(["index"])
  const html = renderToStaticMarkup(createElement(WikiView, {
    snapshot: { wiki: graph } as UiFactorySnapshot,
    selectedSlug: "index"
  }))
  expect(html.match(/<td>/g)).toHaveLength(1)
  expect(html).toContain("[[Next page]]")
  expect(wikiLink("next#More Info\\|More")).toEqual({ slug: "next", anchor: "more-info", label: "More" })
})

it("keeps missing wiki routes distinct from known pages and an empty library", () => {
  const wiki = loadWikiGraph("wiki")
  const render = (selectedSlug: string, pages = wiki.pages) =>
    renderToStaticMarkup(createElement(WikiView, {
      snapshot: { wiki: { ...wiki, pages } } as UiFactorySnapshot,
      selectedSlug
    }))

  const missing = render("definitely-missing")
  expect(missing).toContain("Wiki page not found")
  expect(missing).toContain("definitely-missing")
  expect(missing).toContain('href="/wiki"')
  expect(missing).not.toContain("<article")
  expect(render("index")).toContain("<article")
  expect(render("definitely-missing", [])).toContain("No wiki pages found.")
})
