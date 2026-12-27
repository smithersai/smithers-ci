import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

// Resolve local JSONC inheritance without loading a compiler from the checkout.
// A package base may override any earlier flags. Later bases and explicit
// options can still resolve them without reading dependencies from disk.
const UNKNOWN_FLAGS = { strict: undefined, noUncheckedIndexedAccess: undefined }

function readOptions(path: string, stack: Set<string>): Record<string, unknown> {
  if (stack.has(path) || stack.size >= 32) throw new Error("Cyclic or deep tsconfig inheritance")
  stack.add(path)
  const stringsAndComments = /"(?:[^"\\]|\\.)*"|\/\/[^\n\r]*|\/\*[\s\S]*?\*\//g
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "")
    .replace(stringsAndComments, (token) => token.startsWith("/") ? " " : token)
    .replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, (token) => token === "," ? "" : token)
  const config = JSON.parse(text)
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid tsconfig")
  const bases = config.extends === undefined ? [] : Array.isArray(config.extends) ? config.extends : [config.extends]
  const options: Record<string, unknown> = {}
  for (const base of bases) {
    if (typeof base !== "string" || !base.trim()) throw new Error("Invalid extends")
    if (!/^\.\.?\//.test(base)) {
      Object.assign(options, UNKNOWN_FLAGS)
      continue
    }
    const target = resolve(dirname(path), base)
    Object.assign(options, readOptions(existsSync(target) ? target : `${target}.json`, stack))
  }
  stack.delete(path)
  const own = config.compilerOptions
  if (own !== undefined && (!own || typeof own !== "object" || Array.isArray(own))) throw new Error("Invalid compilerOptions")
  return Object.assign(options, own)
}

export function inspectTsconfig(root: string) {
  const path = join(root, "tsconfig.json")
  try {
    const options = readOptions(path, new Set())
    const flag = (key: string) => {
      const value = options[key]
      return typeof value === "boolean" ? value : null
    }
    return { exists: true, strict: flag("strict"), noUncheckedIndexedAccess: flag("noUncheckedIndexedAccess") }
  } catch {
    return { exists: existsSync(path), strict: null, noUncheckedIndexedAccess: null }
  }
}
