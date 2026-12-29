import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_TARGET_SPEEDUP_FACTOR,
  SHIPPED_SKILLS,
  SHIPPED_WORKFLOWS,
  analyzeRepositoryForCi,
  formatInitAgentBrief,
  formatInitReport,
  initializeRepository,
  parseInitAgentsFlag
} from "./InitEngine.ts"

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

describe("Smithers CI 10x+ Init Engine, Skills, Workflows & Review-Gate Analysis", () => {
  it("scaffolds hyper-ambitious 10x+ skills, workflows, and acceleration plan cleanly with valid frontmatter", () => {
    const repo = makeTempDir("smithers-init-basic-")
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({
        name: "demo-app",
        scripts: { test: "vitest run", typecheck: "tsc --noEmit" },
        devDependencies: { typescript: "^5.8.0", vitest: "^3.2.0" }
      }),
      "utf8"
    )

    const dry = initializeRepository(repo, { dryRun: true })
    expect(dry.ok).toBe(true)
    expect(dry.dryRun).toBe(true)
    expect(dry.plan.targetSpeedupFactor).toBe(DEFAULT_TARGET_SPEEDUP_FACTOR)
    expect(existsSync(join(repo, ".agents"))).toBe(false)
    expect(existsSync(join(repo, ".smithers"))).toBe(false)

    const init = initializeRepository(repo)
    expect(init.ok).toBe(true)
    expect(init.conflicts).toEqual([])
    expect(init.files.every((f) => f.status === "create")).toBe(true)
    expect(init.files.map((f) => f.relativePath)).toEqual([
      ".agents/skills/smithers-ci-10x/SKILL.md",
      ".agents/skills/smithers-ci-review-gates/SKILL.md",
      ".smithers/flows/ci-accelerate/flow.mdx",
      ".smithers/flows/ci-review-gates/flow.mdx",
      ".smithers/flows/ci-verify/flow.mdx",
      ".smithers/ci-acceleration.json"
    ])

    for (const file of init.files) {
      const content = readFileSync(join(repo, file.relativePath), "utf8")
      expect(content).not.toContain("\u2014")
      expect(content.toLowerCase()).not.toContain("jjhub")
      if (file.relativePath.endsWith(".md") || file.relativePath.endsWith(".mdx")) {
        expect(content.startsWith("---\n")).toBe(true)
      }
    }

    const accelerateSkill = readFileSync(join(repo, ".agents/skills/smithers-ci-10x/SKILL.md"), "utf8")
    expect(accelerateSkill).toContain("10x")
    expect(accelerateSkill).toContain("User Happiness Contract")
    expect(accelerateSkill).toContain("Hard Red Lines")
    expect(accelerateSkill).toContain("Propose First")

    const reviewSkill = readFileSync(join(repo, ".agents/skills/smithers-ci-review-gates/SKILL.md"), "utf8")
    expect(reviewSkill).toContain("Code Review Issues That Will No Longer Happen")

    // Idempotent second run and --check verification
    const second = initializeRepository(repo)
    expect(second.ok).toBe(true)
    expect(second.files.every((f) => f.status === "unchanged")).toBe(true)

    const checkPass = initializeRepository(repo, { checkOnly: true })
    expect(checkPass.ok).toBe(true)
    expect(checkPass.outOfDate).toEqual([])

    const report = formatInitReport(init)
    expect(report).toContain("Target Speedup: 10x+")
    expect(report).toContain("Code Review Issues That Will No Longer Happen")

    const brief = formatInitAgentBrief(init.plan)
    expect(brief).toContain("10x+ Initialization & Acceleration Brief")
    expect(brief).toContain("Non-Negotiable User Happiness Guardrails")
  })

  it("detects live review issues in risky workflows, missing lockfiles, and weak tsconfig", () => {
    const repo = makeTempDir("smithers-init-findings-")
    mkdirSync(join(repo, ".github/workflows"), { recursive: true })
    writeFileSync(
      join(repo, "package.json"),
      JSON.stringify({ name: "risky-repo", scripts: { test: "jest" }, devDependencies: { jest: "^29.0.0" } }),
      "utf8"
    )
    writeFileSync(
      join(repo, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: false } }),
      "utf8"
    )
    writeFileSync(
      join(repo, ".github/workflows/pr.yml"),
      [
        "name: Risky PR",
        "on: [pull_request]",
        "jobs:",
        "  ci:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - uses: actions/checkout@v4",
        "      - run: npm test",
        "        env:",
        "          TOKEN: ${{ secrets.SMITHERS_CACHE_WRITE_TOKEN }}"
      ].join("\n"),
      "utf8"
    )

    const plan = analyzeRepositoryForCi(repo, { targetSpeedupFactor: 15 })
    expect(plan.targetSpeedupFactor).toBe(15)
    expect(plan.profile.ecosystems).toEqual(["javascript", "typescript"])
    expect(plan.profile.hasLockfile).toBe(false)
    expect(plan.profile.totalSecurityFindings).toBeGreaterThanOrEqual(2)
    expect(plan.profile.workflowsMissingConcurrency).toEqual(["pr.yml"])
    expect(plan.profile.tsconfigStrict).toBe(false)

    const byId = new Map(plan.reviewIssuesEliminated.map((item) => [item.id, item]))
    expect(byId.get("untrusted-pr-secret-and-token-leaks")?.statusInRepo).toBe("caught_now")
    expect(byId.get("wasted-superseded-pr-ci-runs")?.statusInRepo).toBe("caught_now")
    expect(byId.get("stale-cache-and-undeclared-input-bugs")?.statusInRepo).toBe("caught_now")
    expect(byId.get("type-safety-and-unchecked-index-regressions")?.statusInRepo).toBe("caught_now")

    expect(plan.speedupLevers.some((l) => l.id === "pr-concurrency-cancellation")).toBe(true)
    expect(plan.speedupLevers.some((l) => l.approvalMode === "propose_first")).toBe(true)
  })

  it("supports multi-language repositories (Zig, Rust, Go, Python) and multiple agent skill targets", () => {
    const repo = makeTempDir("smithers-init-polyglot-")
    writeFileSync(join(repo, "build.zig"), "// zig build", "utf8")
    writeFileSync(join(repo, "Cargo.toml"), "[workspace]\nmembers = []\n", "utf8")
    writeFileSync(join(repo, "Cargo.lock"), "", "utf8")
    writeFileSync(join(repo, "go.mod"), "module example.com/demo\n", "utf8")
    writeFileSync(join(repo, "pyproject.toml"), "[project]\nname = 'demo'\n", "utf8")
    writeFileSync(join(repo, "Justfile"), "ci:\n\techo ok\n", "utf8")

    const agents = parseInitAgentsFlag("all")
    expect(agents).toEqual(["agents", "claude", "codex"])
    expect(parseInitAgentsFlag("agents,claude")).toEqual(["agents", "claude"])
    expect(parseInitAgentsFlag("unknown")).toBeNull()

    const init = initializeRepository(repo, { agents: agents!, targetSpeedupFactor: 20 })
    expect(init.ok).toBe(true)
    expect(init.plan.profile.ecosystems).toEqual(["go", "python", "rust", "zig"])
    expect(init.plan.profile.ciSystems).toContain("justfile")
    expect(init.plan.profile.isMonorepo).toBe(true)
    expect(existsSync(join(repo, ".agents/skills/smithers-ci-10x/SKILL.md"))).toBe(true)
    expect(existsSync(join(repo, ".claude/skills/smithers-ci-10x/SKILL.md"))).toBe(true)
    expect(existsSync(join(repo, ".codex/skills/smithers-ci-review-gates/SKILL.md"))).toBe(true)
    expect(readFileSync(join(repo, ".agents/skills/smithers-ci-10x/SKILL.md"), "utf8")).toContain("20x")
  })

  it("renders the configured speedup while static template metadata stays neutral", () => {
    for (const spec of SHIPPED_SKILLS) {
      expect(`${spec.title} ${spec.description}`).not.toMatch(/\d+x/)
    }
    for (const spec of SHIPPED_WORKFLOWS) {
      expect(`${spec.title} ${spec.summary}`).not.toMatch(/\d+x/)
    }

    const repo = makeTempDir("smithers-init-speedup-")
    expect(initializeRepository(repo, { targetSpeedupFactor: 20 }).ok).toBe(true)
    const skill = readFileSync(join(repo, ".agents/skills/smithers-ci-10x/SKILL.md"), "utf8")
    const flow = readFileSync(join(repo, ".smithers/flows/ci-accelerate/flow.mdx"), "utf8")
    expect(skill).toContain("# Smithers CI 20x+ Acceleration Skill")
    expect(flow).toContain("title: 20x+ CI Acceleration Campaign")
    expect(flow).not.toContain("10x+")
  })

  it("records review progress in the evidence file and leaves the generated plan unchanged", () => {
    const repo = makeTempDir("smithers-init-evidence-")
    expect(initializeRepository(repo).ok).toBe(true)
    const skill = readFileSync(join(repo, ".agents/skills/smithers-ci-review-gates/SKILL.md"), "utf8")
    const flow = readFileSync(join(repo, ".smithers/flows/ci-review-gates/flow.mdx"), "utf8")
    for (const content of [skill, flow]) {
      expect(content).toContain("user-maintained `.smithers/ci-review-evidence.md`")
      expect(content).not.toContain("keep `.smithers/ci-acceleration.json` current")
    }
    expect(skill).toContain("Leave the generated `.smithers/ci-acceleration.json` unchanged")
    expect(flow).toContain("Leave the generated plan unchanged")
  })

  it("separates simulated replay from parity measured on real suites", () => {
    const repo = makeTempDir("smithers-init-parity-")
    expect(initializeRepository(repo).ok).toBe(true)
    for (const path of [
      ".agents/skills/smithers-ci-10x/SKILL.md",
      ".smithers/flows/ci-accelerate/flow.mdx",
      ".smithers/flows/ci-verify/flow.mdx"
    ]) {
      const content = readFileSync(join(repo, path), "utf8")
      expect(content, path).toMatch(/simulates? cache reuse/)
      expect(content, path).toContain("real baseline and candidate suites on identical inputs")
      expect(content, path).not.toContain("0-mismatch parity proof")
      expect(content, path).not.toContain("mismatches across replayed historical commits")
    }
    for (const spec of SHIPPED_WORKFLOWS) {
      expect(spec.summary).not.toContain("replay parity")
    }
  })

  it("refuses to overwrite hand-edited files without --force and rejects symlinks cleanly", () => {
    const repo = makeTempDir("smithers-init-guard-")
    mkdirSync(join(repo, ".agents/skills/smithers-ci-10x"), { recursive: true })
    const customPath = join(repo, ".agents/skills/smithers-ci-10x/SKILL.md")
    writeFileSync(customPath, "# Hand-written custom skill\n", "utf8")

    // Must refuse and perform zero partial writes to other paths
    const refused = initializeRepository(repo)
    expect(refused.ok).toBe(false)
    expect(refused.conflicts).toEqual([".agents/skills/smithers-ci-10x/SKILL.md"])
    expect(existsSync(join(repo, ".smithers"))).toBe(false)
    expect(readFileSync(customPath, "utf8")).toBe("# Hand-written custom skill\n")

    // --force overwrites safely
    const forced = initializeRepository(repo, { force: true })
    expect(forced.ok).toBe(true)
    expect(forced.conflicts).toEqual([])
    expect(readFileSync(customPath, "utf8")).toContain("Generated by smithers-ci init")

    // Symlink escape refusal
    const outside = makeTempDir("smithers-init-outside-")
    const symlinkRepo = makeTempDir("smithers-init-symlink-")
    symlinkSync(outside, join(symlinkRepo, ".agents"))
    expect(() => initializeRepository(symlinkRepo)).toThrow(/symlink/i)
    expect(readdirSync(outside)).toEqual([])
  })

  it("keeps smithers-ci's own dogfooded skills, workflows, and package skills/ in exact sync", () => {
    const repoRoot = resolve(process.cwd())
    const check = initializeRepository(repoRoot, { checkOnly: true })
    expect(check.ok, `Run \`bun run init\` to sync: ${check.outOfDate.join(", ")}`).toBe(true)
    expect(check.outOfDate).toEqual([])
    expect(check.conflicts).toEqual([])

    for (const skill of SHIPPED_SKILLS) {
      const repoSkill = readFileSync(join(repoRoot, ".agents/skills", skill.id, "SKILL.md"), "utf8")
      const shippedSkill = readFileSync(join(repoRoot, "skills", skill.id, "SKILL.md"), "utf8")
      expect(shippedSkill).toBe(repoSkill)
    }
    for (const wf of SHIPPED_WORKFLOWS) {
      expect(existsSync(join(repoRoot, ".smithers/flows", wf.id, "flow.mdx"))).toBe(true)
    }
  })
})
