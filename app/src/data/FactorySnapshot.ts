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

/** Each live board collection shows a window of recent records. */
export const FACTORY_LIST_LIMIT = 200

export interface SkillDocument {
  readonly name: string
  readonly path: string
  readonly markdown: string
}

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
  readonly skills: ReadonlyArray<SkillDocument>
  readonly personOnlyActions: ReadonlyArray<PersonOnlyAction>
  readonly rootInputTracing: ReadonlyArray<RootInputTraceRow>
}

/** The snapshot the browser ships: everything except the fields no view reads. */
export type UiFactorySnapshot = Omit<
  FactorySnapshot,
  "untrustedAudit" | "storeStats" | "runs" | "skills" | "rootInputTracing"
>
