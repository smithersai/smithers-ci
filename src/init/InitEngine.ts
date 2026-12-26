import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { inventoryGithubWorkflows } from "../ci/WorkflowInventory.ts"
import {
  GENERATED_MARKDOWN_HEADER,
  SHIPPED_SKILLS,
  SHIPPED_WORKFLOWS
} from "./Templates.ts"

export { GENERATED_MARKDOWN_HEADER, SHIPPED_SKILLS, SHIPPED_WORKFLOWS } from "./Templates.ts"
export type { SkillTemplateSpec, WorkflowTemplateSpec } from "./Templates.ts"

export type InitAgentTarget = "agents" | "claude" | "codex"
export type RepoEcosystem = "typescript" | "javascript" | "zig" | "rust" | "go" | "python"
export type RepoPackageManager = "bun" | "pnpm" | "npm" | "yarn" | "cargo" | "zig" | "go" | "uv" | "pip"
export type RepoCiSystem = "github-actions" | "smithers" | "justfile" | "makefile" | "turbo" | "nx"

export const DEFAULT_TARGET_SPEEDUP_FACTOR = 10
export const VALID_INIT_AGENT_TARGETS: ReadonlyArray<InitAgentTarget> = ["agents", "claude", "codex"]

export const USER_HAPPINESS_GUARDRAILS: ReadonlyArray<string> = [
  "Never delete, skip (.skip / xit / #[ignore]), weaken, or hide tests to manufacture speedups; preserve exact test-count and test-name parity.",
  "Never loosen strict TypeScript settings, linter rules, security checks, or coverage thresholds.",
  "Never report speedups over failed, partial, or stale-cached runs; require 0 mismatches against baseline execution.",
  "Never silently break public APIs, exports, CLI flags, or runtime behavior when splitting packages or cutting import cycles.",
  "Deliver restructurings as a clean, linear stack of small single-concern commits where every commit builds and passes tests.",
  "Keep standard local commands (bun test, pnpm test, npm test, cargo test, zig build test, just ci) fast, offline-capable, and ergonomic.",
  "Never expose write, deploy, publish, or control secrets to untrusted pull requests; always enforce persist-credentials: false.",
  "Propose instead of acting unilaterally when an optimization changes what CI checks (outlier stress-test tiers, major toolchain swaps, predictive skip mode, paid runners, or branch protection changes)."
]

export interface DetectedWorkflowSummary {
  readonly file: string
  readonly name: string
  readonly triggers: ReadonlyArray<string>
  readonly handlesUntrustedPrs: boolean
  readonly jobsCount: number
  readonly stepsCount: number
  readonly hasConcurrencyCancel: boolean
  readonly splitCandidates: ReadonlyArray<string>
  readonly securityFindings: ReadonlyArray<string>
}

export interface DetectedRepoProfile {
  readonly ecosystems: ReadonlyArray<RepoEcosystem>
  readonly packageManagers: ReadonlyArray<RepoPackageManager>
  readonly ciSystems: ReadonlyArray<RepoCiSystem>
  readonly testRunners: ReadonlyArray<string>
  readonly lockfiles: ReadonlyArray<string>
  readonly hasLockfile: boolean
  readonly isMonorepo: boolean
  readonly workspaceIndicators: ReadonlyArray<string>
  readonly workflows: ReadonlyArray<DetectedWorkflowSummary>
  readonly totalWorkflowJobs: number
  readonly totalWorkflowSteps: number
  readonly totalSecurityFindings: number
  readonly workflowsMissingConcurrency: ReadonlyArray<string>
  readonly tsconfigStrict: boolean | null
  readonly tsconfigNoUncheckedIndexedAccess: boolean | null
  readonly hasSmithersWorkspace: boolean
  readonly hasPackageTargets: boolean
  readonly hasWiki: boolean
  readonly hasHomeManifest: boolean
}

export interface SpeedupLever {
  readonly id: string
  readonly layer: 1 | 2 | 3 | 4 | 5 | 6 | 7
  readonly title: string
  readonly expectedImpact: string
  readonly approvalMode: "automatic_safe" | "propose_first"
  readonly appliesBecause: string
  readonly actions: ReadonlyArray<string>
  readonly userSafetyGuardrail: string
}

export interface ReviewPreventionItem {
  readonly id: string
  readonly category: "security" | "architecture" | "correctness" | "tests" | "docs" | "ci-reliability" | "hygiene"
  readonly reviewIssueEliminated: string
  readonly gateMechanism: string
  readonly statusInRepo: "caught_now" | "enforced_by_init" | "recommended_gate"
  readonly evidence: ReadonlyArray<string>
  readonly estimatedCachedCost: string
  readonly falsePositiveGuard: string
}

export interface CiAccelerationPlan {
  readonly schemaVersion: "1.0.0"
  readonly generatedBy: "smithers-ci init"
  readonly targetSpeedupFactor: number
  readonly ambitionPolicy: string
  readonly userHappinessGuardrails: ReadonlyArray<string>
  readonly profile: DetectedRepoProfile
  readonly speedupLevers: ReadonlyArray<SpeedupLever>
  readonly reviewIssuesEliminated: ReadonlyArray<ReviewPreventionItem>
  readonly installedSkills: ReadonlyArray<string>
  readonly installedWorkflows: ReadonlyArray<string>
}

export interface InitOptions {
  readonly agents?: ReadonlyArray<InitAgentTarget>
  readonly targetSpeedupFactor?: number
  readonly dryRun?: boolean
  readonly checkOnly?: boolean
  readonly force?: boolean
}

export interface PlannedInitFile {
  readonly relativePath: string
  readonly kind: "skill" | "workflow" | "plan"
  readonly status: "create" | "update" | "unchanged" | "conflict"
  readonly bytes: number
  readonly reason?: string
}

export interface InitExecutionResult {
  readonly repoRoot: string
  readonly dryRun: boolean
  readonly checkOnly: boolean
  readonly ok: boolean
  readonly plan: CiAccelerationPlan
  readonly files: ReadonlyArray<PlannedInitFile>
  readonly conflicts: ReadonlyArray<string>
  readonly outOfDate: ReadonlyArray<string>
}

