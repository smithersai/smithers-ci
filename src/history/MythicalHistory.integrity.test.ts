import { describe, expect, it } from "vitest"
import {
  type HistoryIntent,
  type MythicalCommit,
  type MythicalHistorySnapshot,
  MythicalHistorySequencer,
  verifyMythicalHistory
} from "./MythicalHistory.ts"

const SHA_A = "abcdef0000000000000000000000000000000001"
const SHA_B = "abcdef0000000000000000000000000000000002"
const landedAt = "2026-11-27T08:00:00.000Z"

const commit = (id: string, epicId: string, rank: number, shas: string[] = []): MythicalCommit => ({
  id,
  epicId,
  rank,
  title: `Title ${id}`,
  state: shas.length > 0 ? "landed" : "planned",
  lane: null,
  notes: [],
  foldedRealCommits: shas.map((sha) => ({ sha, message: `feat: ${id}`, landedAt }))
})
const history = (...commits: MythicalCommit[]): MythicalHistorySnapshot => ({
  schemaVersion: "1.0.0",
  repository: "smithersai/smithers-ci",
  seq: 7,
  epics: [
    { id: "e1", order: 1, title: "First", summary: "" },
    { id: "e2", order: 2, title: "Second", summary: "" }
  ],
  commits
})
const entriesOf = (...commits: MythicalCommit[]) =>
  new MythicalHistorySequencer(history(...commits)).exportManifest().entries

describe("Mythical History integrity", () => {
  it("reports every violation, matching real commits regardless of case", () => {
    const m1 = commit("m1", "e1", 1, [SHA_A])
    expect(verifyMythicalHistory(history(m1, commit("m2", "e2", 1, [SHA_B])))).toEqual({ valid: true, issues: [] })
    const upper = SHA_A.toUpperCase()
    expect(verifyMythicalHistory(history(m1, commit("m1", "e1", 2), commit("m3", "gone", 1, [upper])))).toEqual({
      valid: false,
      issues: [
        "Duplicate mythical commit id m1",
        "Commit m3 references unknown epic gone",
        `Real commit ${upper} folded into more than one mythical commit`
      ]
    })
  })

  it("remembers folds from a seed so a landed commit cannot be folded again elsewhere", () => {
    const seed = history(commit("m1", "e1", 1, [SHA_A.toUpperCase()]), commit("m2", "e2", 1))
    const seq = new MythicalHistorySequencer(seed)
    expect(seq.apply({ type: "commit.fold", id: "m2", sha: ` ${SHA_A} `, message: "again" })).toEqual({ ok: true, seq: 7 })
    expect(seq.snapshot()).toEqual(history(commit("m1", "e1", 1, [SHA_A]), commit("m2", "e2", 1)))
    expect(seed.commits[0]?.foldedRealCommits[0]?.sha).toBe(SHA_A.toUpperCase())
  })

  it("leaves the seed and earlier snapshots untouched by later intents", () => {
    const seed = history(commit("m1", "e1", 1))
    const seq = new MythicalHistorySequencer(seed)
    const before = seq.snapshot()
    expect(seq.apply({ type: "epic.add", id: "e3", title: "Third", summary: "" })).toEqual({ ok: true, seq: 8 })
    expect(seq.apply({ type: "commit.fold", id: "m1", sha: SHA_A, message: "feat" })).toEqual({ ok: true, seq: 9 })
    expect(seed).toEqual(history(commit("m1", "e1", 1)))
    expect(before).toEqual(seed)
  })

  it.each<[HistoryIntent, string]>([
    [{ type: "epic.add", id: "e1", title: "Again", summary: "" }, "epic e1 already exists"],
    [{ type: "epic.add", id: " ", title: "Blank", summary: "" }, "empty epic identifier"],
    [{ type: "commit.plan", epicId: "gone", title: "Orphan" }, "unknown epic gone"],
    [{ type: "commit.start", id: "m1", lane: "x" }, "commit m1 already landed"],
    [{ type: "commit.approve", id: "m1", by: "roninjin10" }, "commit m1 already landed"],
    [{ type: "commit.fold", id: "m9", sha: SHA_B, message: "x" }, "unknown commit m9"]
  ])("refuses %j without changing history", (intent, refusal) => {
    const seq = new MythicalHistorySequencer(history(commit("m1", "e1", 1, [SHA_A])))
    const before = seq.snapshot()
    expect(seq.apply(intent)).toEqual({ ok: false, refusal })
    expect(seq.snapshot()).toEqual(before)
  })

  it("orders the parent chain by epic and rank, not by planning order", () => {
    const entries = entriesOf(commit("m1", "e2", 1), commit("m2", "e1", 2), commit("m3", "e1", 1))
    expect(entries.map((e) => [e.id, e.parentId])).toEqual([["m3", null], ["m2", "m3"], ["m1", "m2"]])
  })

  it("chains hashes so a change reaches every descendant and no ancestor", () => {
    const hashes = (m2: MythicalCommit) =>
      entriesOf(commit("m1", "e1", 1, [SHA_A]), m2, commit("m3", "e2", 1)).map((e) => e.deterministicHash)
    const m2 = commit("m2", "e1", 2)
    const base = hashes(m2)
    const { foldedRealCommits } = commit("m2", "e1", 2, [SHA_B])
    for (const edit of [{ title: "Reworded" }, { state: "working" as const }, { state: "landed" as const, foldedRealCommits }]) {
      const next = hashes({ ...m2, ...edit })
      expect(next.map((hash, i) => hash === base[i])).toEqual([true, false, false])
    }
  })
})

it("allocates beyond sparse seeds and normalizes folds in lookup, verification and search", () => {
  const seed = history({ ...commit("m2", "e1", 7, [`  ${SHA_A.toUpperCase()} `]), lane: "build-lane" })
  const seq = new MythicalHistorySequencer(seed)
  expect(seq.search(SHA_A)).toHaveLength(1)
  expect(seq.search("BUILD-LANE")).toHaveLength(1)
  seq.apply({ type: "commit.plan", epicId: "e1", title: "Next" })
  expect(seq.snapshot().commits.at(-1)).toMatchObject({ id: "m3", rank: 8 })
  expect(seq.apply({ type: "commit.fold", id: "m3", sha: SHA_A, message: "" })).toEqual({ ok: true, seq: 8 })
  expect(verifyMythicalHistory(history(seed.commits[0]!, commit("m3", "e1", 8, [SHA_A]))).valid).toBe(false)
})
