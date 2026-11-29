// Static, tracked shape of the Factory UI snapshot.
//
// The data itself is not tracked. `bun run snapshot:generate` writes it to
// `generatedSnapshot.ts` beside this file from the checkout it runs in, and
// that module is ignored by version control. A tracked snapshot would change
// the working copy every time it was regenerated, so the next audit would
// report a different, dirty revision.
import type { BackpressureAuditReport } from "../../../src/audit/AuditEngine.ts"
import type { ChangesetRecord, FactoryRunRecord, IssueRecord, PullRequestRecord, TodoItem } from "../../../src/factory/FactoryState.ts"
import type { HistoryExportManifest, MythicalHistorySnapshot } from "../../../src/history/MythicalHistory.ts"
import type { McpToolDefinition } from "../../../src/mcp/McpServer.ts"
import type { ArtifactMetadata, StoreStats } from "../../../src/store/ObjectStore.ts"
import type { PersonOnlyAction, RootInputTraceRow } from "../../../src/trust/ExecutionTrust.ts"
import type { WikiGraph } from "../../../src/wiki/WikiEngine.ts"

export interface FactorySnapshot {
  readonly generatedAt: string
  readonly repository: string
  readonly commitSha: string
  readonly cloudUrl: string
  readonly githubUrl: string
  readonly docsUrl: string
  readonly mcpEndpoint: string
  readonly objectStoreEndpoint: string
  /** Untrusted audit of the checkout the generator ran in. */
  readonly audit: BackpressureAuditReport
  /** Same report as `audit`; kept as a separate key for existing readers. */
  readonly untrustedAudit: BackpressureAuditReport
  /** Illustrative fixture (`isExample: true`). Never evidence about this checkout. */
  readonly exampleTrustedAudit: BackpressureAuditReport
  readonly storeStats: StoreStats
  readonly artifacts: ReadonlyArray<ArtifactMetadata>
  readonly todos: ReadonlyArray<TodoItem>
  readonly issues: ReadonlyArray<IssueRecord>
  readonly pulls: ReadonlyArray<PullRequestRecord>
  readonly changesets: ReadonlyArray<ChangesetRecord>
  readonly runs: ReadonlyArray<FactoryRunRecord>
  readonly wiki: WikiGraph
  readonly history: MythicalHistorySnapshot
  readonly historyManifest: HistoryExportManifest
  readonly mcpTools: ReadonlyArray<McpToolDefinition>
  readonly personOnlyActions: ReadonlyArray<PersonOnlyAction>
  readonly rootInputTracing: ReadonlyArray<RootInputTraceRow>
}

/**
 * The line that precedes the JSON payload in `generatedSnapshot.ts`. Modules
 * written before the interface moved here declared the interface inline and
 * used the same line, so one reader handles both layouts.
 */
export const FACTORY_SNAPSHOT_MARKER = "export const FACTORY_SNAPSHOT: FactorySnapshot = "

/**
 * Reads the snapshot payload out of the text of a generated module, old or new
 * layout. Returns null when the text holds no snapshot. Unknown keys, such as
 * the retired `untrustedCanBypass` on trust-boundary rows, are kept as written.
 */
export function parseGeneratedSnapshotModule(moduleText: string): FactorySnapshot | null {
  const start = moduleText.indexOf(FACTORY_SNAPSHOT_MARKER)
  if (start === -1) return null
  try {
    const parsed: unknown = JSON.parse(moduleText.slice(start + FACTORY_SNAPSHOT_MARKER.length))
    return typeof parsed === "object" && parsed !== null ? (parsed as FactorySnapshot) : null
  } catch {
    return null
  }
}
