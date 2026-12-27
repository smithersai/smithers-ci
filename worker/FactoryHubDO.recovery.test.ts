import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { FactoryHubDO, type DurableStateLike, webPkceS256 } from "./FactoryHubDO.ts"
import worker, { type WorkerEnv } from "./index.ts"

const ORIGIN = "https://smithers.sh"
const MCP_PATH = "/smithersai/smithers-ci/mcp"
const VERIFIER = "recovery-pkce-verifier-0123456789abcdef0123456789"

const openDatabases: DatabaseSync[] = []

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const db of openDatabases.splice(0)) db.close()
})

/**
 * A Durable Object namespace over a real SQLite engine. Storage outlives `restart()`,
 * which drops every in-memory instance the way hibernation or a deploy does.
 */
function createDurableEdge() {
  const db = new DatabaseSync(":memory:")
  openDatabases.push(db)
  const storage: DurableStateLike["storage"] = {
    sql: {
      exec(query, ...bindings) {
        const rows = db.prepare(query).all(...(bindings as SQLInputValue[]))
        return { toArray: () => rows as Array<Record<string, unknown>> }
      }
    },
    transactionSync(closure) {
      db.exec("BEGIN")
      try {
        const result = closure()
        db.exec("COMMIT")
        return result
      } catch (error) {
        db.exec("ROLLBACK")
        throw error
      }
    }
  }

  let instance: FactoryHubDO | null = null
  const env: WorkerEnv = {
    FACTORY_HUB: {
      idFromName: (name) => name,
      get: () => (instance ??= new FactoryHubDO({ storage }))
    }
  }

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    worker.fetch(
      new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body)
      }),
      env
    )

  return {
    db,
    env,
    storage,
    post,
    async rpc(name: string, args: Record<string, unknown>, leaseToken: string) {
      const res = await post(MCP_PATH,
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        { authorization: `Bearer ${leaseToken}` })
      return await res.json() as { error?: { code: number; message: string } }
    },
    restart() {
      instance = null
    },
    async mint(scopes: string[]): Promise<string> {
      const res = await post(`${MCP_PATH}/mint`, {
        subject: "agent:recovery",
        scopes,
        pkceChallenge: await webPkceS256(VERIFIER)
      })
      expect(res.status).toBe(201)
      return ((await res.json()) as { token: string }).token
    },
    exchange: (token: string) => post(`${MCP_PATH}/exchange`, { token, pkceVerifier: VERIFIER }),
    async call<T>(name: string, args: Record<string, unknown>, leaseToken?: string): Promise<T> {
      const res = await post(
        MCP_PATH,
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        leaseToken ? { authorization: `Bearer ${leaseToken}` } : {}
      )
      const payload = (await res.json()) as { result?: { structuredContent: T }; error?: unknown }
      expect(payload.error, `${name} failed`).toBeUndefined()
      return payload.result!.structuredContent
    }
  }
}

