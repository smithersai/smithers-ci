import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import { FactoryHubDO, type DurableStateLike, webPkceS256 } from "./FactoryHubDO.ts"
import worker, { type WorkerEnv } from "./index.ts"

const ORIGIN = "https://smithers.sh"
const MCP_PATH = "/smithersai/smithers-ci/mcp"
const VERIFIER = "recovery-pkce-verifier-0123456789abcdef0123456789"

const openDatabases: DatabaseSync[] = []

afterEach(() => {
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
    post,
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
    // Either an error response or a rejected fetch is acceptable; reporting success is not.
    const reportedSuccess = await edge.exchange(token).then(
      (res) => res.ok,
      (error: unknown) => {
        expect(String(error)).toContain("simulated lease write failure")
        return false
      }
    )
    expect(reportedSuccess).toBe(false)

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
