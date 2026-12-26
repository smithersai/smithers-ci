import { isDeepStrictEqual as same } from "node:util"
import { describe, expect, it } from "vitest"
import {
  type HistoryIntent,
  type MythicalCommit,
  type MythicalHistorySnapshot,
  MythicalHistorySequencer,
  verifyMythicalHistory
} from "./MythicalHistory.ts"

/**
 * Exhaustive bounded refinement check of the Mythical History lifecycle.
 *
 * `specStep` is a small specification without ranks, sorting, or a sha index. `project` maps a
 * specification state to the exact public snapshot. `explore` runs every intent from every state
 * reachable within the bounds. States are identified up to `seq` and notes, which is itself checked
 * by repeating each transition on a rehydrated machine with a shifted `seq` and no notes.
 * Larger histories, seeds that no intents can produce, and manifest digests are out of scope.
 */
type Machine = Pick<MythicalHistorySequencer, "apply" | "snapshot">
type Factory = (seed?: MythicalHistorySnapshot) => Machine
type SpecCommit = Pick<MythicalCommit, "epicId" | "state" | "lane" | "notes"> & { readonly shas: ReadonlyArray<string> }
interface SpecState {
  readonly seq: number
  readonly epics: ReadonlyArray<string>
  /** Plan order: commit `m<k>` is entry k - 1. */
  readonly commits: ReadonlyArray<SpecCommit>
}

const at = "2026-12-01T00:00:00.000Z"
const A = "a".repeat(40)
const B = "b".repeat(40)
/** Accepted spellings, listed instead of repeating production normalization. */
const SHAS = new Map([[A, A], [`  ${"A".repeat(40)}\n`, A], [B, B]])
const EPICS = ["e1", "e2"]
const EMPTY: SpecState = { seq: 0, epics: [], commits: [] }
const indexOf = (id: string) => Number(id.slice(1)) - 1

function specStep(s: SpecState, intent: HistoryIntent): SpecState | "refused" | "stutter" {
  const seq = s.seq + 1
  if (intent.type === "epic.add") {
    return s.epics.includes(intent.id) ? "refused" : { ...s, seq, epics: [...s.epics, intent.id] }
  }
  if (intent.type === "commit.plan") {
    if (!s.epics.includes(intent.epicId)) return "refused"
    return { ...s, seq, commits: [...s.commits, { epicId: intent.epicId, state: "planned", lane: null, notes: [], shas: [] }] }
  }
  const target = s.commits[indexOf(intent.id)]
  if (!target) return "refused"
  const put = (change: Partial<SpecCommit>): SpecState => ({
    ...s, seq, commits: s.commits.map((c) => (c === target ? { ...c, ...change } : c))
  })
  if (intent.type === "commit.note") {
    return put({ notes: [...target.notes, { section: intent.section, text: intent.text, at }] })
  }
  if (intent.type === "commit.fold") {
    const sha = SHAS.get(intent.sha)!
    if (s.commits.some((c) => c.shas.includes(sha))) return "stutter"
    return put({ state: "landed", shas: [...target.shas, sha] })
  }
  if (target.state === "landed") return "refused"
  if (intent.type === "commit.start") return put({ state: "working", lane: intent.lane })
  const text = `Approved in person by ${intent.by}`
  return put({ state: "approved", notes: [...target.notes, { section: "evidence", text, at }] })
}

/** Refinement mapping to the snapshot production must publish. */
function project(s: SpecState): MythicalHistorySnapshot {
  return {
    schemaVersion: "1.0.0",
    repository: "smithersai/smithers-ci",
    seq: s.seq,
    epics: s.epics.map((id, i) => ({ id, order: i + 1, title: id, summary: id })),
    commits: s.epics.flatMap((epic) =>
      s.commits
        .map(({ shas, ...c }, i) => ({
          ...c, id: `m${i + 1}`, title: "t", foldedRealCommits: shas.map((sha) => ({ sha, message: "r", landedAt: at }))
        }))
        .filter((c) => c.epicId === epic)
        .map((c, i) => ({ ...c, rank: i + 1 }))
    )
  }
}

/** Invariants read only from public snapshots, independent of `specStep`. */
function violation(before: MythicalHistorySnapshot, after: MythicalHistorySnapshot): string | undefined {
  if (after.seq === before.seq && !same(after, before)) return "state changed without a new seq"
  const shas = after.commits.flatMap((c) => c.foldedRealCommits.map((r) => r.sha))
  if (new Set(shas).size !== shas.length) return "real commit folded twice"
  if (after.commits.some((c) => (c.state === "landed") !== c.foldedRealCommits.length > 0)) return "landed without folds, or folds without landed"
  for (const old of before.commits) {
    const now = after.commits.find((c) => c.id === old.id)
    if (now?.epicId !== old.epicId || now.rank !== old.rank) return "commit lost its identity"
    if (old.state === "landed" && now.state !== "landed") return "commit left landed"
    if (!same(now.foldedRealCommits.slice(0, old.foldedRealCommits.length), old.foldedRealCommits)) return "folds rewritten"
  }
  return verifyMythicalHistory(after).issues[0]
}

/** Drops notes and moves `seq`, the two components that state identity ignores. */
const shift = (s: MythicalHistorySnapshot, by: number): MythicalHistorySnapshot => ({
  ...s, seq: s.seq + by, commits: s.commits.map((c) => ({ ...c, notes: [] }))
})

