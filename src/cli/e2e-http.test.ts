import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { describe, expect, it, onTestFinished } from "vitest"
import { computePkceS256Challenge } from "../auth/OneTimeToken.ts"
import { runCli, startLocalMcpHttpServer } from "./main.ts"

function checkout(slug = "smithersai/smithers-ci") {
  const root = mkdtempSync(join(tmpdir(), "local-http-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, ".git"))
  writeFileSync(join(root, ".git/HEAD"), "1".repeat(40))
  writeFileSync(join(root, ".git/config"), `[remote "origin"]\n  url = https://github.com/${slug}.git\n`)
  return root
}

describe("Local Streamable HTTP Cloud MCP E2E", () => {
  it("runs discovery, PKCE S256 one-time exchange, replay block, scoped MCP writes, person-only block, and 413 cap over live loopback HTTP", async () => {
    const srv = await startLocalMcpHttpServer({
      repoRoot: checkout(),
      port: 0
    })

    try {
      // 1. OAuth discovery metadata matches actual implemented endpoints
      const resMeta = await fetch(`${srv.baseUrl}/.well-known/oauth-authorization-server`)
      expect(resMeta.status).toBe(200)
      const meta = (await resMeta.json()) as {
        token_endpoint: string
        one_time_exchange_endpoint: string
        code_challenge_methods_supported: string[]
      }
      expect(meta.token_endpoint).toBe(`${srv.baseUrl}/smithersai/smithers-ci/mcp/exchange`)
      expect(meta.one_time_exchange_endpoint).toBe(meta.token_endpoint)
      expect(meta.code_challenge_methods_supported).toContain("S256")

      // 2. Public MCP tools/list works anonymously
      const listRes = await fetch(`${srv.baseUrl}/smithersai/smithers-ci/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      })
      expect(listRes.status).toBe(200)
      const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } }
      expect(listJson.result.tools.length).toBe(21)
      expect(listJson.result.tools.some((t) => t.name === "ci_init_plan")).toBe(true)

      // 3. Mint PKCE S256 token on live server's OneTimeTokenStore and exchange over HTTP
      const verifier = "live-http-e2e-pkce-verifier-0123456789abcdef0123456789"
      const challenge = computePkceS256Challenge(verifier)
      const minted = srv.tokens.mint({
        repository: "smithersai/smithers-ci",
        subject: "sandbox:cfbox-http-e2e",
        mintedBy: "roninjin10",
        trustTier: "trusted:sandbox",
        sandboxId: "cfbox-http-e2e",
        scopes: ["mcp:read", "todo:draft", "artifact:write:trusted", "pr/merge"],
        pkceChallenge: challenge
      })
      expect(minted.strippedScopes).toContain("pr/merge")

      // Wrong verifier fails 401
      const badExch = await fetch(`${srv.baseUrl}/smithersai/smithers-ci/mcp/exchange`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: minted.rawToken, pkceVerifier: "wrong-verifier-0123456789abcdef0123456789abcdef" })
      })
      expect(badExch.status).toBe(401)

      // Correct verifier succeeds 200 and burns token
      const okExch = await fetch(`${srv.baseUrl}/smithersai/smithers-ci/mcp/exchange`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: minted.rawToken, pkceVerifier: verifier })
      })
      expect(okExch.status).toBe(200)
      const lease = (await okExch.json()) as { leaseToken: string; trustTier: string }
      expect(lease.leaseToken).toMatch(/^sms_[0-9a-f]{64}$/)

      // Replay fails 401 already_redeemed
      const replayExch = await fetch(`${srv.baseUrl}/smithersai/smithers-ci/mcp/exchange`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: minted.rawToken, pkceVerifier: verifier })
      })
      expect(replayExch.status).toBe(401)
      const replayJson = (await replayExch.json()) as { code: string }
      expect(replayJson.code).toBe("already_redeemed")

      // 4. Authenticated MCP call drafts TODO and blocks pr/merge (-32003)
      const draftRes = await fetch(`${srv.baseUrl}/smithersai/smithers-ci/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${lease.leaseToken}`
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "todo_draft", arguments: { title: "Live HTTP E2E TODO", body: "Verified over loopback" } }
        })
      })
      expect(draftRes.status).toBe(200)
      const draftJson = (await draftRes.json()) as { result: { structuredContent: { todo: { title: string } } } }
      expect(draftJson.result.structuredContent.todo.title).toBe("Live HTTP E2E TODO")

      const mergeRes = await fetch(`${srv.baseUrl}/smithersai/smithers-ci/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${lease.leaseToken}`
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "pr/merge", arguments: { number: 101 } }
        })
      })
      const mergeJson = (await mergeRes.json()) as { error: { code: number } }
      expect(mergeJson.error.code).toBe(-32003)

      // 5. Oversized request body returns 413
      const bigRes = await fetch(`${srv.baseUrl}/smithersai/smithers-ci/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "a".repeat(300 * 1024)
      })
      expect(bigRes.status).toBe(413)
    } finally {
      await srv.close()
    }
  })
})

it("binds local tools to the resolved checkout and rejects revision drift and occupied ports", async () => {
  const root = checkout("acme/widget")
  const srv = await startLocalMcpHttpServer({ repoRoot: root })
  try {
    await expect(startLocalMcpHttpServer({ repoRoot: root, port: srv.port })).rejects.toMatchObject({ code: "EADDRINUSE" })
    expect(await runCli(["mcp", "serve", "--port", String(srv.port)], root)).toBe(1)
    const rpc = (method: string, id?: number, name?: string) => fetch(`${srv.baseUrl}/acme/widget/mcp`, {
      method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { name } })
    })
    expect(await (await rpc("initialize", 1)).json()).toHaveProperty("result")
    const accepted = await rpc("notifications/initialized")
    expect(accepted.status).toBe(202)
    expect(await accepted.text()).toBe("")
    expect(await (await rpc("ping", 2)).json()).toEqual({ jsonrpc: "2.0", id: 2, result: {} })
    expect(await (await rpc("tools/list", 3)).json()).toHaveProperty("result.tools")
    const call = async (name: string) => (await rpc("tools/call", 4, name)).json()
    const repository = "acme/widget"
    const commitSha = "1".repeat(40)
    expect(await call("repo_tree")).toMatchObject({ result: { structuredContent: { repository, ref: commitSha } } })
    expect(await call("audit_run")).toMatchObject({ result: { structuredContent: { report: { repository, commitSha } } } })
    expect(await call("mythical_history_outline")).toMatchObject({ result: { structuredContent: { snapshot: { repository } } } })
    mkdirSync(join(root, "history"))
    writeFileSync(join(root, "history/mythical-history.json"), JSON.stringify({
      schemaVersion: "1.0.0", repository, seq: 0, epics: [], commits: []
    }))
    expect(await call("mythical_history_outline")).toMatchObject({ error: { message: expect.stringMatching(/Restart/) } })
    rmSync(join(root, "history/mythical-history.json"))
    writeFileSync(join(root, ".git/HEAD"), "2".repeat(40))
    for (const tool of ["repo_tree", "audit_run", "mythical_history_outline"]) {
      expect(await call(tool)).toMatchObject({ error: { message: expect.stringMatching(/Restart/) } })
    }
  } finally {
    await srv.close()
  }
})

