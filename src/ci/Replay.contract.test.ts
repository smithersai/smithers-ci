import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { type Property, check } from "../../verify/property.ts"
import { SharedObjectStore } from "../store/ObjectStore.ts"
import { signExecutionClaim, verifyExecutionTrust } from "../trust/ExecutionTrust.ts"
import {
  DEFAULT_REPLAY_TARGETS,
  type IncrementalReplayReport,
  type ReplayTargetResult,
  type ReplayTargetSpec,
  computeTargetActionKey,
  formatReplayReport,
  runIncrementalReplay
} from "./ReplayEngine.ts"

type Files = Readonly<Record<string, string | Uint8Array>>

const SHA = "46412bca49c3a0f1234567890abcdef123456789"
const SIGNING_SECRET = "replay-contract-test-secret-0123456789"
const REPOSITORY = "smithersai/smithers-ci"

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "smithers-replay-contract-"))
  tempDirs.push(dir)
  return dir
}

function releaseTempDirs(): void {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
}

function writeFiles(root: string, files: Files): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

function makeRepo(files: Files): string {
  const root = makeTempDir()
  writeFiles(root, files)
  return root
}

function makeStore(): SharedObjectStore {
  return new SharedObjectStore({ rootDir: makeTempDir() })
}

function makeSpec(overrides: Partial<ReplayTargetSpec> = {}): ReplayTargetSpec {
  return {
    id: "unit",
    label: "Unit target",
    category: "core",
    inputGlobs: ["src"],
    simulatedColdMs: 1000,
    ...overrides
  }
}

function keyOf(root: string, inputGlobs: ReadonlyArray<string> = ["src"]) {
  return computeTargetActionKey(root, makeSpec({ inputGlobs }))
}

function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex")
}

/** Restates the version 1 key encoding independently, so it identifies the exact selected file set. */
function expectedKey(id: string, files: Files): string {
  const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return sha256(
    `smithers-ci-replay-v1\0${id}\0` + entries.map(([path, content]) => `${path}\0${sha256(content)}\n`).join("")
  )
}

function claimWindow() {
  return {
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString()
  }
}

function trustedExecution() {
  return verifyExecutionTrust(
    signExecutionClaim(
      {
        tier: "trusted:sandbox",
        callerKind: "sandbox",
        actor: "cfbox-contract",
        repository: REPOSITORY,
        commitSha: SHA,
        sandboxId: "cfbox-contract",
        ...claimWindow()
      },
      SIGNING_SECRET
    ),
    { signingSecret: SIGNING_SECRET }
  )
}

function untrustedExecution() {
  return verifyExecutionTrust({
    tier: "untrusted:community",
    callerKind: "person",
    actor: "contract-contributor",
    repository: REPOSITORY,
    commitSha: SHA,
    ...claimWindow()
  })
}

function freezeElapsedTime(): void {
  vi.spyOn(performance, "now").mockReturnValue(0)
}

function firstTarget(report: IncrementalReplayReport): ReplayTargetResult {
  const target = report.targets[0]
  if (!target) throw new Error("Expected at least one replay target")
  return target
}

/** Primes one target, then presents its cached record with a different exit code. */
function primeWithExitCode(repoRoot: string, store: SharedObjectStore, spec: ReplayTargetSpec, exitCode: number): void {
  runIncrementalReplay({ repoRoot, store, execution: trustedExecution(), targets: [spec] })
  const entry = store.getActionCache(computeTargetActionKey(repoRoot, spec).actionKey)
  if (!entry) throw new Error("Expected a primed cache entry")
  vi.spyOn(store, "getActionCache").mockReturnValue({ ...entry, record: { ...entry.record, exitCode } })
}

function makeResult(overrides: Partial<ReplayTargetResult> = {}): ReplayTargetResult {
  return {
    id: "unit",
    label: "Unit target",
    category: "core",
    actionKey: "0123456789abcdef".repeat(4),
    inputFileCount: 3,
    inputBytes: 30,
    cacheHit: true,
    cacheWritten: false,
    cacheWriteBlocked: false,
    parityChecked: true,
    mismatch: false,
    exitCode: 0,
    durationMs: 70,
    coldBaselineMs: 500,
    ...overrides
  }
}

