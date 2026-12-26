import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { FactorySnapshot, SkillDocument, UiFactorySnapshot } from "../app/src/data/FactorySnapshot.ts"
import { runBackpressureAudit } from "../src/audit/AuditEngine.ts"
import { createExampleTrustedAuditReport } from "../src/audit/ExampleAudit.ts"
import { renderLighthouseHtml } from "../src/audit/LighthouseHtml.ts"
import { resolveCheckoutIdentity } from "../src/cli/CheckoutIdentity.ts"
import { FactoryState } from "../src/factory/FactoryState.ts"
import {
  MythicalHistorySequencer,
  type MythicalHistorySnapshot
} from "../src/history/MythicalHistory.ts"
import { WORKER_TOOLS } from "../src/mcp/McpServer.ts"
import { SharedObjectStore } from "../src/store/ObjectStore.ts"
import {
  PERSON_ONLY_ACTIONS,
  ROOT_INPUT_TRACING_TABLE,
  verifyExecutionTrust
} from "../src/trust/ExecutionTrust.ts"
import { loadWikiGraph } from "../src/wiki/WikiEngine.ts"

const repoRoot = resolve(process.cwd())
const checkout = resolveCheckoutIdentity(repoRoot)
const now = new Date()
const issuedAt = now.toISOString()
const expiresAt = new Date(now.getTime() + 600_000).toISOString()

// Honest local untrusted audit of the actual checkout: no self-signed trust claims
// and no invented test or typecheck counts.
const untrustedExec = verifyExecutionTrust(
  {
    tier: "untrusted:community",
    callerKind: "person",
    actor: "local-snapshot",
    repository: checkout.repository,
    commitSha: checkout.commitSha,
    sandboxId: null,
    issuedAt,
    expiresAt
  },
  { now: () => now }
)

const audit = runBackpressureAudit({
  repoRoot,
  execution: untrustedExec,
  checkoutState: checkout.dirty === null ? "unknown" : checkout.dirty ? "dirty" : "clean"
})

// Explicit illustrative example kept strictly separate from live checkout audit evidence.
const exampleTrustedAudit = createExampleTrustedAuditReport({ repoRoot, now })

const scratchStoreDir = mkdtempSync(join(tmpdir(), "smithers-ci-snapshot-store-"))
let storeStats: ReturnType<SharedObjectStore["stats"]>
let artifacts: ReturnType<SharedObjectStore["listArtifacts"]>
try {
  const store = new SharedObjectStore({ rootDir: scratchStoreDir })
  store.putArtifact("lighthouse-audit.json", `${JSON.stringify(audit, null, 2)}\n`, {
    contentType: "application/json",
    visibility: "public",
    execution: untrustedExec
  })
  store.putArtifact("lighthouse-audit.html", renderLighthouseHtml(audit), {
    contentType: "text/html; charset=utf-8",
    visibility: "public",
    execution: untrustedExec
  })
  storeStats = {
    ...store.stats(),
    localRoot: ".smithers/object-store"
  }
  artifacts = store.listArtifacts()
} finally {
  rmSync(scratchStoreDir, { recursive: true, force: true })
}

const wiki = loadWikiGraph(join(repoRoot, "wiki"))
const historySeedPath = join(repoRoot, "history", "mythical-history.json")
const historySeq = new MythicalHistorySequencer(
  existsSync(historySeedPath)
    ? (JSON.parse(readFileSync(historySeedPath, "utf8")) as MythicalHistorySnapshot)
    : undefined
)
const factory = new FactoryState(checkout.repository)

