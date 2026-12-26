import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { SharedObjectStore } from "../store/ObjectStore.ts"
import { signExecutionClaim, verifyExecutionTrust } from "../trust/ExecutionTrust.ts"
import {
  type ReplayTargetSpec,
  computeTargetActionKey,
  formatReplayReport,
  runIncrementalReplay
} from "./ReplayEngine.ts"

const SECRET = "replay-engine-test-secret-0123456789"
const SHA = "46412bca49c3a0f1234567890abcdef123456789"

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe("ReplayEngine (content-addressed incremental replay with trust isolation)", () => {
  it("populates shared cache on trusted cold run, achieves 100% warm hits with 0 mismatches on untrusted community run, and blocks untrusted cache writes", () => {
    const tmp = makeTempDir("smithers-replay-test-")
    const store = new SharedObjectStore({ rootDir: tmp })
    const now = new Date()
    const issuedAt = now.toISOString()
    const expiresAt = new Date(now.getTime() + 600_000).toISOString()

    const untrusted = verifyExecutionTrust({
      tier: "untrusted:community",
      callerKind: "person",
      actor: "alice-dev",
      repository: "smithersai/smithers-ci",
      commitSha: SHA,
      issuedAt,
      expiresAt
    })

    // 1. Untrusted cold run MUST execute cleanly but block ALL cache writes
    const coldUntrusted = runIncrementalReplay({
      repoRoot: process.cwd(),
      store,
      execution: untrusted
    })
    expect(coldUntrusted.totalTargets).toBe(9)
    expect(coldUntrusted.cacheHits).toBe(0)
    expect(coldUntrusted.cacheWritesPerformed).toBe(0)
    expect(coldUntrusted.cacheWritesBlocked).toBe(9)
    expect(store.stats().actionCacheEntries).toBe(0)

    // 2. Trusted sandbox cold run populates /ac and /cas
    const trusted = verifyExecutionTrust(
      signExecutionClaim(
        {
          tier: "trusted:sandbox",
          callerKind: "sandbox",
          actor: "cfbox-gate-04",
          repository: "smithersai/smithers-ci",
          commitSha: SHA,
          sandboxId: "cfbox-gate-04",
          issuedAt,
          expiresAt
        },
        SECRET
      ),
      { signingSecret: SECRET }
    )
    const coldTrusted = runIncrementalReplay({
      repoRoot: process.cwd(),
      store,
      execution: trusted
    })
    expect(coldTrusted.cacheHits).toBe(0)
    expect(coldTrusted.cacheWritesPerformed).toBe(9)
    expect(coldTrusted.mismatches).toBe(0)
    expect(store.stats().actionCacheEntries).toBe(9)

    // 3. Untrusted community warm replay gets 100% warm cache hits with 0 mismatches and > 5x speedup!
    const warmUntrusted = runIncrementalReplay({
      repoRoot: process.cwd(),
      store,
      execution: untrusted
    })
    expect(warmUntrusted.cacheHits).toBe(9)
    expect(warmUntrusted.hitRate).toBe(1)
    expect(warmUntrusted.mismatches).toBe(0)
    expect(warmUntrusted.cacheWritesPerformed).toBe(0)
    expect(warmUntrusted.speedupFactor).toBeGreaterThanOrEqual(5)
    expect(warmUntrusted.replayDigest).toBe(coldTrusted.replayDigest)

    const text = formatReplayReport(warmUntrusted)
    expect(text).toContain("UNTRUSTED COMMUNITY")
    expect(text).toContain("Mismatches: 0")
  })

  it("derives deterministic, domain-separated action keys, ignores symlinks, and invalidates on single-byte mutation", () => {
    const repo = makeTempDir("smithers-replay-keys-")
    const outside = makeTempDir("smithers-replay-outside-")
    mkdirSync(join(repo, "pkg"), { recursive: true })
    writeFileSync(join(repo, "pkg", "a.ts"), "export const v = 1\n", "utf8")
    writeFileSync(join(outside, "secret.txt"), "outside-secret\n", "utf8")
    symlinkSync(join(outside, "secret.txt"), join(repo, "pkg", "escape-link.txt"))

    const targetA: ReplayTargetSpec = {
      id: "target-a",
      label: "Target A",
      category: "core",
      inputGlobs: ["pkg"],
      simulatedColdMs: 500
    }
    const targetB: ReplayTargetSpec = {
      ...targetA,
      id: "target-b"
    }

    const keyA1 = computeTargetActionKey(repo, targetA)
    const keyA2 = computeTargetActionKey(repo, targetA)
    const keyB = computeTargetActionKey(repo, targetB)

    // Deterministic and symlink skipped
    expect(keyA1).toEqual(keyA2)
    expect(keyA1.inputFileCount).toBe(1)
    // Domain-separated by target id even on identical inputs
    expect(keyA1.actionKey).not.toBe(keyB.actionKey)

    // Single-byte mutation invalidates the action key
    writeFileSync(join(repo, "pkg", "a.ts"), "export const v = 2\n", "utf8")
    const keyAMutated = computeTargetActionKey(repo, targetA)
    expect(keyAMutated.actionKey).not.toBe(keyA1.actionKey)
  })

  it("detects cached payload parity mismatches when verifyParity is enabled", () => {
    const repo = makeTempDir("smithers-replay-parity-repo-")
    const storeDir = makeTempDir("smithers-replay-parity-store-")
    mkdirSync(join(repo, "src"), { recursive: true })
    writeFileSync(join(repo, "src", "mod.ts"), "export const x = 42\n", "utf8")

    const store = new SharedObjectStore({ rootDir: storeDir })
    const now = new Date()
    const issuedAt = now.toISOString()
    const expiresAt = new Date(now.getTime() + 600_000).toISOString()
    const trusted = verifyExecutionTrust(
      signExecutionClaim(
        {
          tier: "trusted:sandbox",
          callerKind: "sandbox",
          actor: "cfbox-parity-01",
          repository: "smithersai/smithers-ci",
          commitSha: SHA,
          sandboxId: "cfbox-parity-01",
          issuedAt,
          expiresAt
        },
        SECRET
      ),
      { signingSecret: SECRET }
    )
    const spec: ReplayTargetSpec = {
      id: "parity-check",
      label: "Parity target",
      category: "core",
      inputGlobs: ["src"],
      simulatedColdMs: 400
    }
    const { actionKey } = computeTargetActionKey(repo, spec)
    store.putActionCache(
      actionKey,
      JSON.stringify({ targetId: spec.id, actionKey, corrupted: true }),
      { exitCode: 0, durationMs: 5 },
      trusted
    )

    const report = runIncrementalReplay({
      repoRoot: repo,
      store,
      execution: trusted,
      targets: [spec],
      verifyParity: true
    })
    expect(report.cacheHits).toBe(1)
    expect(report.mismatches).toBe(1)
    expect(report.targets[0]?.parityChecked).toBe(true)
    expect(report.targets[0]?.mismatch).toBe(true)
  })
})

