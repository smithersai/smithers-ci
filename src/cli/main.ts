import { createServer, type Server } from "node:http"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { runBackpressureAudit } from "../audit/AuditEngine.ts"
import { renderLighthouseHtml } from "../audit/LighthouseHtml.ts"
import {
  OneTimeTokenStore,
  formatBootstrapEnvelope,
  writeTokenFile
} from "../auth/OneTimeToken.ts"
import { formatReplayReport, runIncrementalReplay } from "../ci/ReplayEngine.ts"
import { inventoryGithubWorkflows } from "../ci/WorkflowInventory.ts"
import { validateHomeJson } from "../factory/Audience.ts"
import { FactoryState } from "../factory/FactoryState.ts"
import {
  MythicalHistorySequencer,
  type MythicalHistorySnapshot,
  verifyMythicalHistory
} from "../history/MythicalHistory.ts"
import {
  DEFAULT_TARGET_SPEEDUP_FACTOR,
  analyzeRepositoryForCi,
  formatInitAgentBrief,
  formatInitReport,
  initializeRepository,
  parseInitAgentsFlag
} from "../init/InitEngine.ts"
import { SmithersCloudMcpServer, type JsonRpcRequest } from "../mcp/McpServer.ts"
import { SharedObjectStore } from "../store/ObjectStore.ts"
import { VALID_TRUST_TIERS, type TrustTier } from "../trust/ExecutionTrust.ts"
import {
  type ExternalTrustReceiptAdapter,
  resolveCliExecutionTrust
} from "../trust/TrustReceipt.ts"
import { generateLlmsTxt, loadWikiGraph } from "../wiki/WikiEngine.ts"
import { resolveCheckoutIdentity } from "./CheckoutIdentity.ts"

export interface CliRunOptions {
  readonly trustReceiptAdapter?: ExternalTrustReceiptAdapter | null
  readonly env?: NodeJS.ProcessEnv
  readonly now?: () => Date
}

type FlagParseResult =
  | { readonly state: "absent" }
  | { readonly state: "present"; readonly value: string }
  | { readonly state: "missing_value" }

function readFlag(argv: ReadonlyArray<string>, name: string): FlagParseResult {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === name) {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith("--")) {
        return { state: "missing_value" }
      }
      return { state: "present", value: next }
    }
    if (arg.startsWith(`${name}=`)) {
      const val = arg.slice(name.length + 1)
      if (val.length === 0) return { state: "missing_value" }
      return { state: "present", value: val }
    }
  }
  return { state: "absent" }
}

function parseFlag(argv: ReadonlyArray<string>, name: string): string | undefined {
  const parsed = readFlag(argv, name)
  return parsed.state === "present" ? parsed.value : undefined
}

function parseNonNegativeInt(raw: string, flagName: string): number | null {
  if (!/^\d+$/.test(raw.trim())) {
    console.error(`Invalid value for ${flagName}: expected a non-negative integer, received "${raw}"`)
    return null
  }
  const value = Number(raw.trim())
  if (!Number.isSafeInteger(value) || value < 0) {
    console.error(`Invalid value for ${flagName}: out of range "${raw}"`)
    return null
  }
  return value
}

function loadHistory(repoRoot: string): MythicalHistorySequencer {
  const seedPath = join(repoRoot, "history", "mythical-history.json")
  if (existsSync(seedPath)) {
    const parsed = JSON.parse(readFileSync(seedPath, "utf8")) as MythicalHistorySnapshot
    return new MythicalHistorySequencer(parsed)
  }
  return new MythicalHistorySequencer()
}

