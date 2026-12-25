#!/usr/bin/env -S node --experimental-vm-modules
// PORT-4042: rerun only the test files an edit can reach, by function.
//
//   node --experimental-vm-modules experiments/PORT-4042/cli.mjs [repository] \
//     [--grain function|file] [--store <file>] [--jobs <n>] [--json]
//
// Needs Linux, strace and a suite that runs under `node --test`. The first run
// executes everything and records it; later runs execute what changed.
//
// Decision: EXPERIMENT. Measurements are in results.json; compare.mjs,
// mutate.mjs and original.mjs reproduce them. Adopt it for test steps only if,
// on three more repositories whose suites take 60 s or more, over 20 or more
// commits each that change runtime source: the median wall time is at most half
// of a direct run, a recorded full run costs at most 1.25 times a direct one,
// and 1,000 failing mutants yield no stale pass. One stale pass, or a median
// above 0.8, ends it.
//
// Not covered: type checks, lint, Vitest and Jest. A comment edit outside every
// idle body reruns what loads the file. Like any cache of a test, a kept pass
// says nothing about a test that depends on time or chance. A program that uses
// only the size or times of a source file it also loads is not noticed.
import { mkdirSync, readFileSync, globSync, writeFileSync, existsSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Checkout, record, staleBecause } from "./record.mjs"
import { sameResidual } from "./residual.mjs"

/** The files `node --test` runs with no arguments. */
export function discover(root) {
  const ext = "{js,mjs,cjs}"
  const patterns = [`**/*{.,-,_}test.${ext}`, `**/test-*.${ext}`, `**/test.${ext}`, `**/test/**/*.${ext}`]
  const found = globSync(patterns, { cwd: root, exclude: (p) => p === "node_modules" || p.endsWith("/node_modules") })
  return [...new Set(found)].sort()
}

export async function pool(items, jobs, work) {
  const queue = items.values()
  await Promise.all(Array.from({ length: jobs }, async () => { for (const item of queue) await work(item) }))
}

export async function runSuite(root, { store = {}, grain = "function", jobs = Math.max(1, availableParallelism() - 1), scratch, compare = sameResidual }) {
  const started = performance.now()
  const checkout = new Checkout(root)
  const units = discover(root)
  const results = {}
  const todo = []
  for (const unit of units) {
    const old = store[unit]
    const stale = old ? staleBecause(old, checkout, grain, compare) : "never ran"
    if (stale === null) results[unit] = { code: 0, reused: true }
    else {
      results[unit] = { code: 1, reused: false, because: stale }
      todo.push(unit)
    }
  }
  const decidedMs = performance.now() - started
  await pool(todo, jobs, async (unit) => {
    const ran = await record(root, unit, { scratch })
    Object.assign(results[unit], { code: ran.verdict.code, output: ran.verdict.output, uncached: ran.why })
    if (ran.record) store[unit] = ran.record
    else delete store[unit]
  })
  return { results, store, decidedMs, wallMs: performance.now() - started, ran: todo.length, reused: units.length - todo.length }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const flag = (name, fallback) => {
    const at = args.indexOf(name)
    return at < 0 ? fallback : args.splice(at, 2)[1]
  }
  const file = flag("--store", null)
  const grain = flag("--grain", "function")
  const jobs = Number(flag("--jobs", Math.max(1, availableParallelism() - 1)))
  const json = args.includes("--json")
  const root = resolve(args.find((a) => !a.startsWith("--")) ?? ".")
  if (!["function", "file"].includes(grain) || !(jobs >= 1)) {
    console.error("usage: cli.mjs [repository] [--grain function|file] [--store <file>] [--jobs <n>] [--json]")
    process.exit(2)
  }
  const scratch = join(process.env.TMPDIR ?? tmpdir(), "port-4042")
  const path = file ? resolve(file) : join(scratch, "store.json")
  const store = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}
  const out = await runSuite(root, { store, grain, jobs, scratch })
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(out.store))
  const failed = Object.entries(out.results).filter(([, r]) => r.code !== 0)
  if (json) console.log(JSON.stringify({ ran: out.ran, reused: out.reused, wallMs: Math.round(out.wallMs), failed: failed.map(([u]) => u) }))
  else {
    for (const [unit, r] of Object.entries(out.results)) if (!r.reused) console.log(`${r.code === 0 ? "ran " : "FAIL"} ${unit}  (${r.because} changed${r.uncached && r.code === 0 ? `; not kept: ${r.uncached}` : ""})`)
    for (const [, r] of failed) console.log(r.output)
    console.log(`${out.ran} ran, ${out.reused} reused, ${failed.length} failed, ${(out.wallMs / 1000).toFixed(2)} s`)
  }
  process.exit(failed.length ? 1 : 0)
}