const skills: SkillDocument[] = []
const skillsRoot = join(repoRoot, "skills")
if (existsSync(skillsRoot)) {
  for (const entry of readdirSync(skillsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue
    const skillPath = join(skillsRoot, entry.name, "SKILL.md")
    if (existsSync(skillPath)) {
      skills.push({
        name: entry.name,
        path: `skills/${entry.name}/SKILL.md`,
        markdown: readFileSync(skillPath, "utf8")
      })
    }
  }
}
if (!skills.some((s) => s.name === "smithers-ci") && existsSync(join(repoRoot, "SKILL.md"))) {
  skills.unshift({
    name: "smithers-ci",
    path: "SKILL.md",
    markdown: readFileSync(join(repoRoot, "SKILL.md"), "utf8")
  })
}

// Every output of this script is ignored by version control (see .gitignore).
// Writing a tracked file here would change the working copy, and the next
// audit would then report a new, dirty revision instead of the source commit.
const snapshot: FactorySnapshot = {
  generatedAt: now.toISOString(),
  repository: checkout.repository,
  commitSha: checkout.commitSha,
  cloudUrl: "https://smithers.sh/smithersai/smithers-ci",
  githubUrl: "https://github.com/smithersai/smithers-ci",
  docsUrl: "https://ci.smithers.sh",
  mcpEndpoint: "https://smithers.sh/smithersai/smithers-ci/mcp",
  objectStoreEndpoint: "https://build.smithers.sh",
  audit,
  untrustedAudit: audit,
  exampleTrustedAudit,
  storeStats,
  artifacts,
  todos: factory.listTodos(),
  issues: factory.listIssues(),
  pulls: factory.listPulls(),
  changesets: factory.listChangesets(),
  runs: factory.listRuns(),
  wiki,
  history: historySeq.snapshot(),
  historyManifest: historySeq.exportManifest(),
  mcpTools: WORKER_TOOLS,
  skills,
  personOnlyActions: PERSON_ONLY_ACTIONS,
  rootInputTracing: ROOT_INPUT_TRACING_TABLE
}

// The browser imports only UI_SNAPSHOT. Both exports are plain literals, so the
// UI build drops the unused FACTORY_SNAPSHOT, which the Worker still reads.
const {
  untrustedAudit: _untrustedAudit,
  storeStats: _storeStats,
  runs: _runs,
  skills: _skills,
  rootInputTracing: _rootInputTracing,
  ...uiFields
} = snapshot
const uiSnapshot: UiFactorySnapshot = uiFields

const outDir = join(repoRoot, "app", "src", "data")
mkdirSync(outDir, { recursive: true })
writeFileSync(
  join(outDir, "generatedSnapshot.ts"),
  [
    "// Generated by scripts/generate-snapshot.ts from an untrusted local audit of this checkout.",
    "// Not tracked: this file is ignored by version control and rewritten by `bun run snapshot:generate`.",
    "// The tracked shape lives in ./FactorySnapshot.ts.",
    `import type { FactorySnapshot, UiFactorySnapshot } from "./FactorySnapshot.ts"`,
    "",
    `export const UI_SNAPSHOT: UiFactorySnapshot = ${JSON.stringify(uiSnapshot, null, 2)}`,
    "",
    `export const FACTORY_SNAPSHOT: FactorySnapshot = ${JSON.stringify(snapshot, null, 2)}`,
    ""
  ].join("\n"),
  "utf8"
)

// Write the same untrusted checkout audit and llms.txt as Vite publicDir assets.
// These three files are generated and ignored too.
const publicDir = join(repoRoot, "app", "public")
mkdirSync(publicDir, { recursive: true })
writeFileSync(join(publicDir, "lighthouse-audit.html"), renderLighthouseHtml(audit), "utf8")
writeFileSync(join(publicDir, "lighthouse-audit.json"), `${JSON.stringify(audit, null, 2)}\n`, "utf8")
if (existsSync(join(repoRoot, "wiki", "llms.txt"))) {
  writeFileSync(join(publicDir, "llms.txt"), readFileSync(join(repoRoot, "wiki", "llms.txt"), "utf8"), "utf8")
}

console.log(
  `Generated Factory UI snapshot (${audit.policy.provenanceBadge}): ${checkout.repository} @ ${checkout.commitSha}, overall ${audit.overallScore}/100, ${wiki.pages.length} wiki pages, ${historySeq.snapshot().commits.length} mythical commits`
)
