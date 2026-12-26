import { spawn } from "node:child_process"
import { DatabaseSync } from "node:sqlite"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { VerifiedExecution } from "../trust/ExecutionTrust.ts"
import { SharedObjectStore } from "./ObjectStore.ts"

const KEY = "a".repeat(64)
const execution = (actor: string, trusted = false): VerifiedExecution => ({
  effectiveTier: trusted ? "trusted:sandbox" : "untrusted:community",
  claimedTier: trusted ? "trusted:sandbox" : "untrusted:community",
  callerKind: trusted ? "sandbox" : "person",
  actor,
  repository: "smithersai/smithers-ci",
  commitSha: "0617b070eb12a1b2c3d4e5f60718293a4b5c6d7e",
  sandboxId: trusted ? actor : null,
  trusted,
  downgraded: false,
  downgradeReason: null,
  verifiedAt: "2026-11-27T08:00:00.000Z"
})
const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const setup = (maxUntrustedObjectsPerActor = 2) => {
  const rootDir = mkdtempSync(join(tmpdir(), "smithers-store-bounds-"))
  tempDirs.push(rootDir)
  const store = new SharedObjectStore({ rootDir, maxUntrustedObjectsPerActor, maxUntrustedBytesPerActor: 10 })
  const put = (actor: string, name: string, data: string) =>
    store.putArtifact(name, data, { contentType: "text/plain", execution: execution(actor) })
  const cache = (key: string) =>
    store.putActionCache(key, "payload", { exitCode: 0, durationMs: 5 }, execution("cfbox-01", true))
  return { store, put, cache, recordPath: join(rootDir, "ac", `${KEY}.json`) }
}
const failsWith = (code: string) => expect.objectContaining({ name: "ObjectStoreError", code })

describe("SharedObjectStore untrusted quotas", () => {
  it("accepts exactly the byte quota and leaves nothing behind when one more byte is refused", () => {
    const { store, put } = setup()
    put("alice", "a.txt", "1234567890")
    const before = store.stats()
    expect(before).toMatchObject({ untrustedArtifacts: 1, untrustedCasObjects: 1, totalBytes: 10 })
    expect(() => put("alice", "b.txt", "x")).toThrow(failsWith("quota_exceeded"))
    expect(store.stats()).toEqual(before)
  })

  it("lets an actor at quota replace its own artifact without charging other actors", () => {
    const { store, put } = setup(1)
    put("alice", "a.txt", "1234567890")
    const alice = put("alice", "a.txt", "0987654321")
    expect(store.getArtifact(alice.key)?.data.toString()).toBe("0987654321")
    const bob = put("bob", "a.txt", "1234567890")
    expect(store.listArtifacts().map((a) => a.key)).toEqual([bob.key, alice.key])
    expect(() => put("alice", "b.txt", "")).toThrow(failsWith("quota_exceeded"))
  })
})

describe("SharedObjectStore input validation", () => {
  it.each(["", ".hidden", "../escape", "a/b", "a".repeat(129)])("rejects artifact name %j before writing", (name) => {
    const { store, put } = setup()
    expect(() => put("alice", name, "x")).toThrow(failsWith("invalid_name"))
    expect(store.stats()).toMatchObject({ untrustedArtifacts: 0, untrustedCasObjects: 0 })
    expect(put("alice", "a".repeat(128), "x").name).toHaveLength(128)
  })

  it.each(["../artifacts-index.json", "A".repeat(64), "a".repeat(63)])("rejects malformed digest %j", (digest) => {
    const { store, cache } = setup()
    for (const use of [() => store.getCas(digest), () => store.getActionCache(digest), () => cache(digest)]) {
      expect(use).toThrow(failsWith("invalid_digest"))
    }
    expect(store.stats()).toMatchObject({ casObjects: 0, actionCacheEntries: 0 })
  })
})

describe("SharedObjectStore action cache records", () => {
  it.each([
    { trustTier: "untrusted:community" },
    { exitCode: null },
    { durationMs: null },
    { casDigest: "../artifacts-index.json" }
  ])("fails closed on a record altered with %j", (overrides) => {
    const { store, cache, recordPath } = setup()
    writeFileSync(recordPath, JSON.stringify({ ...cache(KEY), ...overrides }))
    expect(() => store.getActionCache(KEY)).toThrow(failsWith("integrity_mismatch"))
  })

  it.each(["", "{\"actionKey\":", "null", "[]"])("fails closed on misshapen record %j", (raw) => {
    const { store, recordPath } = setup()
    writeFileSync(recordPath, raw)
    expect(() => store.getActionCache(KEY)).toThrow(failsWith("integrity_mismatch"))
  })

  it("treats a record whose blob is absent as a miss, never as an empty hit", () => {
    const [warm, fresh] = [setup(), setup()]
    warm.cache(KEY)
    writeFileSync(fresh.recordPath, readFileSync(warm.recordPath))
    expect(warm.store.getActionCache(KEY)?.payload.toString()).toBe("payload")
    expect(fresh.store.getActionCache(KEY)).toBeNull()
  })
})

