import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { runCli } from "./main.ts"

// The installed CLI runs with cwd in a consumer project, which has none of this repository's files.
describe("CLI in a project without Smithers CI files", () => {
  let project: string
  let stderr: string[]

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "smithers-ci-consumer-project-"))
    stderr = []
    vi.spyOn(console, "error").mockImplementation((line: string) => void stderr.push(line))
    vi.spyOn(console, "log").mockImplementation(() => undefined)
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
})
