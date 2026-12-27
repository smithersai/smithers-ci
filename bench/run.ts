import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  DEFAULT_REPLAY_TARGETS,
  computeTargetActionKey,
  runIncrementalReplay
} from "../src/ci/ReplayEngine.ts"
import { inventoryGithubWorkflows } from "../src/ci/WorkflowInventory.ts"
import { analyzeRepositoryForCi, initializeRepository } from "../src/init/InitEngine.ts"
import { generateLlmsTxt, loadWikiGraph, searchWiki } from "../src/wiki/WikiEngine.ts"
import { SharedObjectStore } from "../src/store/ObjectStore.ts"
import { signExecutionClaim, verifyExecutionTrust } from "../src/trust/ExecutionTrust.ts"

export interface BenchmarkStats {
  readonly name: string
  readonly description: string
  readonly warmup: number
  readonly iterations: number
  readonly minMs: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly p99Ms: number
  readonly meanMs: number
  readonly opsPerSec: number
}

export interface BenchmarkReport {
  readonly suite: "smithers-ci"
  readonly mode: "smoke" | "standard"
  readonly runtime: string
  readonly platform: string
  readonly arch: string
  readonly generatedAt: string
  readonly results: ReadonlyArray<BenchmarkStats>
}

function parseIntFlag(argv: ReadonlyArray<string>, name: string, fallback: number): number {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === name) {
      const next = argv[i + 1]
      const parsed = next !== undefined ? Number.parseInt(next, 10) : Number.NaN
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    } else if (arg !== undefined && arg.startsWith(`${name}=`)) {
      const parsed = Number.parseInt(arg.slice(name.length + 1), 10)
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
  }
  return fallback
}

function percentile(sorted: ReadonlyArray<number>, p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx] ?? 0
}

async function runCase(
  name: string,
  description: string,
  warmup: number,
  iterations: number,
  fn: (iter: number) => void | Promise<void>
): Promise<BenchmarkStats> {
  for (let i = 0; i < warmup; i++) {
    await fn(i)
  }

  const samples: number[] = []
  let sumMs = 0
  for (let i = 0; i < iterations; i++) {
    const start = process.hrtime.bigint()
    await fn(i)
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6
    samples.push(elapsedMs)
    sumMs += elapsedMs
  }

  samples.sort((a, b) => a - b)
  const meanMs = sumMs / samples.length
  const opsPerSec = meanMs > 0 ? 1000 / meanMs : 0

  return {
    name,
    description,
    warmup,
    iterations,
    minMs: Number((samples[0] ?? 0).toFixed(4)),
    p50Ms: Number(percentile(samples, 50).toFixed(4)),
    p95Ms: Number(percentile(samples, 95).toFixed(4)),
    p99Ms: Number(percentile(samples, 99).toFixed(4)),
    meanMs: Number(meanMs.toFixed(4)),
    opsPerSec: Number(opsPerSec.toFixed(1))
  }
}

function createWorkflowFixtureRepo(rootDir: string): string {
  const wfDir = join(rootDir, ".github", "workflows")
  mkdirSync(wfDir, { recursive: true })

  writeFileSync(
    join(wfDir, "pr-preview.yml"),
    [
      "name: Community PR Preview",
      "on:",
      "  pull_request:",
      "    types: [opened, synchronize, reopened]",
      "permissions:",
      "  contents: read",
      "concurrency:",
      "  group: pr-${{ github.ref }}",
      "  cancel-in-progress: true",
      "jobs:",
      "  verify:",
      "    name: Untrusted Preview",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "        with:",
      "          persist-credentials: false",
      "      - name: Test",
      "        env:",
      "          # Never pass secrets.SMITHERS_CACHE_WRITE_TOKEN here",
      "          SMITHERS_CACHE_READ_TOKEN: ${{ secrets.SMITHERS_CACHE_READ_TOKEN }}",
      "        run: bun run fast-check"
    ].join("\n"),
    "utf8"
  )

  writeFileSync(
    join(wfDir, "trusted-release.yml"),
    [
      "name: Trusted Release",
      "on:",
      "  - push",
      "  - workflow_dispatch",
      "jobs:",
      "  build:",
      "    name: Trusted Audit & Build",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "        with:",
      "          persist-credentials: false",
      "      - run: bun run full-check",
      "        env:",
      "          SMITHERS_CACHE_WRITE_TOKEN: ${{ secrets.SMITHERS_CACHE_WRITE_TOKEN }}",
      "          SMITHERS_CONTROL_SECRET: ${{ secrets.SMITHERS_CONTROL_SECRET }}",
      "  deploy:",
      "    name: Deploy Docs & Worker",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "        with:",
      "          persist-credentials: false",
      "      - run: npx wrangler deploy",
      "        env:",
      "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}"
    ].join("\n"),
    "utf8"
  )

  writeFileSync(
    join(wfDir, "nightly-matrix.yml"),
    [
      "name: Nightly Matrix",
      'on: ["schedule", "workflow_dispatch"]',
      "jobs:",
      "  shard-a:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "        with:",
      "          persist-credentials: false",
      "      - run: bun run test",
      "  shard-b:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "        with:",
      "          persist-credentials: false",
      "      - run: bun run typecheck"
    ].join("\n"),
    "utf8"
  )

  return rootDir
}