function makeReport(overrides: Partial<IncrementalReplayReport> = {}): IncrementalReplayReport {
  return {
    schemaVersion: "1.0.0",
    generatedAt: "2026-01-01T00:00:00.000Z",
    repository: REPOSITORY,
    commitSha: SHA,
    trustTier: "untrusted:community",
    provenanceBadge: "CONTRACT BADGE",
    objectStoreEndpoint: "memory://contract",
    totalTargets: 0,
    cacheHits: 0,
    cacheMisses: 0,
    hitRate: 0,
    mismatches: 0,
    cacheWritesPerformed: 0,
    cacheWritesBlocked: 0,
    coldBaselineMs: 0,
    observedMs: 0,
    speedupFactor: 1,
    replayDigest: "0".repeat(64),
    targets: [],
    ...overrides
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  releaseTempDirs()
})

describe("Replay input selection", () => {
  const TREE: Readonly<Record<string, string>> = Object.fromEntries(
    [
      "root.ts",
      "root.json",
      "src/a.ts",
      "src/ab.ts",
      "src/b.ts",
      "src/c.tsx",
      "src/lib/a.ts",
      "src/lib/deep/z.ts",
      "src/dist/x.ts",
      "src/node_modules/x.ts",
      "docs/a.md",
      "docs/b.md",
      ".github/workflows/ci.yml",
      "distribution/readme.md",
      "dist/out.ts"
    ].map((path) => [path, `content of ${path}`])
  )

  const cases: ReadonlyArray<{
    readonly name: string
    readonly globs: ReadonlyArray<string>
    readonly expected: ReadonlyArray<string>
  }> = [
    { name: "keeps a single star within one path segment", globs: ["src/*.ts"], expected: ["src/a.ts", "src/ab.ts", "src/b.ts"] },
    { name: "matches exactly one character with a question mark", globs: ["src/?.ts"], expected: ["src/a.ts", "src/b.ts"] },
    { name: "matches a character class", globs: ["src/[bc].ts"], expected: ["src/b.ts"] },
    { name: "matches a negated character class", globs: ["src/[!b].ts"], expected: ["src/a.ts"] },
    {
      name: "expands extension alternatives",
      globs: ["src/*.{ts,tsx}"],
      expected: ["src/a.ts", "src/ab.ts", "src/b.ts", "src/c.tsx"]
    },
    { name: "expands directory alternatives", globs: ["{src,docs}/a.*"], expected: ["docs/a.md", "src/a.ts"] },
    { name: "expands alternatives that contain path separators", globs: ["{src/a,docs/b}.*"], expected: ["docs/b.md", "src/a.ts"] },
    { name: "matches an extended glob group", globs: ["src/@(a|b).ts"], expected: ["src/a.ts", "src/b.ts"] },
    { name: "lets a globstar match zero directories", globs: ["src/**/a.ts"], expected: ["src/a.ts", "src/lib/a.ts"] },
    { name: "requires one directory for a star segment", globs: ["src/*/a.ts"], expected: ["src/lib/a.ts"] },
    { name: "matches every descendant with a trailing globstar", globs: ["src/lib/**"], expected: ["src/lib/a.ts", "src/lib/deep/z.ts"] },
    { name: "limits a root star to root files", globs: ["*.ts"], expected: ["root.ts"] },
    {
      name: "excludes generated directories from a repository-wide globstar",
      globs: ["**/*.ts"],
      expected: ["root.ts", "src/a.ts", "src/ab.ts", "src/b.ts", "src/lib/a.ts", "src/lib/deep/z.ts"]
    },
    {
      name: "normalizes dot and empty segments before a wildcard",
      globs: ["./src//*.ts"],
      expected: ["src/a.ts", "src/ab.ts", "src/b.ts"]
    },
    { name: "selects nothing below a wildcard whose prefix is a file", globs: ["src/a.ts/*"], expected: [] },
    { name: "selects nothing for a wildcard below a missing directory", globs: ["absent/**"], expected: [] },
    {
      name: "walks the repository root while retaining hidden and similarly named directories",
      globs: ["."],
      expected: [
        ".github/workflows/ci.yml",
        "distribution/readme.md",
        "docs/a.md",
        "docs/b.md",
        "root.json",
        "root.ts",
        "src/a.ts",
        "src/ab.ts",
        "src/b.ts",
        "src/c.tsx",
        "src/lib/a.ts",
        "src/lib/deep/z.ts"
      ]
    },
    { name: "does not select an explicitly named generated file", globs: ["dist/out.ts"], expected: [] },
    { name: "does not select generated files through a nested wildcard", globs: ["src/dist/*.ts"], expected: [] },
    {
      name: "unites a wildcard with an explicit file",
      globs: ["docs/*.md", "root.json"],
      expected: ["docs/a.md", "docs/b.md", "root.json"]
    }
  ]

  it.each(cases)("$name", ({ globs, expected }) => {
    const selected = Object.fromEntries(expected.map((path) => [path, TREE[path] ?? ""]))
    expect(keyOf(makeRepo(TREE), globs)).toMatchObject({
      actionKey: expectedKey("unit", selected),
      inputFileCount: expected.length,
      inputBytes: Object.values(selected).reduce((sum, content) => sum + Buffer.byteLength(content), 0)
    })
  })

  it("ignores linked directories and dangling links during a recursive walk", () => {
    const root = makeRepo({ "src/a.ts": "a", "shared/b.ts": "b" })
    symlinkSync(join(root, "shared"), join(root, "src/shared"))
    symlinkSync(join(root, "absent"), join(root, "src/dangling.ts"))
    expect(keyOf(root, ["src/**/*.ts"]).actionKey).toBe(expectedKey("unit", { "src/a.ts": "a" }))
  })

  it("does not expand a wildcard below a linked prefix", () => {
    const root = makeRepo({ "shared/b.ts": "b" })
    symlinkSync(join(root, "shared"), join(root, "linked"))
    expect(keyOf(root, ["linked/*.ts"]).inputFileCount).toBe(0)
  })

  it.each(["src/../docs", "src/**/../a.ts"])("rejects the parent segment in %s", (path) => {
    const root = makeRepo({ "src/a.ts": "a", "docs/a.md": "a" })
    expect(() => keyOf(root, [path])).toThrow(/inside repository/)
  })

  it("rejects an absolute declaration even when it names a repository file", () => {
    const root = makeRepo({ "src/a.ts": "a" })
    expect(() => keyOf(root, [join(root, "src/a.ts")])).toThrow(/inside repository/)
  })

  it("accepts consecutive dots inside a file name", () => {
    const root = makeRepo({ "v1..2.txt": "notes" })
    expect(keyOf(root, ["v1..2.txt"]).actionKey).toBe(expectedKey("unit", { "v1..2.txt": "notes" }))
  })
})

