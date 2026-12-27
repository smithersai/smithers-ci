import assert from "node:assert/strict"
import { DEFAULT_REPLAY_TARGETS, type IncrementalReplayReport } from "../src/ci/ReplayEngine.ts"

export function assertReplaySample(report: IncrementalReplayReport, mode: "cold" | "warm"): void {
  const count = DEFAULT_REPLAY_TARGETS.length
  const warm = mode === "warm"
  assert(count > 0, "Replay benchmark needs targets")
  assert.equal(report.totalTargets, count)
  assert.equal(report.targets.length, count)
  assert.equal(report.cacheHits, warm ? count : 0)
  assert.equal(report.cacheMisses, warm ? 0 : count)
  assert.equal(report.cacheWritesPerformed, warm ? 0 : count)
  assert.equal(report.cacheWritesBlocked, 0)
  assert.equal(report.mismatches, 0)
  for (const [index, target] of report.targets.entries()) {
    assert.equal(target.id, DEFAULT_REPLAY_TARGETS[index]!.id)
    assert.equal(target.cacheHit, warm, target.id)
    assert.equal(target.cacheWritten, !warm, target.id)
    assert.equal(target.parityChecked, warm, `${mode} replay parity for ${target.id}`)
    assert.equal(target.mismatch, false, target.id)
    assert.equal(target.exitCode, 0, target.id)
  }
}

export function assertWikiResults(query: string, expected: readonly string[], pages: unknown): void {
  assert(expected.length > 0, `Expected wiki fixture hits for "${query}"`)
  assert(Array.isArray(pages), `Expected wiki_search pages for "${query}"`)
  assert.deepEqual(pages.map(page => page?.slug), expected, `Unexpected wiki_search results for "${query}"`)
}
