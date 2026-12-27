// Replays a repository's own history three ways and checks every verdict.
//
//   node --experimental-vm-modules experiments/PORT-4042/compare.mjs \
//     <git repository> <oldest commit> <newest commit> [--out <file>]
//
// Per commit, in order: today's CI (`node --test`), one key for the whole
// step, one key per test file, and one key per test file by function. The
// first is a direct run. The step key is a model of the published recorder's
// granularity and is charged nothing for a hit or for recording. The other two
// run for real, recording included.
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { discover, pool, runSuite } from "./cli.mjs"
import { Checkout, digest, environment, execute } from "./record.mjs"

const args = process.argv.slice(2)
const at = args.indexOf("--out")
const out = at < 0 ? null : resolve(args.splice(at, 2)[1])
const [repository, oldest, newest] = args
if (!newest) {
  console.error("usage: compare.mjs <git repository> <oldest commit> <newest commit> [--out <file>]")
  process.exit(2)
}
const git = (...a) => execFileSync("git", ["-C", repository, ...a], { encoding: "utf8", maxBuffer: 1 << 28 }).trim()
const commits = [git("rev-parse", oldest), ...git("rev-list", "--first-parent", "--reverse", `${oldest}..${newest}`).split("\n").filter(Boolean)]
const work = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "port-4042-compare-"))
const jobs = Math.max(1, availableParallelism() - 1)
const stores = { file: {}, function: {} }
const rows = []
let step = null // digest of everything the last passing step read

const stepDigest = (root, records) => {
  const checkout = new Checkout(root)
  const names = new Set(Object.values(records).flatMap((r) => Object.keys(r.files)))
  const lists = new Set(Object.values(records).flatMap((r) => Object.keys(r.lists)))
  return digest(JSON.stringify([discover(root), [...names].sort().map((n) => checkout.get("file", n)), [...lists].sort().map((n) => checkout.get("list", n))]))
}

for (const [index, sha] of commits.entries()) {
  const root = join(work, String(index))
  mkdirSync(root)
  execFileSync("tar", ["-x", "-C", root], { input: execFileSync("git", ["-C", repository, "archive", sha], { maxBuffer: 1 << 28 }) })
  const truth = {}
  await pool(discover(root), jobs, async (unit) => { truth[unit] = (await execute(root, unit)).code })

  const started = performance.now()
  const native = spawnSync(process.execPath, ["--test"], { cwd: root, env: environment(root), encoding: "utf8", maxBuffer: 1 << 28 })
  const nativeMs = performance.now() - started

  // Alternate which goes first, so neither always finds a warm page cache.
  const grains = index % 2 ? ["function", "file"] : ["file", "function"]
  const ran = {}
  for (const grain of grains) ran[grain] = await runSuite(root, { store: stores[grain], grain, jobs, scratch: join(work, "scratch") })

  const now = stepDigest(root, stores.file)
  const stepHit = step === now
  step = native.status === 0 ? now : null
  const wrong = (grain) => Object.entries(ran[grain].results).filter(([u, r]) => (r.code === 0) !== (truth[u] === 0)).map(([u]) => u)
  const row = {
    sha, subject: git("log", "-1", "--format=%s", sha).slice(0, 60),
    files: Object.keys(truth).length, native: native.status, failing: Object.values(truth).filter(Boolean).length,
    nativeMs, stepMs: stepHit ? 0 : nativeMs, stepHit,
    fileMs: ran.file.wallMs, fileRan: ran.file.ran, fileWrong: wrong("file"),
    functionMs: ran.function.wallMs, functionRan: ran.function.ran, functionWrong: wrong("function"), decidedMs: ran.function.decidedMs
  }
  rows.push(row)
  const f = (n) => (n / 1000).toFixed(2).padStart(6)
  console.log(`${sha.slice(0, 9)} native ${f(nativeMs)}  step ${stepHit ? "   hit" : f(row.stepMs)}  file ${f(row.fileMs)} (${String(row.fileRan).padStart(3)}/${row.files})  function ${f(row.functionMs)} (${String(row.functionRan).padStart(3)}/${row.files})  wrong ${row.fileWrong.length}/${row.functionWrong.length}  ${row.subject}`)
}
const later = rows.slice(1)
const sum = (k) => later.reduce((s, r) => s + r[k], 0)
const total = {
  commits: later.length, testFiles: sum("files"),
  coldNativeMs: rows[0].nativeMs, coldFunctionMs: rows[0].functionMs, coldFileMs: rows[0].fileMs,
  nativeMs: sum("nativeMs"), stepMs: sum("stepMs"), fileMs: sum("fileMs"), functionMs: sum("functionMs"),
  stepHits: later.filter((r) => r.stepHit).length, fileRan: sum("fileRan"), functionRan: sum("functionRan"),
  wrong: rows.reduce((s, r) => s + r.fileWrong.length + r.functionWrong.length, 0)
}
console.log(JSON.stringify(total, null, 2))
if (out) writeFileSync(out, `${JSON.stringify({ node: process.version, jobs, rows, total }, null, 1)}\n`)
