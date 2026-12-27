import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { expect, it } from "vitest"
import { checkUi, measureUi } from "./ui-size.ts"

it("counts nested chunks and sums the compressed bytes of each asset separately", () => {
  const directory = mkdtempSync(join(tmpdir(), "ui-size-"))
  try {
    const entry = 'import("./chunks/lazy.mjs")'
    const lazy = 'export default "✓"'
    const style = "body{margin:0}"
    const page = "<title>CI</title>"
    mkdirSync(join(directory, "assets/chunks"), { recursive: true })
    writeFileSync(join(directory, "assets/app.js"), entry)
    writeFileSync(join(directory, "assets/chunks/lazy.mjs"), lazy)
    writeFileSync(join(directory, "assets/app.css"), style)
    writeFileSync(join(directory, "index.html"), page)
    writeFileSync(join(directory, "assets/app.js.map"), "{}")
    writeFileSync(join(directory, "assets/icon.png"), "ignored")

    expect(measureUi(directory)).toEqual({
      js: { files: 2, raw: Buffer.byteLength(entry + lazy), gzip: gzipSync(entry).length + gzipSync(lazy).length },
      css: { files: 1, raw: style.length, gzip: gzipSync(style).length },
      html: { files: 1, raw: page.length, gzip: gzipSync(page).length }
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

const sizes = {
  js: { files: 2, raw: 300, gzip: 120 },
  css: { files: 1, raw: 200, gzip: 90 },
  html: { files: 1, raw: 100, gzip: 60 }
}

it("accepts exact limits and rejects each independently exceeded budget", () => {
  expect(() => checkUi(sizes, sizes)).not.toThrow()
  for (const group of ["js", "css", "html"] as const) {
    for (const metric of ["raw", "gzip"] as const) {
      const limits = { ...sizes, [group]: { ...sizes[group], [metric]: sizes[group][metric] - 1 } }
      expect(() => checkUi(sizes, limits)).toThrow(new RegExp(`(?=.*${group})(?=.*${metric})`, "is"))
    }
  }
})

it("rejects missing asset groups even when their byte totals are within budget", () => {
  for (const group of ["js", "css", "html"]) {
    const incomplete = { ...sizes, [group]: { files: 0, raw: 0, gzip: 0 } }
    expect(() => checkUi(incomplete, sizes)).toThrow(Error)
  }
})

it("requires the application entry even when the generated audit report exists", () => {
  const directory = mkdtempSync(join(tmpdir(), "ui-size-"))
  try {
    writeFileSync(join(directory, "lighthouse-audit.html"), "<p>Audit</p>")
    expect(() => measureUi(directory)).toThrow(/index\.html/)
    writeFileSync(join(directory, "index.html"), "")
    expect(() => measureUi(directory)).toThrow(/index\.html/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
