import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { runCli } from "./main.ts"

// The installed CLI runs with cwd in a consumer project, which has none of this repository's files.
describe("CLI in a project without Smithers CI files", () => {
  let project: string
  let stdout: string[]
  let stderr: string[]

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "smithers-ci-consumer-project-"))
    stdout = []
    stderr = []
    vi.spyOn(console, "error").mockImplementation((line: string) => void stderr.push(line))
    vi.spyOn(console, "log").mockImplementation((line: string) => void stdout.push(line))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(project, { recursive: true, force: true })
  })

  it.each([
    [["wiki", "check"], "Missing wiki/"],
    [["history", "verify"], "Missing history/mythical-history.json"],
    [["home", "check"], "Missing .smithers/home.json"]
  ])("%j names the missing input, exits 1 and writes nothing", async (argv, message) => {
    await expect(runCli(argv, project)).resolves.toBe(1)
    expect(stderr).toEqual([message])
    expect(readdirSync(project)).toEqual([])
  })

  it("prints help and an empty workflow inventory", async () => {
    await expect(runCli(["--help"], project)).resolves.toBe(0)
    await expect(runCli(["inventory", "--json"], project)).resolves.toBe(0)
    expect(stderr).toEqual([])
  })

  it.each([
    ["init"],
    ["init --force"],
    ["init --agents"],
    ["audit"],
    ["replay"],
    ["inventory"],
    ["auth mint"],
    ["wiki check"],
    ["home check"],
    ["history verify"],
    ["store stats"],
    ["mcp"],
    ["mcp serve"]
  ])("%s prints the usage for --help and -h instead of running", async (command) => {
    await expect(runCli(["--help"], project)).resolves.toBe(0)
    const usage = [...stdout]
    expect(usage.join("\n")).toContain("Commands:")

    for (const flag of ["--help", "-h"]) {
      stdout.length = 0
      await expect(runCli([...command.split(" "), flag], project)).resolves.toBe(0)
      expect(stdout).toEqual(usage)
      expect(stderr).toEqual([])
      expect(readdirSync(project)).toEqual([])
    }
  })

  it("keeps a hand-written file when init --force is asked for help", async () => {
    await expect(runCli(["init"], project)).resolves.toBe(0)
    const flow = join(project, ".smithers", "flows", "ci-verify", "flow.mdx")
    writeFileSync(flow, "hand written\n", "utf8")

    await expect(runCli(["init", "--force", "--help"], project)).resolves.toBe(0)
    expect(readFileSync(flow, "utf8")).toBe("hand written\n")
  })

  it("prints the 10x+ init brief without writing, then initializes and checks skills + workflows", async () => {
    await expect(runCli(["init", "--print"], project)).resolves.toBe(0)
    expect(stdout.join("\n")).toContain("10x+ Initialization & Acceleration Brief")
    expect(stdout.join("\n")).toContain("Code Review Issues That Will No Longer Happen")
    expect(readdirSync(project)).toEqual([])

    await expect(runCli(["init", "--dry-run"], project)).resolves.toBe(0)
    expect(readdirSync(project)).toEqual([])

    await expect(runCli(["init", "--check"], project)).resolves.toBe(1)
    stderr.length = 0

    await expect(runCli(["init"], project)).resolves.toBe(0)
    expect(existsSync(join(project, ".agents/skills/smithers-ci-10x/SKILL.md"))).toBe(true)
    expect(existsSync(join(project, ".agents/skills/smithers-ci-review-gates/SKILL.md"))).toBe(true)
    expect(existsSync(join(project, ".smithers/flows/ci-accelerate/flow.mdx"))).toBe(true)
    expect(existsSync(join(project, ".smithers/flows/ci-review-gates/flow.mdx"))).toBe(true)
    expect(existsSync(join(project, ".smithers/flows/ci-verify/flow.mdx"))).toBe(true)
    expect(existsSync(join(project, ".smithers/ci-acceleration.json"))).toBe(true)

    await expect(runCli(["init", "--check"], project)).resolves.toBe(0)
    expect(stderr).toEqual([])

    // Invalid flags fail cleanly with exit 2
    await expect(runCli(["init", "--agents", "invalid-agent"], project)).resolves.toBe(2)
    await expect(runCli(["init", "--target-speedup", "1"], project)).resolves.toBe(2)
  })
})