interface InternalPlannedFile extends PlannedInitFile {
  readonly content: string
}

const SKILL_ROOT_BY_AGENT: Record<InitAgentTarget, string> = {
  agents: ".agents/skills",
  claude: ".claude/skills",
  codex: ".codex/skills"
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function safeFileExists(repoRoot: string, relPath: string): boolean {
  const full = join(repoRoot, relPath)
  if (!existsSync(full)) return false
  try {
    const st = lstatSync(full)
    return !st.isSymbolicLink()
  } catch {
    return false
  }
}

function normalizeTargetSpeedup(raw?: number): number {
  if (raw === undefined) return DEFAULT_TARGET_SPEEDUP_FACTOR
  if (!Number.isFinite(raw) || raw < 2 || raw > 1000) {
    throw new Error(`Invalid targetSpeedupFactor: expected a number between 2 and 1000, received ${String(raw)}`)
  }
  return Math.round(raw)
}

export function parseInitAgentsFlag(raw: string): ReadonlyArray<InitAgentTarget> | null {
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return null
  if (trimmed === "all") return [...VALID_INIT_AGENT_TARGETS]
  const seen = new Set<InitAgentTarget>()
  const out: InitAgentTarget[] = []
  for (const part of trimmed.split(",")) {
    const token = part.trim()
    if (!token) continue
    if (token === "agents" || token === "claude" || token === "codex") {
      if (!seen.has(token)) {
        seen.add(token)
        out.push(token)
      }
    } else {
      return null
    }
  }
  return out.length > 0 ? out : null
}

function inspectWorkflowConcurrency(repoRoot: string, workflowFiles: ReadonlyArray<string>): ReadonlySet<string> {
  const withCancel = new Set<string>()
  const workflowsDir = join(repoRoot, ".github", "workflows")
  for (const file of workflowFiles) {
    const abs = join(workflowsDir, file)
    if (!existsSync(abs)) continue
    try {
      const st = lstatSync(abs)
      if (st.isSymbolicLink() || !st.isFile()) continue
      const text = readFileSync(abs, "utf8")
      if (/^concurrency:/m.test(text) && /cancel-in-progress:\s*true/.test(text)) {
        withCancel.add(file)
      }
    } catch {
      // Ignore unreadable files
    }
  }
  return withCancel
}

export function detectRepoProfile(repoRoot: string): DetectedRepoProfile {
  const root = resolve(repoRoot)
  const ecosystems = new Set<RepoEcosystem>()
  const packageManagers = new Set<RepoPackageManager>()
  const ciSystems = new Set<RepoCiSystem>()
  const testRunners = new Set<string>()
  const lockfiles: string[] = []
  const workspaceIndicators: string[] = []

  const pkg = readJsonSafe(join(root, "package.json"))
  const hasTsconfig = safeFileExists(root, "tsconfig.json")
  const hasBuildZig = safeFileExists(root, "build.zig")
  const hasCargoToml = safeFileExists(root, "Cargo.toml")
  const hasGoMod = safeFileExists(root, "go.mod")
  const hasPyproject = safeFileExists(root, "pyproject.toml") || safeFileExists(root, "requirements.txt")

  if (hasTsconfig) ecosystems.add("typescript")
  if (pkg) {
    const deps = {
      ...(typeof pkg.dependencies === "object" && pkg.dependencies ? (pkg.dependencies as Record<string, unknown>) : {}),
      ...(typeof pkg.devDependencies === "object" && pkg.devDependencies
        ? (pkg.devDependencies as Record<string, unknown>)
        : {})
    }
    if ("typescript" in deps || hasTsconfig) ecosystems.add("typescript")
    ecosystems.add("javascript")
    if ("vitest" in deps) testRunners.add("vitest")
    if ("jest" in deps) testRunners.add("jest")
    if ("mocha" in deps) testRunners.add("mocha")
    if ("@playwright/test" in deps || "playwright" in deps) testRunners.add("playwright")

    const scripts =
      typeof pkg.scripts === "object" && pkg.scripts ? (pkg.scripts as Record<string, unknown>) : {}
    const scriptValues = Object.values(scripts)
      .filter((v): v is string => typeof v === "string")
      .join("\n")
    if (/\bbun test\b/.test(scriptValues)) testRunners.add("bun test")
    if (/\bvitest\b/.test(scriptValues)) testRunners.add("vitest")
    if (/\bjest\b/.test(scriptValues)) testRunners.add("jest")
    if (/\bnode --test\b/.test(scriptValues)) testRunners.add("node --test")
    if (/\bbun\b/.test(scriptValues)) packageManagers.add("bun")
    if (/\bpnpm\b/.test(scriptValues)) packageManagers.add("pnpm")
    if (/\byarn\b/.test(scriptValues)) packageManagers.add("yarn")
    if (typeof pkg.packageManager === "string") {
      if (pkg.packageManager.startsWith("pnpm@")) packageManagers.add("pnpm")
      if (pkg.packageManager.startsWith("bun@")) packageManagers.add("bun")
      if (pkg.packageManager.startsWith("yarn@")) packageManagers.add("yarn")
      if (pkg.packageManager.startsWith("npm@")) packageManagers.add("npm")
    }
    if (Array.isArray(pkg.workspaces) || (typeof pkg.workspaces === "object" && pkg.workspaces !== null)) {
      workspaceIndicators.push("package.json#workspaces")
    }
  }

  if (hasBuildZig) {
    ecosystems.add("zig")
    packageManagers.add("zig")
    testRunners.add("zig build test")
  }
  if (hasCargoToml) {
    ecosystems.add("rust")
    packageManagers.add("cargo")
    testRunners.add("cargo test")
    try {
      const cargoText = readFileSync(join(root, "Cargo.toml"), "utf8")
      if (/\[workspace\]/.test(cargoText)) workspaceIndicators.push("Cargo.toml#[workspace]")
    } catch {
      // Ignore read errors
    }
  }
  if (hasGoMod) {
    ecosystems.add("go")
    packageManagers.add("go")
    testRunners.add("go test")
  }
  if (hasPyproject) {
    ecosystems.add("python")
    if (safeFileExists(root, "uv.lock")) packageManagers.add("uv")
    else packageManagers.add("pip")
    testRunners.add("pytest")
  }

  const lockCandidates: ReadonlyArray<readonly [string, RepoPackageManager | null]> = [
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
    ["pnpm-lock.yaml", "pnpm"],
    ["package-lock.json", "npm"],
    ["yarn.lock", "yarn"],
    ["Cargo.lock", "cargo"],
    ["go.sum", "go"],
    ["uv.lock", "uv"],
    ["poetry.lock", "pip"]
  ]
  for (const [file, pm] of lockCandidates) {
    if (safeFileExists(root, file)) {
      lockfiles.push(file)
      if (pm) packageManagers.add(pm)
    }
  }
  if (pkg && packageManagers.size === 0) {
    packageManagers.add("npm")
  }

  if (safeFileExists(root, "pnpm-workspace.yaml")) workspaceIndicators.push("pnpm-workspace.yaml")
  if (safeFileExists(root, "turbo.json")) {
    ciSystems.add("turbo")
    workspaceIndicators.push("turbo.json")
  }
  if (safeFileExists(root, "nx.json")) {
    ciSystems.add("nx")
    workspaceIndicators.push("nx.json")
  }
  if (safeFileExists(root, "Justfile") || safeFileExists(root, "justfile")) ciSystems.add("justfile")
  if (safeFileExists(root, "Makefile")) ciSystems.add("makefile")

  const hasSmithersWorkspace =
    safeFileExists(root, ".smithers/WORKSPACE.ts") ||
    safeFileExists(root, ".smithers/WORKSPACE.smithers") ||
    safeFileExists(root, "WORKSPACE.ts")
  const hasPackageTargets = safeFileExists(root, "PACKAGE.ts")
  if (hasSmithersWorkspace || hasPackageTargets || safeFileExists(root, ".smithers/factory.json")) {
    ciSystems.add("smithers")
  }

  const inv = inventoryGithubWorkflows(root)
  if (inv.workflows.length > 0) ciSystems.add("github-actions")
  const withConcurrency = inspectWorkflowConcurrency(
    root,
    inv.workflows.map((w) => w.file)
  )

  const workflows: DetectedWorkflowSummary[] = inv.workflows.map((wf) => ({
    file: wf.file,
    name: wf.name,
    triggers: wf.triggers,
    handlesUntrustedPrs: wf.handlesUntrustedPrs,
    jobsCount: wf.jobs.length,
    stepsCount: wf.jobs.reduce((sum, j) => sum + j.stepsCount, 0),
    hasConcurrencyCancel: withConcurrency.has(wf.file),
    splitCandidates: Array.from(new Set(wf.jobs.flatMap((j) => j.splitCandidates))).sort(),
    securityFindings: wf.securityFindings
  }))

  const workflowsMissingConcurrency = workflows
    .filter((wf) => wf.handlesUntrustedPrs && !wf.hasConcurrencyCancel)
    .map((wf) => wf.file)

  let tsconfigStrict: boolean | null = null
  let tsconfigNoUncheckedIndexedAccess: boolean | null = null
  const tsconfig = readJsonSafe(join(root, "tsconfig.json"))
  if (tsconfig) {
    const compiler =
      typeof tsconfig.compilerOptions === "object" && tsconfig.compilerOptions
        ? (tsconfig.compilerOptions as Record<string, unknown>)
        : {}
    tsconfigStrict = compiler.strict === true
    tsconfigNoUncheckedIndexedAccess = compiler.noUncheckedIndexedAccess === true
  }

  const hasWiki = safeFileExists(root, "wiki") && existsSync(join(root, "wiki", "index.md"))
  const hasHomeManifest = safeFileExists(root, ".smithers/home.json")

  return {
    ecosystems: Array.from(ecosystems).sort(),
    packageManagers: Array.from(packageManagers).sort(),
    ciSystems: Array.from(ciSystems).sort(),
    testRunners: Array.from(testRunners).sort(),
    lockfiles: lockfiles.sort(),
    hasLockfile: lockfiles.length > 0,
    isMonorepo: workspaceIndicators.length > 0 || safeFileExists(root, "packages"),
    workspaceIndicators: workspaceIndicators.sort(),
    workflows,
    totalWorkflowJobs: inv.totalJobs,
    totalWorkflowSteps: inv.totalSteps,
    totalSecurityFindings: inv.totalSecurityFindings,
    workflowsMissingConcurrency,
    tsconfigStrict,
    tsconfigNoUncheckedIndexedAccess,
    hasSmithersWorkspace,
    hasPackageTargets,
    hasWiki,
    hasHomeManifest
  }
}

function buildSpeedupLevers(profile: DetectedRepoProfile, targetSpeedupFactor: number): ReadonlyArray<SpeedupLever> {
  const goal = `${targetSpeedupFactor}x`
  const levers: SpeedupLever[] = []

  const splitCandidates = Array.from(new Set(profile.workflows.flatMap((w) => w.splitCandidates))).sort()

  levers.push({
    id: "kernel-recorded-caching",
    layer: 1,
    title: "Kernel-recorded incremental caching and cache-buster elimination",
    expectedImpact: "3x to 50x on docs, config, and unchanged-package commits",
    approvalMode: "automatic_safe",
    appliesBecause: profile.hasSmithersWorkspace
      ? "Smithers workspace is present; verify every target caches cleanly with 0 stale-pass holes and zero env/timestamp cache busters."
      : "No .smithers/WORKSPACE.ts incremental cache graph is configured yet, so every commit reruns unchanged build, lint, and test steps.",
    actions: [
      "Declare explicit per-target inputs and shared /ac + /cas remote cache with read-only untrusted PR hits.",
      profile.hasLockfile
        ? `Keep installs strictly frozen against committed lockfile (${profile.lockfiles.join(", ")}) so dependency trees cache deterministically.`
        : "Commit a deterministic lockfile and switch installs to frozen mode so installs stop hitting the network on every commit.",
      "Eliminate hidden cache busters (.git/HEAD reads, GITHUB_RUN_ID env taint, telemetry writes, in-place node_modules mutations)."
    ],
    userSafetyGuardrail: "Verify 0 mismatches against clean baseline replay across historical commits before keeping any cached target."
  })

  if (profile.workflowsMissingConcurrency.length > 0) {
    levers.push({
      id: "pr-concurrency-cancellation",
      layer: 1,
      title: "Cancel superseded pull request CI runs automatically",
      expectedImpact: "Eliminates queued runner burn on rapid push/fix cycles",
      approvalMode: "automatic_safe",
      appliesBecause: `Pull request workflows missing concurrency cancel-in-progress: ${profile.workflowsMissingConcurrency.join(", ")}.`,
      actions: [
        "Add `concurrency: { group: ${{ github.workflow }}-${{ github.ref }}, cancel-in-progress: true }` to PR workflows.",
        "Keep main/release deploy workflows non-canceling so deployments never abort mid-flight."
      ],
      userSafetyGuardrail: "Only cancel superseded PR runs; never cancel main branch release or deployment jobs."
    })
  }

  levers.push({
    id: "graph-monolith-and-cycle-demolition",
    layer: 2,
    title: "Split monolithic steps into granular targets and eliminate import cycles",
    expectedImpact: "3x to 15x on single-package and leaf-file edits",
    approvalMode: "automatic_safe",
    appliesBecause:
      splitCandidates.length > 0
        ? `Detected coarse workflow split candidates (${splitCandidates.join(", ")}) that re-execute broad suites on narrow edits.`
        : profile.isMonorepo
          ? `Detected monorepo layout (${profile.workspaceIndicators.join(", ") || "packages/"}) where package-level isolation multiplies cache hits.`
          : "Decomposing monolithic check/test commands into granular targets stops single-file edits from rerunning the entire repository.",
    actions: [
      "Stratify fast-check (seconds), medium-check (< 60s), and full-check (merge/release) targets in PACKAGE.ts.",
      "Map the folder/package import graph and enforce an automated import-cycle check with a shrinking allowlist down to 0 cycles.",
      "Extract leaf/types/test-kit packages to cut upward imports while keeping public re-exports intact."
    ],
    userSafetyGuardrail: "Preserve 100% of public exports and deliver graph refactors as a stack of small, buildable commits."
  })

  levers.push({
    id: "parallel-lpt-test-sharding",
    layer: 3,
    title: "Maximize parallelism and duration-weighted LPT test sharding",
    expectedImpact: "2x to 8x reduction in cold and core-edit critical-path wall time",
    approvalMode: "automatic_safe",
    appliesBecause:
      profile.testRunners.length > 0
        ? `Detected test runners (${profile.testRunners.join(", ")}) that can run concurrently across cores and duration-balanced CI shards.`
        : "Parallelizing independent checks and sharding test suites pushes wall time toward max(single_test) instead of sum(all_tests).",
    actions: [
      "Run typecheck, lint, docs/wiki verification, security audits, and unit suites concurrently instead of serially.",
      "Collect per-test durations and balance shards with Longest Processing Time (LPT) bin-packing so no shard trails the pack.",
      "Stop duplicating dependency installation and compilation across jobs in the same workflow."
    ],
    userSafetyGuardrail: "Verify exact test-count and test-name union across shards matches the unsharded baseline."
  })

  levers.push({
    id: "slow-test-and-setup-surgery",
    layer: 4,
    title: "Profile and accelerate the slowest 2% of tests and setup hooks",
    expectedImpact: "2x to 10x reduction in critical-path test execution time",
    approvalMode: "automatic_safe",
    appliesBecause: `Reaching ${goal}+ requires shrinking the longest irreducible test unit, not just caching around it.`,
    actions: [
      "Rank the top 20 slowest tests and top 10 slowest beforeAll/fixture hooks.",
      "Replace fixed sleep() / setTimeout() waits with deterministic event hooks, tight polling, or fake timers.",
      "Share immutable read-only fixtures and template DBs/schemas instead of cold-booting per test."
    ],
    userSafetyGuardrail: "Keep every behavioral assertion and real boundary test intact; never weaken coverage or mock away the contract under test."
  })

  const toolchainActions: string[] = []
  if (profile.ecosystems.includes("typescript") || profile.ecosystems.includes("javascript")) {
    toolchainActions.push("Enable incremental TypeScript builds/project references and warm Vitest/Vite module caches.")
  }
  if (profile.ecosystems.includes("zig")) {
    toolchainActions.push("Compile one Zig module and one test binary per package so tests execute across all cores and skip unchanged packages.")
  }
  if (profile.ecosystems.includes("rust")) {
    toolchainActions.push("Adopt cargo-nextest, sccache/remote target cache, and fast linkers (lld/mold).")
  }
  if (profile.ecosystems.includes("go")) {
    toolchainActions.push("Persist GOCACHE/GOMODCACHE, scope go test to affected packages, and enable t.Parallel() on isolated tests.")
  }
  if (profile.ecosystems.includes("python")) {
    toolchainActions.push("Use uv frozen installs, pytest-xdist duration-balanced workers, and ruff for sub-second linting.")
  }
  if (toolchainActions.length === 0) {
    toolchainActions.push("Enable native incremental compiler caches and verify local rebuild vs local cache vs remote cache timing per target.")
  }

  levers.push({
    id: "toolchain-and-cache-economics",
    layer: 5,
    title: "Language-native incremental toolchains and local-vs-remote cache economics",
    expectedImpact: "1.5x to 5x faster cold compiles and zero slow remote-download regressions",
    approvalMode: "automatic_safe",
    appliesBecause:
      profile.ecosystems.length > 0
        ? `Tailored incremental strategy for detected stack: ${profile.ecosystems.join(", ")}.`
        : "Per-target timing decides whether local rebuild, local cache, or remote cache wins.",
    actions: [
      ...toolchainActions,
      "Measure local rebuild time vs remote cache download time per target; skip remote upload/download where local rebuild is faster."
    ],
    userSafetyGuardrail: "Keep existing developer commands working identically; propose major compiler/linter swaps for explicit user sign-off first."
  })

  levers.push({
    id: "propose-first-frontier-unlocks",
    layer: 7,
    title: "Propose-first frontier unlocks if physical floor blocks 10x+",
    expectedImpact: "Unlocks remaining 2x to 5x when heavy stress/e2e suites dominate the floor",
    approvalMode: "propose_first",
    appliesBecause: `Provides an honest, user-approved path whenever irreducible stress/e2e suites sit above the ${goal} target wall time.`,
    actions: [
      "Present measured timings for 60s+ outlier stress/soak/e2e tests and propose moving them to an opt-in or merge-queue/nightly tier.",
      "Present measured before/after benchmarks before proposing major runner/linter swaps or opt-in predictive fast mode (--mode fast)."
    ],
    userSafetyGuardrail: "Never change what checks run on PRs or swap major toolchains without explicit user approval."
  })

  return levers
}

function buildReviewIssuesEliminated(profile: DetectedRepoProfile): ReadonlyArray<ReviewPreventionItem> {
  const items: ReviewPreventionItem[] = []

  const hasSecurityFindings = profile.totalSecurityFindings > 0
  const secEvidence = hasSecurityFindings
    ? profile.workflows.flatMap((w) => w.securityFindings)
    : profile.workflows.length > 0
      ? [`Verified ${profile.workflows.length} GitHub workflow(s) (${profile.totalWorkflowJobs} jobs) with 0 untrusted secret or persist-credentials findings.`]
      : ["No .github/workflows/*.yml files yet; gate automatically audits every new workflow added in future PRs."]

  items.push({
    id: "untrusted-pr-secret-and-token-leaks",
    category: "security",
    reviewIssueEliminated:
      "Reviewers repeatedly flagging missing `persist-credentials: false` or write/deploy/publish secrets exposed to untrusted pull requests.",
    gateMechanism: "`smithers-ci inventory` static workflow trust-boundary audit + `.smithers/flows/ci-verify/flow.mdx`.",
    statusInRepo: hasSecurityFindings ? "caught_now" : "enforced_by_init",
    evidence: secEvidence,
    estimatedCachedCost: "< 50ms",
    falsePositiveGuard: "Pure deterministic static parse of workflow triggers, secret references, and checkout flags with exact file:job diagnostics."
  })

  const missingConcurrency = profile.workflowsMissingConcurrency.length > 0
  items.push({
    id: "wasted-superseded-pr-ci-runs",
    category: "ci-reliability",
    reviewIssueEliminated:
      "Reviewers asking why rapid PR pushes clog runner queues or wait on stale workflow runs from outdated commits.",
    gateMechanism: "`smithers-ci init` workflow concurrency audit + `ci-accelerate` PR cancellation check.",
    statusInRepo: missingConcurrency ? "caught_now" : "enforced_by_init",
    evidence: missingConcurrency
      ? profile.workflowsMissingConcurrency.map((f) => `.github/workflows/${f} handles pull requests without concurrency cancel-in-progress: true`)
      : profile.workflows.length > 0
        ? ["All pull request workflows either configure concurrency cancellation or have no untrusted PR triggers."]
        : ["New pull request workflows scaffolded or reviewed under `smithers-ci-10x` enforce concurrency cancellation by default."],
    estimatedCachedCost: "< 20ms",
    falsePositiveGuard: "Applies only to pull request workflows; never flags main-branch deploy or release workflows."
  })

  items.push({
    id: "stale-cache-and-undeclared-input-bugs",
    category: "correctness",
    reviewIssueEliminated:
      "Reviewers catching CI false-greens caused by stale cache keys, missing lockfiles, or steps silently reading undeclared files.",
    gateMechanism: "Kernel-recorded `smthrs-observe` input tracking + `smithers-ci replay` 0-mismatch verification + frozen lockfile check.",
    statusInRepo: !profile.hasLockfile && profile.ecosystems.length > 0 ? "caught_now" : "enforced_by_init",
    evidence: !profile.hasLockfile && profile.ecosystems.length > 0
      ? [`Detected ${profile.ecosystems.join(", ")} without a committed lockfile; installs cannot be deterministically cached until locked.`]
      : [
          profile.hasLockfile
            ? `Committed lockfile(s) detected: ${profile.lockfiles.join(", ")}.`
            : "Content-addressed /ac and /cas keys verify SHA-256 digests and exact file reads on every replay."
        ],
    estimatedCachedCost: "0ms on cache hit",
    falsePositiveGuard: "Fail-closed parity check compares cached verdicts directly against clean baseline execution."
  })

  if (profile.ecosystems.includes("typescript") || profile.tsconfigStrict !== null) {
    const strictGap = profile.tsconfigStrict !== true || profile.tsconfigNoUncheckedIndexedAccess !== true
    items.push({
      id: "type-safety-and-unchecked-index-regressions",
      category: "correctness",
      reviewIssueEliminated:
        "Reviewers catching unsafe `undefined` array/map lookups, implicit `any`, or strict TypeScript regressions late in PR review.",
      gateMechanism: "Cached incremental strict typecheck (`tsc --noEmit` with `strict: true` and `noUncheckedIndexedAccess: true`) in fast-check.",
      statusInRepo: strictGap ? "caught_now" : "enforced_by_init",
      evidence: [
        profile.tsconfigStrict === null
          ? "No root tsconfig.json detected; add strict compiler options when introducing TypeScript targets."
          : `tsconfig.json strict=${String(profile.tsconfigStrict)}, noUncheckedIndexedAccess=${String(profile.tsconfigNoUncheckedIndexedAccess)}.`
      ],
      estimatedCachedCost: "< 2s (0ms on unaffected packages)",
      falsePositiveGuard: "Enforced by the repository's own compiler configuration with exact file and line diagnostics."
    })
  }

  items.push({
    id: "circular-dependencies-and-monolith-drift",
    category: "architecture",
    reviewIssueEliminated:
      "Reviewers catching accidental circular imports, cross-layer dependency leaks, or edits that force unrelated packages to rebuild and retest.",
    gateMechanism: "Automated import-cycle & explicit target-input gate (`smithers-ci-10x` Layer 2 + `smithers-ci-review-gates`).",
    statusInRepo: !profile.hasPackageTargets ? "recommended_gate" : "enforced_by_init",
    evidence: [
      profile.hasPackageTargets
        ? "PACKAGE.ts declares granular targets with explicit input globs."
        : "No root PACKAGE.ts target graph found yet; `ci-accelerate` scaffolds explicit per-package targets and a shrinking-to-zero cycle allowlist."
    ],
    estimatedCachedCost: "< 300ms",
    falsePositiveGuard: "Deterministic import-graph check with explicit allowlist burn-down so existing code passes on day one and only new cycles fail."
  })

  items.push({
    id: "skipped-tests-flaky-sleeps-and-coverage-drops",
    category: "tests",
    reviewIssueEliminated:
      "Reviewers catching left-over `.skip` / `.only` tests, flaky wall-clock `setTimeout` / `sleep` waits, or silently lowered test coverage.",
    gateMechanism: "Exact test-count / test-name parity check + test-hygiene review gate (`.smithers/flows/ci-review-gates/flow.mdx`).",
    statusInRepo: "recommended_gate",
    evidence: [
      profile.testRunners.length > 0
        ? `Applies directly to detected test runner(s): ${profile.testRunners.join(", ")}.`
        : "Applies as soon as automated test targets are registered in the CI graph."
    ],
    estimatedCachedCost: "< 200ms",
    falsePositiveGuard: "Flags only objective anti-patterns (.only, unreasoned .skip, coverage floor decreases, test count regressions)."
  })

  items.push({
    id: "docs-wiki-and-public-copy-drift",
    category: "docs",
    reviewIssueEliminated:
      "Reviewers catching broken internal doc/wiki links, missing architecture diagrams, stale generated artifacts, or forbidden copy/brand leaks.",
    gateMechanism: "`smithers-ci wiki check` + `smithers-ci home check` + `smithers-ci audit` public copy hygiene check.",
    statusInRepo: profile.hasWiki || profile.hasHomeManifest ? "enforced_by_init" : "recommended_gate",
    evidence: [
      profile.hasWiki ? "wiki/index.md detected and verified by `smithers-ci wiki check`." : "Add `wiki/` or docs parity target via `ci-review-gates`.",
      profile.hasHomeManifest
        ? ".smithers/home.json detected and validated by `smithers-ci home check`."
        : "Public copy hygiene checks keep README and docs free of broken links and drift."
    ],
    estimatedCachedCost: "< 100ms",
    falsePositiveGuard: "Checks only deterministic link targets, schema bounds, and explicit repository hygiene rules."
  })

  items.push({
    id: "untrusted-cache-poisoning-and-agent-merge-bypass",
    category: "security",
    reviewIssueEliminated:
      "Reviewers worrying that external PRs or autonomous agents could poison shared build caches, forge gate passes, or merge without a human.",
    gateMechanism: "3-tier `ExecutionTrust` isolation, untrusted-cas separation, single-use `smo_` PKCE tokens, and hard `person_only` boundaries.",
    statusInRepo: "enforced_by_init",
    evidence: [
      "Untrusted community runs get warm read-only cache hits while writes and merge-gate satisfaction are structurally blocked.",
      "Person-only actions (pr/merge, todo/commit, release/publish, secrets/write) are never callable by agents."
    ],
    estimatedCachedCost: "< 10ms",
    falsePositiveGuard: "Structural runtime boundary; zero noisy lint alerts for contributors."
  })

  return items
}

export function analyzeRepositoryForCi(
  repoRoot: string,
  options: Pick<InitOptions, "agents" | "targetSpeedupFactor"> = {}
): CiAccelerationPlan {
  const root = resolve(repoRoot)
  const targetSpeedupFactor = normalizeTargetSpeedup(options.targetSpeedupFactor)
  const agents = options.agents && options.agents.length > 0 ? options.agents : (["agents"] as const)
  const profile = detectRepoProfile(root)

  const installedSkills: string[] = []
  for (const agent of agents) {
    const base = SKILL_ROOT_BY_AGENT[agent]
    for (const skill of SHIPPED_SKILLS) {
      installedSkills.push(`${base}/${skill.id}/SKILL.md`)
    }
  }
  const installedWorkflows = SHIPPED_WORKFLOWS.map((wf) => `.smithers/flows/${wf.id}/flow.mdx`)

  return {
    schemaVersion: "1.0.0",
    generatedBy: "smithers-ci init",
    targetSpeedupFactor,
    ambitionPolicy: `Aim for ${targetSpeedupFactor}x or better wall-time speedup on developer changes (and dramatic cold-run wins) without breaking tests, weakening checks, or upsetting maintainers.`,
    userHappinessGuardrails: USER_HAPPINESS_GUARDRAILS,
    profile,
    speedupLevers: buildSpeedupLevers(profile, targetSpeedupFactor),
    reviewIssuesEliminated: buildReviewIssuesEliminated(profile),
    installedSkills,
    installedWorkflows
  }
}

function isManagedFileContent(relativePath: string, existingContent: string): boolean {
  if (relativePath.endsWith(".json")) {
    try {
      const parsed = JSON.parse(existingContent) as { generatedBy?: unknown }
      return parsed.generatedBy === "smithers-ci init"
    } catch {
      return false
    }
  }
  return existingContent.includes(GENERATED_MARKDOWN_HEADER)
}

function assertSafeTargetPath(repoRoot: string, realRoot: string, relPath: string): string {
  const normalized = relPath.replace(/\\/g, "/")
  if (!normalized || normalized.startsWith("/") || normalized.includes("\0")) {
    throw new Error(`Invalid relative init path: ${relPath}`)
  }
  const segments = normalized.split("/").filter(Boolean)
  if (segments.some((s) => s === "." || s === "..")) {
    throw new Error(`Refusing path traversal in init target: ${relPath}`)
  }
  const target = resolve(repoRoot, normalized)
  if (!target.startsWith(`${repoRoot}${sep}`)) {
    throw new Error(`Refusing init path escaping repository root: ${relPath}`)
  }

  let cursor = repoRoot
  for (const seg of segments) {
    cursor = join(cursor, seg)
    if (existsSync(cursor)) {
      const st = lstatSync(cursor)
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing symlinked path segment during init: ${relative(repoRoot, cursor)}`)
      }
      if (cursor !== target && !st.isDirectory()) {
        throw new Error(`Expected directory at ${relative(repoRoot, cursor)}, found file`)
      }
      if (cursor === target && st.isDirectory()) {
        throw new Error(`Expected file at ${relPath}, found directory`)
      }
    }
  }

  const existingParent = dirname(target)
  if (existsSync(existingParent)) {
    const realParent = realpathSync(existingParent)
    if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${sep}`)) {
      throw new Error(`Resolved parent escapes repository root: ${relPath}`)
    }
  }
  return target
}