describe("Factory diagnostics", () => {
  const ready = (env: WorkerEnv, method = "GET") =>
    worker.fetch(new Request(`${ORIGIN}/api/ready`, { method }), env)

  it("keeps liveness independent and fails closed without bound SQLite", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await worker.fetch(new Request(`${ORIGIN}/api/health`), {})).status).toBe(200)
    expect((await ready({})).status).toBe(503)
    expect((await ready({
      FACTORY_HUB: { idFromName: String, get: () => new FactoryHubDO({ storage: {} }) }
    })).status).toBe(503)
    expect(log.mock.calls.map(([event]) => event.outcome)).toEqual(["missing_binding", "storage_error"])
  })

  it("keeps both probe responses intact when the diagnostic sink throws", async () => {
    const edge = createDurableEdge()
    const unavailable = () => { throw new Error("log sink unavailable") }
    vi.spyOn(console, "log").mockImplementation(unavailable)
    vi.spyOn(console, "error").mockImplementation(unavailable)
    const healthy = await ready(edge.env)
    const failed = await ready({})
    expect(healthy.status).toBe(200)
    expect(failed.status).toBe(503)
    expect(await healthy.json()).toEqual({ ok: true })
    expect(await failed.json()).toEqual({ ok: false })
    expect(healthy.headers.get("x-request-id")).toBeTruthy()
  })

  it("rejects unexpected replies, binding exceptions and stuck probes within two seconds", async () => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const probe = (fetch: () => Promise<Response>) =>
      ready({ FACTORY_HUB: { idFromName: String, get: () => ({ fetch }) } })
    expect((await probe(async () => new Response("unexpected"))).status).toBe(503)
    expect((await probe(async () => { throw new Error("sensitive detail") })).status).toBe(503)
    const stalled = probe(() => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await stalled).status).toBe(503)
    expect(vi.getTimerCount()).toBe(0)
    expect(log.mock.calls.map(([event]) => event.outcome)).toEqual(["storage_error", "binding_error", "timeout"])
    expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive detail")
  })

  it("checks schema on a warm hub, detects a broken column and recovers without restart", async () => {
    const edge = createDurableEdge()
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const healthy = await ready(edge.env)
    expect(healthy.status).toBe(200)
    expect(await healthy.json()).toEqual({ ok: true })
    edge.db.exec("ALTER TABLE session_leases RENAME COLUMN subject TO broken")
    const failed = await ready(edge.env)
    expect(failed.status).toBe(503)
    expect(failed.headers.get("cache-control")).toBe("no-store")
    expect(await failed.json()).toEqual({ ok: false })
    expect(log).toHaveBeenCalledWith(expect.objectContaining({
      operation: "ready", outcome: "storage_error", requestId: failed.headers.get("x-request-id")
    }))
    const head = await ready(edge.env, "HEAD")
    expect(head.status).toBe(503)
    expect(head.body).toBeNull()
    edge.db.exec("ALTER TABLE session_leases RENAME COLUMN broken TO subject")
    expect((await ready(edge.env, "HEAD")).status).toBe(200)
  })

  it("correlates HTTP 200 RPC failures and recovery without recording caller input", async () => {
    const edge = createDurableEdge()
    const log = vi.spyOn(console, "log").mockImplementation(() => {})
    const failed = await edge.post("/mcp?query=sensitive", {
      jsonrpc: "2.0", method: "tools/call", id: "sensitive", params: { name: "sensitive" }
    }, { "x-request-id": "sensitive", "x-smithers-control-secret": "sensitive" })
    expect(failed.status).toBe(200)
    expect(await failed.json()).toMatchObject({ error: { code: -32601 } })
    expect(failed.headers.has("x-factory-rpc-error")).toBe(false)
    const requestId = failed.headers.get("x-request-id")
    expect(requestId).toMatch(/^[a-f0-9-]{36}$/)
    expect(log).toHaveBeenCalledWith({
      event: "factory.request", operation: "mcp", outcome: "rpc_error", status: 200,
      rpcCode: -32601, durationMs: expect.any(Number), requestId
    })
    const recovered = await edge.post(MCP_PATH, { jsonrpc: "2.0", id: 2, method: "ping" })
    expect(recovered.headers.get("x-request-id")).not.toBe(requestId)
    expect(log).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: "ok", rpcCode: null }))
    expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive")
  })
})

