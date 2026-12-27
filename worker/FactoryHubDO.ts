import { checkWorkerInput } from "../src/mcp/WorkerLimits.ts"
import { searchHistory } from "../src/history/Search.ts"
import { FACTORY_LIST_LIMIT as MAX_DO_HYDRATE_ROWS } from "../app/src/data/FactorySnapshot.ts"
import { FACTORY_SNAPSHOT } from "../app/src/data/generatedSnapshot.ts"

export interface SqlCursorLike {
  toArray(): Array<Record<string, unknown>>
  readonly rowsWritten?: number
}

export interface SqlStorageLike {
  exec(query: string, ...bindings: ReadonlyArray<unknown>): SqlCursorLike
}

export interface DurableStateLike {
  readonly storage: {
    readonly sql?: SqlStorageLike
    transactionSync?<T>(closure: () => T): T
  }
}

export interface OneTimeTokenRecord {
  readonly id: string
  readonly digest: string
  readonly subject: string
  readonly trustTier: "trusted:maintainer" | "trusted:sandbox" | "untrusted:community"
  readonly scopes: ReadonlyArray<string>
  readonly pkceChallenge: string | null
  readonly expiresAt: string
  redeemedAt: string | null
  revokedAt: string | null
}

export interface LeaseRecord {
  readonly leaseId: string
  readonly digest: string
  readonly subject: string
  readonly trustTier: "trusted:maintainer" | "trusted:sandbox" | "untrusted:community"
  readonly scopes: ReadonlyArray<string>
  readonly expiresAt: string
  revokedAt: string | null
}

const PERSON_ONLY = new Set<string>(FACTORY_SNAPSHOT.personOnlyActions)

const ALL_ALLOWED_SCOPES = new Set<string>([
  "mcp:read",
  "mcp:write",
  "cache:read",
  "cache:write",
  "artifact:read",
  "artifact:write:trusted",
  "artifact:write:untrusted",
  "todo:draft",
  "issue:create",
  "issue:comment",
  "pr:draft",
  "changeset:propose",
  "audit:run",
  "gate:satisfy"
])

const UNTRUSTED_SCOPES = new Set<string>([
  "mcp:read",
  "cache:read",
  "artifact:read",
  "artifact:write:untrusted",
  "todo:draft",
  "issue:create",
  "issue:comment",
  "pr:draft",
  "changeset:propose",
  "audit:run"
])

const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/
const MAX_DO_ARTIFACT_BYTES = 64 * 1024 // 64 KiB cap per artifact in DO SQLite
const MAX_DO_UNTRUSTED_ARTIFACTS = 50
const MAX_DO_UNTRUSTED_TOTAL_BYTES = 512 * 1024 // 512 KiB cumulative cap for untrusted blobs

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

export async function webSha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? new TextEncoder().encode(input) : input
  const copy = new Uint8Array(data.byteLength)
  copy.set(data)
  const buf = await crypto.subtle.digest("SHA-256", copy)
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("")
}

export async function webPkceS256(verifier: string): Promise<string> {
  const bytes = new TextEncoder().encode(verifier)
  const buf = await crypto.subtle.digest("SHA-256", bytes)
  let bin = ""
  for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function randomHex(byteLen: number): string {
  const arr = new Uint8Array(byteLen)
  crypto.getRandomValues(arr)
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("")
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function json(body: unknown, status = 200): Response {
  // Pass only the server's code to the edge, without cloning or parsing tool responses.
  const rpcError = isPlainObject(body) && body.jsonrpc === "2.0" && isPlainObject(body.error) ? body.error : null
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      ...(typeof rpcError?.code === "number" ? { "x-factory-rpc-error": String(rpcError.code) } : {}),
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  })
}

async function parseJsonObject(request: Request): Promise<{ readonly ok: true; readonly data: Record<string, unknown> } | { readonly ok: false }> {
  try {
    const parsed: unknown = await request.json()
    if (!isPlainObject(parsed)) return { ok: false }
    return { ok: true, data: parsed }
  } catch {
    return { ok: false }
  }
}

/**
 * Durable Object holding live Cloud MCP state, single-use smo_ token digests,
 * active session leases, shared object store artifacts, and waitlist requests.
 * Persists every collection to ctx.storage.sql when running in Cloudflare Workers
 * and falls back to in-memory maps in unit tests.
 */
export class FactoryHubDO {
  private readonly storage: DurableStateLike["storage"]
  private readonly sql?: SqlStorageLike
  private readonly tokens = new Map<string, OneTimeTokenRecord>()
  private readonly leases = new Map<string, LeaseRecord>()
  private todos = [...FACTORY_SNAPSHOT.todos]
  private issues = FACTORY_SNAPSHOT.issues.map((i) => ({ ...i, comments: [...i.comments] }))
  private changesets = [...FACTORY_SNAPSHOT.changesets]
  private pulls = [...FACTORY_SNAPSHOT.pulls]
  private artifacts = [...FACTORY_SNAPSHOT.artifacts]
  private readonly artifactBlobs = new Map<string, string>()
  private readonly waitlist = new Map<string, string>()
  private initialized = false

  constructor(ctx: DurableStateLike) {
    this.storage = ctx.storage
    this.sql = ctx.storage.sql
  }

  private runAtomic<T>(fn: () => T): T {
    if (this.storage.transactionSync) {
      return this.storage.transactionSync(fn)
    }
    if (!this.sql) return fn()
    // Standalone SQLite adapters lack the Durable Object transaction wrapper.
    this.sql.exec("BEGIN IMMEDIATE")
    try {
      const result = fn()
      this.sql.exec("COMMIT")
      return result
    } catch (error) {
      this.sql.exec("ROLLBACK")
      throw error
    }
  }