export async function runCli(
  argv: ReadonlyArray<string>,
  cwd = process.cwd(),
  options: CliRunOptions = {}
): Promise<number> {
  const repoRoot = resolve(cwd)
  const env = options.env ?? process.env
  const [cmd, sub] = argv

  // Checked before any command runs, so asking `init`, `audit` or `mcp serve` for help never writes files or starts a server.
  if (!cmd || argv.includes("--help") || argv.includes("-h")) {
    console.log(
      [
        "smithers-ci: Fast kernel-recorded CI, Lighthouse backpressure audits, Cloud MCP, Wiki, and Mythical History",
        "",
        "Commands:",
        "  smithers-ci init [--dry-run] [--check] [--print] [--force] [--json]",
        "                   [--agents agents|claude|codex|all] [--target-speedup <n>]",
        "                                                     Initialize 10x+ CI acceleration skills, workflows, and review-gate plan",
        "  smithers-ci audit [--trust untrusted:community] [--trust-receipt <file>] [--out <dir>]",
        "                    [--typecheck-passed true|false] [--typecheck-duration-ms <ms>]",
        "                    [--tests-passed <n>] [--tests-failed <n>] [--tests-duration-ms <ms>] [--unmeasured]",
        "                                                     Run Lighthouse backpressure audit (defaults to untrusted:community)",
        "  smithers-ci replay [--trust untrusted:community] [--trust-receipt <file>] [--json]",
        "                                                     Simulate cache reuse without executing builds or tests",
        "  smithers-ci inventory [--json]                     Inventory GitHub workflows and audit PR secret isolation",
        "  smithers-ci auth mint [--subject <id>] [--tier <tier>] [--scopes <csv>] [--ttl <seconds>] [--out <file>]",
        "  smithers-ci wiki check                             Verify Obsidian wiki links and diagrams",
        "  smithers-ci home check                             Validate .smithers/home.json against Home.read bounds",
        "  smithers-ci history verify                         Verify Mythical History linear stack and export manifest",
        "  smithers-ci mcp [--stdio]                          Run local stdio MCP server (all 21 tools over stdin/stdout JSON-RPC 2.0)",
        "  smithers-ci mcp serve [--port <port>] [--mint-bootstrap] [--subject <id>]",
        "                                                     Run local Streamable HTTP Cloud MCP server",
        "  smithers-ci store stats                            Inspect shared object store statistics",
        "  smithers-ci <command> --help                       Print this help without running the command"
      ].join("\n")
    )
    return 0
  }

  if (cmd === "init") {
    const agentsFlag = readFlag(argv, "--agents")
    if (agentsFlag.state === "missing_value") {
      console.error("Missing value for --agents (expected agents, claude, codex, comma-separated, or all)")
      return 2
    }
    const targetSpeedupFlag = readFlag(argv, "--target-speedup")
    if (targetSpeedupFlag.state === "missing_value") {
      console.error("Missing value for --target-speedup (expected an integer between 2 and 1000)")
      return 2
    }

    const agents =
      agentsFlag.state === "present" ? parseInitAgentsFlag(agentsFlag.value) : (["agents"] as const)
    if (!agents) {
      console.error(
        `Invalid value for --agents: "${agentsFlag.state === "present" ? agentsFlag.value : ""}" (expected agents, claude, codex, comma-separated, or all)`
      )
      return 2
    }

    let targetSpeedupFactor = DEFAULT_TARGET_SPEEDUP_FACTOR
    if (targetSpeedupFlag.state === "present") {
      const parsed = parseNonNegativeInt(targetSpeedupFlag.value, "--target-speedup")
      if (parsed === null || parsed < 2 || parsed > 1000) {
        console.error(`Invalid value for --target-speedup: expected an integer between 2 and 1000, received "${targetSpeedupFlag.value}"`)
        return 2
      }
      targetSpeedupFactor = parsed
    }

    const asJson = argv.includes("--json")
    const printOnly = argv.includes("--print")
    const dryRun = argv.includes("--dry-run")
    const checkOnly = argv.includes("--check")
    const force = argv.includes("--force")

    if (printOnly) {
      const plan = analyzeRepositoryForCi(repoRoot, { agents, targetSpeedupFactor })
      if (asJson) {
        console.log(JSON.stringify(plan, null, 2))
      } else {
        console.log(formatInitAgentBrief(plan))
      }
      return 0
    }

    try {
      const result = initializeRepository(repoRoot, {
        agents,
        targetSpeedupFactor,
        dryRun,
        checkOnly,
        force
      })
      if (asJson) {
        console.log(JSON.stringify(result, null, 2))
      } else {
        console.log(formatInitReport(result))
      }
      if (result.conflicts.length > 0) {
        console.error(`Refused to overwrite unmanaged file(s): ${result.conflicts.join(", ")}`)
      } else if (checkOnly && !result.ok) {
        console.error(`Smithers CI init files out of date (${result.outOfDate.join(", ")}); run \`smithers-ci init\``)
      }
      return result.ok ? 0 : 1
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err))
      return 1
    }
  }

  if (cmd === "replay") {
    const trustFlag = readFlag(argv, "--trust")
    if (trustFlag.state === "missing_value") {
      console.error("Missing value for --trust")
      return 2
    }
    const receiptFlag = readFlag(argv, "--trust-receipt")
    if (receiptFlag.state === "missing_value") {
      console.error("Missing value for --trust-receipt")
      return 2
    }

    const checkout = resolveCheckoutIdentity(repoRoot, env)
    const receiptPath =
      receiptFlag.state === "present"
        ? receiptFlag.value
        : (env.SMITHERS_TRUST_RECEIPT?.trim() || null)

    const trust = await resolveCliExecutionTrust({
      checkout,
      requestedTier: trustFlag.state === "present" ? trustFlag.value : null,
      receiptPath,
      adapter: options.trustReceiptAdapter ?? null,
      env,
      now: options.now
    })
    if (!trust.ok) {
      console.error(trust.message)
      return 1
    }

    const store = new SharedObjectStore({ rootDir: join(repoRoot, ".smithers", "object-store") })
    const report = runIncrementalReplay({ repoRoot, store, execution: trust.execution })
    if (argv.includes("--json")) {
      const comparisons = report.targets.filter((target) => target.parityChecked).length
      console.log(JSON.stringify({ ...report, mode: "simulation", comparisons }, null, 2))
    } else {
      console.log(formatReplayReport(report))
    }
    return report.mismatches === 0 ? 0 : 1
  }

  if (cmd === "inventory") {
    const inv = inventoryGithubWorkflows(repoRoot)
    if (argv.includes("--json")) {
      console.log(JSON.stringify(inv, null, 2))
    } else {
      console.log(
        `Smithers CI Workflow Inventory: ${inv.workflows.length} workflows, ${inv.totalJobs} jobs, ${inv.totalSteps} steps, ${inv.totalSecurityFindings} security findings`
      )
      for (const wf of inv.workflows) {
        console.log(`  - ${wf.file} (${wf.triggers.join(", ")}): ${wf.jobs.length} jobs`)
        for (const f of wf.securityFindings) console.error(`    SECURITY: ${f}`)
      }
    }
    return inv.untrustedSafe ? 0 : 1
  }

  if (cmd === "audit") {
    const trustFlag = readFlag(argv, "--trust")
    if (trustFlag.state === "missing_value") {
      console.error("Missing value for --trust")
      return 2
    }
    const receiptFlag = readFlag(argv, "--trust-receipt")
    if (receiptFlag.state === "missing_value") {
      console.error("Missing value for --trust-receipt")
      return 2
    }
    const outFlag = readFlag(argv, "--out")
    if (outFlag.state === "missing_value") {
      console.error("Missing value for --out")
      return 2
    }
    const typecheckPassedFlag = readFlag(argv, "--typecheck-passed")
    if (typecheckPassedFlag.state === "missing_value") {
      console.error("Missing value for --typecheck-passed")
      return 2
    }
    const typecheckDurationFlag = readFlag(argv, "--typecheck-duration-ms")
    if (typecheckDurationFlag.state === "missing_value") {
      console.error("Missing value for --typecheck-duration-ms")
      return 2
    }
    const testsPassedFlag = readFlag(argv, "--tests-passed")
    if (testsPassedFlag.state === "missing_value") {
      console.error("Missing value for --tests-passed")
      return 2
    }
    const testsFailedFlag = readFlag(argv, "--tests-failed")
    if (testsFailedFlag.state === "missing_value") {
      console.error("Missing value for --tests-failed")
      return 2
    }
    const testsDurationFlag = readFlag(argv, "--tests-duration-ms")
    if (testsDurationFlag.state === "missing_value") {
      console.error("Missing value for --tests-duration-ms")
      return 2
    }

    const forceUnmeasured = argv.includes("--unmeasured")
    let typecheckPassed: boolean | undefined
    if (!forceUnmeasured && typecheckPassedFlag.state === "present") {
      if (typecheckPassedFlag.value === "true") {
        typecheckPassed = true
      } else if (typecheckPassedFlag.value === "false") {
        typecheckPassed = false
      } else {
        console.error(
          `Invalid value for --typecheck-passed: expected "true" or "false", received "${typecheckPassedFlag.value}"`
        )
        return 2
      }
    }

    let typecheckDurationMs: number | undefined
    if (!forceUnmeasured && typecheckDurationFlag.state === "present") {
      const parsed = parseNonNegativeInt(typecheckDurationFlag.value, "--typecheck-duration-ms")
      if (parsed === null) return 2
      typecheckDurationMs = parsed
    }

    let testResults: { readonly passed: number; readonly failed: number; readonly durationMs: number } | undefined
    if (!forceUnmeasured && (testsPassedFlag.state === "present" || testsFailedFlag.state === "present")) {
      const passed =
        testsPassedFlag.state === "present"
          ? parseNonNegativeInt(testsPassedFlag.value, "--tests-passed")
          : 0
      if (passed === null) return 2
      const failed =
        testsFailedFlag.state === "present"
          ? parseNonNegativeInt(testsFailedFlag.value, "--tests-failed")
          : 0
      if (failed === null) return 2
      if (testsPassedFlag.state !== "present" || testsFailedFlag.state !== "present") {
        console.error("Supply both --tests-passed and --tests-failed.")
        return 2
      }
      const durationMs =
        testsDurationFlag.state === "present"
          ? parseNonNegativeInt(testsDurationFlag.value, "--tests-duration-ms")
          : 0
      if (durationMs === null) return 2
      testResults = { passed, failed, durationMs }
    }

    const checkout = resolveCheckoutIdentity(repoRoot, env)
    const receiptPath =
      receiptFlag.state === "present"
        ? receiptFlag.value
        : (env.SMITHERS_TRUST_RECEIPT?.trim() || null)

    const trust = await resolveCliExecutionTrust({
      checkout,
      requestedTier: trustFlag.state === "present" ? trustFlag.value : null,
      receiptPath,
      adapter: options.trustReceiptAdapter ?? null,
      env,
      now: options.now
    })
    if (!trust.ok) {
      console.error(trust.message)
      return 1
    }

    if (checkout.envCommitMismatch) {
      console.error(
        `Warning: environment commit SHA (${checkout.envCommitMismatch}) disagrees with checkout commit (${checkout.commitSha}); using actual checkout identity.`
      )
    }

    const outDir = resolve(repoRoot, outFlag.state === "present" ? outFlag.value : ".smithers/reports")
    const report = runBackpressureAudit({
      repoRoot,
      execution: trust.execution,
      callerReportedChecks: true,
      checkoutState: checkout.dirty === null ? "unknown" : checkout.dirty ? "dirty" : "clean",
      typecheckPassed,
      typecheckDurationMs,
      testResults
    })

    const jsonBody = `${JSON.stringify(report, null, 2)}\n`
    const htmlBody = renderLighthouseHtml(report)

    mkdirSync(outDir, { recursive: true })
    const jsonPath = join(outDir, "lighthouse-audit.json")
    const htmlPath = join(outDir, "lighthouse-audit.html")
    writeFileSync(jsonPath, jsonBody, "utf8")
    writeFileSync(htmlPath, htmlBody, "utf8")

    const store = new SharedObjectStore({ rootDir: join(repoRoot, ".smithers", "object-store") })
    const jsonArtifact = store.putArtifact("lighthouse-audit.json", jsonBody, {
      contentType: "application/json",
      visibility: "public",
      execution: trust.execution
    })
    const htmlArtifact = store.putArtifact("lighthouse-audit.html", htmlBody, {
      contentType: "text/html; charset=utf-8",
      visibility: "public",
      execution: trust.execution
    })

    console.log(`Smithers CI Backpressure Audit (${report.policy.provenanceBadge})`)
    console.log(`Checkout: ${report.repository} @ ${report.commitSha} (${checkout.commitSource}, ${checkout.dirty === null ? "cleanliness unknown" : checkout.dirty ? "dirty" : "clean"})`)
    console.log(
      `Provenance: ${report.execution.effectiveTier} (${
        trust.elevated
          ? `verified via ${trust.adapterId}`
          : "local/untrusted; no external trust receipt verified"
      })`
    )
    console.log(`Overall Score: ${report.overallScore}/100 (${report.overallRating.toUpperCase()})`)
    for (const cat of report.categories) {
      console.log(
        `  - ${cat.title}: ${cat.score}/100 (${cat.passedCount} pass, ${cat.warnCount} warn, ${cat.failCount} fail)`
      )
    }
    console.log(`Gate: ${report.gate.status} (${report.gate.satisfied ? "SATISFIED" : "NOT SATISFIED"})`)
    console.log(`Artifacts stored: ${jsonArtifact.key}, ${htmlArtifact.key}`)
    console.log(`HTML report: ${htmlPath}`)

    return report.summary.failed === 0 ? 0 : 1
  }

  if (cmd === "auth" && sub === "mint") {
    const subjectFlag = readFlag(argv, "--subject")
    if (subjectFlag.state === "missing_value") {
      console.error("Missing value for --subject")
      return 2
    }
    const tierFlag = readFlag(argv, "--tier")
    if (tierFlag.state === "missing_value") {
      console.error("Missing value for --tier")
      return 2
    }
    const scopesFlag = readFlag(argv, "--scopes")
    if (scopesFlag.state === "missing_value") {
      console.error("Missing value for --scopes")
      return 2
    }
    const outFlag = readFlag(argv, "--out")
    if (outFlag.state === "missing_value") {
      console.error("Missing value for --out")
      return 2
    }
    const ttlFlag = readFlag(argv, "--ttl")
    if (ttlFlag.state === "missing_value") {
      console.error("Missing value for --ttl")
      return 2
    }

    const rawTier = tierFlag.state === "present" ? tierFlag.value : "trusted:sandbox"
    if (!VALID_TRUST_TIERS.has(rawTier)) {
      console.error(
        `Invalid value for --tier: "${rawTier}" (expected untrusted:community, trusted:sandbox, or trusted:maintainer)`
      )
      return 2
    }
    const tier = rawTier as TrustTier

    let ttlSeconds = 300
    if (ttlFlag.state === "present") {
      const parsedTtl = parseNonNegativeInt(ttlFlag.value, "--ttl")
      if (parsedTtl === null || parsedTtl < 1) {
        console.error(`Invalid value for --ttl: expected a positive integer number of seconds, received "${ttlFlag.value}"`)
        return 2
      }
      ttlSeconds = parsedTtl
    }

    const subject = subjectFlag.state === "present" ? subjectFlag.value : "sandbox:cfbox-ephemeral"
    const scopesCsv =
      scopesFlag.state === "present"
        ? scopesFlag.value
        : "mcp:read,mcp:write,cache:read,cache:write,artifact:write:trusted,todo:draft,issue:create,changeset:propose,audit:run"
    const outFile = outFlag.state === "present" ? outFlag.value : undefined

    try {
      const store = new OneTimeTokenStore()
      const minted = store.mint({
        repository: "smithersai/smithers-ci",
        subject,
        mintedBy: "roninjin10",
        trustTier: tier,
        scopes: scopesCsv.split(","),
        sandboxId: tier === "trusted:sandbox" ? subject.replace(/^sandbox:/, "") : null,
        ttlSeconds
      })

      if (outFile) {
        const files = writeTokenFile(resolve(repoRoot, outFile), minted)
        console.log(`Wrote mode-600 one-time token: ${files.tokenPath}`)
        console.log(`Wrote scope receipt:           ${files.receiptPath}`)
        return 0
      }

      console.log(formatBootstrapEnvelope(minted))
      return 0
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err))
      return 1
    }
  }

  if (cmd === "wiki" && sub === "check") {
    // An installed CLI runs in projects that have no wiki; say so instead of failing on the digest write.
    if (!existsSync(join(repoRoot, "wiki"))) {
      console.error("Missing wiki/")
      return 1
    }
    const graph = loadWikiGraph(join(repoRoot, "wiki"))
    console.log(
      `Wiki pages: ${graph.pages.length}, broken links: ${graph.brokenLinks.length}, missing diagrams: ${graph.pagesWithoutDiagrams.length}`
    )
    if (graph.brokenLinks.length > 0) {
      for (const b of graph.brokenLinks) {
        console.error(`  BROKEN: ${b.from} -> [[${b.target}]]`)
      }
      return 1
    }
    if (graph.pagesWithoutDiagrams.length > 0) {
      console.error(`  MISSING DIAGRAMS: ${graph.pagesWithoutDiagrams.join(", ")}`)
      return 1
    }
    const llms = generateLlmsTxt(graph)
    writeFileSync(join(repoRoot, "wiki", "llms.txt"), llms, "utf8")
    console.log(`Wiki digest: ${graph.digest.slice(0, 16)} (llms.txt updated)`)
    return 0
  }

  if (cmd === "home" && sub === "check") {
    const homePath = join(repoRoot, ".smithers", "home.json")
    if (!existsSync(homePath)) {
      console.error("Missing .smithers/home.json")
      return 1
    }
    const res = validateHomeJson(readFileSync(homePath, "utf8"))
    if (!res.valid) {
      console.error(`Home invalid: ${res.reason}`)
      return 1
    }
    console.log(
      `Home valid: ${res.sectionsCount} sections, ${res.blocksCount} blocks, audiences: ${res.audiences.join(", ")}`
    )
    return 0
  }

  if (cmd === "history" && sub === "verify") {
    if (!existsSync(join(repoRoot, "history", "mythical-history.json"))) {
      console.error("Missing history/mythical-history.json")
      return 1
    }
    const seq = loadHistory(repoRoot)
    const snap = seq.snapshot()
    const check = verifyMythicalHistory(snap)
    if (!check.valid) {
      for (const issue of check.issues) console.error(`  HISTORY ERROR: ${issue}`)
      return 1
    }
    const manifest = seq.exportManifest()
    writeFileSync(
      join(repoRoot, "history", "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8"
    )
    console.log(
      `Mythical History verified: ${snap.epics.length} epics, ${snap.commits.length} commits, manifest ${manifest.manifestDigest.slice(0, 16)}`
    )
    return 0
  }

  if (cmd === "store" && sub === "stats") {
    const store = new SharedObjectStore({ rootDir: join(repoRoot, ".smithers", "object-store") })
    console.log(JSON.stringify(store.stats(), null, 2))
    return 0
  }

  if (cmd === "mcp" && (sub === undefined || sub === "--stdio")) {
    await runMcpStdioServer({ repoRoot })
    return 0
  }

  if (cmd === "mcp" && sub === "serve") {
    const portFlag = readFlag(argv, "--port")
    if (portFlag.state === "missing_value") {
      console.error("Missing value for --port")
      return 2
    }
    const subjectFlag = readFlag(argv, "--subject")
    if (subjectFlag.state === "missing_value") {
      console.error("Missing value for --subject")
      return 2
    }
    let port = 7440
    if (portFlag.state === "present") {
      const parsedPort = parseNonNegativeInt(portFlag.value, "--port")
      if (parsedPort === null || parsedPort > 65535) {
        console.error(`Invalid value for --port: expected an integer between 0 and 65535, received "${portFlag.value}"`)
        return 2
      }
      port = parsedPort
    }
    const started = await startLocalMcpHttpServer({ repoRoot, port })
    console.log(`Smithers CI Cloud MCP listening on ${started.baseUrl}/smithersai/smithers-ci/mcp`)
    if (argv.includes("--mint-bootstrap")) {
      const minted = started.tokens.mint({
        repository: "smithersai/smithers-ci",
        subject: subjectFlag.state === "present" ? subjectFlag.value : "sandbox:cfbox-local-01",
        mintedBy: "roninjin10",
        trustTier: "trusted:sandbox",
        scopes: [
          "mcp:read",
          "mcp:write",
          "cache:read",
          "cache:write",
          "artifact:read",
          "artifact:write:trusted",
          "todo:draft",
          "issue:create",
          "issue:comment",
          "pr:draft",
          "changeset:propose",
          "audit:run"
        ],
        sandboxId: "cfbox-local-01"
      })
      console.log(formatBootstrapEnvelope(minted))
    }
    return 0
  }

  console.error(`Unknown command: ${argv.join(" ")}`)
  return 2
}