describe("FactoryHubDO recovery over real SQLite storage", () => {
  it.each([
    { recovery: "the same instance", restart: false },
    { recovery: "a restarted instance", restart: true }
  ])("keeps a one-time token redeemable by $recovery when storing its lease fails", async ({ restart }) => {
    const edge = createDurableEdge()
    const token = await edge.mint(["mcp:read", "todo:draft"])

    // The storage engine rejects the lease write, after the exchange has already burned the token.
    edge.db.exec(`
      CREATE TRIGGER lease_write_fails BEFORE INSERT ON session_leases
      BEGIN SELECT RAISE(ABORT, 'simulated lease write failure'); END;
    `)
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const failed = await edge.exchange(token)
    expect(log).toHaveBeenCalledWith(expect.objectContaining({
      operation: "exchange", outcome: "hub_error", status: 503, requestId: failed.headers.get("x-request-id")
    }))
    expect(JSON.stringify(log.mock.calls)).not.toContain("simulated lease write failure")
    expect(JSON.stringify(log.mock.calls)).not.toContain(token)
    expect(failed.status).toBe(503)
    expect(await failed.json()).toEqual({ error: "hub_unavailable" })

    edge.db.exec("DROP TRIGGER lease_write_fails")
    if (restart) edge.restart()

    // The caller holds no lease, so the credential must not have been consumed.
    const retried = await edge.exchange(token)
    expect(retried.status).toBe(200)
    const { leaseToken } = (await retried.json()) as { leaseToken: string }
    const drafted = await edge.call<{ todo: { title: string } }>(
      "todo_draft",
      { title: "Drafted after recovery" },
      leaseToken
    )
    expect(drafted.todo.title).toBe("Drafted after recovery")

    // Recovery must not weaken single use.
    const replay = await edge.exchange(token)
    expect(replay.status).toBe(401)
    expect(((await replay.json()) as { code: string }).code).toBe("already_redeemed")
  })

  it("upgrades a waitlist holding mixed-case duplicates without losing or double counting a repository", async () => {
    const edge = createDurableEdge()
    edge.db.exec(`
      CREATE TABLE waitlist_requests (repo TEXT PRIMARY KEY, created_at TEXT NOT NULL);
      INSERT INTO waitlist_requests (repo, created_at) VALUES
        ('Acme/Widget', '2026-01-01T00:00:00.000Z'),
        ('acme/widget', '2026-01-02T00:00:00.000Z'),
        ('ACME/WIDGET', '2026-01-03T00:00:00.000Z'),
        ('Solo/Repo', '2026-01-04T00:00:00.000Z');
    `)

    // The second pass proves the upgrade is safe to repeat on every cold start.
    for (const pass of ["first start", "second start"]) {
      for (const [repo, normalized, createdAt] of [
        ["ACME/widget", "acme/widget", "2026-01-01T00:00:00.000Z"],
        ["solo/repo", "solo/repo", "2026-01-04T00:00:00.000Z"]
      ] as const) {
        const res = await edge.post("/api/waitlist", { repo })
        expect(res.status, `${pass}: ${repo}`).toBe(200)
        expect(await res.json(), `${pass}: ${repo}`).toEqual({
          ok: true,
          repo: normalized,
          createdAt,
          deduplicated: true,
          waitlistCount: 2
        })
      }
      edge.restart()
    }
  })

  it("keeps acknowledged issues, comments, pulls, and changesets across restarts and never reuses their ids", async () => {
    type Issue = { number: number; title: string; comments: Array<{ body: string }> }
    type Pull = { number: number; title: string }
    type Changeset = { id: string; title: string; parentId: string | null }

    const edge = createDurableEdge()
    const exchanged = await edge.exchange(
      await edge.mint(["issue:create", "issue:comment", "pr:draft", "changeset:propose"])
    )
    expect(exchanged.status).toBe(200)
    const { leaseToken } = (await exchanged.json()) as { leaseToken: string }

    const writeRound = async (round: string) => {
      const { issue } = await edge.call<{ issue: Issue }>("issue_create", { title: `Issue ${round}` }, leaseToken)
      await edge.call("issue_comment", { number: issue.number, body: `Comment ${round}` }, leaseToken)
      const { pull } = await edge.call<{ pull: Pull }>(
        "pull_draft",
        { title: `Pull ${round}`, branch: `feat/${round}` },
        leaseToken
      )
      const { changeset } = await edge.call<{ changeset: Changeset }>(
        "changeset_propose",
        { title: `Changeset ${round}`, branch: `feat/${round}` },
        leaseToken
      )
      return { round, issue, pull, changeset }
    }

    // The lease itself must survive too: the second round reuses it on a new instance.
    const before = await writeRound("before")
    edge.restart()
    const after = await writeRound("after")
    edge.restart()

    expect(after.issue.number).toBeGreaterThan(before.issue.number)
    expect(after.pull.number).toBeGreaterThan(before.pull.number)
    expect(after.changeset.id).not.toBe(before.changeset.id)
    expect(after.changeset.parentId).toBe(before.changeset.id)

    const { pulls } = await edge.call<{ pulls: Pull[] }>("pulls_list", {})
    const { changesets } = await edge.call<{ changesets: Changeset[] }>("changesets_stack_list", {})
    for (const { round, issue, pull, changeset } of [before, after]) {
      const stored = await edge.call<{ issue: Issue }>("issue_get", { number: issue.number })
      expect(stored.issue.title).toBe(`Issue ${round}`)
      expect(stored.issue.comments.map((c) => c.body)).toEqual([`Comment ${round}`])
      expect(pulls.filter((p) => p.number === pull.number).map((p) => p.title)).toEqual([`Pull ${round}`])
      expect(changesets.filter((c) => c.id === changeset.id).map((c) => c.title)).toEqual([`Changeset ${round}`])
    }
    expect(changesets.slice(-2).map((c) => c.title)).toEqual(["Changeset before", "Changeset after"])
  })
})

