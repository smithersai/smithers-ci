import { spawnSync } from "node:child_process"
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it } from "vitest"
import { LighthouseAuditView } from "../app/src/components/LighthouseAuditView.tsx"
import {
  FACTORY_SNAPSHOT_MARKER,
  type FactorySnapshot,
  parseGeneratedSnapshotModule
} from "../app/src/data/FactorySnapshot.ts"
import type { BackpressureAuditReport } from "../src/audit/AuditEngine.ts"
import { EXAMPLE_COMMIT_SHA } from "../src/audit/ExampleAudit.ts"
import { renderLighthouseHtml } from "../src/audit/LighthouseHtml.ts"

const REPO_ROOT = resolve(process.cwd())
const CLI_ENTRY = join(REPO_ROOT, "bin", "smithers-ci.mjs")
const SNAPSHOT_ENTRY = join(REPO_ROOT, "scripts", "generate-snapshot.ts")

// Every file scripts/generate-snapshot.ts writes. All four are ignored.
const GENERATED_PATHS = [
  "app/src/data/generatedSnapshot.ts",
  "app/public/lighthouse-audit.html",
  "app/public/lighthouse-audit.json",
  "app/public/llms.txt"
]
const GENERATED_MODULE = "app/src/data/generatedSnapshot.ts"

// Tracked project data that the audit and the generator read. The fixture is
// a fresh checkout, so it never receives the generated files of this checkout.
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

const TRUST_TABLE_COLUMNS = ["Privileged Step", "Origin Input", "Trust Boundary", "Enforcement"]
const STALE_SHA = "1dd29e1c6202eb4a6fcff2722e1037f7e669ddab"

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

