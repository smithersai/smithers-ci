import { describe, expect, it } from "vitest"
import { type Property, type Rng, check } from "../../verify/property.ts"
import {
  type HistoryIntent,
  type MythicalHistorySnapshot,
  MythicalHistorySequencer,
  verifyMythicalHistory
} from "./MythicalHistory.ts"

type HistoryStep = HistoryIntent | { readonly type: "restore" }

const at = "2026-12-24T00:00:00.000Z"
const SHAS = ["a", "b", "c", "d"].map((digit) => digit.repeat(40))
const normalizeSha = (sha: string) => sha.trim().toLowerCase()
const restore: HistoryStep = { type: "restore" }
const addEpic = (id: string): HistoryStep => ({ type: "epic.add", id, title: `Epic ${id}`, summary: "s" })
const plan = (epicId: string, title = "t"): HistoryStep => ({ type: "commit.plan", epicId, title })
const fold = (id: string, sha: string): HistoryStep => ({ type: "commit.fold", id, sha, message: "m", landedAt: at })

function generateStep(rng: Rng): HistoryStep {
  const id = rng.pick(["m1", "m2", "m3", "m4"])
  const sha = rng.pick(SHAS)
  const kind = rng.int(12)
  if (kind < 2) return addEpic(rng.pick(["e1", "e2", "e3"]))
  if (kind < 5) return plan(rng.pick(["e1", "e2", "e3"]), `Title ${rng.int(9)}`)
  if (kind < 7) return { type: "commit.start", id, lane: `lane-${rng.int(3)}` }
  if (kind < 8) return { type: "commit.note", id, section: rng.pick(["tried", "superseded"]), text: `n${rng.int(9)}`, at }
  if (kind < 9) return { type: "commit.approve", id, by: `person-${rng.int(3)}`, at }
  return kind < 11 ? fold(id, rng.pick([sha, sha.toUpperCase(), ` ${sha}\n`])) : restore
}

function outcome(log: ReadonlyArray<HistoryIntent>, next: HistoryIntent): "applied" | "unchanged" | "refused" {
  const hasEpic = (id: string) => log.some((e) => e.type === "epic.add" && e.id === id)
  if (next.type === "epic.add") return hasEpic(next.id) ? "refused" : "applied"
  if (next.type === "commit.plan") return hasEpic(next.epicId) ? "applied" : "refused"
  const planned = log.filter((e) => e.type === "commit.plan").map((_, i) => `m${i + 1}`)
  if (!planned.includes(next.id)) return "refused"
  if (next.type === "commit.note") return "applied"
  const folds = log.filter((e) => e.type === "commit.fold")
  if (next.type !== "commit.fold") return folds.some((e) => e.id === next.id) ? "refused" : "applied"
  return folds.some((e) => normalizeSha(e.sha) === normalizeSha(next.sha)) ? "unchanged" : "applied"
}

/** The oracle derives every field from the log of accepted intents, with no incremental state. */
function snapshotFromLog(log: ReadonlyArray<HistoryIntent>): MythicalHistorySnapshot {
  const epics = log.filter((e) => e.type === "epic.add")
  const plans = log.filter((e) => e.type === "commit.plan").map((e, i) => ({ ...e, id: `m${i + 1}` }))
  const commitFor = (planned: (typeof plans)[number], i: number) => {
    const own = log.filter((e) => "id" in e && e.type !== "epic.add" && e.id === planned.id)
    const folds = own.filter((e) => e.type === "commit.fold")
    const moves = own.filter((e) => e.type === "commit.start" || e.type === "commit.approve")
    const reached = moves.at(-1)?.type === "commit.start" ? "working" : moves.length > 0 ? "approved" : "planned"
    return {
      id: planned.id,
      epicId: planned.epicId,
      rank: i + 1,
      title: planned.title,
      state: folds.length > 0 ? ("landed" as const) : (reached as "working" | "approved" | "planned"),
      lane: own.filter((e) => e.type === "commit.start").at(-1)?.lane ?? null,
      notes: own.flatMap((e) => {
        if (e.type === "commit.note") return [{ section: e.section, text: e.text, at }]
        if (e.type !== "commit.approve") return []
        return [{ section: "evidence" as const, text: `Approved in person by ${e.by}`, at }]
      }),
      foldedRealCommits: folds.map((e) => ({ sha: normalizeSha(e.sha), message: e.message, landedAt: at }))
    }
  }
  return {
    schemaVersion: "1.0.0",
    repository: "smithersai/smithers-ci",
    seq: log.length,
    epics: epics.map((e, i) => ({ id: e.id, order: i + 1, title: e.title, summary: e.summary })),
    commits: epics.flatMap((epic) => plans.filter((p) => p.epicId === epic.id).map(commitFor))
  }
}

