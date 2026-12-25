import { spawnSync } from "node:child_process"
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { build } from "vite"
import { afterEach, describe, expect, it } from "vitest"
import { LighthouseAuditView } from "../app/src/components/LighthouseAuditView.tsx"
import type { FactorySnapshot, UiFactorySnapshot } from "../app/src/data/FactorySnapshot.ts"
import type { BackpressureAuditReport } from "../src/audit/AuditEngine.ts"
import { renderLighthouseHtml } from "../src/audit/LighthouseHtml.ts"

const REPO_ROOT = resolve(process.cwd())
const CLI_ENTRY = join(REPO_ROOT, "bin", "smithers-ci.mjs")
const SNAPSHOT_ENTRY = join(REPO_ROOT, "scripts", "generate-snapshot.ts")
const SNAPSHOT_MARKER = "export const FACTORY_SNAPSHOT: FactorySnapshot = "
const UI_SNAPSHOT_MARKER = "export const UI_SNAPSHOT: UiFactorySnapshot = "

// Only source files are present in a fresh checkout.
const FIXTURE_PATHS = [
  ".gitignore",
  ".github",
  ".smithers/WORKSPACE.ts",
  ".smithers/coding-project.json",
  ".smithers/factory.json",
  ".smithers/home.json",
  "CONTRIBUTING.md",
  "MAINTAINERS.md",
  "PACKAGE.ts",
  "README.md",
  "app/src/data/FactorySnapshot.ts",
  "history",
  "package.json",
  "src",
  "tsconfig.json",
  "wiki"
]

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const name of [
    "SMITHERS_COMMIT_SHA",
    "GITHUB_SHA",
    "SMITHERS_CONTROL_SECRET",
    "SMITHERS_TRUST_RECEIPT",
    "SMITHERS_REPOSITORY",
    "GITHUB_REPOSITORY"
  ]) {
    delete env[name]
  }
  return env
}

function run(command: string, args: ReadonlyArray<string>, cwd: string): string {
  const result = spawnSync(command, args, { cwd, env: cleanEnv(), encoding: "utf8", timeout: 20_000 })
  expect(result.status, `${command} ${args.join(" ")}\n${result.error?.message ?? result.stderr}`).toBe(0)
  return result.stdout
}

function runNode(entry: string, args: ReadonlyArray<string>, cwd: string): string {
  return run(process.execPath, ["--experimental-strip-types", entry, ...args], cwd)
}

function readSnapshot(root: string): FactorySnapshot {
  const text = readFileSync(join(root, "app", "src", "data", "generatedSnapshot.ts"), "utf8")
  const start = text.indexOf(SNAPSHOT_MARKER)
  expect(start, "generatedSnapshot.ts must export FACTORY_SNAPSHOT").toBeGreaterThan(-1)
  return JSON.parse(text.slice(start + SNAPSHOT_MARKER.length)) as FactorySnapshot
}

function readUiSnapshot(root: string): UiFactorySnapshot {
  const text = readFileSync(join(root, "app", "src", "data", "generatedSnapshot.ts"), "utf8")
  const start = text.indexOf(UI_SNAPSHOT_MARKER)
  const end = text.indexOf(SNAPSHOT_MARKER)
  expect(start, "generatedSnapshot.ts must export UI_SNAPSHOT").toBeGreaterThan(-1)
  expect(end, "FACTORY_SNAPSHOT must follow UI_SNAPSHOT").toBeGreaterThan(start)
  return JSON.parse(text.slice(start + UI_SNAPSHOT_MARKER.length, end)) as UiFactorySnapshot
}

function readReport(path: string): BackpressureAuditReport {
  return JSON.parse(readFileSync(path, "utf8")) as BackpressureAuditReport
}

interface CheckRow {
  readonly status: string
  readonly title: string
  readonly value: string
  readonly score: string
}

function reportRows(report: BackpressureAuditReport): CheckRow[] {
  return report.categories.flatMap((cat) =>
    cat.audits.map((a) => ({ status: a.status, title: a.title, value: a.displayValue, score: String(a.score) }))
  )
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, "&")
}