const MAX_LOCAL_HTTP_BODY = 256 * 1024

export async function startLocalMcpHttpServer(options: {
  readonly repoRoot: string
  readonly port?: number
  readonly commitSha?: string
}): Promise<{
  readonly server: Server
  readonly port: number
  readonly baseUrl: string
  readonly tokens: OneTimeTokenStore
  readonly store: SharedObjectStore
  readonly factory: FactoryState
  readonly close: () => Promise<void>
}> {
  const requestedPort = options.port ?? 0
  const checkout = resolveCheckoutIdentity(options.repoRoot)
  const commitSha = options.commitSha ?? checkout.commitSha
  const store = new SharedObjectStore({ rootDir: join(options.repoRoot, ".smithers", "object-store") })
  const factory = new FactoryState("smithersai/smithers-ci")
  const history = loadHistory(options.repoRoot)
  let boundPort = requestedPort
  let tokens = new OneTimeTokenStore({ baseUrl: `http://127.0.0.1:${requestedPort}` })
  let mcp = new SmithersCloudMcpServer({
    repoRoot: options.repoRoot,
    repository: "smithersai/smithers-ci",
    baseUrl: `http://127.0.0.1:${requestedPort}`,
    commitSha,
    store,
    tokens,
    factory,
    history
  })

  const readJsonBody = (
    req: import("node:http").IncomingMessage,
    onDone: (err: { status: number; body: Record<string, unknown> } | null, parsed?: Record<string, unknown>) => void
  ): void => {
    const chunks: Buffer[] = []
    let total = 0
    let aborted = false
    req.on("data", (c: Buffer) => {
      if (aborted) return
      total += c.byteLength
      if (total > MAX_LOCAL_HTTP_BODY) {
        aborted = true
        onDone({ status: 413, body: { error: "payload_too_large" } })
        req.resume()
        return
      }
      chunks.push(c)
    })
    req.on("end", () => {
      if (aborted) return
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          onDone({ status: 400, body: { error: "invalid_json" } })
          return
        }
        onDone(null, parsed as Record<string, unknown>)
      } catch {
        onDone({ status: 400, body: { error: "invalid_json" } })
      }
    })
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${boundPort}`)
    res.setHeader("content-type", "application/json; charset=utf-8")
    res.setHeader("cache-control", "no-store")
    res.setHeader("x-content-type-options", "nosniff")

    if (req.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource") {
      res.end(JSON.stringify(mcp.oauthProtectedResourceMetadata()))
      return
    }
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
      res.end(JSON.stringify(mcp.oauthAuthorizationServerMetadata()))
      return
    }
    if (req.method === "POST" && (url.pathname === "/mcp" || url.pathname === "/smithersai/smithers-ci/mcp")) {
      readJsonBody(req, (err, payload) => {
        if (err || !payload) {
          res.statusCode = err?.status ?? 400
          res.end(JSON.stringify(err?.body ?? { error: "invalid_json" }))
          return
        }
        const answer = mcp.handleRpc(payload as unknown as JsonRpcRequest, req.headers.authorization)
        if (answer.error?.code === -32001) {
          res.statusCode = 401
        }
        res.end(JSON.stringify(answer))
      })
      return
    }
    if (req.method === "POST" && url.pathname === "/smithersai/smithers-ci/mcp/exchange") {
      readJsonBody(req, (err, body) => {
        if (err || !body) {
          res.statusCode = err?.status ?? 400
          res.end(JSON.stringify(err?.body ?? { error: "invalid_json" }))
          return
        }
        const redeemed = tokens.redeem({
          rawToken: typeof body.token === "string" ? body.token : "",
          repository: "smithersai/smithers-ci",
          pkceVerifier: typeof body.pkceVerifier === "string" ? body.pkceVerifier : null
        })
        if (!redeemed.ok) {
          res.statusCode = 401
          res.end(JSON.stringify(redeemed))
          return
        }
        res.end(
          JSON.stringify({
            ok: true,
            leaseToken: redeemed.lease.rawLeaseToken,
            leaseId: redeemed.lease.leaseId,
            trustTier: redeemed.lease.trustTier,
            scopes: redeemed.lease.scopes,
            expiresAt: redeemed.lease.expiresAt
          })
        )
      })
      return
    }
    res.statusCode = 404
    res.end(JSON.stringify({ error: "not_found" }))
  })

  await new Promise<void>((resolveListen) => {
    server.listen(requestedPort, "127.0.0.1", () => {
      const addr = server.address()
      boundPort = typeof addr === "object" && addr ? addr.port : requestedPort
      const baseUrl = `http://127.0.0.1:${boundPort}`
      tokens = new OneTimeTokenStore({ baseUrl })
      mcp = new SmithersCloudMcpServer({
        repoRoot: options.repoRoot,
        repository: "smithersai/smithers-ci",
        baseUrl,
        commitSha,
        store,
        tokens,
        factory,
        history
      })
      resolveListen()
    })
  })

  const baseUrl = `http://127.0.0.1:${boundPort}`
  return {
    server,
    port: boundPort,
    baseUrl,
    tokens,
    store,
    factory,
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose()))
  }
}