function planInitFiles(
  repoRoot: string,
  plan: CiAccelerationPlan,
  agents: ReadonlyArray<InitAgentTarget>,
  force: boolean
): InternalPlannedFile[] {
  const realRoot = realpathSync(repoRoot)
  const desired: Array<{ readonly relativePath: string; readonly kind: PlannedInitFile["kind"]; readonly content: string }> = []

  for (const agent of agents) {
    const skillRoot = SKILL_ROOT_BY_AGENT[agent]
    for (const skill of SHIPPED_SKILLS) {
      desired.push({
        relativePath: `${skillRoot}/${skill.id}/SKILL.md`,
        kind: "skill",
        content: skill.content({ targetSpeedupFactor: plan.targetSpeedupFactor })
      })
    }
  }

  for (const wf of SHIPPED_WORKFLOWS) {
    desired.push({
      relativePath: `.smithers/flows/${wf.id}/flow.mdx`,
      kind: "workflow",
      content: wf.content({ targetSpeedupFactor: plan.targetSpeedupFactor })
    })
  }

  desired.push({
    relativePath: ".smithers/ci-acceleration.json",
    kind: "plan",
    content: `${JSON.stringify(plan, null, 2)}\n`
  })

  const planned: InternalPlannedFile[] = []
  for (const item of desired) {
    const target = assertSafeTargetPath(repoRoot, realRoot, item.relativePath)
    const bytes = Buffer.byteLength(item.content, "utf8")
    if (!existsSync(target)) {
      planned.push({
        relativePath: item.relativePath,
        kind: item.kind,
        status: "create",
        bytes,
        content: item.content
      })
      continue
    }
    const existing = readFileSync(target, "utf8")
    if (existing === item.content) {
      planned.push({
        relativePath: item.relativePath,
        kind: item.kind,
        status: "unchanged",
        bytes,
        content: item.content
      })
      continue
    }
    if (force || isManagedFileContent(item.relativePath, existing)) {
      planned.push({
        relativePath: item.relativePath,
        kind: item.kind,
        status: "update",
        bytes,
        content: item.content
      })
    } else {
      planned.push({
        relativePath: item.relativePath,
        kind: item.kind,
        status: "conflict",
        bytes,
        reason: "Existing file was not generated by smithers-ci init (pass --force to overwrite)",
        content: item.content
      })
    }
  }

  return planned
}