describe("artifact index transactions", () => {
  it.each(["null", "{}", "[null]", '[{"name":"a"}]', "[bad"])("preserves corrupt index bytes %s", (raw) => {
    const { store, put } = setup()
    const path = join(store.rootDir, "artifacts-index.json")
    writeFileSync(path, raw)
    expect(() => put("alice", "a", "text")).toThrow(/Corrupt artifact index/)
    expect(readFileSync(path, "utf8")).toBe(raw)
  })

  it("keeps shared blobs and pinned CAS data, and reclaims retired content", () => {
    const { store, put } = setup()
    const shared = put("bob", "b", "old")
    put("alice", "a", "old")
    for (let i = 0; i < 25; i++) put("alice", "a", String(i))
    expect(store.stats().untrustedCasObjects).toBe(2)
    expect(store.getArtifact(shared.key)?.data.toString()).toBe("old")
    put("bob", "b", "24")
    expect(store.stats().untrustedCasObjects).toBe(1)

    const trusted = execution("builder", true)
    const options = { execution: trusted, contentType: "text/plain" }
    const pinned = store.putArtifact("a", "pinned", options)
    store.putCas("pinned", trusted)
    store.putArtifact("a", "next", options)
    store.putArtifact("a", "new", options)
    expect(store.getCas(pinned.sha256)?.toString()).toBe("pinned")
    expect(store.stats().casObjects).toBe(2)
  })

  it("preflights both reports and prunes only previous reports by this actor", () => {
    const { store } = setup(100)
    const item = (name: string) => ({ name, contentType: "text/plain", data: "" })
    const reports = [item("lighthouse-audit.json"), item("lighthouse-audit.html")]
    const old = { ...execution("alice"), commitSha: "1".repeat(40) }
    store.putArtifacts([...reports, ...Array.from({ length: 97 }, (_, i) => item(`file-${i}`))], old)
    store.putArtifacts(reports, execution("bob"))
    const before = store.listArtifacts()
    expect(() => store.putArtifacts(reports, execution("alice"))).toThrow(/prune-audits/)
    expect(store.listArtifacts()).toEqual(before)
    expect(store.pruneAudits("alice", execution("alice").commitSha)).toBe(2)
    expect(store.putArtifacts(reports, execution("alice"))).toHaveLength(2)
    expect(store.listArtifacts().filter((a) => a.actor === "bob")).toHaveLength(2)
  })

  it.each([1, 2])("serializes two processes with %i free slots", async (slots) => {
    const { store } = setup(slots)
    const lock = new DatabaseSync(join(store.rootDir, "artifacts.lock.sqlite"))
    lock.exec("BEGIN IMMEDIATE")
    const writers = ["one", "two"].map((name) => {
      const source = `
        import { SharedObjectStore } from ${JSON.stringify(new URL("./ObjectStore.ts", import.meta.url).href)}
        const store = new SharedObjectStore({rootDir: ${JSON.stringify(store.rootDir)}, maxUntrustedObjectsPerActor: ${slots}})
        process.stdout.write("ready")
        try {
          store.putArtifact("${name}", "${name}", {contentType: "text/plain", execution: ${JSON.stringify(execution("actor"))}})
        } catch (error) {
          if (error.code !== "quota_exceeded") throw error
          process.exitCode = 2
        }
      `
      const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", source])
      const ready = new Promise<void>((resolve, reject) => {
        child.stdout.once("data", () => resolve())
        child.once("error", reject)
        child.once("exit", () => reject(new Error("Writer exited before initialization")))
      })
      const done = new Promise((resolve) => child.once("close", resolve))
      return { ready, done }
    })
    try {
      await Promise.all(writers.map((w) => w.ready))
    } finally {
      lock.close()
    }
    expect((await Promise.all(writers.map((w) => w.done))).sort()).toEqual(slots === 2 ? [0, 0] : [0, 2])
    const reopened = new SharedObjectStore({ rootDir: store.rootDir })
    expect(reopened.listArtifacts()).toHaveLength(slots)
    for (const entry of reopened.listArtifacts()) expect(reopened.getArtifact(entry.key)?.data.toString()).toBe(entry.name)
  })
})
