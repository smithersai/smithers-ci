import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { inventoryGithubWorkflows } from "./WorkflowInventory.ts"

const tempDirs: string[] = []
function makeTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "smithers-ci-wf-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe("WorkflowInventory", () => {
  it("audits this repository's own GitHub Actions workflows with zero security findings", () => {
    const inv = inventoryGithubWorkflows(process.cwd())
    expect(inv.workflows.length).toBeGreaterThanOrEqual(2)
    expect(inv.totalJobs).toBeGreaterThanOrEqual(4)
    expect(inv.totalSecurityFindings).toBe(0)
    expect(inv.untrustedSafe).toBe(true)
  })

  it("flags untrusted pull_request workflows that expose write or deploy secrets", () => {
    const dir = makeTempRepo()
    const wfDir = join(dir, ".github", "workflows")
    mkdirSync(wfDir, { recursive: true })
    writeFileSync(
      join(wfDir, "bad-pr.yml"),
      [
        "name: Bad PR",
        "on:",
        "  pull_request:",
        "jobs:",
        "  unsafe:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v4",
        "      - run: echo hi",
        "        env:",
        "          SMITHERS_CACHE_WRITE_TOKEN: ${{ secrets.SMITHERS_CACHE_WRITE_TOKEN }}",
        "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}",
        "          SMITHERS_CONTROL_SECRET: ${{ secrets.SMITHERS_CONTROL_SECRET }}"
      ].join("\n")
    )

    const inv = inventoryGithubWorkflows(dir)
    expect(inv.untrustedSafe).toBe(false)
    expect(inv.totalSecurityFindings).toBeGreaterThanOrEqual(4)
    expect(inv.workflows[0]?.securityFindings.some((f) => f.includes("SMITHERS_CACHE_WRITE_TOKEN"))).toBe(true)
    expect(inv.workflows[0]?.securityFindings.some((f) => f.includes("CLOUDFLARE_API_TOKEN"))).toBe(true)
    expect(inv.workflows[0]?.securityFindings.some((f) => f.includes("SMITHERS_CONTROL_SECRET"))).toBe(true)
    expect(inv.workflows[0]?.securityFindings.some((f) => f.includes("persist-credentials: false"))).toBe(true)
  })

  it("parses YAML block sequence triggers (on:\\n  - pull_request\\n  - push) and catches exposed secrets", () => {
    const dir = makeTempRepo()
    const wfDir = join(dir, ".github", "workflows")
    mkdirSync(wfDir, { recursive: true })
    writeFileSync(
      join(wfDir, "block-seq.yml"),
      [
        "name: Block Sequence PR",
        "on:",
        "  - pull_request # untrusted fork PRs",
        "  - 'push'",
        "jobs:",
        "  build:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v4",
        "        with:",
        "          persist-credentials: false",
        "      - run: echo publish",
        "        env:",
        "          NPM_TOKEN: ${{ secrets.NPM_TOKEN }}"
      ].join("\n")
    )

    const inv = inventoryGithubWorkflows(dir)
    expect(inv.workflows[0]?.triggers).toEqual(["pull_request", "push"])
    expect(inv.workflows[0]?.handlesUntrustedPrs).toBe(true)
    expect(inv.untrustedSafe).toBe(false)
    expect(inv.workflows[0]?.securityFindings.some((f) => f.includes("NPM_TOKEN"))).toBe(true)
  })

  it("reads a flush-left trigger list and stops at the next top-level key", () => {
    const repo = makeTempRepo()
    const dir = join(repo, ".github", "workflows")
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "triggers.yml"), [
      '"on": # events', "- 'pull_request' # reviewed", "- push", "jobs:", "  ci:", "    steps:", "      - run: echo ok"
    ].join("\n"))
    expect(inventoryGithubWorkflows(repo).workflows[0]?.triggers).toEqual(["pull_request", "push"])
  })

  it("parses quoted inline trigger arrays and pull_request_target workflows", () => {
    const dir = makeTempRepo()
    const wfDir = join(dir, ".github", "workflows")
    mkdirSync(wfDir, { recursive: true })
    writeFileSync(
      join(wfDir, "inline-array.yml"),
      [
        "name: Inline Array",
        'on: ["pull_request_target", "workflow_dispatch"]',
        "jobs:",
        "  triage:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v4",
        "        with:",
        "          persist-credentials: false",
        "      - run: echo deploy",
        "        env:",
        "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}"
      ].join("\n")
    )

    const inv = inventoryGithubWorkflows(dir)
    expect(inv.workflows[0]?.triggers).toEqual(["pull_request_target", "workflow_dispatch"])
    expect(inv.workflows[0]?.handlesUntrustedPrs).toBe(true)
    expect(inv.untrustedSafe).toBe(false)
    expect(inv.workflows[0]?.securityFindings.some((f) => f.includes("CLOUDFLARE_API_TOKEN"))).toBe(true)
  })

  it("requires persist-credentials: false on every actions/checkout step and ignores commented-out secrets", () => {
    const dir = makeTempRepo()
    const wfDir = join(dir, ".github", "workflows")
    mkdirSync(wfDir, { recursive: true })
    writeFileSync(
      join(wfDir, "multi-checkout.yml"),
      [
        "name: Multi Checkout",
        "on: [pull_request]",
        "jobs:",
        "  check:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v4",
        "        with:",
        "          persist-credentials: false",
        "      - uses: actions/checkout@v4",
        "        with:",
        "          path: extra",
        "      # Never pass secrets.NPM_TOKEN or secrets.CLOUDFLARE_API_TOKEN here",
        "      - run: echo ok"
      ].join("\n")
    )

    const inv = inventoryGithubWorkflows(dir)
    expect(inv.untrustedSafe).toBe(false)
    expect(inv.workflows[0]?.securityFindings).toHaveLength(1)
    expect(inv.workflows[0]?.securityFindings[0]).toContain("persist-credentials: false")
    expect(inv.workflows[0]?.jobs[0]?.hasPersistCredentialsFalse).toBe(false)
    expect(inv.workflows[0]?.jobs[0]?.usesNpmSecret).toBe(false)
    expect(inv.workflows[0]?.jobs[0]?.usesDeploySecret).toBe(false)
    expect(inv.workflows[0]?.jobs[0]?.usesCacheWriteSecret).toBe(false)
    expect(inv.workflows[0]?.jobs[0]?.usesControlSecret).toBe(false)
  })
})

it("counts only steps under each job despite quoted keys, comments and other lists", () => {
  const dir = makeTempRepo()
  const workflows = join(dir, ".github/workflows")
  mkdirSync(workflows, { recursive: true })
  writeFileSync(join(workflows, "example.yaml"), `"on": [push, pull_request]
jobs: # workflow
  build: # compile
    runs-on:
      - linux
      - x64
    steps:
      - run: compile
  'test': # verify
    needs:
      - build
    "steps": # steps
      - run: verify
`)
  const inventory = inventoryGithubWorkflows(dir)
  expect(inventory).toMatchObject({ totalJobs: 2, totalSteps: 2 })
  expect(inventory.workflows[0]).toMatchObject({
    triggers: ["push", "pull_request"],
    jobs: [{ id: "build", stepsCount: 1 }, { id: "test", stepsCount: 1 }]
  })
})