async function writer() {
  const edge = createDurableEdge()
  const token = await edge.mint(["issue:create", "issue:comment", "artifact:write:untrusted", "changeset:propose", "todo:draft", "pr:draft"])
  const { leaseToken } = await (await edge.exchange(token)).json() as { leaseToken: string }
  return { edge, leaseToken }
}

it("retries a failed schema initialization on the same object", async () => {
  const edge = createDurableEdge()
  const sql = edge.storage.sql!
  const exec = sql.exec
  sql.exec = (query, ...params) => {
    if (query.includes("CREATE TABLE IF NOT EXISTS factory_issues")) throw new Error("schema failure")
    return exec(query, ...params)
  }
  const failed = await edge.post(MCP_PATH, { jsonrpc: "2.0", id: 1, method: "tools/list" })
  expect(failed.status).toBe(503)
  expect(await failed.json()).toEqual({ error: "hub_unavailable" })
  sql.exec = exec
  await edge.call("issues_list", {})
  expect(edge.db.prepare("SELECT count(*) AS n FROM factory_issues").get()?.n).toBeGreaterThan(0)
})

it("gets and comments on issues outside the newest 200 after recovery", async () => {
  const { edge, leaseToken } = await writer()
  const { issue } = await edge.call<{ issue: { number: number } }>("issue_create", { title: "Old issue" }, leaseToken)
  const insert = edge.db.prepare("INSERT INTO factory_issues VALUES (?, ?)")
  for (let i = 1; i <= 200; i++) {
    const number = issue.number + i
    insert.run(number, JSON.stringify({ ...issue, number }))
  }
  edge.restart()
  expect(await edge.call("issue_get", { number: issue.number })).toEqual({ issue })
  await edge.call("issue_comment", { number: issue.number, body: "Still here" }, leaseToken)
  edge.restart()
  expect(await edge.call("issue_get", { number: issue.number })).toMatchObject({ issue: { comments: [{ body: "Still here" }] } })
})

it("publishes only committed inserts, comments and replacements to memory", async () => {
  const { edge, leaseToken } = await writer()
  const created = await edge.call<{ issue: { number: number } }>("issue_create", { title: "Stored issue" }, leaseToken)
  await edge.call("artifact_put", { name: "demo", content: "before" }, leaseToken)
  for (const [table, action, tool, args] of [
    ["todos", "INSERT", "todo_draft", { title: "Never visible" }],
    ["issues", "INSERT", "issue_create", { title: "Never visible" }],
    ["issues", "UPDATE", "issue_comment", { number: created.issue.number, body: "Never visible" }],
    ["artifacts", "INSERT", "artifact_put", { name: "demo", content: "after" }]
  ] as const) {
    const list = () => edge.call(`${table}_list`, {})
    const before = await list()
    edge.db.exec(`CREATE TRIGGER fail_write BEFORE ${action} ON factory_${table}
      BEGIN SELECT RAISE(ABORT, 'write failed'); END;`)
    const failed = await edge.post(MCP_PATH,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } },
      { authorization: `Bearer ${leaseToken}` })
    expect(failed.status).toBe(503)
    expect(await failed.json()).toEqual({ error: "hub_unavailable" })
    expect(await list()).toEqual(before)
    edge.db.exec("DROP TRIGGER fail_write")
    edge.restart()
    expect(await list()).toEqual(before)
  }
})

it.each([1, 65536])("charges persisted community artifacts displaced from the listing (%i bytes)", async (size) => {
  const { edge, leaseToken } = await writer()
  const insert = edge.db.prepare("INSERT INTO factory_artifacts VALUES (?, ?, ?, ?)")
  for (let n = 0; n < 250; n++) {
    const trusted = n >= 50
    const key = trusted ? `trusted/fixture/${n}` : `untrusted/fixture/${n}`
    insert.run(key, String(n).padStart(4, "0"), JSON.stringify({ key, trusted, bytes: size }), null)
  }
  edge.restart()
  await edge.call("artifact_put", { name: "new", content: "x".repeat(size) }, leaseToken)
  const rows = edge.db.prepare("SELECT meta_json FROM factory_artifacts WHERE key LIKE 'untrusted/%'").all()
  expect(await edge.call("cache_stats", {})).toMatchObject({
    stats: { untrustedArtifacts: rows.length }, sources: { artifactCounts: "live", cacheObjectsAndBytes: "build snapshot" }
  })
  expect(rows.length).toBeLessThanOrEqual(50)
  expect(rows.reduce((sum, row) => sum + Number(JSON.parse(String(row.meta_json)).bytes), 0)).toBeLessThanOrEqual(524288)
  expect(rows.some((row) => JSON.parse(String(row.meta_json)).name === "new")).toBe(true)
})