/** Breadth-first, so a reported trace is a shortest counterexample. */
function explore(maxCommits: number, lanes: ReadonlyArray<string>, shas: ReadonlyArray<string>, make: Factory) {
  const intents: HistoryIntent[] = [
    ...EPICS.map((id) => ({ type: "epic.add" as const, id, title: id, summary: id })),
    ...[...EPICS, "missing"].map((epicId) => ({ type: "commit.plan" as const, epicId, title: "t" })),
    ...Array.from({ length: maxCommits }, (_, i) => `m${i + 1}`).flatMap((id): HistoryIntent[] => [
      ...lanes.map((lane) => ({ type: "commit.start" as const, id, lane })),
      { type: "commit.note", id, section: "tried", text: "n", at },
      { type: "commit.approve", id, by: "p", at },
      ...[...SHAS.keys()].filter((sha) => shas.includes(SHAS.get(sha)!)).map((sha) => ({ type: "commit.fold" as const, id, sha, message: "r", landedAt: at }))
    ])
  ]
  const identity = (s: SpecState) => JSON.stringify([s.epics, s.commits.map((c) => ({ ...c, notes: 0 }))])
  const seen = new Set([identity(EMPTY)])
  const queue: Array<{ s: SpecState; trace: HistoryIntent[] }> = [{ s: EMPTY, trace: [] }]
  const edges = new Set<string>()
  for (const { s, trace } of queue) {
    const expected = project(s)
    for (const intent of intents) {
      const out = specStep(s, intent)
      const next = typeof out === "string" ? s : out
      if (next.commits.length > maxCommits) continue
      const live = make()
      for (const past of trace) live.apply(past)
      const before = live.snapshot()
      const result = live.apply(intent)
      const after = live.snapshot()
      const restored = make(shift(before, 1000))
      const again = restored.apply(intent)
      const problem =
        result.ok !== (out !== "refused") ? `expected ok=${!result.ok}`
        : result.ok && result.seq !== next.seq ? "wrong seq returned"
        : violation(before, after) ??
          (!same(after, project(next)) ? "snapshot does not refine the specification"
          : !same(before, expected) ? "earlier snapshot was mutated"
          : again.ok !== result.ok || !same(shift(restored.snapshot(), 0), shift(after, 1000)) ? "rehydrated machine diverged"
          : undefined)
      if (problem) return { states: seen.size, edges, problem, trace: [...trace, intent] }
      const slot = "id" in intent && intent.type !== "epic.add" ? indexOf(intent.id) : -1
      const from = s.commits[slot]
      if (from) edges.add(`${from.state}>${typeof out === "string" ? out : out.commits[slot]!.state}`)
      if (seen.size !== seen.add(identity(next)).size) queue.push({ s: next, trace: [...trace, intent] })
    }
  }
  return { states: seen.size, edges, problem: null, trace: [] }
}

describe("MythicalHistorySequencer refines its lifecycle specification", () => {
  // Closed form for two epics and L lanes: an open commit has 2 + 2L shapes and a landed one 1 + L lanes. One sha folds
  // into one commit 1 way. Two shas fold into one commit 4 ways or two commits 2 ways. For n commits that gives
  // f = 1, 6, 32, 160 (one lane, one sha) or 1, 18, 198 (two lanes, two shas).
  // The total is 1 + 2 * sum f(n) + 2 * sum 2^n f(n).
  it.each([
    { maxCommits: 3, lanes: ["l1"], shas: [A], states: 3_241 },
    { maxCommits: 2, lanes: ["l1", "l2"], shas: [A, B], states: 2_093 }
  ])("on every transition with $maxCommits commits, $lanes.length lanes, $shas.length shas", ({ maxCommits, lanes, shas, states }) => {
    const result = explore(maxCommits, lanes, shas, (seed) => new MythicalHistorySequencer(seed))
    expect(result).toMatchObject({ problem: null, trace: [], states })
    expect([...result.edges].sort().join(" ")).toBe(
      "approved>approved approved>landed approved>stutter approved>working landed>landed landed>refused landed>stutter " +
      "planned>approved planned>landed planned>planned planned>stutter planned>working " +
      "working>approved working>landed working>stutter working>working"
    )
  })

  it("finds the shortest counterexample when a landed commit can be reopened", () => {
    const reopening: Factory = (seed) => {
      const inner = new MythicalHistorySequencer(seed)
      // Inject an invalid transition directly. Invalid snapshots cannot be imported.
      let invalid: MythicalHistorySnapshot | undefined
      return {
        snapshot: () => invalid ?? inner.snapshot(),
        apply: (intent) => {
          const result = inner.apply(intent)
          if (result.ok || intent.type !== "commit.start") return result
          // Invalid transition: landed to working.
          const now = inner.snapshot()
          if (!now.commits.some((c) => c.id === intent.id)) return result
          const commits = now.commits.map((c) => (c.id === intent.id ? { ...c, state: "working" as const } : c))
          invalid = { ...now, seq: now.seq + 1, commits }
          return { ok: true, seq: now.seq + 1 }
        }
      }
    }
    const { trace, problem } = explore(3, ["l1"], [A], reopening)
    expect(problem).toBe("expected ok=false")
    expect(trace.map((i) => i.type)).toEqual(["epic.add", "commit.plan", "commit.fold", "commit.start"])
    const live = new MythicalHistorySequencer()
    expect(trace.map((i) => live.apply(i).ok)).toEqual([true, true, true, false])
  })
})