/** A fresh, clean jj checkout of the tracked sources with one source commit. */
function makeFreshCheckout(prefix: string): { readonly checkout: string; readonly sourceSha: string } {
  const checkout = makeTempDir(prefix)
  for (const path of FIXTURE_PATHS) {
    mkdirSync(dirname(join(checkout, path)), { recursive: true })
    cpSync(join(REPO_ROOT, path), join(checkout, path), { recursive: true })
  }
  for (const path of GENERATED_PATHS) {
    expect(existsSync(join(checkout, path)), `${path} must not exist in a fresh checkout`).toBe(false)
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
  return { checkout, sourceSha }
}

function readSnapshot(root: string): FactorySnapshot {
  const snapshot = parseGeneratedSnapshotModule(readFileSync(join(root, GENERATED_MODULE), "utf8"))
  if (!snapshot) throw new Error("generatedSnapshot.ts must export FACTORY_SNAPSHOT")
  return snapshot
}

function readReport(path: string): BackpressureAuditReport {
  return JSON.parse(readFileSync(path, "utf8")) as BackpressureAuditReport
}

/** What jj itself says about the working copy: its parent, and whether it holds any change. */
function workingCopy(checkout: string): { readonly parentSha: string; readonly changes: string } {
  return {
    changes: run("jj", ["diff", "--summary"], checkout).trim(),
    parentSha: run("jj", ["log", "--no-graph", "-r", "@-", "-T", "commit_id"], checkout).trim()
  }
}

function trackedFiles(root: string, args: ReadonlyArray<string> = []): string[] {
  return run("jj", ["file", "list", ...args], root)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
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

function cellText(cellMarkup: string): string {
  return visibleText(cellMarkup).trim()
}

/** The trust-boundary table as a reader sees it: column headings, then one array of cells per row. */
function renderedTrustTable(markup: string): { readonly columns: string[]; readonly rows: string[][] } {
  // The table is the last section; an audit check may use the same words earlier.
  const start = markup.lastIndexOf("Documented trust boundaries")
  expect(start, "surface must contain the trust-boundary table").toBeGreaterThan(-1)
  const end = markup.indexOf("</table>", start)
  const table = markup.slice(start, end === -1 ? undefined : end)
  const columns = [...table.matchAll(/<th[^>]*>(.*?)<\/th>/gs)].map((m) => cellText(m[1] ?? ""))
  const body = table.slice(table.indexOf("<tbody"))
  const rows = [...body.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map((tr) =>
    [...(tr[1] ?? "").matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((td) => cellText(td[1] ?? ""))
  )
  return { columns, rows }
}

function documentedTrustRows(report: BackpressureAuditReport): string[][] {
  return report.securityTraceRows.map((row) => [
    row.privilegedStep,
    row.originInput,
    row.trustBoundary,
    row.enforcementMechanism
  ])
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

/**
 * Rewrites a snapshot into the layout written before this change: the interface
 * declared inline in the generated module, and `untrustedCanBypass: false` on
 * every trust-boundary row.
 */
function toLegacyModuleText(snapshot: FactorySnapshot, commitSha: string): string {
  const withLegacyRows = (report: BackpressureAuditReport) => ({
    ...report,
    commitSha,
    securityTraceRows: report.securityTraceRows.map((row) => ({ ...row, untrustedCanBypass: false }))
  })
  const legacy = {
    ...snapshot,
    commitSha,
    audit: withLegacyRows(snapshot.audit),
    untrustedAudit: withLegacyRows(snapshot.untrustedAudit),
    exampleTrustedAudit: {
      ...snapshot.exampleTrustedAudit,
      securityTraceRows: snapshot.exampleTrustedAudit.securityTraceRows.map((row) => ({
        ...row,
        untrustedCanBypass: false
      }))
    },
    rootInputTracing: snapshot.rootInputTracing.map((row) => ({ ...row, untrustedCanBypass: false }))
  }
  return [
    "// Auto-generated by scripts/generate-snapshot.ts from honest local checkout checks.",
    `import type { BackpressureAuditReport } from "../../../src/audit/AuditEngine.ts"`,
    "",
    "export interface FactorySnapshot {",
    "  readonly generatedAt: string",
    "  readonly audit: BackpressureAuditReport",
    "}",
    "",
    `export const FACTORY_SNAPSHOT: FactorySnapshot = ${JSON.stringify(legacy, null, 2)}`,
    ""
  ].join("\n")
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe("Snapshot generation leaves the audited revision alone", () => {
  it(
    "reports the same clean source revision across snapshot, audit, snapshot, audit, then goes dirty on a source edit",
    () => {
      const { checkout, sourceSha } = makeFreshCheckout("smithers-snapshot-successive-")
      const reportDir = makeTempDir("smithers-snapshot-successive-out-")
      const cleanLine = `smithersai/smithers-ci @ ${sourceSha} (jj, clean)`

      const expectUntouched = (step: string) => {
        const wc = workingCopy(checkout)
        expect(wc.changes, `${step}: working copy must hold no change`).toBe("")
        expect(wc.parentSha, `${step}: source commit must not move`).toBe(sourceSha)
      }
      const expectSnapshotOfSource = (step: string, stdout: string) => {
        expect(stdout, step).toContain(`smithersai/smithers-ci @ ${sourceSha}`)
        const snapshot = readSnapshot(checkout)
        expect(snapshot.commitSha, step).toBe(sourceSha)
        expect(snapshot.audit.commitSha, step).toBe(sourceSha)
        expect(snapshot.audit.checkoutState, step).toBe("clean")
        const publicReport = readReport(join(checkout, "app", "public", "lighthouse-audit.json"))
        expect(publicReport.commitSha, step).toBe(sourceSha)
        expect(publicReport.checkoutState, step).toBe("clean")
        expectUntouched(step)
      }
      const expectAuditOfSource = (step: string) => {
        const stdout = runNode(CLI_ENTRY, ["audit", "--out", reportDir], checkout)
        expect(stdout, step).toContain(cleanLine)
        const report = readReport(join(reportDir, "lighthouse-audit.json"))
        expect(report.commitSha, step).toBe(sourceSha)
        expect(report.checkoutState, step).toBe("clean")
        expectUntouched(step)
      }

      // snapshot -> audit -> snapshot -> audit, as `bun run fast-check && bun run audit` does.
      expectSnapshotOfSource("first snapshot", runNode(SNAPSHOT_ENTRY, [], checkout))
      for (const path of GENERATED_PATHS) {
        expect(existsSync(join(checkout, path)), `first snapshot must write ${path}`).toBe(true)
      }
      expectAuditOfSource("audit after first snapshot")
      expectSnapshotOfSource("second snapshot", runNode(SNAPSHOT_ENTRY, [], checkout))
      expectAuditOfSource("audit after second snapshot")

      // The generated files exist on disk and jj tracks none of them.
      const tracked = trackedFiles(checkout)
      expect(tracked).toContain("app/src/data/FactorySnapshot.ts")
      for (const path of GENERATED_PATHS) {
        expect(tracked, `${path} must stay untracked`).not.toContain(path)
      }

      // Ignoring generated output must not hide real work: a source edit is dirty.
      appendFileSync(join(checkout, "src", "index.ts"), "\nexport const USER_EDIT = true\n", "utf8")
      const dirtyOut = makeTempDir("smithers-snapshot-dirty-out-")
      const dirty = spawnSync(
        process.execPath,
        ["--experimental-strip-types", CLI_ENTRY, "audit", "--out", dirtyOut],
        { cwd: checkout, env: cleanEnv(), encoding: "utf8", timeout: 20_000 }
      )
      expect(dirty.stdout, dirty.stderr).toContain("(jj, dirty)")
      expect(dirty.stdout).not.toContain(cleanLine)
      const dirtyReport = readReport(join(dirtyOut, "lighthouse-audit.json"))
      expect(dirtyReport.checkoutState).toBe("dirty")
      expect(dirtyReport.commitSha).toMatch(/^[0-9a-f]{40}$/)
      expect(dirtyReport.commitSha).not.toBe(sourceSha)
      expect(workingCopy(checkout).changes).toBe("M src/index.ts")

      // The snapshot of the edited checkout says dirty too, and agrees with the audit.
      runNode(SNAPSHOT_ENTRY, [], checkout)
      const dirtySnapshot = readSnapshot(checkout)
      expect(dirtySnapshot.audit.checkoutState).toBe("dirty")
      expect(dirtySnapshot.commitSha).toBe(dirtyReport.commitSha)
      expect(workingCopy(checkout).changes).toBe("M src/index.ts")
    },
    90_000
  )

  it("keeps every generated file out of version control in this repository", () => {
    const ignoreLines = readFileSync(join(REPO_ROOT, ".gitignore"), "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
    for (const path of GENERATED_PATHS) {
      expect(ignoreLines, `.gitignore must list ${path}`).toContain(path)
    }
    // `--ignore-working-copy` reads the last recorded tree, so this check does not snapshot the checkout.
    expect(trackedFiles(REPO_ROOT, ["--ignore-working-copy", "--", ...GENERATED_PATHS])).toEqual([])
  })
})

describe("Report presentation parity after a fresh checkout", () => {
  it(
    "presents one source revision and one set of statuses in the CLI JSON, both HTML reports, the UI snapshot, and the React audit view",
    () => {
      const { checkout, sourceSha } = makeFreshCheckout("smithers-report-parity-")
      expect(sourceSha).not.toBe(STALE_SHA)
      const sha12 = sourceSha.slice(0, 12)

      // 1. Ordinary successful audit, then the ordinary UI snapshot step.
      const reportDir = makeTempDir("smithers-report-parity-out-")
      const auditStdout = runNode(CLI_ENTRY, ["audit", "--out", reportDir], checkout)
      expect(auditStdout).toContain(`smithersai/smithers-ci @ ${sourceSha} (jj, clean)`)
      const snapshotStdout = runNode(SNAPSHOT_ENTRY, [], checkout)
      expect(snapshotStdout).toContain(`smithersai/smithers-ci @ ${sourceSha}`)

      const cliReport = readReport(join(reportDir, "lighthouse-audit.json"))
      const cliHtml = readFileSync(join(reportDir, "lighthouse-audit.html"), "utf8")
      const snapshot = readSnapshot(checkout)
      const uiReport = readReport(join(checkout, "app", "public", "lighthouse-audit.json"))
      const uiHtml = readFileSync(join(checkout, "app", "public", "lighthouse-audit.html"), "utf8")
      const uiMarkup = renderToStaticMarkup(createElement(LighthouseAuditView, { snapshot }))
      const uiText = visibleText(uiMarkup)

      // 2. Same source revision and checkout state on every surface.
      expect(cliReport.commitSha).toBe(sourceSha)
      expect(cliReport.checkoutState).toBe("clean")
      expect(cliReport.summary.failed).toBe(0)
      expect(snapshot.commitSha).toBe(sourceSha)
      expect(snapshot.repository).toBe(cliReport.repository)
      expect(snapshot.audit).toEqual(uiReport)
      expect(snapshot.untrustedAudit).toEqual(uiReport)
      expect(headline(uiReport)).toEqual(headline(cliReport))
      for (const artifact of snapshot.artifacts) {
        expect(artifact.commitSha).toBe(sourceSha)
      }

      const identityLine = `smithersai/smithers-ci @ ${sha12} · Checkout clean`
      expect(visibleText(cliHtml)).toContain(identityLine)
      expect(visibleText(uiHtml)).toContain(identityLine)
      expect(uiText).toContain(identityLine)

      // 3. The generated audit is measured checkout evidence; the example stays a marked example.
      expect(snapshot.audit.isExample).not.toBe(true)
      expect(snapshot.audit.execution.trusted).toBe(false)
      expect(snapshot.audit.policy.provenanceBadge).toBe("UNTRUSTED COMMUNITY")
      expect(snapshot.exampleTrustedAudit.isExample).toBe(true)
      expect(snapshot.exampleTrustedAudit.commitSha).toBe(EXAMPLE_COMMIT_SHA)
      expect(snapshot.exampleTrustedAudit.commitSha).not.toBe(sourceSha)
      expect(uiText).not.toContain("EXAMPLE REPORT")
      expect(visibleText(uiHtml)).not.toContain("EXAMPLE REPORT")
      expect(visibleText(renderLighthouseHtml(snapshot.exampleTrustedAudit))).toContain("EXAMPLE REPORT")

      // 4. The generated module carries data only; its shape is the tracked interface.
      const moduleText = readFileSync(join(checkout, GENERATED_MODULE), "utf8")
      expect(moduleText).toContain(`import type { FactorySnapshot } from "./FactorySnapshot.ts"`)
      expect(moduleText).not.toContain("export interface")
      expect(moduleText).toContain("Not tracked")

      // 5. The trust-boundary table shows exactly its four documented text columns
      //    and the same rows on every surface, with no per-row bypass verdict.
      const expectedTrustRows = documentedTrustRows(cliReport)
      expect(expectedTrustRows.length).toBeGreaterThanOrEqual(5)
      for (const surface of [cliHtml, uiHtml, uiMarkup]) {
        const table = renderedTrustTable(surface)
        expect(table.columns).toEqual(TRUST_TABLE_COLUMNS)
        expect(table.rows).toEqual(expectedTrustRows)
        expect(surface).not.toContain("Untrusted Bypass")
        expect(surface).not.toContain("0 untrusted bypass paths")
        expect(surface).not.toContain("untrustedCanBypass")
      }
      for (const json of [JSON.stringify(cliReport), JSON.stringify(snapshot)]) {
        expect(json).not.toContain("untrustedCanBypass")
      }

      // 6. Same measured status, display value, and score for every check.
      const expectedRows = reportRows(cliReport)
      expect(expectedRows.length).toBe(cliReport.summary.totalAudits)
      expect(expectedRows.length).toBeGreaterThanOrEqual(20)
      expect(reportRows(uiReport)).toEqual(expectedRows)
      expect(renderedRows(cliHtml)).toEqual(expectedRows)
      expect(renderedRows(uiHtml)).toEqual(expectedRows)
      expect(renderedRows(uiMarkup)).toEqual(expectedRows)

      // 7. Each HTML file is the rendering of the JSON beside it.
      expect(cliHtml).toBe(renderLighthouseHtml(cliReport))
      expect(uiHtml).toBe(renderLighthouseHtml(uiReport))

      // 8. The React view states the same totals and gate as the report.
      const { summary } = cliReport
      expect(uiText).toContain(
        `${summary.passed}/${summary.totalAudits} passed · ${summary.warnings} warnings · ${summary.failed} failed`
      )
      expect(uiText).toContain("Gate: untrusted_preview (NOT SATISFIED)")
      expect(uiText).toContain("UNTRUSTED COMMUNITY")
    },
    90_000
  )

  it(
    "reads a snapshot module written in the old layout, renders it unchanged, and replaces it on the next generation",
    () => {
      const { checkout, sourceSha } = makeFreshCheckout("smithers-legacy-snapshot-")
      runNode(SNAPSHOT_ENTRY, [], checkout)
      const current = readSnapshot(checkout)

      // An ignored leftover from a checkout made before this change, naming an older revision.
      const legacyText = toLegacyModuleText(current, STALE_SHA)
      expect(legacyText).toContain("export interface FactorySnapshot {")
      expect(legacyText).toContain(`"untrustedCanBypass": false`)
      expect(legacyText).toContain(FACTORY_SNAPSHOT_MARKER)
      writeFileSync(join(checkout, GENERATED_MODULE), legacyText, "utf8")

      const legacy = readSnapshot(checkout)
      expect(legacy.commitSha).toBe(STALE_SHA)
      expect(legacy.audit.commitSha).toBe(STALE_SHA)
      expect(legacy.rootInputTracing.length).toBe(current.rootInputTracing.length)

      // The retired key changes nothing a reader sees.
      const legacyMarkup = renderToStaticMarkup(createElement(LighthouseAuditView, { snapshot: legacy }))
      const legacyHtml = renderLighthouseHtml(legacy.audit)
      for (const surface of [legacyMarkup, legacyHtml]) {
        const table = renderedTrustTable(surface)
        expect(table.columns).toEqual(TRUST_TABLE_COLUMNS)
        expect(table.rows).toEqual(documentedTrustRows(current.audit))
        expect(surface).not.toContain("untrustedCanBypass")
        expect(surface).toContain(STALE_SHA.slice(0, 12))
      }
      expect(renderedRows(legacyMarkup)).toEqual(reportRows(current.audit))
      expect(renderedRows(legacyHtml)).toEqual(reportRows(current.audit))
      expect(legacyHtml).toBe(renderLighthouseHtml({ ...current.audit, commitSha: STALE_SHA }))

      // The leftover is ignored, so it never made the checkout dirty, and the
      // next generation replaces it with the checkout's own revision.
      expect(workingCopy(checkout).changes).toBe("")
      runNode(SNAPSHOT_ENTRY, [], checkout)
      const regenerated = readSnapshot(checkout)
      expect(regenerated.commitSha).toBe(sourceSha)
      expect(regenerated.audit.checkoutState).toBe("clean")
      const regeneratedText = readFileSync(join(checkout, GENERATED_MODULE), "utf8")
      expect(regeneratedText).not.toContain(STALE_SHA)
      expect(regeneratedText).not.toContain("untrustedCanBypass")
      expect(regeneratedText).not.toContain("export interface")
    },
    90_000
  )

  it("returns null for module text that holds no snapshot", () => {
    expect(parseGeneratedSnapshotModule("")).toBeNull()
    expect(parseGeneratedSnapshotModule("export const OTHER = {}")).toBeNull()
    expect(parseGeneratedSnapshotModule(`${FACTORY_SNAPSHOT_MARKER}{ not json`)).toBeNull()
    expect(parseGeneratedSnapshotModule(`${FACTORY_SNAPSHOT_MARKER}null`)).toBeNull()
  })
})

describe("Generation is an explicit stage of every script that needs the snapshot", () => {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
    scripts: Record<string, string>
  }
  const GENERATE_FIRST = /^bun run snapshot:generate && /

  it("generates before typecheck, tests, dev, and build, which all import the ignored module", () => {
    // The worker and the UI import generatedSnapshot.ts, so tsc, vitest, and vite all need it on disk.
    for (const entry of ["worker/index.ts", "worker/FactoryHubDO.ts", "app/src/App.tsx"]) {
      expect(readFileSync(join(REPO_ROOT, entry), "utf8"), entry).toMatch(/from "[^"]*\/data\/generatedSnapshot\.ts"/)
    }
    const needsSnapshot = Object.entries(pkg.scripts).filter(([, command]) =>
      /(^|\s)(tsc|vitest|vite)(\s|$)/.test(command)
    )
    expect(needsSnapshot.map(([name]) => name).sort()).toEqual([
      "build:ui",
      "dev:ui",
      "test",
      "test:watch",
      "typecheck"
    ])
    for (const [name, command] of needsSnapshot) {
      expect(command, `${name} must generate the snapshot first`).toMatch(GENERATE_FIRST)
    }
    expect(pkg.scripts["snapshot:generate"]).toBe(
      `node --experimental-strip-types scripts/${basename(SNAPSHOT_ENTRY)}`
    )
  })

  it("imports the snapshot type from the tracked interface in every component", () => {
    const tsconfig = JSON.parse(readFileSync(join(REPO_ROOT, "tsconfig.json"), "utf8")) as { include: string[] }
    expect(tsconfig.include).toContain("app/src/**/*.ts")
    expect(existsSync(join(REPO_ROOT, "app", "src", "data", "FactorySnapshot.ts"))).toBe(true)
    for (const name of [
      "FactoryBoardView",
      "HomeView",
      "LighthouseAuditView",
      "McpAuthConsole",
      "MythicalHistoryView",
      "WikiView"
    ]) {
      const text = readFileSync(join(REPO_ROOT, "app", "src", "components", `${name}.tsx`), "utf8")
      expect(text, name).toContain(`import type { FactorySnapshot } from "../data/FactorySnapshot.ts"`)
      expect(text, name).not.toContain("generatedSnapshot")
    }
  })
})
