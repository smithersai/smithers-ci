import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { type Property, check, shrink } from "../../verify/property.ts"
import { SharedObjectStore } from "../store/ObjectStore.ts"
import { signExecutionClaim, verifyExecutionTrust } from "../trust/ExecutionTrust.ts"
import { type ReplayTargetSpec, computeTargetActionKey, runIncrementalReplay } from "./ReplayEngine.ts"

type TreeStep =
  | { readonly type: "write"; readonly path: string; readonly content: string }
  | { readonly type: "remove"; readonly path: string }
  | { readonly type: "replay"; readonly trusted: boolean }

const CODE = ["config.json", "src/a.ts", "src/lib.ts", "src/lib/a.ts", "src/lib/b.ts"]
const IGNORED = ["src/node_modules/x.js", "src/lib/dist/out.js", "src/.git/HEAD", "src/lib/.jj/op"]
const target = (id: string, inputGlobs: ReadonlyArray<string>, inputs: ReadonlyArray<string>) => ({
  spec: { id, label: id, category: "core", inputGlobs, simulatedColdMs: 1 } satisfies ReplayTargetSpec,
  inputs
})
const TARGETS = [
  target("unit", ["src", "config.json"], CODE),
  // The same inputs under another id, respelled and overlapping.
  target("lint", ["./config.json", "src/lib/a.ts", "src/", "src/lib"], CODE),
  target("docs", ["docs/guide.md", "absent/dir"], ["docs/guide.md"])
]
const write = (path: string, content: string): TreeStep => ({ type: "write", path, content })

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "smithers-replay-property-"))
  tempDirs.push(dir)
  return dir
}

function releaseTempDirs(): void {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
}

function writeTree(root: string, files: Iterable<readonly [string, string]>): void {
  for (const [path, content] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content, "utf8")
  }
}

function makeExecution(trusted: boolean) {
  const claim = {
    tier: trusted ? ("trusted:sandbox" as const) : ("untrusted:community" as const),
    callerKind: "sandbox" as const,
    actor: "cfbox-property",
    repository: "smithersai/smithers-ci",
    commitSha: "46412bca49c3a0f1234567890abcdef123456789",
    sandboxId: "cfbox-property",
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 600_000).toISOString()
  }
  const signingSecret = "property-test-signing-secret-0123456789"
  return trusted ? verifyExecutionTrust(signExecutionClaim(claim, signingSecret), { signingSecret }) : verifyExecutionTrust(claim)
}

/** The oracle is a map for the file tree and a set of (target, declared inputs) pairs for the cache. */
const replayModel: Property<TreeStep> = {
  name: "replay cache model",
  cases: 60,
  examples: [
    [write("src/a.ts", "a"), { type: "replay", trusted: true }, { type: "remove", path: "src/a.ts" }, write("src/lib.ts", "a")],
    [write("src/lib/dist/out.js", "a")],
    [write("config.json", "a"), write("src/lib/b.ts", "\u00e9")]
  ],
  generate: (rng) =>
    rng.list(24, (): TreeStep => {
      const path = rng.pick(rng.int(4) === 0 ? IGNORED : [...CODE, "docs/guide.md", "docs/other.md"])
      const kind = rng.int(10)
      if (kind < 5) return write(path, rng.pick(["", "a", "b", "a\n", "\u00e9"]))
      return kind < 7 ? { type: "remove", path } : { type: "replay", trusted: rng.int(3) > 0 }
    }),
  run: (steps) => {
    const repoRoot = makeTempDir()
    const store = new SharedObjectStore({ rootDir: makeTempDir() })
    const targets = TARGETS.map((t) => t.spec)
    const tree = new Map<string, string>()
    const cached = new Set<string>()
    const inputsOf = new Map<string, string>()
    const replay = (trusted: boolean) => {
      const report = runIncrementalReplay({ repoRoot, store, targets, execution: makeExecution(trusted) })
      TARGETS.forEach(({ spec, inputs }, i) => {
        const files = inputs.filter((path) => tree.has(path)).map((path) => [path, tree.get(path)!] as const)
        const identity = JSON.stringify([spec.id, files])
        const cacheHit = cached.has(identity)
        if (trusted) cached.add(identity)
        const { actionKey, ...result } = report.targets[i]!
        expect(result).toMatchObject({
          inputFileCount: files.length,
          inputBytes: files.reduce((sum, [, content]) => sum + Buffer.byteLength(content), 0),
          cacheHit,
          cacheWritten: !cacheHit && trusted,
          mismatch: false
        })
        // One action key never stands for two different sets of inputs.
        expect(inputsOf.get(actionKey) ?? identity).toBe(identity)
        inputsOf.set(actionKey, identity)
      })
      return report
    }
    for (const step of steps) {
      if (step.type === "replay") {
        replay(step.trusted)
      } else if (step.type === "write") {
        writeTree(repoRoot, [[step.path, step.content]])
        tree.set(step.path, step.content)
      } else if (tree.delete(step.path)) {
        unlinkSync(join(repoRoot, step.path))
      }
    }
    // Warm replay is a fixed point. Keys ignore checkout path, creation order and declaration order.
    const { replayDigest, targets: settled } = replay(true)
    expect(replay(false)).toMatchObject({ hitRate: 1, replayDigest })
    const relocated = makeTempDir()
    writeTree(relocated, [...tree].reverse())
    const reordered = targets.map((t) => ({ ...t, inputGlobs: [...t.inputGlobs].reverse() }))
    expect(reordered.map((t) => computeTargetActionKey(relocated, t).actionKey)).toEqual(settled.map((t) => t.actionKey))
    releaseTempDirs()
  }
}

describe("ReplayEngine properties", () => {
  afterEach(releaseTempDirs)

  it("hits exactly the inputs a trusted run recorded, across edits, reverts and relocation", () => check(replayModel))

  it("shrinks a failing input to a minimal counterexample", () => {
    const run = (input: ReadonlyArray<number>) => expect(input.filter((n) => n > 9).length).toBeLessThan(2)
    const planted: Property<number> = { name: "planted", cases: 0, examples: [], generate: () => [], run }
    expect(shrink(planted, [1, 12, 3, 4, 50, 6, 70]).input).toEqual([50, 70])
  })
})
