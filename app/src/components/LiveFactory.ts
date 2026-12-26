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
