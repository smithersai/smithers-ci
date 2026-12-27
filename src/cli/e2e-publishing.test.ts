import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"

const entry = resolve("bin/smithers-ci.mjs")
const flow = ".smithers/flows/ci-verify/flow.mdx"
const diagram = "```text\nsource -> result\n```\n"
let root: string

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "smithers consumer ")) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

function put(file: string, contents: string) {
  const path = join(root, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

function run(status: number, ...args: string[]) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", entry, ...args], {
    cwd: root, timeout: 15000, encoding: "utf8", env: { PATH: process.env.PATH, HOME: root, NODE_NO_WARNINGS: "1" }
  })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr || result.stdout).toBe(status)
  return result
}

it("prints a monorepo plan using the project's own package manager and workspace indicators", () => {
  put("package.json", '{"name":"demo","private":true}')
  put("pnpm-lock.yaml", "lockfileVersion: '9.0'")
  put("pnpm-workspace.yaml", "packages: ['apps/*']")
  const plan = JSON.parse(run(0, "init", "--print", "--json", "--target-speedup=25").stdout)
  expect(plan.targetSpeedupFactor).toBe(25)
  expect(plan.profile).toMatchObject({ isMonorepo: true, packageManagers: ["pnpm"], hasLockfile: true })
  expect(existsSync(join(root, ".smithers"))).toBe(false)
})

it("previews the same files it will install without touching the project", () => {
  const preview = JSON.parse(run(0, "init", "--dry-run", "--json").stdout)
  expect(preview.dryRun).toBe(true)
  expect(readdirSync(root)).toEqual([])
  const written = JSON.parse(run(0, "init", "--json").stdout)
  expect(written.files).toEqual(preview.files)
  for (const file of written.files) {
    expect(file.status).toBe("create")
    expect(readFileSync(join(root, file.relativePath)).length).toBe(file.bytes)
  }
})

it("reports a missing install as machine-readable drift and suggests a matching repair command", () => {
  const check = run(1, "init", "--check", "--json", "--agents=codex", "--target-speedup=30")
  expect(JSON.parse(check.stdout).outOfDate).toContain(flow)
  expect(check.stderr).toContain("--target-speedup 30")
  expect(check.stderr).toContain("--agents codex")
  expect(readdirSync(root)).toEqual([])
})

it("preserves all unmanaged files and aborts the entire install if a flow conflicts", () => {
  put(flow, "local verification")
  const conflict = run(1, "init", "--json")
  expect(JSON.parse(conflict.stdout).conflicts).toEqual([flow])
  expect(conflict.stderr).toContain(flow)
  expect(readFileSync(join(root, flow), "utf8")).toBe("local verification")
  expect(existsSync(join(root, ".agents"))).toBe(false)
})

it("lets a consumer preview forced replacement before applying and checking it", () => {
  put(flow, "local verification")
  const preview = JSON.parse(run(0, "init", "--force", "--dry-run", "--json").stdout)
  expect(preview.files).toContainEqual(expect.objectContaining({ relativePath: flow, status: "update" }))
  expect(readFileSync(join(root, flow), "utf8")).toBe("local verification")
  run(0, "init", "--force")
  expect(JSON.parse(run(0, "init", "--check", "--json").stdout).outOfDate).toEqual([])
})

it("detects changed plan settings and refreshes previously managed workflows", () => {
  run(0, "init")
  const stale = JSON.parse(run(1, "init", "--check", "--target-speedup=40", "--json").stdout)
  expect(stale.outOfDate).toContain(".smithers/ci-acceleration.json")
  run(0, "init", "--target-speedup=40")
  expect(readFileSync(join(root, ".smithers/flows/ci-accelerate/flow.mdx"), "utf8")).toContain("40x")
})

it("returns usage status for a missing option value without emitting a partial JSON report", () => {
  const result = run(2, "init", "--agents", "--json")
  expect(result.stderr).toContain("Missing value for --agents")
  expect(result.stdout).toBe("")
  expect(readdirSync(root)).toEqual([])
})