  private ensureSchema(): void {
    if (this.initialized || !this.sql) return
    this.runAtomic(() => this.initializeStorage())
    this.initialized = true
  }

  private initializeStorage(): void {
    if (!this.sql) return
    this.waitlist.clear()

    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS one_time_tokens (
        digest TEXT PRIMARY KEY,
        id TEXT NOT NULL,
        subject TEXT NOT NULL,
        trust_tier TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        pkce_challenge TEXT,
        expires_at TEXT NOT NULL,
        redeemed_at TEXT,
        revoked_at TEXT
      );
    `)
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_leases (
        digest TEXT PRIMARY KEY,
        lease_id TEXT NOT NULL,
        subject TEXT NOT NULL,
        trust_tier TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT
      );
    `)
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS waitlist_requests (
        repo TEXT PRIMARY KEY,
        created_at TEXT NOT NULL
      );
    `)
    // Idempotent v1 -> v2 schema migration for already-provisioned Durable Objects.
    this.sql.exec(`
      DELETE FROM waitlist_requests
      WHERE rowid NOT IN (
        SELECT MIN(rowid) FROM waitlist_requests GROUP BY lower(repo)
      );
    `)
    this.sql.exec(`
      UPDATE waitlist_requests SET repo = lower(repo) WHERE repo != lower(repo);
    `)
    this.sql.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_repo_unique ON waitlist_requests (repo);
    `)
    for (const row of this.sql.exec(`SELECT repo, created_at FROM waitlist_requests`).toArray()) {
      this.waitlist.set(String(row.repo).toLowerCase(), String(row.created_at))
    }
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS factory_todos (
        id TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        data_json TEXT NOT NULL
      );
    `)
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS factory_issues (
        number INTEGER PRIMARY KEY,
        data_json TEXT NOT NULL
      );
    `)
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS factory_changesets (
        id TEXT PRIMARY KEY,
        stack_position INTEGER NOT NULL,
        data_json TEXT NOT NULL
      );
    `)
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS factory_pulls (
        number INTEGER PRIMARY KEY,
        data_json TEXT NOT NULL
      );
    `)
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS factory_artifacts (
        key TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        meta_json TEXT NOT NULL,
        content TEXT
      );
    `)

    // Hydrate or seed durable collections so hibernation loses zero state.
    const todoRows = this.sql.exec(`SELECT data_json FROM factory_todos ORDER BY seq DESC LIMIT ?`, MAX_DO_HYDRATE_ROWS).toArray()
    if (todoRows.length === 0) {
      let seq = 1
      for (const item of [...FACTORY_SNAPSHOT.todos].reverse()) {
        this.sql.exec(
          `INSERT OR IGNORE INTO factory_todos (id, seq, data_json) VALUES (?, ?, ?)`,
          item.id,
          seq++,
          JSON.stringify(item)
        )
      }
    } else {
      this.todos = todoRows.map((r) => JSON.parse(String(r.data_json)))
    }

    const issueRows = this.sql.exec(`SELECT data_json FROM factory_issues ORDER BY number DESC LIMIT ?`, MAX_DO_HYDRATE_ROWS).toArray()
    if (issueRows.length === 0) {
      for (const item of FACTORY_SNAPSHOT.issues) {
        this.sql.exec(
          `INSERT OR IGNORE INTO factory_issues (number, data_json) VALUES (?, ?)`,
          item.number,
          JSON.stringify(item)
        )
      }
    } else {
      this.issues = issueRows.map((r) => JSON.parse(String(r.data_json)))
    }

    // Load the newest rows, then restore stack order so the last entry is the top of the stack.
    const csRows = this.sql
      .exec(`SELECT data_json FROM factory_changesets ORDER BY stack_position DESC LIMIT ?`, MAX_DO_HYDRATE_ROWS)
      .toArray()
      .reverse()
    if (csRows.length === 0) {
      for (const item of FACTORY_SNAPSHOT.changesets) {
        this.sql.exec(
          `INSERT OR IGNORE INTO factory_changesets (id, stack_position, data_json) VALUES (?, ?, ?)`,
          item.id,
          item.stackPosition,
          JSON.stringify(item)
        )
      }
    } else {
      this.changesets = csRows.map((r) => JSON.parse(String(r.data_json)))
    }

    const pullRows = this.sql.exec(`SELECT data_json FROM factory_pulls ORDER BY number DESC LIMIT ?`, MAX_DO_HYDRATE_ROWS).toArray()
    if (pullRows.length === 0) {
      for (const item of FACTORY_SNAPSHOT.pulls) {
        this.sql.exec(
          `INSERT OR IGNORE INTO factory_pulls (number, data_json) VALUES (?, ?)`,
          item.number,
          JSON.stringify(item)
        )
      }
    } else {
      this.pulls = pullRows.map((r) => JSON.parse(String(r.data_json)))
    }

    // Hydrate metadata only (never load artifact payload bodies into DO RAM on startup).
    const artRows = this.sql.exec(`SELECT key, meta_json FROM factory_artifacts ORDER BY created_at DESC, rowid DESC LIMIT ?`, MAX_DO_HYDRATE_ROWS).toArray()
    if (artRows.length === 0) {
      for (const item of FACTORY_SNAPSHOT.artifacts) {
        this.sql.exec(
          `INSERT OR IGNORE INTO factory_artifacts (key, created_at, meta_json, content) VALUES (?, ?, ?, ?)`,
          item.key,
          item.createdAt,
          JSON.stringify(item),
          null
        )
      }
    } else {
      this.artifacts = artRows.map((r) => JSON.parse(String(r.meta_json)))
    }
  }

  private pruneExpired(): void {
    const nowIso = new Date().toISOString()
    const expiredTokenCutoff = new Date(Date.now() - 3_600_000).toISOString()
    const nowMs = Date.now()
    for (const [digest, lease] of this.leases.entries()) {
      if (lease.revokedAt !== null || nowMs >= Date.parse(lease.expiresAt)) {
        this.leases.delete(digest)
      }
    }
    for (const [digest, tok] of this.tokens.entries()) {
      if (nowMs >= Date.parse(tok.expiresAt) + 3_600_000) {
        this.tokens.delete(digest)
      }
    }
    if (this.sql) {
      this.sql.exec(`DELETE FROM session_leases WHERE expires_at <= ? OR revoked_at IS NOT NULL`, nowIso)
      this.sql.exec(`DELETE FROM one_time_tokens WHERE expires_at <= ?`, expiredTokenCutoff)
    }
  }

  private saveToken(rec: OneTimeTokenRecord): void {
    if (!this.sql) this.tokens.set(rec.digest, rec)
    if (this.sql) {
      this.sql.exec(
        `INSERT OR REPLACE INTO one_time_tokens (digest, id, subject, trust_tier, scopes_json, pkce_challenge, expires_at, redeemed_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        rec.digest,
        rec.id,
        rec.subject,
        rec.trustTier,
        JSON.stringify(rec.scopes),
        rec.pkceChallenge,
        rec.expiresAt,
        rec.redeemedAt,
        rec.revokedAt
      )
    }
  }

  private loadTokenFresh(digest: string): OneTimeTokenRecord | null {
    if (this.sql) {
      const rows = this.sql.exec(`SELECT * FROM one_time_tokens WHERE digest = ?`, digest).toArray()
      const row = rows[0]
      if (!row) return null
      const rec: OneTimeTokenRecord = {
        id: String(row.id),
        digest: String(row.digest),
        subject: String(row.subject),
        trustTier: String(row.trust_tier) as OneTimeTokenRecord["trustTier"],
        scopes: JSON.parse(String(row.scopes_json)) as string[],
        pkceChallenge: row.pkce_challenge ? String(row.pkce_challenge) : null,
        expiresAt: String(row.expires_at),
        redeemedAt: row.redeemed_at ? String(row.redeemed_at) : null,
        revokedAt: row.revoked_at ? String(row.revoked_at) : null
      }
      return rec
    }
    return this.tokens.get(digest) ?? null
  }

  private loadLease(digest: string): LeaseRecord | null {
    if (this.sql) {
      const rows = this.sql.exec(`SELECT * FROM session_leases WHERE digest = ?`, digest).toArray()
      const row = rows[0]
      if (!row) return null
      const lease: LeaseRecord = {
        leaseId: String(row.lease_id),
        digest: String(row.digest),
        subject: String(row.subject),
        trustTier: String(row.trust_tier) as LeaseRecord["trustTier"],
        scopes: JSON.parse(String(row.scopes_json)) as string[],
        expiresAt: String(row.expires_at),
        revokedAt: row.revoked_at ? String(row.revoked_at) : null
      }
      return lease
    }
    return this.leases.get(digest) ?? null
  }

  private getWaitlistCount(): number {
    if (this.sql) {
      const rows = this.sql.exec(`SELECT COUNT(*) AS cnt FROM waitlist_requests`).toArray()
      return Number(rows[0]?.cnt ?? 0)
    }
    return this.waitlist.size
  }

  private findIssue(number: number): (typeof this.issues)[number] | undefined {
    if (!Number.isSafeInteger(number)) return undefined
    if (!this.sql) return this.issues.find((issue) => issue.number === number)
    const row = this.sql.exec("SELECT data_json FROM factory_issues WHERE number = ?", number).toArray()[0]
    return row ? JSON.parse(String(row.data_json)) : undefined
  }

  private nextTodoSeq(): number {
    if (this.sql) {
      const row = this.sql.exec("SELECT MAX(seq) AS seq, MAX(CAST(substr(id, 6) AS INTEGER)) AS suffix FROM factory_todos").toArray()[0]
      return 1 + Math.max(Number(row?.seq ?? 0), Number(row?.suffix ?? 0))
    }
    let maxNum = 0
    for (const t of this.todos) {
      const m = /^todo-(\d+)$/.exec(t.id)
      if (m) maxNum = Math.max(maxNum, Number(m[1]))
    }
    return maxNum + 1
  }

  private nextIssueNumber(): number {
    if (this.sql) {
      const row = this.sql.exec("SELECT MAX(number) AS n FROM factory_issues").toArray()[0]
      return Math.max(0, Number(row?.n ?? 0)) + 1
    }
    let maxNum = 0
    for (const i of this.issues) {
      maxNum = Math.max(maxNum, i.number)
    }
    return maxNum + 1
  }

  private stackTip() {
    if (!this.sql) return this.changesets.at(-1)
    const row = this.sql.exec("SELECT id, stack_position FROM factory_changesets ORDER BY stack_position DESC LIMIT 1").toArray()[0]
    return row ? { id: String(row.id), stackPosition: Number(row.stack_position) } : undefined
  }

  private nextPrNumber(): number {
    if (this.sql) {
      const row = this.sql.exec("SELECT MAX(number) AS n FROM factory_pulls").toArray()[0]
      return Math.max(100, Number(row?.n ?? 0)) + 1
    }
    let maxNum = 100
    for (const p of this.pulls) {
      maxNum = Math.max(maxNum, p.number)
    }
    return maxNum + 1
  }

  async fetch(request: Request): Promise<Response> {
    try {
      this.ensureSchema()
      const url = new URL(request.url)
      if (request.method === "GET" && url.pathname === "/api/ready") {
        // Resolve every required table and column even on warm instances. Each
        // EXISTS reads at most one row and returns no stored values.
        const row = this.sql?.exec(`
          SELECT 1 AS ready,
            EXISTS(SELECT digest, id, subject, trust_tier, scopes_json, pkce_challenge, expires_at, redeemed_at, revoked_at FROM one_time_tokens),
            EXISTS(SELECT digest, lease_id, subject, trust_tier, scopes_json, expires_at, revoked_at FROM session_leases),
            EXISTS(SELECT repo, created_at FROM waitlist_requests),
            EXISTS(SELECT id, seq, data_json FROM factory_todos),
            EXISTS(SELECT number, data_json FROM factory_issues),
            EXISTS(SELECT id, stack_position, data_json FROM factory_changesets),
            EXISTS(SELECT number, data_json FROM factory_pulls),
            EXISTS(SELECT key, created_at, meta_json, content FROM factory_artifacts)
        `).toArray()[0]
        return new Response(null, { status: row?.ready === 1 ? 204 : 503 })
      }
      return await this.dispatch(request, url)
    } catch {
      // Never let exceptions containing SQL, bindings or stored values cross the object boundary.
      return json({ error: "hub_unavailable" }, 503)
    }
  }

  private async dispatch(request: Request, url: URL): Promise<Response> {

    if (request.method === "GET" && url.pathname === "/api/factory") {
      // Never expose private artifact metadata on the anonymous public endpoint.
      const publicArtifacts = this.artifacts.filter((a) => a.visibility === "public")
      return json({
        repository: FACTORY_SNAPSHOT.repository,
        todos: this.todos,
        issues: this.issues,
        changesets: this.changesets,
        pulls: this.pulls,
        artifacts: publicArtifacts,
        waitlistCount: this.getWaitlistCount()
      })
    }

    if (request.method === "POST" && url.pathname === "/api/waitlist") {
      const parsed = await parseJsonObject(request)
      if (!parsed.ok) {
        return json({ error: "invalid_json" }, 400)
      }
      const repo = typeof parsed.data.repo === "string" ? parsed.data.repo.trim().toLowerCase() : ""
      if (repo.length > 140 || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(repo)) {
        return json({ error: "invalid_repo", message: "Expected owner/repo format" }, 400)
      }
      const createdAt = new Date().toISOString()
      const existed = this.waitlist.has(repo)
      if (this.sql) {
        this.sql.exec(
          `INSERT OR IGNORE INTO waitlist_requests (repo, created_at) VALUES (?, ?)`,
          repo,
          createdAt
        )
      }
      this.waitlist.set(repo, this.waitlist.get(repo) ?? createdAt)
      return json(
        {
          ok: true,
          repo,
          createdAt: this.waitlist.get(repo) ?? createdAt,
          deduplicated: existed,
          waitlistCount: this.getWaitlistCount()
        },
        existed ? 200 : 201
      )
    }

    if (request.method === "POST" && url.pathname === "/smithersai/smithers-ci/mcp/mint") {
      const parsed = await parseJsonObject(request)
      if (!parsed.ok) {
        return json({ error: "invalid_json" }, 400)
      }
      const body = parsed.data

      // Only requests bearing X-Smithers-Control-Plane=verified from the edge worker
      // can mint trusted tiers; all public requests cap strictly at untrusted:community.
      const isControlPlane = request.headers.get("x-smithers-control-plane") === "verified"
      const requestedTier = typeof body.trustTier === "string" ? body.trustTier : "untrusted:community"
      const effectiveTier: OneTimeTokenRecord["trustTier"] =
        isControlPlane && (requestedTier === "trusted:sandbox" || requestedTier === "trusted:maintainer")
          ? requestedTier
          : "untrusted:community"

      let pkceChallenge: string | null = null
      if (body.pkceChallenge !== undefined && body.pkceChallenge !== null) {
        if (typeof body.pkceChallenge !== "string" || !PKCE_CHALLENGE_RE.test(body.pkceChallenge.trim())) {
          return json(
            { error: "invalid_pkce_challenge", message: "pkceChallenge must be a 43-char base64url S256 digest" },
            400
          )
        }
        pkceChallenge = body.pkceChallenge.trim()
      }

      const requestedScopes = Array.isArray(body.scopes)
        ? body.scopes.slice(0, 32)
        : ["mcp:read", "cache:read", "artifact:write:untrusted", "todo:draft", "issue:create", "audit:run"]

      const granted: string[] = []
      const stripped: string[] = []
      const seen = new Set<string>()
      for (const s of requestedScopes) {
        if (typeof s !== "string") continue
        const clean = s.trim()
        if (!clean || seen.has(clean)) continue
        seen.add(clean)
        if (PERSON_ONLY.has(clean) || !ALL_ALLOWED_SCOPES.has(clean)) {
          stripped.push(clean)
        } else if (effectiveTier === "untrusted:community" && !UNTRUSTED_SCOPES.has(clean)) {
          stripped.push(clean)
        } else {
          granted.push(clean)
        }
      }

      if (granted.length === 0) {
        return json({ error: "no_permitted_scopes", stripped }, 400)
      }

      const rawTtl = body.ttlSeconds === undefined ? 300 : Number(body.ttlSeconds)
      if (!Number.isFinite(rawTtl)) {
        return json({ error: "invalid_ttl" }, 400)
      }
      const ttlSeconds = Math.min(Math.max(Math.floor(rawTtl), 30), 3600)
      const rawSubject = typeof body.subject === "string" ? body.subject.trim() : "agent:community"
      const subject = rawSubject.replace(/[\s\u0000-\u001f]/g, "-").slice(0, 100) || "agent:community"

      const rawToken = `smo_${randomHex(32)}`
      const digest = await webSha256Hex(rawToken)
      const rec: OneTimeTokenRecord = {
        id: `ott_${randomHex(8)}`,
        digest,
        subject,
        trustTier: effectiveTier,
        scopes: Object.freeze([...granted]),
        pkceChallenge,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
        redeemedAt: null,
        revokedAt: null
      }

      this.pruneExpired()
      this.saveToken(rec)

      return json(
        {
          ok: true,
          id: rec.id,
          token: rawToken,
          trustTier: rec.trustTier,
          scopes: rec.scopes,
          strippedScopes: stripped,
          singleUse: true,
          pkceRequired: pkceChallenge !== null,
          expiresAt: rec.expiresAt
        },
        201
      )
    }

    if (request.method === "POST" && url.pathname === "/smithersai/smithers-ci/mcp/exchange") {
      const parsed = await parseJsonObject(request)
      if (!parsed.ok) {
        return json({ error: "invalid_json" }, 400)
      }
      const body = parsed.data

      const rawToken = typeof body.token === "string" ? body.token.trim() : ""
      if (!/^smo_[0-9a-f]{64}$/.test(rawToken)) {
        return json({ ok: false, code: "invalid_format", message: "Expected smo_<64hex> token" }, 401)
      }

      const rawVerifier = typeof body.pkceVerifier === "string" ? body.pkceVerifier : null

      // Precompute ALL async crypto BEFORE entering the atomic synchronous critical section.
      const digest = await webSha256Hex(rawToken)
      const computedPkce =
        rawVerifier !== null && PKCE_VERIFIER_RE.test(rawVerifier)
          ? await webPkceS256(rawVerifier)
          : null
      const rawLease = `sms_${randomHex(32)}`
      const leaseDigest = await webSha256Hex(rawLease)
      const leaseId = `lease_${randomHex(8)}`

      type ExchangeOutcome =
        | { readonly ok: true; readonly lease: LeaseRecord }
        | { readonly ok: false; readonly code: string; readonly message: string }

      const outcome: ExchangeOutcome = this.runAtomic(() => {
        const nowMs = Date.now()
        const nowIso = new Date(nowMs).toISOString()
        const rec = this.loadTokenFresh(digest)
        if (!rec || !constantTimeEqual(rec.digest, digest)) {
          return { ok: false, code: "not_found", message: "Unknown one-time token" }
        }
        if (rec.revokedAt !== null) {
          return { ok: false, code: "revoked", message: "Token revoked" }
        }
        if (rec.redeemedAt !== null) {
          return { ok: false, code: "already_redeemed", message: "One-time token already burned" }
        }
        if (nowMs >= Date.parse(rec.expiresAt)) {
          return { ok: false, code: "expired", message: "One-time token expired" }
        }
        if (rec.pkceChallenge) {
          if (!computedPkce || !constantTimeEqual(computedPkce, rec.pkceChallenge)) {
            return { ok: false, code: "pkce_mismatch", message: "PKCE S256 verification failed" }
          }
        }

        // Conditional compare-and-set burn in SQLite + lease insert in the SAME transaction.
        if (this.sql) {
          const updated = this.sql.exec(
            `UPDATE one_time_tokens
             SET redeemed_at = ?
             WHERE digest = ? AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
            nowIso,
            digest,
            nowIso
          )
          const rowsWritten =
            typeof updated.rowsWritten === "number"
              ? updated.rowsWritten
              : Number(this.sql.exec(`SELECT changes() AS changed`).toArray()[0]?.changed ?? 0)
          if (rowsWritten !== 1) {
            return { ok: false, code: "already_redeemed", message: "One-time token already burned" }
          }
        }

        if (!this.sql) rec.redeemedAt = nowIso

        const lease: LeaseRecord = {
          leaseId,
          digest: leaseDigest,
          subject: rec.subject,
          trustTier: rec.trustTier,
          scopes: Object.freeze([...rec.scopes]),
          expiresAt: new Date(nowMs + 3600_000).toISOString(),
          revokedAt: null
        }

        if (this.sql) {
          this.sql.exec(
            `INSERT INTO session_leases (digest, lease_id, subject, trust_tier, scopes_json, expires_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            lease.digest,
            lease.leaseId,
            lease.subject,
            lease.trustTier,
            JSON.stringify(lease.scopes),
            lease.expiresAt,
            lease.revokedAt
          )
        }
        if (!this.sql) this.leases.set(lease.digest, lease)
        return { ok: true, lease }
      })

      if (!outcome.ok) {
        return json({ ok: false, code: outcome.code, message: outcome.message }, 401)
      }

      return json({
        ok: true,
        leaseId: outcome.lease.leaseId,
        leaseToken: rawLease,
        trustTier: outcome.lease.trustTier,
        scopes: outcome.lease.scopes,
        expiresAt: outcome.lease.expiresAt
      })
    }

    if (
      request.method === "POST" &&
      (url.pathname === "/mcp" || url.pathname === "/smithersai/smithers-ci/mcp")
    ) {
      return this.handleMcp(request, url.origin)
    }

    return json({ error: "not_found" }, 404)
  }

  private async verifyAuth(
    request: Request
  ): Promise<{ readonly ok: true; readonly lease: LeaseRecord | null } | { readonly ok: false }> {
    const auth = request.headers.get("authorization")
    if (!auth) return { ok: true, lease: null }
    if (!auth.startsWith("Bearer ")) return { ok: false }
    const token = auth.slice("Bearer ".length).trim()
    if (!/^sms_[0-9a-f]{64}$/.test(token)) return { ok: false }
    const digest = await webSha256Hex(token)
    const lease = this.loadLease(digest)
    if (!lease || !constantTimeEqual(lease.digest, digest)) return { ok: false }
    if (lease.revokedAt !== null || Date.now() >= Date.parse(lease.expiresAt)) return { ok: false }
    return { ok: true, lease }
  }

  private async handleMcp(request: Request, origin: string): Promise<Response> {
    const parsed = await parseJsonObject(request)
    if (!parsed.ok) {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON object" } }, 400)
    }
    const payload = parsed.data

    if (payload.jsonrpc === "2.0" && typeof payload.method === "string" && !("id" in payload)) {
      return new Response(null, { status: 202 })
    }
    const rawId = payload.id
    const id = typeof rawId === "string" || typeof rawId === "number" ? rawId : null
    const authRes = await this.verifyAuth(request)
    if (!authRes.ok) {
      return json({ jsonrpc: "2.0", id, error: { code: -32001, message: "Invalid or expired MCP lease" } }, 401)
    }
    const lease = authRes.lease

    if (payload.method === "ping") return json({ jsonrpc: "2.0", id, result: {} })

    if (payload.method === "initialize") {
      return json({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-11-25",
          serverInfo: { name: "smithers-ci-cloud-mcp", version: "1.0.0-rc.20" },
          capabilities: { tools: { listChanged: false } }
        }
      })
    }

    if (payload.method === "tools/list") {
      return json({
        jsonrpc: "2.0",
        id,
        result: {
          tools: FACTORY_SNAPSHOT.mcpTools.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema
          }))
        }
      })
    }

    if (payload.method === "tools/call") {
      const params = isPlainObject(payload.params) ? payload.params : {}
      const name = typeof params.name === "string" ? params.name : ""
      const args = isPlainObject(params.arguments) ? params.arguments : {}

      if (PERSON_ONLY.has(name)) {
        return json({
          jsonrpc: "2.0",
          id,
          error: { code: -32003, message: `Action ${name} is person_only and cannot be executed via MCP` }
        })
      }

      const def = FACTORY_SNAPSHOT.mcpTools.find((t) => t.name === name)
      if (!def) {
        return json({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } })
      }

      if (def.requiredScope !== null) {
        const hasScope =
          lease !== null &&
          (lease.scopes.includes(def.requiredScope) ||
            (def.requiredScope === "artifact:write:untrusted" && lease.scopes.includes("artifact:write:trusted")))
        if (!hasScope) {
          return json({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32002,
              message: `Tool ${name} requires scope ${def.requiredScope}. Exchange a one-time smo_ token at ${origin}/smithersai/smithers-ci/mcp/exchange.`
            }
          })
        }
      }

      const rawActor = lease ? lease.subject.replace(/^(?:agent|sandbox):/, "") : "public"
      const actor = `${rawActor} (agent)`
      const trustTier = lease?.trustTier ?? "untrusted:community"
      const trusted = trustTier !== "untrusted:community"

      const invalid = checkWorkerInput(name, args)
      if (invalid) return json({ jsonrpc: "2.0", id, error: { code: -32602, message: invalid } })
      let output: unknown
      switch (name) {
        case "todos_list":
          output = { todos: this.todos }
          break
        case "todo_draft": {
          const title = typeof args.title === "string" ? args.title.trim() : ""
          const body = typeof args.body === "string" ? args.body : ""
          if (title.length < 3) {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "TODO title must be at least 3 characters" } })
          }
          const item = this.runAtomic(() => {
            const seq = this.nextTodoSeq()
            const item = {
              id: `todo-${seq}`,
              title,
              body,
              status: "draft" as const,
              priority:
                args.priority === "P0"
                  ? ("P0" as const)
                  : args.priority === "P2"
                    ? ("P2" as const)
                    : ("P1" as const),
              author: actor,
              visibility: "public" as const,
              linkedIssue: typeof args.linkedIssue === "number" && Number.isFinite(args.linkedIssue) ? args.linkedIssue : null,
              createdAt: new Date().toISOString()
            }
            if (this.sql) {
              this.sql.exec(
                `INSERT INTO factory_todos (id, seq, data_json) VALUES (?, ?, ?)`,
                item.id,
                seq,
                JSON.stringify(item)
              )
            }
            return item
          })
          this.todos.unshift(item)
          if (this.sql && this.todos.length > MAX_DO_HYDRATE_ROWS) this.todos.pop()
          output = { todo: item }
          break
        }
        case "issues_list":
          output = { issues: this.issues }
          break
        case "issue_get": {
          const num = Number(args.number)
          const found = this.findIssue(num)
          if (!found) {
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: `Issue #${String(args.number)} not found` } })
          }
          output = { issue: found }
          break
        }
        case "issue_create": {
          const title = typeof args.title === "string" ? args.title.trim() : ""
          const body = typeof args.body === "string" ? args.body : ""
          if (title.length < 3) {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Issue title must be at least 3 characters" } })
          }
          const issue = this.runAtomic(() => {
            const num = this.nextIssueNumber()
            const issue = {
              number: num,
              title,
              body,
              state: "open" as const,
              triage: "untriaged" as const,
              author: actor,
              labels: Array.isArray(args.labels)
                ? args.labels
                    .filter((l): l is string => typeof l === "string" && !l.toLowerCase().startsWith("smithers:"))
                    .map((l) => l.trim())
                    .filter(Boolean)
                : [],
              comments: [],
              createdAt: new Date().toISOString()
            }
            if (this.sql) {
              this.sql.exec(
                `INSERT INTO factory_issues (number, data_json) VALUES (?, ?)`,
                issue.number,
                JSON.stringify(issue)
              )
            }
            return issue
          })
          this.issues.unshift(issue)
          if (this.sql && this.issues.length > MAX_DO_HYDRATE_ROWS) this.issues.pop()
          output = { issue }
          break
        }
        case "issue_comment": {
          const num = Number(args.number)
          const body = typeof args.body === "string" ? args.body : ""
          if (!body.trim()) {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Comment body cannot be empty" } })
          }
          const found = this.runAtomic(() => {
            const issue = this.findIssue(num)
            if (!issue) return undefined
            const comment = { author: actor, body, at: new Date().toISOString() }
            const updated = { ...issue, comments: [...issue.comments, comment] }
            this.sql?.exec("UPDATE factory_issues SET data_json = ? WHERE number = ?", JSON.stringify(updated), num)
            return updated
          })
          if (!found) {
            return json({ jsonrpc: "2.0", id, error: { code: -32000, message: `Issue #${String(args.number)} not found` } })
          }
          this.issues = this.issues.map((issue) => issue.number === num ? found : issue)
          output = { issue: found }
          break
        }
        case "artifacts_list": {
          const includePrivate = Boolean(
            lease && lease.trustTier !== "untrusted:community" && lease.scopes.includes("artifact:read")
          )
          const visible = this.artifacts.filter((a) => {
            if (args.trustedOnly === true && !a.trusted) return false
            if (!includePrivate && a.visibility !== "public") return false
            return true
          })
          output = { artifacts: visible }
          break
        }
        case "artifact_put": {
          const artName = typeof args.name === "string" ? args.name.trim() : ""
          if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(artName)) {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid artifact name" } })
          }
          if (typeof args.content !== "string") {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Artifact content must be a string" } })
          }
          const content = args.content
          const contentBytes = new TextEncoder().encode(content).byteLength
          if (contentBytes > MAX_DO_ARTIFACT_BYTES) {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: `Artifact exceeds ${MAX_DO_ARTIFACT_BYTES} bytes` } })
          }
          const sha256 = await webSha256Hex(content)
          // Destination requires BOTH trusted tier AND explicit artifact:write:trusted scope.
          const canWriteTrusted =
            trusted && lease !== null && lease.scopes.includes("artifact:write:trusted")
          const safeActorSlug = rawActor.replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "community"
          const namespace = canWriteTrusted
            ? `trusted/${FACTORY_SNAPSHOT.commitSha}`
            : `untrusted/${safeActorSlug}/${FACTORY_SNAPSHOT.commitSha}`
          const meta = {
            name: artName,
            namespace,
            key: `${namespace}/${artName}`,
            sha256,
            bytes: contentBytes,
            contentType: typeof args.contentType === "string" ? args.contentType : "text/plain",
            visibility: args.visibility === "private" ? ("private" as const) : ("public" as const),
            trustTier: canWriteTrusted ? trustTier : ("untrusted:community" as const),
            trusted: canWriteTrusted,
            actor,
            commitSha: FACTORY_SNAPSHOT.commitSha,
            createdAt: new Date().toISOString()
          }
          const evicted = this.runAtomic(() => {
            const keys = new Set<string>()
            if (!canWriteTrusted) {
              // The list cache can omit old community rows after a restart.
              const previous: typeof this.artifacts = this.sql
                ? this.sql.exec(`SELECT meta_json FROM factory_artifacts
                    WHERE key LIKE 'untrusted/%' AND key != ? ORDER BY created_at DESC, rowid DESC`, meta.key)
                    .toArray().map((row) => JSON.parse(String(row.meta_json)))
                : this.artifacts.filter((a) => !a.trusted && a.key !== meta.key)
              let bytes = meta.bytes
              let count = 1
              for (const entry of previous) {
                if (count >= MAX_DO_UNTRUSTED_ARTIFACTS || bytes + entry.bytes > MAX_DO_UNTRUSTED_TOTAL_BYTES) {
                  keys.add(entry.key)
                } else {
                  bytes += entry.bytes
                  count++
                }
              }
            }
            this.sql?.exec(
              `INSERT OR REPLACE INTO factory_artifacts (key, created_at, meta_json, content) VALUES (?, ?, ?, ?)`,
              meta.key, meta.createdAt, JSON.stringify(meta), content
            )
            for (const key of keys) this.sql?.exec("DELETE FROM factory_artifacts WHERE key = ?", key)
            return keys
          })
          for (const key of evicted) this.artifactBlobs.delete(key)
          if (!this.sql) this.artifactBlobs.set(meta.key, content)
          this.artifacts = [meta, ...this.artifacts.filter((a) => a.key !== meta.key && !evicted.has(a.key))]
          if (this.sql) this.artifacts.length = Math.min(this.artifacts.length, MAX_DO_HYDRATE_ROWS)
          output = { artifact: meta }
          break
        }
        case "cache_stats": {
          const counts = this.sql?.exec(`SELECT COUNT(*) AS total,
            COUNT(CASE WHEN key LIKE 'untrusted/%' THEN 1 END) AS community FROM factory_artifacts`).toArray()[0]
          const untrustedArtifacts = counts ? Number(counts.community) : this.artifacts.filter((a) => !a.trusted).length
          output = {
            stats: {
              ...FACTORY_SNAPSHOT.storeStats,
              trustedArtifacts: Number(counts?.total ?? this.artifacts.length) - untrustedArtifacts,
              untrustedArtifacts
            },
            sources: { artifactCounts: "live", cacheObjectsAndBytes: "build snapshot" }
          }
          break
        }
        case "pulls_list":
          output = { pulls: this.pulls }
          break
        case "pull_draft": {
          const title = typeof args.title === "string" ? args.title.trim() : ""
          const body = typeof args.body === "string" ? args.body : ""
          const branch = typeof args.branch === "string" ? args.branch.trim() : ""
          if (title.length < 3 || !branch) {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "PR title and branch are required" } })
          }
          const pr = this.runAtomic(() => {
            const num = this.nextPrNumber()
            const pr = {
              number: num,
              title,
              body,
              branch,
              baseBranch: typeof args.baseBranch === "string" ? args.baseBranch.trim() : "main",
              headCommitSha: FACTORY_SNAPSHOT.commitSha,
              author: actor,
              authorContributions: trusted ? 10 : 1,
              state: "open" as const,
              changesetIds: Array.isArray(args.changesetIds)
                ? args.changesetIds.filter((c): c is string => typeof c === "string")
                : [],
              trustTier,
              auditScore: 0,
              gateSatisfied: false,
              gateReceipt: null,
              mirrorSyncedToGithub: true,
              createdAt: new Date().toISOString()
            }
            if (this.sql) {
              this.sql.exec(
                `INSERT INTO factory_pulls (number, data_json) VALUES (?, ?)`,
                pr.number,
                JSON.stringify(pr)
              )
            }
            return pr
          })
          this.pulls.unshift(pr)
          if (this.sql && this.pulls.length > MAX_DO_HYDRATE_ROWS) this.pulls.pop()
          output = { pull: pr }
          break
        }
        case "changesets_stack_list":
          output = { changesets: this.changesets }
          break
        case "changeset_propose": {
          const title = typeof args.title === "string" ? args.title.trim() : ""
          const branch = typeof args.branch === "string" ? args.branch.trim() : ""
          const diffSummary = typeof args.diffSummary === "string" ? args.diffSummary : ""
          if (title.length < 3 || !branch) {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Changeset title and branch are required" } })
          }
          const proposed = this.runAtomic(() => {
            const tip = this.stackTip()
            const parentId = tip?.id ?? null
            if (args.parentId !== undefined && args.parentId !== parentId) return null
            const pos = (tip?.stackPosition ?? 0) + 1
            const cs = {
              id: `cs-${String(pos).padStart(2, "0")}`,
              stackPosition: pos,
              parentId,
              branch,
              title,
              commitSha: FACTORY_SNAPSHOT.commitSha,
              author: actor,
              trustTier,
              auditScore: 0,
              gateSatisfied: false,
              gateReceipt: null,
              state: "draft" as const,
              diffSummary,
              updatedAt: new Date().toISOString()
            }
            if (this.sql) {
              // A plain INSERT: a proposal must never replace a stored changeset.
              this.sql.exec(
                `INSERT INTO factory_changesets (id, stack_position, data_json) VALUES (?, ?, ?)`,
                cs.id,
                cs.stackPosition,
                JSON.stringify(cs)
              )
            }
            const stack = this.sql && tip?.id !== this.changesets.at(-1)?.id
              ? this.sql.exec("SELECT data_json FROM factory_changesets ORDER BY stack_position DESC LIMIT ?", MAX_DO_HYDRATE_ROWS)
                  .toArray().reverse().map((row) => JSON.parse(String(row.data_json)))
              : [...this.changesets, cs]
            return { cs, stack }
          })
          if (!proposed) {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Changeset parent must be the current stack tip" } })
          }
          this.changesets = this.sql ? proposed.stack.slice(-MAX_DO_HYDRATE_ROWS) : proposed.stack
          output = { changeset: proposed.cs }
          break
        }
        case "audit_run":
          if (args.storeArtifacts !== undefined && args.storeArtifacts !== false) {
            return json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Snapshot audits do not support storeArtifacts" } })
          }
          output = { report: FACTORY_SNAPSHOT.untrustedAudit, stored: null }
          break
        case "wiki_search": {
          const q = typeof args.query === "string" ? args.query.trim().toLowerCase() : ""
          output = {
            pages: FACTORY_SNAPSHOT.wiki.pages
              .filter(
                (p) =>
                  !q ||
                  p.title.toLowerCase().includes(q) ||
                  p.summary.toLowerCase().includes(q) ||
                  p.markdown.toLowerCase().includes(q)
              )
              .map(({ slug, title, summary, linksOut, backlinks }) => ({ slug, title, summary, linksOut, backlinks }))
          }
          break
        }
        case "wiki_read": {
          const slug = String(args.slug ?? "").trim().toLowerCase()
          const page = FACTORY_SNAPSHOT.wiki.pages.find((p) => p.slug === slug)
          if (!page) return json({ jsonrpc: "2.0", id, error: { code: -32000, message: `Wiki page not found: ${slug}` } })
          output = { page }
          break
        }
        case "mythical_history_outline":
          output = {
            snapshot: FACTORY_SNAPSHOT.history,
            matches: typeof args.query === "string" && args.query ? searchHistory(FACTORY_SNAPSHOT.history.commits, args.query) : undefined,
            manifest: FACTORY_SNAPSHOT.historyManifest
          }
          break
        case "trust_policy_explain":
          output = {
            trustTier,
            trusted,
            personOnlyActions: FACTORY_SNAPSHOT.personOnlyActions,
            rootInputTracing: FACTORY_SNAPSHOT.rootInputTracing
          }
          break
        default:
          return json({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32601,
              message: `Tool ${name} is only available on local filesystem MCP servers (run \`smithers-ci mcp serve\`).`
            }
          })
      }

      return json({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output
        }
      })
    }

    return json({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unsupported method: ${String(payload.method)}` } })
  }
}
