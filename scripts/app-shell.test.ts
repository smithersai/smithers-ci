import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..", "app")

describe("app shell", () => {
  // Without a declared icon, browsers request /favicon.ico, which the worker answers with 404
  // and a console error on every fresh load of the public site.
  it("declares an icon that ships in the public directory", () => {
    const html = readFileSync(join(appDir, "index.html"), "utf8")
    const href = /<link\s+rel="icon"[^>]*\shref="\/([^"]+)"/.exec(html)?.[1]
    expect(href).toBeDefined()
    expect(existsSync(join(appDir, "public", href as string))).toBe(true)
  })
})
