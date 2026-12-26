import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { type IncrementalReplayReport, runIncrementalReplay } from "../ci/ReplayEngine.ts"
import { SharedObjectStore } from "../store/ObjectStore.ts"
import { signExecutionClaim, verifyExecutionTrust } from "../trust/ExecutionTrust.ts"

const CLI_ENTRY = resolve("bin/smithers-ci.mjs")
const KEY = "replay-journey-fixture-key-0123456789"
let repo: string

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "smithers-replay-journey-"))
  mkdirSync(join(repo, "wiki"))
  writeFileSync(join(repo, "wiki/index.md"), "original\n")
})
afterEach(() => rmSync(repo, { recursive: true, force: true }))

const storePath = (...parts: string[]) => join(repo, ".smithers/object-store", ...parts)

/** A trusted sandbox fills the on-disk cache that later contributor processes read. */
function publish(): IncrementalReplayReport {
  const now = Date.now()
  const claim = signExecutionClaim(
    {
      tier: "trusted:sandbox",
      callerKind: "sandbox",
      actor: "cfbox-replay",
      sandboxId: "cfbox-replay",
      repository: "smithersai/smithers-ci",
      commitSha: "a".repeat(40),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 600_000).toISOString()
    },
    KEY
  )
  const execution = verifyExecutionTrust(claim, { signingSecret: KEY })
  return runIncrementalReplay({ repoRoot: repo, store: new SharedObjectStore({ rootDir: storePath() }), execution })
}

function replay() {
  const args = ["--experimental-strip-types", CLI_ENTRY, "replay", "--json"]
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: repo, encoding: "utf8", timeout: 15_000 })
  return { status, stderr, report: stdout ? (JSON.parse(stdout) as IncrementalReplayReport) : null }
}

const missed = (report: IncrementalReplayReport | null) => report?.targets.filter((t) => !t.cacheHit).map((t) => t.id)

it("reuses a published cache across CLI processes, reruns edited inputs, and recovers from bad entries", () => {
  const published = publish()
  const warm = { status: 0, report: { mode: "simulation", comparisons: published.totalTargets, cacheMisses: 0, mismatches: 0, replayDigest: published.replayDigest } }
  expect(replay()).toMatchObject(warm)

  writeFileSync(join(repo, "wiki/index.md"), "edited\n")
  const edited = replay()
  expect(edited.status, edited.stderr).toBe(0)
  expect(missed(edited.report)).toEqual(["wiki-graph"])
  expect(edited.report?.cacheWritesPerformed).toBe(0)
  writeFileSync(join(repo, "wiki/index.md"), "original\n")
  expect(replay()).toMatchObject(warm)

  const record = (id: string) => storePath("ac", `${published.targets.find((t) => t.id === id)!.actionKey}.json`)
  const read = (id: string) => JSON.parse(readFileSync(record(id), "utf8")) as { casDigest: string }

  // Another target's intact result: the report names the target and the process fails.
  writeFileSync(record("wiki-graph"), JSON.stringify({ ...read("wiki-graph"), casDigest: read("ci-workflows").casDigest }))
  const wrong = replay()
  expect(wrong.status).toBe(1)
  expect(wrong.report?.targets.filter((t) => t.mismatch).map((t) => t.id)).toEqual(["wiki-graph"])
  unlinkSync(record("wiki-graph"))
  expect(missed(publish())).toEqual(["wiki-graph"])

  // Damaged result bytes: the process fails without printing a report.
  const blob = storePath("cas", read("wiki-graph").casDigest)
  writeFileSync(blob, "{")
  expect(replay()).toMatchObject({ status: 1, report: null, stderr: expect.stringContaining("CAS integrity check failed") })
  unlinkSync(blob)
  expect(missed(replay().report)).toEqual(["wiki-graph"])
  expect(missed(publish())).toEqual(["wiki-graph"])
  expect(replay()).toMatchObject(warm)
})

it("labels a cold simulation without comparisons in both CLI formats", () => {
  rmSync(join(repo, "wiki"), { recursive: true })
  const cold = replay()
  expect(cold.status, cold.stderr).toBe(0)
  expect(cold.report).toMatchObject({ mode: "simulation", comparisons: 0, cacheHits: 0 })
  const text = spawnSync(process.execPath, ["--experimental-strip-types", CLI_ENTRY, "replay"], {
    cwd: repo, encoding: "utf8", timeout: 15_000
  })
  expect(text.status, text.stderr).toBe(0)
  expect(text.stdout).toContain("Simulation only")
  expect(text.stdout).toContain("No cached results compared")
  expect(text.stdout).not.toContain("Mismatches: 0")
  expect(text.stdout).not.toContain("faster")
})
