import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { PassThrough } from "node:stream"
import { describe, expect, it } from "vitest"
import { runMcpStdioServer } from "./main.ts"

const REPO_ROOT = resolve(process.cwd())
const CLI_ENTRY = join(REPO_ROOT, "bin", "smithers-ci.mjs")

describe("Local Stdio MCP Server (`smithers-ci mcp`) & Skill Sync", () => {
  it("keeps root SKILL.md and skills/smithers-ci/SKILL.md in sync with valid frontmatter", () => {
    const rootSkill = readFileSync(join(REPO_ROOT, "SKILL.md"), "utf8")
    const nestedSkill = readFileSync(join(REPO_ROOT, "skills", "smithers-ci", "SKILL.md"), "utf8")
    expect(nestedSkill).toBe(rootSkill)
    expect(rootSkill).toMatch(/^---\nname: smithers-ci\n/)
  })

  it("handles initialize, notifications, ping, tools/list, read tools, and person-only blocks over NDJSON stdio", async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const chunks: Buffer[] = []
    output.on("data", (chunk: Buffer) => chunks.push(chunk))

    const serverPromise = runMcpStdioServer({ repoRoot: REPO_ROOT, input, output })

    const lines = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "ci_init_plan", arguments: {} } }),
      JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "pr/merge", arguments: {} } })
    ]
    input.end(`${lines.join("\n")}\n`)
    await serverPromise

    const responses = Buffer.concat(chunks)
      .toString("utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)

    // Notification must not produce a response: 5 requests -> 5 responses
    expect(responses.length).toBe(5)
    expect(responses[0]!.id).toBe(1)
    expect((responses[0]!.result as { protocolVersion: string }).protocolVersion).toBe("2025-11-25")
    expect(responses[1]).toEqual({ jsonrpc: "2.0", id: 2, result: {} })
    const tools = (responses[2]!.result as { tools: Array<{ name: string }> }).tools
    expect(tools.length).toBe(21)
    expect(tools.some((t) => t.name === "ci_init_plan")).toBe(true)
    expect((responses[3]!.result as { structuredContent: { plan: unknown } }).structuredContent.plan).toBeTruthy()
    expect((responses[4]!.error as { code: number }).code).toBe(-32003)
  })

  it("supports Content-Length framing and CLI invocation `smithers-ci mcp`", () => {
    const reqBody = JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" })
    const framed = `Content-Length: ${Buffer.byteLength(reqBody, "utf8")}\r\n\r\n${reqBody}`
    const res = spawnSync(process.execPath, ["--experimental-strip-types", CLI_ENTRY, "mcp"], {
      cwd: REPO_ROOT,
      input: framed,
      encoding: "utf8",
      timeout: 15_000
    })
    expect(res.status, res.stderr).toBe(0)
    const sep = res.stdout.indexOf("\r\n\r\n")
    expect(sep).toBeGreaterThan(0)
    const payload = JSON.parse(res.stdout.slice(sep + 4)) as {
      id: number
      result: { tools: Array<{ name: string }> }
    }
    expect(payload.id).toBe(9)
    expect(payload.result.tools.length).toBe(21)
  })
})