it("validates serialized writes, preserving explicit empty content and complete Unicode", async () => {
  const { edge, leaseToken } = await writer()
  const name = "note"
  const stored = () => edge.db.prepare("SELECT content FROM factory_artifacts WHERE key LIKE '%/note'").get()?.content
  await edge.call("artifact_put", { name, content: "preserve" }, leaseToken)
  for (const content of [undefined, null, 3]) {
    expect((await edge.rpc("artifact_put", { name, content }, leaseToken)).error?.code).toBe(-32602)
    expect(stored()).toBe("preserve")
  }
  await edge.call("artifact_put", { name, content: "" }, leaseToken)
  expect(stored()).toBe("")
  const title = "x".repeat(199) + "🧪"
  const body = "\n" + "y".repeat(3998) + "🧪"
  expect(await edge.call("issue_create", { title, body }, leaseToken)).toMatchObject({ issue: { title, body } })
  for (const args of [{ title: title + "x" }, { title, body: body + "x" }]) {
    expect((await edge.rpc("issue_create", args, leaseToken)).error?.message).toMatch(/at most/)
  }
})

it("requires the durable tip for an explicit changeset parent", async () => {
  const { edge, leaseToken } = await writer()
  const list = () => edge.call<{ changesets: { id: string; stackPosition: number }[] }>("changesets_stack_list", {})
  const before = await list()
  const tip = before.changesets.at(-1)!
  const args = { title: "Next change", branch: "feature", diffSummary: "summary" }
  for (const parentId of ["absent", before.changesets[0]!.id, `cs-${String(tip.stackPosition + 1).padStart(2, "0")}`]) {
    expect((await edge.rpc("changeset_propose", { ...args, parentId }, leaseToken)).error?.code).toBe(-32602)
  }
  expect(await list()).toEqual(before)
  expect(await edge.call("changeset_propose", { ...args, parentId: tip.id }, leaseToken))
    .toMatchObject({ changeset: { parentId: tip.id } })
})

it("accepts notifications, pings, and advertises only available Worker tools", async () => {
  const { edge, leaseToken } = await writer()
  const rpc = (method: string, id?: number) => edge.post(MCP_PATH, { jsonrpc: "2.0", method, id })
  expect(await (await rpc("initialize", 1)).json()).toHaveProperty("result")
  const notice = await rpc("notifications/initialized")
  expect(notice.status).toBe(202)
  expect(await notice.text()).toBe("")
  expect(await (await rpc("ping", 2)).json()).toEqual({ id: 2, jsonrpc: "2.0", result: {} })
  const { result } = await (await rpc("tools/list", 3)).json() as { result: { tools: { name: string }[] } }
  expect(result.tools).toHaveLength(18)
  const draft = { title: "Catalog check", body: "Draft text", branch: "feature/catalog", diffSummary: "Catalog diff" }
  const examples: Record<string, Record<string, unknown>> = {
    todo_draft: { title: draft.title, body: draft.body },
    issue_create: { title: draft.title, body: draft.body },
    issue_get: { number: 1 }, issue_comment: { number: 1, body: draft.body },
    pull_draft: { title: draft.title, body: draft.body, branch: draft.branch },
    changeset_propose: { title: draft.title, branch: draft.branch, diffSummary: draft.diffSummary },
    artifact_put: { name: "catalog-note", content: "sample" }, wiki_read: { slug: "index" }
  }
  for (const { name } of result.tools) await edge.call(name, examples[name] ?? {}, leaseToken)
  for (const name of ["repo_tree", "repo_read_file", "ci_init_plan"]) expect(result.tools.map((tool) => tool.name)).not.toContain(name)
  expect(result.tools.find((tool) => tool.name === "issue_create")).toMatchObject({
    inputSchema: { properties: { title: { maxLength: 200 }, body: { maxLength: 4000 } } }
  })
  const response = await edge.post(MCP_PATH, { jsonrpc: "2.0", id: 4, method: "tools/call",
    params: { name: "audit_run", arguments: { storeArtifacts: true } } })
  expect(await response.json()).toMatchObject({ error: { code: -32602 } })
  const resultHistory = await edge.call<{ matches: { id: string }[] }>("mythical_history_outline", { query: "sci-recorder-holes" })
  expect(resultHistory.matches.map((m) => m.id)).toEqual(["m1"])
})
