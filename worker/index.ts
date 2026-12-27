import { wikiLink } from "../src/wiki/Links.ts"
import { FACTORY_SNAPSHOT } from "../app/src/data/generatedSnapshot.ts"
import { FactoryHubDO } from "./FactoryHubDO.ts"

export { FactoryHubDO }

export interface DurableNamespaceLike {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(request: Request): Promise<Response> }
}

export interface WorkerEnv {
  readonly ASSETS?: {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
  }
  readonly FACTORY_HUB?: DurableNamespaceLike
  readonly SMITHERS_BASE_URL?: string
  readonly SMITHERS_CONTROL_SECRET?: string
}

const MAX_REQUEST_BODY_BYTES = 256 * 1024 // 256 KiB hard edge cap
const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|css|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|json|txt|xml|wasm)$/i
const fallbackHub = new FactoryHubDO({ storage: {} })

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  })
}

function withCacheHeaders(response: Response, cacheControl: string): Response {
  const headers = new Headers(response.headers)
  headers.set("cache-control", cacheControl)
  headers.set("x-content-type-options", "nosniff")
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  })
}

function renderLlmsTxt(origin: string): string {
  const lines = [
    "# Smithers CI",
    "",
    "> Fast kernel-recorded incremental CI, Lighthouse backpressure audits, Cloud MCP, Obsidian Wiki, and Mythical History built publicly on Smithers Cloud.",
    "",
    "## Agent Skills & MCP",
    "",
    `- [Unified Agent Skill (SKILL.md)](${origin}/SKILL.md): Complete Agent Skill & MCP guide (\`npx skills add smithersai/smithers-ci\`).`,
    `- [Smithers CI 10x Skill](${origin}/skills/smithers-ci-10x/SKILL.md): 7-layer CI acceleration playbook targeting 10x+ speedup.`,
    `- [Smithers CI Review Gates Skill](${origin}/skills/smithers-ci-review-gates/SKILL.md): Turn recurring code review catches into fast cached CI gates.`,
    `- Remote Streamable HTTP MCP: \`${origin}/mcp\` and \`${origin}/smithersai/smithers-ci/mcp\` (${FACTORY_SNAPSHOT.mcpTools.length} tools, public reads anonymous, writes via single-use \`smo_\` PKCE exchange).`,
    "- Local Stdio MCP: `smithers-ci mcp` (15 read tools over stdin/stdout JSON-RPC 2.0).",
    "",
    "## Wiki & Architecture",
    ""
  ]
  for (const page of FACTORY_SNAPSHOT.wiki.pages) {
    lines.push(`- [${page.title}](${origin}/wiki/${page.slug}.md): ${page.summary}`)
  }
  lines.push("")
  return lines.join("\n")
}

function findSkillMarkdown(name: string): string | null {
  const skill = FACTORY_SNAPSHOT.skills.find((s) => s.name === name)
  return skill ? skill.markdown : null
}

function renderWikiMarkdown(slug: string, origin: string): string | null {
  const page = FACTORY_SNAPSHOT.wiki.pages.find((p) => p.slug === slug)
  if (!page) return null
  // Convert Obsidian [[slug]] or [[slug|Label]] links outside code blocks to standard Markdown links for external Docs viewers.
  const lines = page.markdown.split(/\r?\n/)
  let inFence = false
  const rewritten = lines.map((line) => {
    if (line.trim().startsWith("```")) {
      inFence = !inFence
      return line
    }
    if (inFence) return line
    return line.replace(/`[^`]*`|\[\[([^\]]+)\]\]/g, (token, inner?: string) => {
      if (!inner) return token
      const link = wikiLink(inner)
      const fragment = link.anchor ? `#${link.anchor}` : ""
      return `[${link.label}](${origin}/wiki/${link.slug || slug}.md${fragment})`
    })
  })
  return `${rewritten.join("\n").trimEnd()}\n`
}

function getHub(env: WorkerEnv): { fetch(request: Request): Promise<Response> } {
  if (env.FACTORY_HUB) {
    return env.FACTORY_HUB.get(env.FACTORY_HUB.idFromName("smithersai/smithers-ci"))
  }
  return fallbackHub
}

const READY_TIMEOUT_MS = 2_000

async function probeHub(env: WorkerEnv) {
  if (!env.FACTORY_HUB) return "missing_binding"
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        resolve(null)
        controller.abort()
      }, READY_TIMEOUT_MS)
    })
    const probe = new Request("https://factory.internal/api/ready", { signal: controller.signal })
    const response = await Promise.race([getHub(env).fetch(probe), timeout])
    if (response === null) return "timeout"
    return response.status === 204 ? "ok" : "storage_error"
  } catch {
    return "binding_error"
  } finally {
    clearTimeout(timer)
  }
}