describe("Replay action key invalidation", () => {
  it("invalidates when a file is renamed without changing its content", () => {
    const before = keyOf(makeRepo({ "src/a.ts": "same" }))
    const after = keyOf(makeRepo({ "src/b.ts": "same" }))
    expect(after.inputBytes).toBe(before.inputBytes)
    expect(after.actionKey).not.toBe(before.actionKey)
  })

  it("invalidates when two files exchange contents", () => {
    const before = keyOf(makeRepo({ "src/a.ts": "one", "src/b.ts": "two" }))
    const after = keyOf(makeRepo({ "src/a.ts": "two", "src/b.ts": "one" }))
    expect(after.actionKey).not.toBe(before.actionKey)
  })

  it("invalidates when content moves across a file boundary", () => {
    const before = keyOf(makeRepo({ "src/a.ts": "ab", "src/b.ts": "c" }))
    const after = keyOf(makeRepo({ "src/a.ts": "a", "src/b.ts": "bc" }))
    expect(after.inputBytes).toBe(before.inputBytes)
    expect(after.actionKey).not.toBe(before.actionKey)
  })

  it("invalidates when an empty file is added", () => {
    const root = makeRepo({ "src/a.ts": "a" })
    const before = keyOf(root)
    writeFiles(root, { "src/empty.ts": "" })
    const after = keyOf(root)
    expect(after).toMatchObject({ inputFileCount: 2, inputBytes: before.inputBytes })
    expect(after.actionKey).not.toBe(before.actionKey)
  })

  it("hashes raw bytes without decoding invalid UTF-8", () => {
    const before = keyOf(makeRepo({ "src/data.bin": Uint8Array.of(0xff) }))
    const after = keyOf(makeRepo({ "src/data.bin": Uint8Array.of(0xfe) }))
    expect([before.inputBytes, after.inputBytes]).toEqual([1, 1])
    expect(after.actionKey).not.toBe(before.actionKey)
  })

  it("preserves the key when only modification time changes", () => {
    const root = makeRepo({ "src/a.ts": "a" })
    const before = keyOf(root)
    utimesSync(join(root, "src/a.ts"), new Date(1_000_000), new Date(1_000_000))
    expect(keyOf(root)).toEqual(before)
  })

  it("preserves the key when presentation and timing metadata change", () => {
    const root = makeRepo({ "src/a.ts": "a" })
    const changed = makeSpec({ label: "Renamed", category: "docs", simulatedColdMs: 9 })
    expect(computeTargetActionKey(root, changed)).toEqual(computeTargetActionKey(root, makeSpec()))
  })

  it("orders sibling files and directories by their full paths", () => {
    const files = { "src/a/c.ts": "1", "src/a.ts": "2", "src/a-b.ts": "3" }
    expect(keyOf(makeRepo(files)).actionKey).toBe(expectedKey("unit", files))
  })

  it("derives the same key through a linked repository root", () => {
    const root = makeRepo({ "src/a.ts": "a" })
    const alias = join(makeTempDir(), "checkout")
    symlinkSync(root, alias)
    expect(keyOf(alias)).toEqual(keyOf(root))
  })

  it("summarizes the target, file count, UTF-8 byte count and key prefix", () => {
    const key = keyOf(makeRepo({ "src/a.ts": "\u00e9", "src/b.ts": "b" }))
    expect(key.digestSummary).toBe(`unit:2files:3bytes:${key.actionKey.slice(0, 12)}`)
  })
})

