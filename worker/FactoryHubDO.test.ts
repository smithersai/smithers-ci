import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { describe, expect, it, onTestFinished } from "vitest"
import { type DurableStateLike, FactoryHubDO, webPkceS256 } from "./FactoryHubDO.ts"

const MCP_URL = "https://smithers.sh/smithersai/smithers-ci/mcp"
const HYDRATION_WINDOW = 200

interface Changeset {
  readonly id: string
  readonly stackPosition: number
  readonly parentId: string | null
  readonly title: string
}

/** Durable Object storage backed by real SQLite, so row order and key conflicts are not simulated. */
function createSqliteState() {
  const db = new DatabaseSync(":memory:")
  onTestFinished(() => db.close())
  const state: DurableStateLike = {
    storage: {
      sql: {
        exec(query, ...bindings) {
          const statement = db.prepare(query)
          const params = bindings as SQLInputValue[]
          if (statement.columns().length > 0) {
            const rows = statement.all(...params)
            return { toArray: () => rows, rowsWritten: 0 }
          }
          const { changes } = statement.run(...params)
          return { toArray: () => [], rowsWritten: Number(changes) }
        }
      }
    }
  }
  const storedChangesets = () =>
    db
      .prepare("SELECT data_json FROM factory_changesets ORDER BY stack_position")
      .all()
      .map((row) => JSON.parse(String(row.data_json)) as Changeset)
  return { state, storedChangesets, db }
}

