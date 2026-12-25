// Looks for stale passes. Breaks one spot of a repository at a time, runs every
// test file for the truth, and checks that each one that fails was selected.
//
//   node --experimental-vm-modules experiments/PORT-4042/mutate.mjs \
//     <checkout> <source directory> [--count <n>] [--seconds <n>] \
//     [--seed <n>] [--out <file>]
//
// The checkout is edited and put back. Two controls run on the same mutants:
// reuse everything, and a broken selector that cuts out bodies that did run.
// A test that hangs for 20 s counts as failing.
// Both controls must miss failures, or the mutants prove nothing.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { pool, runSuite } from "./cli.mjs"
import { Checkout, environment, execute, staleBecause } from "./record.mjs"
import { holesOf, moduleKind, runtimeText, sameResidual } from "./residual.mjs"

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const at = args.indexOf(name)
  return at < 0 ? fallback : args.splice(at, 2)[1]
}
const count = Number(flag("--count", 50))
const seconds = Number(flag("--seconds", Infinity))
let seed = Number(flag("--seed", 1))
const out = flag("--out", null)
const root = resolve(args[0])
const source = args[1]
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const jobs = Math.max(1, availableParallelism() - 1)
const scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "port-4042-mutate-"))

const EDITS = [
  [/===/g, "!=="], [/!==/g, "==="], [/&&/g, "||"], [/\|\|/g, "&&"], [/\btrue\b/g, "false"], [/\bfalse\b/g, "true"],
  [/\breturn (?=[\w(!'"`])/g, "return void "], [/\bif \(/g, "if (!"], [/ \+ /g, " - "], [/\bnull\b/g, "undefined"],
  [/\bthis\.(_\w+) = /g, "this.$1 = this.$1 ?? "], [/\.push\(/g, ".unshift("], [/ > /g, " <= "], [/ < /g, " >= "]
]
const files = readdirSync(join(root, source)).filter((f) => /\.[cm]?[jt]s$/.test(f)).map((f) => join(source, f))
const originals = Object.fromEntries(files.map((f) => [f, readFileSync(join(root, f), "utf8")]))
const spots = []
for (const file of files) {
  const comments = [...originals[file].matchAll(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm)].map((m) => [m.index, m.index + m[0].length])
  for (const [pattern, to] of EDITS) {
    for (const m of originals[file].matchAll(pattern)) {
      if (comments.some(([a, b]) => m.index >= a && m.index < b)) continue
      const here = new RegExp(pattern.source, "y")
      here.lastIndex = m.index
      const text = originals[file].replace(here, to)
      if (text === originals[file]) throw new Error(`${pattern} changed nothing in ${file}`)
      spots.push({ file, text, what: `${file}:${originals[file].slice(0, m.index).split("\n").length} ${m[0].trim()}` })
    }
  }
}

// Every function range of each source file, whether or not it ran.
const everyBody = {}
for (const file of files) {
  const dir = mkdtempSync(join(scratch, "all-"))
  spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(join(root, file)).href)})`], { cwd: root, env: { ...environment(root), NODE_V8_COVERAGE: dir } })
  for (const report of readdirSync(dir)) {
    for (const script of JSON.parse(readFileSync(join(dir, report), "utf8")).result) {
      if (!script.url.startsWith("file:") || fileURLToPath(script.url) !== join(root, file)) continue
      const text = runtimeText(file, originals[file])
      // The module itself keeps its count; only functions inside it are zeroed.
      everyBody[text] = holesOf(text, [script.functions.map((f) => ({ ...f, ranges: [{ ...f.ranges[0], count: f.functionName === "" && f.ranges[0].startOffset === 0 ? 1 : 0 }] }))])
    }
  }
}
const broken = (before, text, holes, module) => sameResidual(before, text, everyBody[before] ?? holes, module)

const start = await runSuite(root, { jobs, scratch })
const units = Object.keys(start.results)
if (Object.values(start.results).some((r) => r.code !== 0)) throw new Error("the checkout must pass before it is broken")
const kept = Object.keys(start.store).length

const totals = { mutants: 0, killed: 0, failures: 0, stale: 0, brokenStale: 0, reuseAllStale: 0, functionRan: 0, fileRan: 0, possible: 0 }
const stale = []
while (totals.mutants < count && spots.length && performance.now() < seconds * 1000) {
  const [spot] = spots.splice(Math.floor(random() * spots.length), 1)
  if (moduleKind(runtimeText(spot.file, spot.text)) === null) continue
  writeFileSync(join(root, spot.file), spot.text)
  try {
    const picks = (grain, compare) => {
      const checkout = new Checkout(root)
      return new Set(units.filter((u) => !start.store[u] || staleBecause(start.store[u], checkout, grain, compare) !== null))
    }
    const byFunction = picks("function", sameResidual)
    const byFile = picks("file", sameResidual)
    const byBroken = picks("function", broken)
    const failing = []
    await pool(units, jobs, async (u) => { if ((await execute(root, u, 20_000)).code !== 0) failing.push(u) })
    const missed = failing.filter((u) => !byFunction.has(u))
    if (missed.length) stale.push({ what: spot.what, missed })
    totals.mutants += 1
    totals.killed += failing.length > 0 ? 1 : 0
    totals.failures += failing.length
    totals.stale += missed.length
    totals.brokenStale += failing.filter((u) => !byBroken.has(u)).length
    totals.reuseAllStale += failing.length
    totals.functionRan += byFunction.size
    totals.fileRan += byFile.size
    totals.possible += units.length
    console.error(`${spot.what}: ${failing.length} failed, ${byFunction.size} selected, ${missed.length} missed`)
  } finally {
    writeFileSync(join(root, spot.file), originals[spot.file])
  }
}
console.log(JSON.stringify({ units: units.length, kept, ...totals, missed: stale }, null, 2))
if (out) writeFileSync(out, `${JSON.stringify({ node: process.version, units: units.length, kept, ...totals, missed: stale }, null, 1)}\n`)
const honest = totals.brokenStale > 0 && totals.reuseAllStale > 0
if (!honest) console.error("the controls missed nothing, so these mutants prove nothing")
process.exit(totals.stale === 0 && honest ? 0 : 1)
