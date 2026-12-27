import { FACTORY_LIST_LIMIT, type FactorySnapshot } from "../data/FactorySnapshot.ts"

type Board = Pick<FactorySnapshot, "repository" | "todos" | "issues" | "changesets" | "pulls" | "artifacts">

export async function readBoard(repository: string): Promise<Board | null> {
  try {
    const response = await fetch("/api/factory")
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return null
    const board = await response.json() as Board
    if (board.repository !== repository ||
        !Array.isArray(board.todos) || !board.todos.every((t) => typeof t?.id === "string") ||
        !Array.isArray(board.issues) || !board.issues.every((i) => Number.isSafeInteger(i?.number)) ||
        !Array.isArray(board.changesets) || !board.changesets.every((c) => Number.isSafeInteger(c?.stackPosition)) ||
        !Array.isArray(board.pulls) || !board.pulls.every((p) => Number.isSafeInteger(p?.number)) ||
        !Array.isArray(board.artifacts) || !board.artifacts.every((a) => typeof a?.sha256 === "string")) return null
    return {
      repository,
      todos: board.todos.slice(0, FACTORY_LIST_LIMIT),
      issues: board.issues.slice(0, FACTORY_LIST_LIMIT),
      changesets: board.changesets.slice(-FACTORY_LIST_LIMIT),
      pulls: board.pulls.slice(0, FACTORY_LIST_LIMIT),
      artifacts: board.artifacts.slice(0, FACTORY_LIST_LIMIT)
    }
  } catch {
    return null
  }
}

const endpoint = "/smithersai/smithers-ci/mcp"

export function mergeRecords<T>(recent: readonly T[], previous: readonly T[], key: (item: T) => string | number): T[] {
  const ids = new Set(recent.map(key))
  return [...recent, ...previous.filter((item) => !ids.has(key(item)))]
}

export async function exchangeLive(token: string, pkceVerifier?: string) {
  const res = await fetch(`${endpoint}/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, pkceVerifier })
  })
  const data = await res.json().catch(() => null) as Record<string, unknown> | null
  if (!res.ok || data?.ok !== true ||
      typeof data.leaseToken !== "string" || !data.leaseToken ||
      typeof data.leaseId !== "string" || !data.leaseId ||
      typeof data.trustTier !== "string" || !data.trustTier) {
    const details = [data?.code, data?.message].filter((v) => typeof v === "string").join(" ")
    throw new Error(`HTTP ${res.status} ${details}`.trim())
  }
  return { leaseId: data.leaseId, leaseToken: data.leaseToken, trustTier: data.trustTier }
}

export async function writeLive<T>(
  actor: string, scope: string, tool: string, args: Record<string, unknown>
): Promise<T | null> {
  try {
    const mint = await fetch(`${endpoint}/mint`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subject: `agent:${actor}`, trustTier: "untrusted:community", scopes: ["mcp:read", scope] })
    })
    if (!mint.ok) return null
    const minted = await mint.json() as { token?: string }
    if (typeof minted.token !== "string" || !minted.token) return null
    const lease = await exchangeLive(minted.token)
    const id = Date.now()
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${lease.leaseToken}` },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args } })
    })
    if (!res.ok) return null
    const rpc = await res.json() as {
      jsonrpc: string
      id: number
      error?: unknown
      result?: { structuredContent?: Record<string, Record<string, unknown>> }
    }
    if (rpc.jsonrpc !== "2.0" || rpc.id !== id || rpc.error) return null
    const key = tool.split("_")[0]!
    const item = rpc.result?.structuredContent?.[key]
    if (!item || item.title !== args.title || typeof item.author !== "string") return null
    if (key === "issue" ? !Number.isSafeInteger(item.number) : typeof item.id !== "string" || !item.id) return null
    if (key === "changeset" ? !Number.isSafeInteger(item.stackPosition) || item.branch !== args.branch : item.body !== args.body) return null
    return item as T
  } catch {
    return null
  }
}