const eventLog: Property<HistoryStep> = {
  name: "history event log",
  cases: 200,
  examples: [
    [addEpic("e1"), plan("e1"), fold("m1", SHAS[0]!.toUpperCase()), restore, fold("m1", SHAS[0]!)],
    [addEpic("e1"), addEpic("e2"), plan("e1"), plan("e1"), plan("e2")],
    [restore, addEpic("e1")],
    [addEpic("e1"), plan("e1"), fold("m1", SHAS[0]!), { type: "commit.start", id: "m1", lane: "l" }]
  ],
  generate: (rng) => rng.list(40, () => generateStep(rng)),
  run: (steps) => {
    let sequencer = new MythicalHistorySequencer()
    const log: HistoryIntent[] = []
    const published: Array<{ readonly snapshot: MythicalHistorySnapshot; readonly json: string }> = []
    for (const step of steps) {
      if (step.type === "restore") {
        const snapshot = sequencer.snapshot()
        published.push({ snapshot, json: JSON.stringify(snapshot) })
        sequencer = new MythicalHistorySequencer(snapshot)
        continue
      }
      const expected = outcome(log, step)
      const actual = sequencer.apply(step)
      if (expected === "applied") log.push(step)
      expect(actual.ok ? actual.seq : "refused").toBe(expected === "refused" ? "refused" : log.length)
    }
    expect(sequencer.snapshot()).toEqual(snapshotFromLog(log))
    expect(verifyMythicalHistory(sequencer.snapshot())).toEqual({ valid: true, issues: [] })
    // A published snapshot is a value: later intents must not reach back into it.
    for (const old of published) expect(JSON.stringify(old.snapshot)).toBe(old.json)
  }
}

const manifestChain: Property<HistoryStep> = {
  name: "history manifest chain",
  cases: 100,
  examples: [[addEpic("e1"), plan("e1"), plan("e1")]],
  generate: (rng) => [addEpic("e1"), addEpic("e2"), ...rng.list(30, () => generateStep(rng))],
  run: (steps) => {
    const sequencer = new MythicalHistorySequencer()
    for (const step of steps) if (step.type !== "restore") sequencer.apply(step)
    const snapshot = sequencer.snapshot()
    const { entries } = sequencer.exportManifest()
    snapshot.commits.forEach((commit, index) => {
      expect(entries[index]).toMatchObject({ id: commit.id, parentId: snapshot.commits[index - 1]?.id ?? null })
      // Editing a commit rewrites its own hash and every descendant's, and nothing earlier.
      const commits = snapshot.commits.map((c, i) => (i === index ? { ...c, title: `${c.title} (edited)` } : c))
      const edited = new MythicalHistorySequencer({ ...snapshot, commits }).exportManifest().entries
      const kept = edited.map((e, i) => e.deterministicHash === entries[i]!.deterministicHash)
      expect(kept).toEqual(entries.map((_, i) => i < index))
    })
  }
}

describe("MythicalHistorySequencer properties", () => {
  it("matches its event log across refusals, repeated folds and restores", () => check(eventLog))
  it("commits each manifest hash to every ancestor", () => check(manifestChain))
})
