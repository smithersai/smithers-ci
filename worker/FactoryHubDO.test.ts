import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { describe, expect, it } from "vitest"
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
  return { state, storedChangesets }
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
    scopes: ["mcp:read", "changeset:propose"],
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
  return { lease, storedChangesets, restarted: new FactoryHubDO(state) }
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

  it("lists the newest changesets in stack order after a restart", async () => {
    const { storedChangesets, restarted } = await restartWithFullStack()
    expect(await listChangesets(restarted)).toEqual(storedChangesets().slice(-HYDRATION_WINDOW))
  })

  it("fails instead of replacing a stored changeset when its ID is already taken", async () => {
    const { state, storedChangesets } = createSqliteState()
    const current = new FactoryHubDO(state)
    const lease = await openCommunityLease(current)
    const stale = new FactoryHubDO(state)
    const staleList = await listChangesets(stale)
    const kept = await propose(current, lease, "Stored first")

    await expect(propose(stale, lease, "Same ID from a stale instance")).rejects.toThrow(/UNIQUE constraint/)

    expect(storedChangesets().at(-1)).toEqual(kept)
    expect(await listChangesets(stale)).toEqual(staleList)
  })
})