it("redeems a CLI bootstrap with its issuing server and uses the resulting lease", async () => {
  const child = spawn(process.execPath, [
    "--experimental-strip-types", join(process.cwd(), "bin/smithers-ci.mjs"), "mcp", "serve", "--port", "0", "--mint-bootstrap"
  ], { cwd: checkout("acme/widget"), stdio: ["ignore", "pipe", "ignore"], timeout: 8000 })
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()))
  const lines = createInterface({ input: child.stdout })
  try {
    let endpoint = ""
    let token = ""
    for await (const line of lines) {
      if (line.startsWith("MCP Endpoint: ")) endpoint = line.slice("MCP Endpoint: ".length)
      if (/^smo_[0-9a-f]{64}$/.test(line)) {
        token = line
        break
      }
    }
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/acme\/widget\/mcp$/)
    expect(Boolean(token)).toBe(true)
    const exchange = await fetch(`${endpoint}/exchange`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token })
    })
    expect(exchange.status).toBe(200)
    const { leaseToken } = await exchange.json() as { leaseToken: string }
    const call = await fetch(endpoint, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${leaseToken}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "todo_draft", arguments: { title: "Loopback draft", body: "Test" } } })
    })
    expect(await call.json()).toHaveProperty("result.structuredContent.todo.title", "Loopback draft")
  } finally {
    lines.close()
    child.kill()
    await closed
  }
}, 12000)