type HubOperation = "mcp" | "mint" | "exchange" | "waitlist" | "factory"
const hubPosts = new Map<string, HubOperation>([
  ["/mcp", "mcp"],
  ["/smithersai/smithers-ci/mcp", "mcp"],
  ["/smithersai/smithers-ci/mcp/mint", "mint"],
  ["/smithersai/smithers-ci/mcp/exchange", "exchange"],
  ["/api/waitlist", "waitlist"]
])

function observe(operation: "ready" | HubOperation) {
  const start = performance.now()
  const requestId = crypto.randomUUID()
  return (response: Response, reason?: Awaited<ReturnType<typeof probeHub>>) => {
    const headers = new Headers(response.headers)
    const code = headers.get("x-factory-rpc-error")
    headers.delete("x-factory-rpc-error")
    headers.set("x-request-id", requestId)
    const rpcCode = operation === "mcp" && code && /^-32[0-9]{3}$/.test(code) ? Number(code) : null
    const outcome = reason ?? (rpcCode !== null ? "rpc_error" : response.ok ? "ok" :
      response.status >= 500 ? "hub_error" : "http_error")
    const event = {
      event: "factory.request", operation, outcome, status: response.status, rpcCode,
      durationMs: Math.round(performance.now() - start), requestId
    }
    try {
      if (response.status >= 500) console.error(event)
      else console.log(event)
    } catch {
      // A log sink failure must never turn a committed write into a client retry.
    }
    return new Response(response.body, { status: response.status, headers })
  }
}