export function initializeRepository(repoRoot: string, options: InitOptions = {}): InitExecutionResult {
  const root = resolve(repoRoot)
  if (!existsSync(root)) {
    throw new Error(`Repository directory does not exist: ${root}`)
  }
  const agents = options.agents && options.agents.length > 0 ? options.agents : (["agents"] as const)
  const dryRun = options.dryRun === true
  const checkOnly = options.checkOnly === true
  const force = options.force === true

  const plan = analyzeRepositoryForCi(root, {
    agents,
    targetSpeedupFactor: options.targetSpeedupFactor
  })
  const planned = planInitFiles(root, plan, agents, force)
  const conflicts = planned.filter((f) => f.status === "conflict").map((f) => f.relativePath)
  const outOfDate = planned.filter((f) => f.status !== "unchanged").map((f) => f.relativePath)

  const stripContent = (f: InternalPlannedFile): PlannedInitFile => ({
    relativePath: f.relativePath,
    kind: f.kind,
    status: f.status,
    bytes: f.bytes,
    ...(f.reason ? { reason: f.reason } : {})
  })

  if (conflicts.length > 0) {
    return {
      repoRoot: root,
      dryRun,
      checkOnly,
      ok: false,
      plan,
      files: planned.map(stripContent),
      conflicts,
      outOfDate
    }
  }

  if (checkOnly) {
    return {
      repoRoot: root,
      dryRun,
      checkOnly: true,
      ok: outOfDate.length === 0,
      plan,
      files: planned.map(stripContent),
      conflicts: [],
      outOfDate
    }
  }

  if (!dryRun) {
    for (const file of planned) {
      if (file.status === "unchanged") continue
      const abs = resolve(root, file.relativePath)
      mkdirSync(dirname(abs), { recursive: true })
      writeFileSync(abs, file.content, "utf8")
    }
  }

  return {
    repoRoot: root,
    dryRun,
    checkOnly: false,
    ok: true,
    plan,
    files: planned.map(stripContent),
    conflicts: [],
    outOfDate
  }
}

