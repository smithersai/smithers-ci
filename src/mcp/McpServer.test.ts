import { rmSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, onTestFinished } from "vitest"
import { OneTimeTokenStore } from "../auth/OneTimeToken.ts"
import { FactoryState } from "../factory/FactoryState.ts"
import { MythicalHistorySequencer } from "../history/MythicalHistory.ts"
import { SharedObjectStore } from "../store/ObjectStore.ts"
import { SmithersCloudMcpServer } from "./McpServer.ts"

describe("SmithersCloudMcpServer", () => {
  function createServer() {
    const dir = mkdtempSync(join(tmpdir(), "smithers-ci-mcp-"))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const store = new SharedObjectStore({ rootDir: join(dir, "store") })
    const tokens = new OneTimeTokenStore({ baseUrl: "https://smithers.sh" })
    const factory = new FactoryState("smithersai/smithers-ci")
    const history = new MythicalHistorySequencer()

    const server = new SmithersCloudMcpServer({
      repoRoot: process.cwd(),
      repository: "smithersai/smithers-ci",
      baseUrl: "https://smithers.sh",
      commitSha: "46412bca49c3a0f1234567890abcdef123456789",
      store,
      tokens,
      factory,
      history
    })

    return { server, store, tokens }
  }

  it("keeps issue responses unchanged when a later call comments or creates an issue", () => {
    const { server, tokens } = createServer()
    const repository = "smithersai/smithers-ci"
    const minted = tokens.mint({
      repository,
      subject: "agent:community-bot",
      mintedBy: "alice-dev",
      trustTier: "untrusted:community",
      scopes: ["mcp:read", "issue:create", "issue:comment"]
    })
    const redeemed = tokens.redeem({ rawToken: minted.rawToken, repository })
    if (!redeemed.ok) throw new Error("expected redeem")
    const authHeader = `Bearer ${redeemed.lease.rawLeaseToken}`
    const call = (name: string, args: Record<string, unknown> = {}) => {
      const response = server.handleRpc({
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args }
      }, authHeader)
      expect(response.error, name).toBeUndefined()
      return response.result as { content: [{ text: string }]; structuredContent: unknown }
    }

    const get = call("issue_get", { number: 1 })
    const list = call("issues_list")
    const getText = get.content[0].text
    const listText = list.content[0].text
    const comment = call("issue_comment", { number: 1, body: "New comment" })
    const created = call("issue_create", { title: "New issue", body: "Details" })

    for (const [result, text] of [[get, getText], [list, listText]] as const) {
      expect(result.content[0].text).toBe(text)
      expect(result.structuredContent).toStrictEqual(JSON.parse(text))
    }
    const fresh = call("issue_get", { number: 1 }).structuredContent
    expect(fresh).toEqual(comment.structuredContent)
    expect(fresh).toMatchObject({
      issue: { comments: expect.arrayContaining([expect.objectContaining({ body: "New comment" })]) }
    })
    const { issue } = created.structuredContent as { issue: unknown }
    expect(call("issues_list").structuredContent).toMatchObject({ issues: expect.arrayContaining([issue]) })
  })

  it("supports public reads, one-time token exchange, scoped agent writes, and blocks person-only actions", () => {
    const { server, store, tokens } = createServer()

    // Initialize + tools/list work publicly
    const init = server.handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize" })
    expect(init.error).toBeUndefined()

    const list = server.handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })
    const tools = (list.result as { tools: Array<{ name: string }> }).tools
    expect(tools.length).toBe(21)

    // Anonymous write refused
    const unauthWrite = server.handleRpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "todo_draft", arguments: { title: "Unauthorized", body: "Nope" } }
    })
    expect(unauthWrite.error?.code).toBe(-32002)

    // Person-only action always refused -32003
    const personOnly = server.handleRpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "pr/merge", arguments: { number: 101 } }
    })
    expect(personOnly.error?.code).toBe(-32003)

    // Mint & redeem one-time untrusted community token -> can draft TODO & upload untrusted artifact, cannot satisfy gates
    const minted = tokens.mint({
      repository: "smithersai/smithers-ci",
      subject: "agent:community-bot",
      mintedBy: "alice-dev",
      trustTier: "untrusted:community",
      scopes: ["mcp:read", "todo:draft", "artifact:write:untrusted", "issue:create", "issue:comment", "pr:draft", "changeset:propose", "cache:write", "pr/merge"]
    })
    expect(minted.strippedScopes).toEqual(["cache:write", "pr/merge"])

    const redeemed = tokens.redeem({ rawToken: minted.rawToken, repository: "smithersai/smithers-ci" })
    expect(redeemed.ok).toBe(true)
    if (!redeemed.ok) throw new Error("expected redeem")

    const authHeader = `Bearer ${redeemed.lease.rawLeaseToken}`
    const draft = { title: "Catalog check", body: "Draft text", branch: "feature/catalog", diffSummary: "Catalog diff" }
    const examples: Record<string, Record<string, unknown>> = {
      repo_read_file: { path: "package.json" }, todo_draft: { title: draft.title, body: draft.body },
      issue_create: { title: draft.title, body: draft.body },
      issue_get: { number: 1 }, issue_comment: { number: 1, body: draft.body },
      pull_draft: { title: draft.title, body: draft.body, branch: draft.branch },
      changeset_propose: { title: draft.title, branch: draft.branch, diffSummary: draft.diffSummary },
      artifact_put: { name: "catalog-note", content: "sample" }, wiki_read: { slug: "index" }
    }
    for (const { name } of tools) {
      const response = server.handleRpc({
        jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: examples[name] ?? {} }
      }, authHeader)
      expect(response.error, name).toBeUndefined()
      expect(response.result, name).toHaveProperty("structuredContent")
      if (name === "mythical_history_outline") {
        expect(response.result).toHaveProperty("structuredContent.matches", undefined)
      }
    }
    const draftRes = server.handleRpc(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "todo_draft",
          arguments: { title: "Community replay check", body: "Created over Cloud MCP" }
        }
      },
      authHeader
    )
    expect(draftRes.error).toBeUndefined()

    const artifactRes = server.handleRpc(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "artifact_put",
          arguments: { name: "community-note.txt", content: "hello from untrusted agent" }
        }
      },
      authHeader
    )
    expect(artifactRes.error).toBeUndefined()
    const uploaded = (artifactRes.result as { structuredContent: { artifact: { key: string; trusted: boolean } } })
      .structuredContent.artifact
    expect(uploaded.trusted).toBe(false)
    expect(uploaded.key).toContain("untrusted/community-bot/")

    const replace = (content: unknown) => server.handleRpc({
      jsonrpc: "2.0", id: 60, method: "tools/call",
      params: { name: "artifact_put", arguments: { name: "community-note.txt", content } }
    }, authHeader)
    for (const invalid of [undefined, null, 42, {}]) {
      expect(replace(invalid).error).toBeDefined()
      expect(store.getArtifact(uploaded.key)?.data.toString()).toBe("hello from untrusted agent")
    }
    expect(replace("").error).toBeUndefined()
    expect(store.getArtifact(uploaded.key)?.data.length).toBe(0)

    // trust_policy_explain returns the documented reference table: four text fields per row, no verdict key.
    const explain = server.handleRpc({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "trust_policy_explain", arguments: {} }
    })
    expect(explain.error).toBeUndefined()
    const rows = (explain.result as { structuredContent: { rootInputTracing: Array<Record<string, unknown>> } })
      .structuredContent.rootInputTracing
    expect(rows.length).toBeGreaterThanOrEqual(5)
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual([
        "enforcementMechanism",
        "originInput",
        "privilegedStep",
        "trustBoundary"
      ])
    }

    // ci_init_plan exposes the 10x+ acceleration plan and eliminated code review issues publicly.
    const initPlan = server.handleRpc({
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "ci_init_plan", arguments: {} }
    })
    expect(initPlan.error).toBeUndefined()
    const initResult = (
      initPlan.result as {
        structuredContent: {
          plan: { targetSpeedupFactor: number; reviewIssuesEliminated: Array<unknown>; speedupLevers: Array<unknown> }
          brief: string
        }
      }
    ).structuredContent
    expect(initResult.plan.targetSpeedupFactor).toBe(10)
    expect(initResult.plan.speedupLevers.length).toBeGreaterThanOrEqual(5)
    expect(initResult.plan.reviewIssuesEliminated.length).toBeGreaterThanOrEqual(6)
    expect(initResult.brief).toContain("Code Review Issues That Will No Longer Happen")
  })
})
