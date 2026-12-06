import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SharedObjectStore } from "../src/store/ObjectStore.ts"
import { runIncrementalReplay } from "../src/ci/ReplayEngine.ts"

const root = mkdtempSync(join(tmpdir(), "replay-bench-"))
const execution = { trusted: true, effectiveTier: "trusted:sandbox", actor: "bench",
  commitSha: "b".repeat(40), repository: "smithersai/smithers-ci", callerKind: "sandbox", claimedTier: "trusted:sandbox",
      sandboxId: null, downgraded: false, downgradeReason: null, verifiedAt: "2026-01-01" } as const
const samples = { cold: [] as number[], warm: [] as number[] }
try {
  const warm = new SharedObjectStore({ rootDir: join(root, "warm") })
  const run = (store: SharedObjectStore) => runIncrementalReplay({ repoRoot: ".", execution, store })
  const baseline = run(warm)
  assert(baseline.totalTargets > 0)
  for (let i = 0; i < 100; i++) {
    const cold = new SharedObjectStore({ rootDir: join(root, String(i)) })
    for (const store of i % 2 ? [cold, warm] : [warm, cold]) {
      const start = performance.now()
      const result = run(store)
      const elapsed = performance.now() - start
      assert.equal(result.mismatches, 0)
      assert.equal(result.replayDigest, baseline.replayDigest)
      assert.equal(result.cacheHits, store === warm ? baseline.totalTargets : 0)
      assert.deepEqual(result.targets.map(r => r.actionKey), baseline.targets.map(r => r.actionKey))
      samples[store === warm ? "warm" : "cold"].push(elapsed)
    }
  }
  for (const [mode, values] of Object.entries(samples)) {
    values.sort((a,b) => a-b)
    const q = (p: number) => values[Math.ceil(values.length * p) - 1]!
    console.log(mode, { medianMs: q(.5), p95: q(.95), p99: q(.99), iqr: q(.75)-q(.25) })
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