export function formatInitReport(result: InitExecutionResult): string {
  const { plan } = result
  const goal = `${plan.targetSpeedupFactor}x+`
  const modeLabel = result.checkOnly
    ? result.ok
      ? "CHECK PASSED"
      : "CHECK OUT OF DATE"
    : result.dryRun
      ? "DRY RUN"
      : result.ok
        ? "INITIALIZED"
        : "REFUSED (CONFLICT)"

  const lines: string[] = [
    `Smithers CI Init (${modeLabel}) | Target Speedup: ${goal}`,
    `Stack: ecosystems=[${plan.profile.ecosystems.join(", ") || "generic"}] | pm=[${plan.profile.packageManagers.join(", ") || "unknown"}] | ci=[${plan.profile.ciSystems.join(", ") || "local"}]`,
    `Workflows: ${plan.profile.workflows.length} files (${plan.profile.totalWorkflowJobs} jobs, ${plan.profile.totalWorkflowSteps} steps, ${plan.profile.totalSecurityFindings} security findings)`,
    "",
    "Skills & Workflows:"
  ]

  for (const file of result.files) {
    const tag = file.status.toUpperCase().padEnd(9)
    const note = file.reason ? ` (${file.reason})` : ""
    lines.push(`  [${tag}] ${file.relativePath}${note}`)
  }

  lines.push("", `Hyper-Ambitious ${goal} Speedup Playbook:`)
  for (const lever of plan.speedupLevers) {
    const mode = lever.approvalMode === "automatic_safe" ? "AUTO-SAFE" : "PROPOSE-FIRST"
    lines.push(`  - L${lever.layer} [${mode}] ${lever.title} (${lever.expectedImpact})`)
    lines.push(`      Why here: ${lever.appliesBecause}`)
  }

  const caughtNow = plan.reviewIssuesEliminated.filter((i) => i.statusInRepo === "caught_now")
  lines.push(
    "",
    `Code Review Issues That Will No Longer Happen (${plan.reviewIssuesEliminated.length} gates, ${caughtNow.length} live finding(s) caught right now):`
  )
  for (const item of plan.reviewIssuesEliminated) {
    const badge =
      item.statusInRepo === "caught_now"
        ? "CAUGHT NOW"
        : item.statusInRepo === "enforced_by_init"
          ? "ENFORCED  "
          : "GATE READY"
    lines.push(`  [${badge}] (${item.category}) ${item.reviewIssueEliminated}`)
    lines.push(`      Gate: ${item.gateMechanism} | Cost: ${item.estimatedCachedCost}`)
    if (item.evidence[0]) {
      lines.push(`      Evidence: ${item.evidence[0]}`)
    }
  }

  lines.push(
    "",
    "Next steps:",
    "  1. Run the ci-accelerate workflow (.smithers/flows/ci-accelerate/flow.mdx) with the smithers-ci-10x skill to hit " +
      goal +
      " speedup.",
    "  2. Run the ci-review-gates workflow (.smithers/flows/ci-review-gates/flow.mdx) to convert recurring PR review issues into fast cached gates.",
    "  3. Run `smithers-ci inventory`, `smithers-ci replay`, and `smithers-ci audit`. Replay simulates cache reuse. Verify parity with real baseline and candidate runs."
  )

  return lines.join("\n")
}