export async function runMcpStdioServer(options: {
  readonly repoRoot: string
  readonly commitSha?: string
  readonly input?: NodeJS.ReadableStream
  readonly output?: NodeJS.WritableStream
}): Promise<void> {
  const input: NodeJS.ReadableStream = options.input ?? process.stdin
  const output = options.output ?? process.stdout
  const checkout = resolveCheckoutIdentity(options.repoRoot)
  const commitSha = options.commitSha ?? checkout.commitSha
  const baseUrl = "stdio://smithers-ci"
  const store = new SharedObjectStore({ rootDir: join(options.repoRoot, ".smithers", "object-store") })
  const factory = new FactoryState("smithersai/smithers-ci")
  const history = loadHistory(options.repoRoot)
  const tokens = new OneTimeTokenStore({ baseUrl })
  const mcp = new SmithersCloudMcpServer({
    repoRoot: options.repoRoot,
    repository: "smithersai/smithers-ci",
    baseUrl,
    commitSha,
    store,
    tokens,
    factory,
    history
  })

  let framing: "ndjson" | "content-length" = "ndjson"
  let buf: Buffer = Buffer.alloc(0)

  const writeResponse = (msg: Record<string, unknown>): void => {
    const json = JSON.stringify(msg)
    if (framing === "content-length") {
      const len = Buffer.byteLength(json, "utf8")
      output.write(`Content-Length: ${len}\r\n\r\n${json}`)
    } else {
      output.write(`${json}\n`)
    }
  }

  const handleRawFrame = (raw: string): void => {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      writeResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
      return
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      writeResponse({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } })
      return
    }
    const req = parsed as Record<string, unknown>
    // JSON-RPC 2.0 notifications omit `id` and must not receive a response.
    if (!Object.prototype.hasOwnProperty.call(req, "id") || req.id === undefined) {
      return
    }
    const answer = mcp.handleRpc(req as unknown as JsonRpcRequest, null)
    writeResponse(answer as unknown as Record<string, unknown>)
  }

  const drain = (): void => {
    while (buf.length > 0) {
      let start = 0
      while (start < buf.length && (buf[start] === 0x0a || buf[start] === 0x0d)) {
        start += 1
      }
      if (start > 0) {
        buf = buf.subarray(start)
        if (buf.length === 0) return
      }

      const prefix = buf.subarray(0, Math.min(32, buf.length)).toString("ascii")
      if (/^Content-Length:/i.test(prefix)) {
        const sep = buf.indexOf("\r\n\r\n")
        if (sep === -1) return
        const header = buf.subarray(0, sep).toString("ascii")
        const match = /Content-Length:\s*(\d+)/i.exec(header)
        if (!match) {
          buf = buf.subarray(sep + 4)
          writeResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid Content-Length header" } })
          continue
        }
        const len = Number.parseInt(match[1]!, 10)
        if (!Number.isSafeInteger(len) || len < 0 || len > MAX_LOCAL_HTTP_BODY) {
          buf = Buffer.alloc(0)
          writeResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Content-Length exceeds limit" } })
          return
        }
        const end = sep + 4 + len
        if (buf.length < end) return
        framing = "content-length"
        const body = buf.subarray(sep + 4, end).toString("utf8")
        buf = buf.subarray(end)
        handleRawFrame(body)
        continue
      }

      const nl = buf.indexOf(0x0a)
      if (nl === -1) return
      const line = buf.subarray(0, nl).toString("utf8").trim()
      buf = buf.subarray(nl + 1)
      if (line.length > 0) {
        handleRawFrame(line)
      }
    }
  }

  await new Promise<void>((resolveDone) => {
    input.on("data", (chunk: Buffer | string) => {
      const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8")
      if (buf.length + piece.length > MAX_LOCAL_HTTP_BODY) {
        buf = Buffer.alloc(0)
        writeResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Request exceeds maximum size" } })
        return
      }
      buf = buf.length === 0 ? piece : Buffer.concat([buf, piece])
      drain()
    })
    input.on("end", () => {
      if (buf.length > 0) {
        const trailing = buf.toString("utf8").trim()
        buf = Buffer.alloc(0)
        if (trailing.length > 0) handleRawFrame(trailing)
      }
      resolveDone()
    })
    input.on("close", () => resolveDone())
    if (typeof input.resume === "function") {
      input.resume()
    }
  })
}