it("confines explicitly named inputs below linked directories", () => {
  const parent = makeTempDir("replay-boundary-")
  const repo = join(parent, "repo")
  mkdirSync(repo)
  writeFileSync(join(parent, "private"), "outside")
  symlinkSync(parent, join(repo, "link"))
  const key = (path: string) => computeTargetActionKey(repo, {
    id: "boundary", category: "security", label: "boundary", simulatedColdMs: 1, inputGlobs: [path]
  })
  expect(key("link/private").inputFileCount).toBe(0)
  expect(() => key("../private")).toThrow(/inside repository/)
  expect(() => key(parent)).toThrow(/inside repository/)
})

it("expands overlapping recursive globs without including unrelated files", () => {
  const root = makeTempDir("smithers-replay-globs-")
  mkdirSync(join(root, "src/lib"), { recursive: true })
  mkdirSync(join(root, "src/dist"))
  const spec: ReplayTargetSpec = {
    id: "types", label: "types", category: "core", simulatedColdMs: 1,
    inputGlobs: ["src/**/*.ts", "src/lib/*.ts", "src/a.ts"]
  }
  const read = () => computeTargetActionKey(root, spec)
  for (const file of ["a.ts", "lib/b.ts", "dist/c.ts", "d.js"]) writeFileSync(join(root, "src", file), "a")
  const before = read()
  expect(before.inputFileCount).toBe(2)
  writeFileSync(join(root, "src/d.js"), "b")
  writeFileSync(join(root, "src/dist/c.ts"), "b")
  expect(read()).toEqual(before)
  writeFileSync(join(root, "src/lib/b.ts"), "b")
  expect(read().actionKey).not.toBe(before.actionKey)
})