export function formatInitAgentBrief(plan: CiAccelerationPlan): string {
  const goal = `${plan.targetSpeedupFactor}x`
  const lines: string[] = [
    `# Smithers CI ${goal}+ Initialization & Acceleration Brief`,
    "",
    `Goal: Make this repository's CI **${goal} faster or better** while keeping maintainers happy and eliminating recurring human code review issues.`,
    "",
    "## Detected Repository Profile",
    `- Ecosystems: ${plan.profile.ecosystems.join(", ") || "generic"}`,
    `- Package managers: ${plan.profile.packageManagers.join(", ") || "unknown"}`,
    `- CI systems: ${plan.profile.ciSystems.join(", ") || "local"}`,
    `- Test runners: ${plan.profile.testRunners.join(", ") || "none detected"}`,
    `- Lockfiles: ${plan.profile.lockfiles.join(", ") || "none detected"}`,
    `- GitHub workflows: ${plan.profile.workflows.length} (${plan.profile.totalWorkflowJobs} jobs, ${plan.profile.totalSecurityFindings} security findings)`,
    "",
    `## Prioritized ${goal}+ Speedup Levers`
  ]

  for (const lever of plan.speedupLevers) {
    lines.push(`### Layer ${lever.layer}: ${lever.title} [${lever.approvalMode}]`)
    lines.push(`- Expected impact: ${lever.expectedImpact}`)
    lines.push(`- Repo signal: ${lever.appliesBecause}`)
    for (const action of lever.actions) {
      lines.push(`- Action: ${action}`)
    }
    lines.push(`- User safety guardrail: ${lever.userSafetyGuardrail}`)
    lines.push("")
  }

  lines.push("## Code Review Issues That Will No Longer Happen")
  for (const item of plan.reviewIssuesEliminated) {
    lines.push(`- **[${item.statusInRepo}] (${item.category})** ${item.reviewIssueEliminated}`)
    lines.push(`  - Gate: ${item.gateMechanism} (cached cost: ${item.estimatedCachedCost})`)
    lines.push(`  - Evidence: ${item.evidence.join(" | ")}`)
    lines.push(`  - Why developers welcome it: ${item.falsePositiveGuard}`)
  }

  lines.push("", "## Non-Negotiable User Happiness Guardrails")
  for (const rule of plan.userHappinessGuardrails) {
    lines.push(`- ${rule}`)
  }

  lines.push(
    "",
    "## Install Into Repository",
    "Run `bunx smithers-ci init` to scaffold `.agents/skills/smithers-ci-10x/SKILL.md`, `.agents/skills/smithers-ci-review-gates/SKILL.md`, `.smithers/flows/ci-accelerate/flow.mdx`, `.smithers/flows/ci-review-gates/flow.mdx`, `.smithers/flows/ci-verify/flow.mdx`, and `.smithers/ci-acceleration.json`."
  )

  return lines.join("\n")
}
