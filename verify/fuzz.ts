import assert from "node:assert/strict"
import { readFileSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { evaluateExecutionPolicy } from "../src/trust/ExecutionTrust.ts"
import { computeTargetActionKey, runIncrementalReplay } from "../src/ci/ReplayEngine.ts"

const oracle = readFileSync(0, "utf8").trim().split(/\s+/)
assert.equal(oracle.length, 16)
const base = mkdtempSync(join(tmpdir(), "policy-"))
const repo = join(base, "repo")
try {
  mkdirSync(repo)
  writeFileSync(join(base, "private"), "external")
  symlinkSync(base, join(repo, "link"))
  const count = 4096
  for (let i = 0; i < count; i++) {
    const execution = {
      effectiveTier: i & 2 ? (i & 16 ? "trusted:sandbox" : "trusted:maintainer") : "untrusted:community",
      trusted: Boolean(i & 1), actor: "../actor" + i,
      repository: "smithersai/smithers-ci", callerKind: "sandbox", claimedTier: "trusted:sandbox",
      sandboxId: null, downgraded: false, downgradeReason: null, verifiedAt: "2026-01-01", expiresAt: i & 8 ? "2025-01-01" : "2027-01-01",
      commitSha: i.toString(16).padStart(i & 4 ? 40 : 39, "a")
    } as const
    const policy = evaluateExecutionPolicy(execution)
    assert.equal(String(policy.allowCacheWrite), oracle[i % 16])
    assert.equal(policy.allowCacheRead, true)
    const spec = { id: String(i), label: "probe", category: "security", simulatedColdMs: 1,
      inputGlobs: ["./".repeat(i % 64) + "link/private"] } as const
    assert.equal(computeTargetActionKey(repo, spec).inputFileCount, 0)
    assert.throws(() => computeTargetActionKey(repo, { ...spec, inputGlobs: ["../".repeat(i % 64 + 1) + "private"] }), /inside repository/)
    const store = { getActionCache: () => ({ record: { exitCode: i % 2 }, payload: Buffer.from("poison" + i) }) }
    const report = runIncrementalReplay({ repoRoot: repo, execution, targets: [spec], store: store as unknown as import("../src/store/ObjectStore.ts").SharedObjectStore })
    assert.equal(report.mismatches, 1)
  }
  console.log("fuzz_vectors", count)
} finally {
  rmSync(base, { recursive: true, force: true })
}
