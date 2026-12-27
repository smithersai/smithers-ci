// Runs this repository's own ReplayEngine on a real suite, then on the same
// suite with a broken source file, beside the true verdict of each.
//
//   node --experimental-strip-types experiments/PORT-4042/original.mjs \
//     <checkout> <file to break> <text> <replacement>
import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runIncrementalReplay } from "../../src/ci/ReplayEngine.ts"
import { SharedObjectStore } from "../../src/store/ObjectStore.ts"

const [checkout, file, from, to] = process.argv.slice(2)
const work = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "port-4042-original-"))
const root = join(work, "repo")
cpSync(checkout, root, { recursive: true, filter: (p) => !/\/(\.git|node_modules)$/.test(p) })
const truth = () => {
  const started = performance.now()
  return { exitCode: spawnSync(process.execPath, ["--test"], { cwd: root }).status, ms: Math.round(performance.now() - started) }
}
// The same stand-in for a trusted run that verify/bench.ts uses.
const execution = {
  trusted: true, effectiveTier: "trusted:sandbox", claimedTier: "trusted:sandbox", actor: "bench", callerKind: "sandbox", sandboxId: null,
  commitSha: "b".repeat(40), repository: "smithersai/smithers-ci", downgraded: false, downgradeReason: null, verifiedAt: "2026-01-01"
}
const store = new SharedObjectStore({ rootDir: join(work, "store") })
const first = truth()
const targets = [{ id: "test", label: "node --test", category: "core", inputGlobs: ["lib", "tests", "index.js", "package.json"], simulatedColdMs: first.ms }]
const replay = () => {
  const started = performance.now()
  const { targets: [t], mismatches, speedupFactor } = runIncrementalReplay({ repoRoot: root, store, execution, targets })
  return { exitCode: t.exitCode, hit: t.cacheHit, mismatches, reportedMs: t.durationMs, speedupFactor, spentMs: Math.round(performance.now() - started) }
}
console.log("good tree  ", JSON.stringify({ truth: first, replay: replay(), again: replay() }))
const text = readFileSync(join(root, file), "utf8")
if (!text.includes(from)) throw new Error(`${file} does not contain ${from}`)
writeFileSync(join(root, file), text.replace(from, to))
console.log("broken tree", JSON.stringify({ truth: truth(), replay: replay(), again: replay() }))
