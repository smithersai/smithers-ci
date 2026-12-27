import { readdirSync, readFileSync } from "node:fs"
import { extname, join } from "node:path"
import { gzipSync } from "node:zlib"

const groups = ["js", "css", "html"] as const
type Group = typeof groups[number]
type Bytes = { raw: number; gzip: number }
type Totals = Record<Group, Bytes & { files: number }>

const limits = {
  js: { raw: 400_000, gzip: 118_000 },
  css: { raw: 14_000, gzip: 3_900 },
  html: { raw: 48_000, gzip: 9_500 }
}

export function measureUi(directory: string): Totals {
  const sizes: Totals = {
    js: { files: 0, raw: 0, gzip: 0 },
    css: { files: 0, raw: 0, gzip: 0 },
    html: { files: 0, raw: 0, gzip: 0 }
  }
  let hasIndex = false
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(path)
        continue
      }
      if (!entry.isFile()) continue
      const ext = extname(entry.name).toLowerCase()
      const group = ext === ".mjs" ? "js" : ext.slice(1)
      if (group !== "js" && group !== "css" && group !== "html") continue
      const data = readFileSync(path)
      if (dir === directory && entry.name === "index.html" && data.length > 0) hasIndex = true
      sizes[group].files++
      sizes[group].raw += data.length
      sizes[group].gzip += gzipSync(data).length
    }
  }
  visit(directory)
  if (!hasIndex) throw new Error("Missing or empty UI entry index.html")
  return sizes
}

export function checkUi(sizes: Totals, budgets: Record<Group, Bytes> = limits): void {
  const failures: string[] = []
  for (const group of groups) {
    if (!sizes[group].files || !sizes[group].raw) failures.push(`No nonempty ${group} assets`)
    for (const metric of ["raw", "gzip"] as const) {
      const bytes = sizes[group][metric]
      const limit = budgets[group][metric]
      if (bytes > limit) failures.push(`${group} ${metric} exceeds budget by ${bytes - limit} bytes (${bytes} > ${limit})`)
    }
  }
  if (failures.length > 0) throw new Error(failures.join("\n"))
}

if (import.meta.main) {
  const sizes = measureUi("dist/ui")
  console.log("UI sizes in bytes", JSON.stringify(sizes))
  checkUi(sizes)
}