function formatTable(report: BenchmarkReport): string {
  const header = [
    `Smithers CI Benchmarks (${report.mode} mode | ${report.runtime} | ${report.platform}/${report.arch})`,
    "",
    `${"Benchmark".padEnd(30)} ${"p50 (ms)".padStart(10)} ${"p95 (ms)".padStart(10)} ${"p99 (ms)".padStart(10)} ${"ops/sec".padStart(12)}`,
    `${"-".repeat(30)} ${"-".repeat(10)} ${"-".repeat(10)} ${"-".repeat(10)} ${"-".repeat(12)}`
  ]
  for (const r of report.results) {
    header.push(
      `${r.name.padEnd(30)} ${r.p50Ms.toFixed(3).padStart(10)} ${r.p95Ms.toFixed(3).padStart(10)} ${r.p99Ms.toFixed(3).padStart(10)} ${r.opsPerSec.toFixed(1).padStart(12)}`
    )
  }
  return header.join("\n")
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const smoke = argv.includes("--smoke")
  const asJson = argv.includes("--json")
  const warmup = parseIntFlag(argv, "--warmup", smoke ? 3 : 10)
  const iterations = parseIntFlag(argv, "--iterations", smoke ? 15 : 60)

  const repoRoot = resolve(process.cwd())
  const snapshotPath = join(repoRoot, "app", "src", "data", "generatedSnapshot.ts")
  if (!existsSync(snapshotPath)) {
    execFileSync(process.execPath, ["--experimental-strip-types", join(repoRoot, "scripts", "generate-snapshot.ts")], {
      cwd: repoRoot,
      stdio: "pipe"
    })
  }

  const { FactoryHubDO } = await import("../worker/FactoryHubDO.ts")

  const scratch = mkdtempSync(join(tmpdir(), "smithers-ci-bench-"))
  try {
    const fixtureRepo = createWorkflowFixtureRepo(join(scratch, "wf-fixture"))
    const store = new SharedObjectStore({ rootDir: join(scratch, "object-store") })
    const secret = "bench-signing-secret-0123456789abcdef"
    const now = new Date()
    const trustedExecution = verifyExecutionTrust(
      signExecutionClaim(
        {
          tier: "trusted:sandbox",
          callerKind: "sandbox",
          actor: "cfbox-bench-01",
          repository: "smithersai/smithers-ci",
          commitSha: "46412bca49c3a0f1234567890abcdef123456789",
          sandboxId: "cfbox-bench-01",
          issuedAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + 3_600_000).toISOString()
        },
        secret
      ),
      { signingSecret: secret, now: () => now }
    )

    // Pre-seed action cache once so warm replay diffing measures real CAS + parity verification.
    const coldReplay = runIncrementalReplay({
      repoRoot,
      store,
      execution: trustedExecution,
      verifyParity: true
    })
    if (coldReplay.mismatches !== 0) {
      throw new Error(`Unexpected cold replay mismatches: ${coldReplay.mismatches}`)
    }

    const samplePayload = JSON.stringify({
      targetId: "bench-cas-object",
      files: 128,
      digest: "0".repeat(64),
      body: "smithers-ci-cas-payload-".repeat(256)
    })
    const seededDigest = store.putCas(samplePayload, trustedExecution)

    const hub = new FactoryHubDO({ storage: {} })
    const wikiQueries = ["trust", "lighthouse", "mcp", "cache", "formal", "replay", "wiki", "history"]

    const results: BenchmarkStats[] = []

    // 1. WorkflowInventory YAML parsing & security audit
    results.push(
      await runCase(
        "workflow_inventory_audit",
        "Parse .github/workflows YAML triggers/jobs/steps and audit untrusted PR secret & checkout isolation",
        warmup,
        iterations,
        () => {
          const inv = inventoryGithubWorkflows(fixtureRepo)
          if (!inv.untrustedSafe || inv.workflows.length !== 3 || inv.totalJobs !== 5) {
            throw new Error(`Unexpected inventory benchmark result: ${inv.totalSecurityFindings} findings`)
          }
        }
      )
    )

    // 2. Cache-key SHA-256 hashing + verified CAS object read
    results.push(
      await runCase(
        "cache_key_hashing",
        "Compute SHA-256 content-addressed action keys across all 9 replay targets + CAS integrity read",
        warmup,
        iterations,
        () => {
          let hashedFiles = 0
          for (const target of DEFAULT_REPLAY_TARGETS) {
            const key = computeTargetActionKey(repoRoot, target)
            hashedFiles += key.inputFileCount
          }
          const blob = store.getCas(seededDigest)
          if (!blob || hashedFiles === 0) {
            throw new Error("Cache-key hashing benchmark invariant failed")
          }
        }
      )
    )

    // 3. Warm incremental replay parity diffing
    results.push(
      await runCase(
        "replay_diffing",
        "Run warm incremental replay across all 9 targets with CAS fetch and byte-exact parity diffing",
        warmup,
        iterations,
        () => {
          const report = runIncrementalReplay({
            repoRoot,
            store,
            execution: trustedExecution,
            verifyParity: true
          })
          if (report.mismatches !== 0 || report.cacheHits !== report.totalTargets) {
            throw new Error(`Replay diffing benchmark invariant failed: hits=${report.cacheHits}/${report.totalTargets}, mismatches=${report.mismatches}`)
          }
        }
      )
    )

    // 4. FactoryHubDO JSON-RPC wiki_search
    results.push(
      await runCase(
        "factory_hub_wiki_search",
        "Dispatch Streamable HTTP JSON-RPC tools/call wiki_search on FactoryHubDO",
        warmup,
        iterations,
        async (iter) => {
          const query = wikiQueries[iter % wikiQueries.length] ?? "trust"
          const res = await hub.fetch(
            new Request("https://smithers.sh/smithersai/smithers-ci/mcp", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: iter + 1,
                method: "tools/call",
                params: { name: "wiki_search", arguments: { query } }
              })
            })
          )
          if (res.status !== 200) {
            throw new Error(`FactoryHubDO wiki_search failed with HTTP ${res.status}`)
          }
          const body = (await res.json()) as { result?: { structuredContent?: { pages?: unknown[] } } }
          if (!body.result?.structuredContent?.pages) {
            throw new Error("FactoryHubDO wiki_search returned empty payload")
          }
        }
      )
    )

    const wikiDir = join(repoRoot, "wiki")
    const wiki = loadWikiGraph(wikiDir)
    results.push(await runCase(
      "wiki_graph_load", "Read the project wiki and rebuild its link index", warmup, iterations, () => {
        const graph = loadWikiGraph(wikiDir)
        if (!graph.pages.length || graph.digest !== wiki.digest || graph.brokenLinks.length) {
          throw new Error("Unexpected wiki graph")
        }
      }
    ))
    results.push(await runCase(
      "wiki_search_miss", "Scan all indexed wiki text for a query with no matches", warmup, iterations, () => {
        if (searchWiki(wiki, "absent-marker-bench-493107").length) throw new Error("Expected no results")
      }
    ))
    results.push(await runCase(
      "wiki_llms_export", "Render the pre-indexed wiki as a documentation directory", warmup, iterations, () => {
        const text = generateLlmsTxt(wiki)
        if (!text.includes("/wiki/index)")) throw new Error("Missing wiki entry point")
      }
    ))
    results.push(await runCase(
      "init_workflow_plan", "Build a multi-agent acceleration plan from a workflow fixture", warmup, iterations, () => {
        const plan = analyzeRepositoryForCi(fixtureRepo, { agents: ["agents", "claude", "codex"] })
        if (plan.profile.totalWorkflowJobs !== 5 || !plan.installedSkills.length) throw new Error("Incomplete plan")
      }
    ))
    const consumer = join(scratch, "consumer")
    mkdirSync(consumer)
    initializeRepository(consumer)
    results.push(await runCase(
      "init_check_installed", "Compare an installed consumer project with the generated plan", warmup, iterations, () => {
        const check = initializeRepository(consumer, { checkOnly: true })
        if (!check.ok || check.outOfDate.length) throw new Error("Unexpected drift in installed fixture")
      }
    ))

    const report: BenchmarkReport = {
      suite: "smithers-ci",
      mode: smoke ? "smoke" : "standard",
      runtime: `node ${process.versions.node}`,
      platform: process.platform,
      arch: process.arch,
      generatedAt: new Date().toISOString(),
      results
    }

    if (asJson) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(formatTable(report))
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

await main()