// Both the standalone HTML report and the React view draw one check as a status
// dot followed by title, display value, and score.
function renderedRows(markup: string): CheckRow[] {
  const rowRe =
    /class="dot dot-(pass|warn|fail)"[^>]*><\/span>\s*<span[^>]*>([^<]*)<\/span>\s*<span[^>]*>([^<]*)<\/span>\s*<span[^>]*>([^<]*)<\/span>/g
  return [...markup.matchAll(rowRe)].map((m) => ({
    status: m[1] ?? "",
    title: decodeEntities(m[2] ?? ""),
    value: decodeEntities(m[3] ?? ""),
    score: (m[4] ?? "").trim()
  }))
}

function visibleText(markup: string): string {
  return decodeEntities(markup.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ")
}

function headline(report: BackpressureAuditReport) {
  return {
    repository: report.repository,
    commitSha: report.commitSha,
    checkoutState: report.checkoutState,
    provenanceBadge: report.policy.provenanceBadge,
    gateStatus: report.gate.status,
    gateSatisfied: report.gate.satisfied,
    overallScore: report.overallScore,
    categoryScores: report.categories.map((c) => `${c.id}:${c.score}:${c.passedCount}/${c.warnCount}/${c.failCount}`),
    summary: report.summary
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe("Report presentation parity after a fresh checkout", () => {
  it("presents one source revision and one set of statuses in the CLI JSON, both HTML reports, the UI snapshot, and the React audit view", () => {
    const checkout = makeTempDir("smithers-report-parity-")
    for (const path of FIXTURE_PATHS) {
      cpSync(join(REPO_ROOT, path), join(checkout, path), { recursive: true })
    }

    run("jj", ["git", "init", "--colocate"], checkout)
    run("jj", ["git", "remote", "add", "origin", "https://github.com/smithersai/smithers-ci"], checkout)
    run(
      "jj",
      ["--config", 'user.name="Report fixture"', "--config", 'user.email="test@example.org"', "commit", "-m", "fixture"],
      checkout
    )
    const sourceSha = run("jj", ["log", "--no-graph", "-r", "@-", "-T", "commit_id"], checkout).trim()
    expect(sourceSha).toMatch(/^[0-9a-f]{40}$/)
    const sha12 = sourceSha.slice(0, 12)
    const generated = join(checkout, "app/src/data/generatedSnapshot.ts")
    expect(existsSync(generated)).toBe(false)
    // A stale module left by a previous build must be replaced without dirtying the checkout.
    const staleSha = "1dd29e1c6202eb4a6fcff2722e1037f7e669ddab"
    writeFileSync(generated, SNAPSHOT_MARKER + JSON.stringify({ commitSha: staleSha }), "utf8")
    expect(readSnapshot(checkout).commitSha).toBe(staleSha)

    const reportDir = makeTempDir("smithers-report-parity-out-")
    for (let pass = 0; pass < 2; pass++) {
      const snapshotStdout = runNode(SNAPSHOT_ENTRY, [], checkout)
      expect(snapshotStdout).toContain(`smithersai/smithers-ci @ ${sourceSha}`)
      const auditStdout = runNode(CLI_ENTRY, ["audit", "--out", reportDir], checkout)
      expect(auditStdout).toContain(`smithersai/smithers-ci @ ${sourceSha} (jj, clean)`)
      expect(run("jj", ["diff", "--summary"], checkout).trim()).toBe("")
    }

    const cliReport = readReport(join(reportDir, "lighthouse-audit.json"))
    const cliHtml = readFileSync(join(reportDir, "lighthouse-audit.html"), "utf8")
    const snapshot = readSnapshot(checkout)
    const uiReport = readReport(join(checkout, "app", "public", "lighthouse-audit.json"))
    const uiHtml = readFileSync(join(checkout, "app", "public", "lighthouse-audit.html"), "utf8")
    const uiSnapshot = readUiSnapshot(checkout)
    const uiMarkup = renderToStaticMarkup(createElement(LighthouseAuditView, { snapshot: uiSnapshot }))
    const uiText = visibleText(uiMarkup)

    // 2. Same source revision and checkout state on every surface.
    expect(cliReport.commitSha).toBe(sourceSha)
    expect(cliReport.checkoutState).toBe("clean")
    expect(cliReport.summary.failed).toBe(0)
    expect(snapshot.commitSha).toBe(sourceSha)
    expect(snapshot.repository).toBe(cliReport.repository)
    expect(snapshot.audit).toEqual(uiReport)
    expect(snapshot.untrustedAudit).toEqual(uiReport)
    // The browser snapshot is the Worker snapshot minus exactly the five fields no view reads.
    const { untrustedAudit, storeStats, runs, skills, rootInputTracing, ...browserFields } = snapshot
    for (const workerOnly of [untrustedAudit, storeStats, runs, skills, rootInputTracing]) {
      expect(workerOnly).toBeDefined()
    }
    expect(uiSnapshot).toEqual(browserFields)
    expect(uiSnapshot.commitSha).toBe(sourceSha)
    expect(headline(uiReport)).toEqual(headline(cliReport))
    for (const artifact of snapshot.artifacts) {
      expect(artifact.commitSha).toBe(sourceSha)
    }

    const identityLine = `smithersai/smithers-ci @ ${sha12} · Checkout clean`
    expect(visibleText(cliHtml)).toContain(identityLine)
    expect(visibleText(uiHtml)).toContain(identityLine)
    expect(uiText).toContain(identityLine)

    for (const surface of [cliHtml, uiHtml, uiMarkup]) {
      expect(surface).toContain("Documented trust boundaries")
      expect(surface).not.toContain("Untrusted Bypass")
      expect(surface).not.toContain("0 untrusted bypass paths")
    }

    for (const rows of [cliReport.securityTraceRows, uiReport.securityTraceRows, snapshot.rootInputTracing]) {
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual(["enforcementMechanism", "originInput", "privilegedStep", "trustBoundary"])
      }
    }

    // 3. The regenerated UI no longer names the revision of the previous snapshot.
    for (const surface of [JSON.stringify(snapshot.audit), JSON.stringify(uiReport), uiHtml, uiMarkup]) {
      expect(surface).not.toContain(staleSha)
      expect(surface).not.toContain(staleSha.slice(0, 12))
    }

    // 4. Same measured status, display value, and score for every check.
    const expectedRows = reportRows(cliReport)
    expect(expectedRows.length).toBe(cliReport.summary.totalAudits)
    expect(expectedRows.length).toBeGreaterThanOrEqual(20)
    expect(reportRows(uiReport)).toEqual(expectedRows)
    expect(renderedRows(cliHtml)).toEqual(expectedRows)
    expect(renderedRows(uiHtml)).toEqual(expectedRows)
    expect(renderedRows(uiMarkup)).toEqual(expectedRows)

    // 5. Each HTML file is the rendering of the JSON beside it.
    expect(cliHtml).toBe(renderLighthouseHtml(cliReport))
    expect(uiHtml).toBe(renderLighthouseHtml(uiReport))

    // 6. The React view states the same totals and gate as the report.
    const { summary } = cliReport
    expect(uiText).toContain(
      `${summary.passed}/${summary.totalAudits} passed · ${summary.warnings} warnings · ${summary.failed} failed`
    )
    expect(uiText).toContain("Gate: untrusted_preview (NOT SATISFIED)")
    expect(uiText).toContain("UNTRUSTED COMMUNITY")

    appendFileSync(join(checkout, "src/index.ts"), "\n// Changed after the clean build.\n")
    runNode(SNAPSHOT_ENTRY, [], checkout)
    expect(readSnapshot(checkout).audit.checkoutState).toBe("dirty")
    expect(readSnapshot(checkout).commitSha).not.toBe(sourceSha)
  }, 90_000)

  it("keeps Worker-only snapshot fields out of the browser bundle", async () => {
    const built = await build({
      configFile: join(REPO_ROOT, "app", "vite.config.ts"),
      logLevel: "silent",
      build: { write: false }
    })
    const code = (Array.isArray(built) ? built : [built])
      .flatMap((result) => ("output" in result ? [...result.output] : []))
      .map((item) => (item.type === "chunk" ? item.code : ""))
      .join("\n")
    const hasKey = (key: string) => new RegExp(`[{,]\\s*"?${key}"?\\s*:`).test(code)
    // Positive control: the browser snapshot itself is in the bundle.
    expect(hasKey("historyManifest")).toBe(true)
    // These names are distinctive enough to show that FACTORY_SNAPSHOT was dropped.
    for (const key of ["untrustedAudit", "storeStats", "rootInputTracing"]) {
      expect(hasKey(key), key).toBe(false)
    }
  }, 60_000)

  it("generates the snapshot before typechecking, testing, serving and building the UI", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>
    }
    for (const name of ["typecheck", "test", "test:watch", "dev:ui", "build:ui"]) {
      expect(pkg.scripts[name], name).toMatch(/^bun run snapshot:generate && /)
    }
  })
})
