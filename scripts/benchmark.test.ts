import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { assertReplaySample, assertWikiResults } from "../bench/invariants.ts"
import { runIncrementalReplay } from "../src/ci/ReplayEngine.ts"
import { SharedObjectStore } from "../src/store/ObjectStore.ts"

it("requires a nonempty ordered match for each wiki_search response", () => {
  const pages = [{ slug: "first" }, { slug: "second" }]
  const check = (value: unknown) => assertWikiResults("wiki", ["first", "second"], value)
  check(pages)
  for (const invalid of [undefined, {}, [], [{}], pages.slice(1), [...pages].reverse(), [...pages, ...pages]]) {
    expect(() => check(invalid)).toThrow()
  }
  expect(() => assertWikiResults("wiki", [], [])).toThrow()
})

it("rejects empty replays, incomplete cold writes and hits without parity", () => {
  const rootDir = mkdtempSync(join(tmpdir(), "bench-check-"))
  try {
    const store = new SharedObjectStore({ rootDir })
    const execution = {
      trusted: true, effectiveTier: "trusted:sandbox", claimedTier: "trusted:sandbox", actor: "bench",
      commitSha: "b".repeat(40), repository: "smithersai/smithers-ci", callerKind: "sandbox",
      sandboxId: null, downgraded: false, downgradeReason: null, verifiedAt: "2026-01-01"
    } as const
    const options = { repoRoot: rootDir, store, execution }
    const empty = runIncrementalReplay({ ...options, targets: [] })
    expect(() => assertReplaySample(empty, "cold")).toThrow()
    expect(() => assertReplaySample(empty, "warm")).toThrow()
    const cold = runIncrementalReplay(options)
    assertReplaySample(cold, "cold")
    expect(() => assertReplaySample({ ...cold, cacheWritesPerformed: 0 }, "cold")).toThrow()
    const unchecked = runIncrementalReplay({ ...options, verifyParity: false })
    expect(() => assertReplaySample(unchecked, "warm")).toThrow(/parity/)
    assertReplaySample(runIncrementalReplay(options), "warm")
  } finally {
    rmSync(rootDir, { recursive: true, force: true })
  }
})