async function post(hub: FactoryHubDO, path: string, body: unknown, lease?: string): Promise<unknown> {
  const response = await hub.fetch(
    new Request(`${MCP_URL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(lease ? { authorization: `Bearer ${lease}` } : {}) },
      body: JSON.stringify(body)
    })
  )
  expect(response.ok).toBe(true)
  return response.json()
}

async function openCommunityLease(hub: FactoryHubDO): Promise<string> {
  const pkceVerifier = "changeset-stack-verifier-0123456789abcdef0123456789"
  const { token } = (await post(hub, "/mint", {
    subject: "agent:stack-author",
    trustTier: "untrusted:community",
    scopes: ["mcp:read", "changeset:propose", "todo:draft", "issue:create", "pr:draft"],
    pkceChallenge: await webPkceS256(pkceVerifier)
  })) as { token: string }
  const { leaseToken } = (await post(hub, "/exchange", { token, pkceVerifier })) as { leaseToken: string }
  return leaseToken
}

async function propose(hub: FactoryHubDO, lease: string, title: string): Promise<Changeset> {
  const reply = (await post(
    hub,
    "",
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "changeset_propose", arguments: { title, branch: "community/stack" } }
    },
    lease
  )) as { result: { structuredContent: { changeset: Changeset } } }
  return reply.result.structuredContent.changeset
}

async function listChangesets(hub: FactoryHubDO): Promise<Changeset[]> {
  const response = await hub.fetch(new Request("https://smithers.sh/api/factory"))
  return ((await response.json()) as { changesets: Changeset[] }).changesets
}

/** Fills one hub past the hydration window, then returns a new instance over the same storage. */
async function restartWithFullStack() {
  const { state, storedChangesets } = createSqliteState()
  const hub = new FactoryHubDO(state)
  const lease = await openCommunityLease(hub)
  for (let n = 1; n <= HYDRATION_WINDOW + 1; n++) await propose(hub, lease, `Proposal ${n}`)
  return { lease, storedChangesets, hub, restarted: new FactoryHubDO(state) }
}

describe("FactoryHubDO changeset stack", () => {
  it("adds to a stack larger than the hydration window after a restart without replacing a stored changeset", async () => {
    const { lease, storedChangesets, restarted } = await restartWithFullStack()
    const before = storedChangesets()
    expect(before.length).toBeGreaterThan(HYDRATION_WINDOW)
    const top = before.at(-1)!

    const added = [
      await propose(restarted, lease, "First after restart"),
      await propose(restarted, lease, "Second after restart")
    ]

    expect(storedChangesets()).toEqual([...before, ...added])
    expect(added.map((c) => c.stackPosition)).toEqual([top.stackPosition + 1, top.stackPosition + 2])
    expect(added.map((c) => c.parentId)).toEqual([top.id, added[0]!.id])
  })

  it("lists the same newest changesets in stack order before and after restart", async () => {
    const { storedChangesets, hub, restarted } = await restartWithFullStack()
    const window = storedChangesets().slice(-HYDRATION_WINDOW)
    expect(await listChangesets(hub)).toEqual(window)
    expect(await listChangesets(restarted)).toEqual(window)
  })

  it("keeps the same recent TODOs, issues and pulls before and after restart", async () => {
    const { state, db } = createSqliteState()
    const lease = await openCommunityLease(new FactoryHubDO(state))
    const todo = db.prepare("INSERT INTO factory_todos VALUES (?, ?, ?)")
    const issue = db.prepare("INSERT INTO factory_issues VALUES (?, ?)")
    const pull = db.prepare("INSERT INTO factory_pulls VALUES (?, ?)")
    for (let n = 1000; n < 1000 + HYDRATION_WINDOW; n++) {
      todo.run(`todo-${n}`, n, JSON.stringify({ id: `todo-${n}` }))
      issue.run(n, JSON.stringify({ number: n }))
      pull.run(n, JSON.stringify({ number: n }))
    }
    const hub = new FactoryHubDO(state)
    for (const name of ["todo_draft", "issue_create", "pull_draft"]) {
      await post(hub, "", {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name, arguments: { title: "Newest item", branch: "demo" } }
      }, lease)
    }
    const read = async (instance: FactoryHubDO) => {
      const response = await instance.fetch(new Request("https://smithers.sh/api/factory"))
      return await response.json() as Record<string, { title: string }[]>
    }
    const before = await read(hub)
    const after = await read(new FactoryHubDO(state))
    for (const key of ["todos", "issues", "pulls"]) {
      expect(before[key]).toHaveLength(HYDRATION_WINDOW)
      expect(before[key]?.[0]?.title).toBe("Newest item")
      expect(after[key]).toEqual(before[key])
    }
  })

  it("uses the durable stack tip even when another instance has advanced", async () => {
    const { state, storedChangesets } = createSqliteState()
    const current = new FactoryHubDO(state)
    const lease = await openCommunityLease(current)
    const stale = new FactoryHubDO(state)
    const staleList = await listChangesets(stale)
    const kept = await propose(current, lease, "Stored first")

    const next = await propose(stale, lease, "Next from stale instance")
    expect(next.parentId).toBe(kept.id)
    expect(storedChangesets().slice(-2)).toEqual([kept, next])
    expect((await listChangesets(stale)).slice(-2)).toEqual([kept, next])
    expect(next.stackPosition).toBe(staleList.at(-1)!.stackPosition + 2)
  })

  it("fails instead of replacing a conflicting changeset ID", async () => {
    const { db, state, storedChangesets } = createSqliteState()
    const hub = new FactoryHubDO(state)
    const lease = await openCommunityLease(hub)
    const before = await listChangesets(hub)
    const id = `cs-${String(before.at(-1)!.stackPosition + 1).padStart(2, "0")}`
    db.prepare("INSERT INTO factory_changesets VALUES (?, 0, ?)").run(id, JSON.stringify({ id, title: "existing" }))
    const conflict = await hub.fetch(new Request(MCP_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${lease}` },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "changeset_propose", arguments: { title: "Conflicting ID", branch: "community/stack" } }
      })
    }))
    expect(conflict.status).toBe(503)
    expect(await conflict.json()).toEqual({ error: "hub_unavailable" })
    expect(storedChangesets()[0]?.title).toBe("existing")
    expect(await listChangesets(hub)).toEqual(before)
  })

  it.each([
    ["todo_draft", "todos", "todo", "id"],
    ["issue_create", "issues", "issue", "number"],
    ["pull_draft", "pulls", "pull", "number"]
  ])("allocates distinct durable IDs for stale %s writers", async (tool, table, field, key) => {
    const { db, state } = createSqliteState()
    const current = new FactoryHubDO(state)
    const lease = await openCommunityLease(current)
    const stale = new FactoryHubDO(state)
    await listChangesets(stale)
    const add = async (hub: FactoryHubDO, title: string) => {
      const payload = await post(hub, "", {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: tool, arguments: { title, body: "test", branch: "demo" } }
      }, lease) as { result: { structuredContent: Record<string, Record<string, string | number>> } }
      return payload.result.structuredContent[field]!
    }
    const first = await add(current, "Created first")
    const second = await add(stale, "Created second")
    expect(first[key]).not.toEqual(second[key])
    const stored = db.prepare(`SELECT data_json FROM factory_${table} WHERE ${key} = ?`).get(first[key]!)
    expect(JSON.parse(String(stored?.data_json))).toEqual(first)
  })
})