it("reports the same jobs and step counts in public text and JSON inventories", () => {
  put(".github/workflows/build.yml", [
    "name: Build", "on: [push]", "jobs:", "  build:", "    runs-on: ubuntu-latest", "    steps:",
    "      - uses: actions/checkout@v4", "        with:", "          persist-credentials: false", "      - run: bun run test"
  ].join("\n"))
  expect(JSON.parse(run(0, "inventory", "--json").stdout)).toMatchObject({ totalJobs: 1, totalSteps: 2 })
  expect(run(0, "inventory").stdout).toContain("1 workflows, 1 jobs, 2 steps")
})

it("publishes a linked wiki and refreshes the index after a summary changes", () => {
  put("wiki/start.md", diagram + "[[build|Build it]]")
  put("wiki/build.md", "---\nsummary: Compile code\n---\n" + diagram)
  const first = run(0, "wiki", "check")
  expect(first.stdout).toContain("Wiki pages: 2, broken links: 0, missing diagrams: 0")
  const index = join(root, "wiki/llms.txt")
  expect(readFileSync(index, "utf8")).toContain("/wiki/build): Compile code")
  put("wiki/build.md", "---\nsummary: Compile packages\n---\n" + diagram)
  const second = run(0, "wiki", "check")
  expect(second.stdout).not.toBe(first.stdout)
  expect(readFileSync(index, "utf8")).toContain("/wiki/build): Compile packages")
})

it("diagnoses broken links without replacing the last published index", () => {
  put("wiki/start.md", diagram + "[[Absent#Examples|demo]]")
  put("wiki/llms.txt", "published")
  expect(run(1, "wiki", "check").stderr).toContain("BROKEN: start -> [[absent]]")
  expect(readFileSync(join(root, "wiki/llms.txt"), "utf8")).toBe("published")
})

it("reports pages needing diagrams and publishes only after repair", () => {
  put("wiki/start.md", "# Start\nIntroduction\n" + diagram)
  expect(run(1, "wiki", "check").stderr).toContain("MISSING DIAGRAMS: start")
  expect(existsSync(join(root, "wiki/llms.txt"))).toBe(false)
  put("wiki/start.md", "# Start\n" + diagram)
  expect(run(0, "wiki", "check").stdout).toContain("llms.txt updated")
})

it("counts legacy top-level home blocks as a single public section", () => {
  put(".smithers/home.json", JSON.stringify({ blocks: [{ type: "hero", title: "Welcome" }, { type: "issues" }] }))
  expect(run(0, "home", "check").stdout).toContain("1 sections, 2 blocks, audiences: everyone")
})

it("identifies incompatible home layouts without rewriting the source", () => {
  const file = ".smithers/home.json"
  const text = '{"blocks":[],"sections":[]}'
  put(file, text)
  expect(run(1, "home", "check").stderr).toContain("cannot declare both sections and blocks")
  expect(readFileSync(join(root, file), "utf8")).toBe(text)
})

it("exports a history manifest matching the digest shown in the terminal", () => {
  put("history/mythical-history.json", readFileSync(resolve("history/mythical-history.json"), "utf8"))
  const result = run(0, "history", "verify")
  const manifest = JSON.parse(readFileSync(join(root, "history/manifest.json"), "utf8"))
  expect(manifest.manifestDigest).toMatch(/^[a-f0-9]{64}$/)
  expect(result.stdout).toContain(`manifest ${manifest.manifestDigest.slice(0, 16)}`)
})

it("keeps the previous manifest when a history file is incomplete", () => {
  put("history/mythical-history.json", '{"seq":')
  put("history/manifest.json", "previous")
  expect(run(1, "history", "verify").stderr).toContain("HISTORY ERROR:")
  expect(readFileSync(join(root, "history/manifest.json"), "utf8")).toBe("previous")
})