describe("Replay decisions and accounting", () => {
  it("defines neutral ratios and an empty digest when no targets are requested", () => {
    const report = runIncrementalReplay({
      repoRoot: makeTempDir(),
      store: makeStore(),
      execution: untrustedExecution(),
      targets: []
    })
    expect(report).toMatchObject({
      totalTargets: 0,
      cacheHits: 0,
      cacheMisses: 0,
      hitRate: 0,
      coldBaselineMs: 0,
      observedMs: 0,
      speedupFactor: 1,
      replayDigest: sha256("[]"),
      targets: []
    })
  })

  it("checks parity by default on hits but not on misses", () => {
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const options = { repoRoot, store: makeStore(), execution: trustedExecution(), targets: [makeSpec()] }
    expect(firstTarget(runIncrementalReplay(options)).parityChecked).toBe(false)
    expect(firstTarget(runIncrementalReplay(options))).toMatchObject({
      cacheHit: true,
      parityChecked: true,
      cacheWritten: false,
      cacheWriteBlocked: false
    })
  })

  it("does not report payload parity when verification is disabled", () => {
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const store = makeStore()
    const execution = trustedExecution()
    store.putActionCache(keyOf(repoRoot).actionKey, "different", { exitCode: 0, durationMs: 1 }, execution)
    const report = runIncrementalReplay({ repoRoot, store, execution, targets: [makeSpec()], verifyParity: false })
    expect(report.mismatches).toBe(0)
    expect(firstTarget(report)).toMatchObject({ cacheHit: true, parityChecked: false, mismatch: false })
  })

  it.each([
    { verifyParity: true, mismatches: 1 },
    { verifyParity: false, mismatches: 0 }
  ])("propagates a cached failure with verifyParity=$verifyParity", ({ verifyParity, mismatches }) => {
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const store = makeStore()
    primeWithExitCode(repoRoot, store, makeSpec(), 7)
    const report = runIncrementalReplay({
      repoRoot,
      store,
      execution: untrustedExecution(),
      targets: [makeSpec()],
      verifyParity
    })
    expect(report.mismatches).toBe(mismatches)
    expect(firstTarget(report)).toMatchObject({ exitCode: 7, mismatch: verifyParity })
  })

  it("does not replace a mismatched entry during a trusted replay", () => {
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const store = makeStore()
    const execution = trustedExecution()
    store.putActionCache(keyOf(repoRoot).actionKey, "different", { exitCode: 0, durationMs: 1 }, execution)
    const put = vi.spyOn(store, "putActionCache")
    const report = runIncrementalReplay({ repoRoot, store, execution, targets: [makeSpec()] })
    expect(report).toMatchObject({ mismatches: 1, cacheWritesPerformed: 0, cacheWritesBlocked: 0 })
    expect(put).not.toHaveBeenCalled()
  })

  it("records the complete deterministic result for later parity checks", () => {
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const store = makeStore()
    runIncrementalReplay({ repoRoot, store, execution: trustedExecution(), targets: [makeSpec()] })
    const key = keyOf(repoRoot)
    const cached = store.getActionCache(key.actionKey)
    expect(cached?.record.exitCode).toBe(0)
    expect(JSON.parse(cached?.payload.toString("utf8") ?? "null")).toEqual({
      targetId: "unit",
      ...key,
      exitCode: 0
    })
  })

  it.each([
    { trust: "trusted", hits: [false, true], written: 1, blocked: 0 },
    { trust: "untrusted", hits: [false, false], written: 0, blocked: 2 }
  ])("handles a repeated target within one $trust run", ({ trust, hits, written, blocked }) => {
    const report = runIncrementalReplay({
      repoRoot: makeRepo({ "src/a.ts": "a" }),
      store: makeStore(),
      execution: trust === "trusted" ? trustedExecution() : untrustedExecution(),
      targets: [makeSpec(), makeSpec()]
    })
    expect(report.targets.map((target) => target.cacheHit)).toEqual(hits)
    expect(report).toMatchObject({ cacheWritesPerformed: written, cacheWritesBlocked: blocked })
  })

  it("keeps declaration order and rounds a partial hit rate to four places", () => {
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const store = makeStore()
    const targets = ["zeta", "alpha", "middle"].map((id) => makeSpec({ id }))
    runIncrementalReplay({ repoRoot, store, execution: trustedExecution(), targets: targets.slice(1, 2) })
    const report = runIncrementalReplay({ repoRoot, store, execution: untrustedExecution(), targets })
    expect(report.targets.map(({ id, cacheHit }) => [id, cacheHit])).toEqual([
      ["zeta", false],
      ["alpha", true],
      ["middle", false]
    ])
    expect(report.hitRate).toBe(0.3333)
  })

  it("reports cold and warm simulation budgets when measured work is negligible", () => {
    freezeElapsedTime()
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const options = { repoRoot, store: makeStore(), execution: trustedExecution(), targets: [makeSpec()] }
    expect(runIncrementalReplay(options)).toMatchObject({ coldBaselineMs: 1000, observedMs: 1000, speedupFactor: 1 })
    expect(runIncrementalReplay(options)).toMatchObject({ coldBaselineMs: 1000, observedMs: 140, speedupFactor: 7.14 })
  })

  it("uses measured elapsed time when it exceeds the simulated budget", () => {
    const execution = untrustedExecution()
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const store = makeStore()
    let calls = 0
    vi.spyOn(performance, "now").mockImplementation(() => (calls++ === 0 ? 0 : 1234.4))
    const report = runIncrementalReplay({
      repoRoot,
      store,
      execution,
      targets: [makeSpec({ simulatedColdMs: 10 })]
    })
    expect(report).toMatchObject({ coldBaselineMs: 10, observedMs: 1234 })
  })

  it("copies execution identity and endpoint while timestamping with the current clock", () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-02-03T04:05:06.789Z"))
    const store = makeStore()
    const report = runIncrementalReplay({
      repoRoot: makeTempDir(),
      store,
      execution: untrustedExecution(),
      targets: []
    })
    expect(report).toMatchObject({
      generatedAt: "2026-02-03T04:05:06.789Z",
      repository: REPOSITORY,
      commitSha: SHA,
      trustTier: "untrusted:community",
      objectStoreEndpoint: store.endpoint
    })
  })

  it("includes target order in the replay digest", () => {
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const targets = [makeSpec({ id: "first" }), makeSpec({ id: "second" })]
    const run = (ordered: ReadonlyArray<ReplayTargetSpec>) =>
      runIncrementalReplay({ repoRoot, store: makeStore(), execution: untrustedExecution(), targets: ordered }).replayDigest
    expect(run([...targets].reverse())).not.toBe(run(targets))
  })

  it("resolves a relative repository root without changing the replay digest", () => {
    const repoRoot = makeRepo({ "src/a.ts": "a" })
    const run = (root: string) =>
      runIncrementalReplay({
        repoRoot: root,
        store: makeStore(),
        execution: untrustedExecution(),
        targets: [makeSpec()]
      }).replayDigest
    expect(run(relative(process.cwd(), repoRoot))).toBe(run(repoRoot))
  })

  it("assigns a unique identity to every default target", () => {
    const ids = DEFAULT_REPLAY_TARGETS.map((target) => target.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe("Replay report formatting", () => {
  it.each([
    { name: "abbreviates an uppercase full commit hash", commitSha: "ABCDEF0123".repeat(4), shown: "ABCDEF0123AB" },
    { name: "preserves a symbolic revision", commitSha: "refs/heads/feature-branch", shown: "refs/heads/feature-branch" }
  ])("$name", ({ commitSha, shown }) => {
    expect(formatReplayReport(makeReport({ commitSha })).split("\n")).toContain(`Repository: ${REPOSITORY} @ ${shown}`)
  })

  it("distinguishes an absence of comparisons from zero mismatches", () => {
    const text = formatReplayReport(makeReport({ targets: [makeResult({ parityChecked: false })] }))
    expect(text).toContain("No cached results compared")
    expect(text).not.toContain("Mismatches:")
  })

  it("counts only checked targets as comparisons", () => {
    const targets = [makeResult({ mismatch: true }), makeResult({ id: "unchecked", parityChecked: false })]
    expect(formatReplayReport(makeReport({ mismatches: 1, targets }))).toContain(
      "Cached results compared: 1 | Mismatches: 1"
    )
  })

  it("formats aggregate hits, simulated seconds and cache writes", () => {
    const lines = formatReplayReport(
      makeReport({
        totalTargets: 3,
        cacheHits: 2,
        hitRate: 0.6667,
        coldBaselineMs: 1500,
        observedMs: 250,
        speedupFactor: 6,
        cacheWritesPerformed: 1,
        cacheWritesBlocked: 2
      })
    ).split("\n")
    expect(lines).toContain("Targets: 3 | Cache Hits: 2/3 (67%)")
    expect(lines).toContain("Simulated timing: cold 1.50s vs replay 0.25s (6x ratio)")
    expect(lines).toContain("Cache Writes: 1 written, 2 blocked by trust policy")
  })

  it("aligns target identity, file count, key prefix and timing in a hit row", () => {
    const text = formatReplayReport(makeReport({ targets: [makeResult()] }))
    expect(text.split("\n").at(-1)).toBe(
      `  [HIT ] ${"unit".padEnd(20)}  3 files  0123456789ab  70ms (cold 500ms)`
    )
  })
})

interface GeneratedFile {
  readonly path: string
  readonly content: string
}

const selectionProperty: Property<GeneratedFile> = {
  name: "property: glob selection agrees with a path filter",
  cases: 40,
  examples: [[], [{ path: "src/a.ts", content: "" }, { path: "src/a.tsx", content: "x" }]],
  generate: (rng) =>
    rng.list(16, (): GeneratedFile => {
      const directory = rng.pick(["", "src/", "src/lib/", "src/lib/deep/", "docs/", "src/dist/"])
      const name = rng.pick(["a", "b", "a-b", "index"])
      const extension = rng.pick([".ts", ".tsx", ".js", ".md"])
      return { path: `${directory}${name}${extension}`, content: rng.pick(["", "a", "a\r\n", "\u00e9"]) }
    }),
  run: (files) => {
    const tree = Object.fromEntries(files.map(({ path, content }) => [path, content]))
    const selected = Object.fromEntries(
      Object.entries(tree).filter(
        ([path]) => path.startsWith("src/") && path.endsWith(".ts") && !path.split("/").includes("dist")
      )
    )
    try {
      expect(keyOf(makeRepo(tree), ["src/**/*.ts"])).toMatchObject({
        actionKey: expectedKey("unit", selected),
        inputFileCount: Object.keys(selected).length
      })
    } finally {
      releaseTempDirs()
    }
  }
}

interface GeneratedDecision {
  readonly warm: boolean
  readonly coldMs: number
}

const accountingProperty: Property<GeneratedDecision> = {
  name: "property: replay totals conserve per-target decisions",
  cases: 30,
  examples: [[], [{ warm: true, coldMs: 100 }, { warm: false, coldMs: 200 }]],
  generate: (rng) =>
    rng.list(10, (): GeneratedDecision => ({ warm: rng.int(2) === 0, coldMs: 1 + rng.int(3000) })),
  run: (decisions) => {
    freezeElapsedTime()
    try {
      const repoRoot = makeRepo({ "src/a.ts": "a" })
      const store = makeStore()
      const targets = decisions.map(({ coldMs }, index) => makeSpec({ id: `target-${index}`, simulatedColdMs: coldMs }))
      runIncrementalReplay({
        repoRoot,
        store,
        execution: trustedExecution(),
        targets: targets.filter((_, index) => decisions[index]?.warm === true)
      })
      const report = runIncrementalReplay({ repoRoot, store, execution: untrustedExecution(), targets })
      const hits = decisions.filter(({ warm }) => warm).length
      expect(report.targets.map(({ cacheHit }) => cacheHit)).toEqual(decisions.map(({ warm }) => warm))
      expect(report).toMatchObject({
        totalTargets: decisions.length,
        cacheHits: hits,
        cacheMisses: decisions.length - hits,
        cacheWritesPerformed: 0,
        cacheWritesBlocked: decisions.length - hits,
        mismatches: 0,
        coldBaselineMs: decisions.reduce((sum, { coldMs }) => sum + coldMs, 0),
        observedMs: decisions.reduce(
          (sum, { warm, coldMs }) => sum + (warm ? Math.max(1, Math.round(coldMs * 0.14)) : coldMs),
          0
        )
      })
    } finally {
      releaseTempDirs()
    }
  }
}

type RowState = "hit" | "written" | "blocked"

const ROW_BADGES: Readonly<Record<RowState, string>> = {
  hit: "[HIT ]",
  written: "[MISS->CACHED]",
  blocked: "[MISS (UNTRUSTED RO)]"
}

const formattingProperty: Property<RowState> = {
  name: "property: formatted rows preserve target order and cache state",
  cases: 60,
  examples: [[], ["hit", "written", "blocked"]],
  generate: (rng) => rng.list(20, (): RowState => rng.pick<RowState>(["hit", "written", "blocked"])),
  run: (states) => {
    const targets = states.map((state, index) =>
      makeResult({
        id: `target-${index}`,
        cacheHit: state === "hit",
        cacheWritten: state === "written",
        cacheWriteBlocked: state === "blocked",
        parityChecked: state === "hit"
      })
    )
    const rows = formatReplayReport(makeReport({ targets }))
      .split("\n")
      .filter((line) => line.startsWith("  ["))
    expect(rows).toHaveLength(states.length)
    states.forEach((state, index) => {
      expect(rows[index]?.startsWith(`  ${ROW_BADGES[state]} target-${index} `)).toBe(true)
    })
  }
}

describe("Replay contract properties", () => {
  it("property: glob selection agrees with a path filter", () => check(selectionProperty))

  it("property: replay totals conserve per-target decisions", () => check(accountingProperty))

  it("property: formatted rows preserve target order and cache state", () => check(formattingProperty))
})