async function readBoundedBody(
  request: Request,
  maxBytes: number
): Promise<{ readonly ok: true; readonly bytes: ArrayBuffer } | { readonly ok: false }> {
  const declared = Number(request.headers.get("content-length") ?? "0")
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false }
  }
  if (!request.body) {
    return { ok: true, bytes: new ArrayBuffer(0) }
  }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > maxBytes) {
        try {
          await reader.cancel()
        } catch {
          // ignore cancel error
        }
        return { ok: false }
      }
      chunks.push(value)
    }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes: merged.buffer }
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url)
    const origin = (env.SMITHERS_BASE_URL ?? url.origin).replace(/\/+$/, "")

    const isGetOrHead = request.method === "GET" || request.method === "HEAD"

    if (isGetOrHead && url.pathname === "/api/health") {
      return jsonResponse({
        ok: true,
        service: "smithers-ci-factory",
        repository: FACTORY_SNAPSHOT.repository,
        commitSha: FACTORY_SNAPSHOT.commitSha,
        lighthouseScore: FACTORY_SNAPSHOT.audit.overallScore,
        auditProvenance: FACTORY_SNAPSHOT.audit.policy.provenanceBadge,
        gateSatisfied: FACTORY_SNAPSHOT.audit.gate.satisfied,
        objectStore: FACTORY_SNAPSHOT.objectStoreEndpoint,
        durableObject: Boolean(env.FACTORY_HUB)
      })
    }

    if (isGetOrHead && url.pathname === "/api/ready") {
      const finish = observe("ready")
      const outcome = await probeHub(env)
      const ok = outcome === "ok"
      const response = jsonResponse({ ok }, ok ? 200 : 503)
      return finish(request.method === "HEAD" ? new Response(null, response) : response, outcome)
    }

    if (isGetOrHead && url.pathname === "/llms.txt") {
      const body = request.method === "HEAD" ? null : renderLlmsTxt(origin)
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "public, max-age=300",
          "access-control-allow-origin": "*",
          "x-content-type-options": "nosniff"
        }
      })
    }

    if (isGetOrHead && (url.pathname === "/SKILL.md" || url.pathname === "/skill.md")) {
      const md = findSkillMarkdown("smithers-ci")
      if (!md) {
        return new Response("Not Found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } })
      }
      return new Response(request.method === "HEAD" ? null : md, {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": "public, max-age=300",
          "access-control-allow-origin": "*",
          "x-content-type-options": "nosniff"
        }
      })
    }

    const skillMatch = /^\/skills\/([a-z0-9-]+)\/skill\.md$/i.exec(url.pathname)
    if (isGetOrHead && skillMatch) {
      const md = findSkillMarkdown(skillMatch[1]!.toLowerCase())
      if (!md) {
        return new Response("Not Found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } })
      }
      return new Response(request.method === "HEAD" ? null : md, {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": "public, max-age=300",
          "access-control-allow-origin": "*",
          "x-content-type-options": "nosniff"
        }
      })
    }

    const wikiMatch = /^\/wiki\/([a-z0-9-]+)\.md$/i.exec(url.pathname)
    if (isGetOrHead && wikiMatch) {
      const md = renderWikiMarkdown(wikiMatch[1]!.toLowerCase(), origin)
      if (!md) {
        return new Response("Not Found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } })
      }
      return new Response(request.method === "HEAD" ? null : md, {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": "public, max-age=300",
          "access-control-allow-origin": "*",
          "x-content-type-options": "nosniff"
        }
      })
    }

    if (request.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource") {
      return jsonResponse({
        resource: `${origin}/${FACTORY_SNAPSHOT.repository}/mcp`,
        authorization_servers: [origin],
        scopes_supported: [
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
          "audit:run"
        ],
        bearer_methods_supported: ["header"]
      })
    }

    if (request.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
      const exchangeEndpoint = `${origin}/${FACTORY_SNAPSHOT.repository}/mcp/exchange`
      return jsonResponse({
        issuer: origin,
        token_endpoint: exchangeEndpoint,
        one_time_exchange_endpoint: exchangeEndpoint,
        mcp_endpoint: `${origin}/${FACTORY_SNAPSHOT.repository}/mcp`,
        grant_types_supported: ["urn:smithers:params:oauth:grant-type:one-time-token"],
        code_challenge_methods_supported: ["S256"]
      })
    }

    if (request.method === "GET" && url.pathname === "/api/audit.json") {
      return jsonResponse(FACTORY_SNAPSHOT.audit)
    }

    if (request.method === "GET" && url.pathname === "/api/audit-untrusted.json") {
      return jsonResponse(FACTORY_SNAPSHOT.untrustedAudit)
    }

    if (request.method === "GET" && url.pathname === "/api/audit-example.json") {
      return jsonResponse(FACTORY_SNAPSHOT.exampleTrustedAudit)
    }

    // Stateful Durable Object routes: POST MCP, one-time token mint & exchange, live factory state, waitlist
    const operation = request.method === "POST" ? hubPosts.get(url.pathname) :
      request.method === "GET" && url.pathname === "/api/factory" ? "factory" : undefined
    if (operation) {
      const finish = observe(operation)
      // Strip any untrusted caller-spoofed control plane header; only set it if valid bearer control secret matches.
      const forwardedHeaders = new Headers(request.headers)
      forwardedHeaders.delete("x-smithers-control-plane")
      const controlAuth = request.headers.get("x-smithers-control-secret") ?? ""
      if (
        env.SMITHERS_CONTROL_SECRET &&
        env.SMITHERS_CONTROL_SECRET.length >= 16 &&
        constantTimeEqual(controlAuth, env.SMITHERS_CONTROL_SECRET)
      ) {
        forwardedHeaders.set("x-smithers-control-plane", "verified")
      }

      let bodyBytes: ArrayBuffer | undefined
      if (request.method === "POST") {
        const readRes = await readBoundedBody(request, MAX_REQUEST_BODY_BYTES)
        if (!readRes.ok) {
          return finish(jsonResponse(
            { error: "payload_too_large", message: `Request body exceeds ${MAX_REQUEST_BODY_BYTES} bytes` },
            413
          ))
        }
        bodyBytes = readRes.bytes
      }

      const forwarded = new Request(request.url, {
        method: request.method,
        headers: forwardedHeaders,
        body: bodyBytes
      })
      let response: Response
      try {
        response = await getHub(env).fetch(forwarded)
      } catch {
        return finish(jsonResponse({ error: "hub_unavailable" }, 503), "binding_error")
      }
      return finish(response)
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request)
      if (assetRes.status !== 404) {
        if (url.pathname.startsWith("/assets/")) {
          return withCacheHeaders(assetRes, "public, max-age=31536000, immutable")
        }
        const ct = assetRes.headers.get("content-type") ?? ""
        if (ct.includes("text/html")) {
          return withCacheHeaders(assetRes, "no-cache, must-revalidate")
        }
        return assetRes
      }
      // Never SPA-fallback missing hashed JS/CSS assets to text/html (prevents MIME-type white screen on deploy).
      if (url.pathname.startsWith("/assets/") || STATIC_ASSET_EXT_RE.test(url.pathname)) {
        return new Response("Not Found\n", {
          status: 404,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
        })
      }
      // SPA fallback fetches "/" (never "/index.html") to prevent 307 redirects on deep links.
      const spaRes = await env.ASSETS.fetch(new Request(new URL("/", url.origin), request))
      return withCacheHeaders(spaRes, "no-cache, must-revalidate")
    }

    return jsonResponse({ error: "not_found" }, 404)
  }
}
