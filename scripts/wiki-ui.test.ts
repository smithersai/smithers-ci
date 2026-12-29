import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"
import { WikiDiagram } from "../app/src/components/WikiDiagram.tsx"
import { WikiView } from "../app/src/components/WikiView.tsx"
import type { UiFactorySnapshot } from "../app/src/data/FactorySnapshot.ts"
import { loadWikiGraph } from "../src/wiki/WikiEngine.ts"

it("offers a keyboard-accessible diagram and a way to see the entire flow", () => {
  const html = renderToStaticMarkup(createElement(WikiDiagram, { slug: "kernel-observer" }))
  expect(html).toMatch(/<div[^>]*role="region"[^>]*aria-label="Diagram viewer"[^>]*tabindex="0"/i)
  expect(html).toContain("Fit to width</button>")
  expect(html).toContain('aria-label="Linux seccomp-unotify Kernel Observation Flow"')
})

it("keeps the source fallback free of diagram controls", () => {
  const html = renderToStaticMarkup(createElement(WikiDiagram, { slug: "new-page", source: "A to B" }))
  expect(html).toContain("A to B</pre>")
  expect(html).not.toContain("<button")
})

it("marks one active page and exposes focus targets for page and section navigation", () => {
  const snapshot = { wiki: loadWikiGraph("wiki") } as UiFactorySnapshot
  const html = renderToStaticMarkup(createElement(WikiView, { snapshot, selectedSlug: "index" }))
  expect(html).toContain('aria-label="Search wiki"')
  expect(html.match(/aria-current="page"/g)).toHaveLength(1)
  expect(html).toMatch(/<article[^>]*tabindex="-1"/i)
  expect(html).toMatch(/<h3[^>]*tabindex="-1"/i)
})
