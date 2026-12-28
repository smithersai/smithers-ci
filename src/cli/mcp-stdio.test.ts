import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { PassThrough } from "node:stream"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { runCli, runMcpStdioServer, startLocalMcpHttpServer } from "./main.ts"

const REPO_ROOT = resolve(process.cwd())
const CLI_ENTRY = join(REPO_ROOT, "bin", "smithers-ci.mjs")

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "stdio-"))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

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

    const serverPromise = runMcpStdioServer({ repoRoot: workspace(), input, output })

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
    expect(tools.length).toBe(15)
    for (const write of ["todo_draft", "issue_create", "issue_comment", "pull_draft", "changeset_propose", "artifact_put"]) {
      expect(tools.map((tool) => tool.name)).not.toContain(write)
    }
    expect(tools.some((t) => t.name === "ci_init_plan")).toBe(true)
    expect((responses[3]!.result as { structuredContent: { plan: unknown } }).structuredContent.plan).toBeTruthy()
    expect((responses[4]!.error as { code: number }).code).toBe(-32003)

    const root = workspace()
    mkdirSync(join(root, "wiki"))
    writeFileSync(join(root, "wiki/index.md"), "# Fixture\n")
    const examples: Record<string, Record<string, unknown>> = {
      repo_read_file: { path: "wiki/index.md" }, issue_get: { number: 1 }, wiki_read: { slug: "index" }
    }
    const stream = new PassThrough()
    const replies = new PassThrough()
    let text = ""
    replies.on("data", (buf) => { text += buf.toString() })
    const reading = runMcpStdioServer({ repoRoot: root, input: stream, output: replies })
    for (const { name } of tools) {
      stream.write(JSON.stringify({ jsonrpc: "2.0", id: name, method: "tools/call",
        params: { name, arguments: examples[name] ?? {} } }) + "\n")
    }
    stream.end()
    await reading
    const records = text.trim().split("\n").map((line) => JSON.parse(line))
    expect(records).toHaveLength(tools.length)
    for (const record of records) expect(record, record.id).toHaveProperty("result.structuredContent")
  })

  it("supports Content-Length framing and CLI invocation `smithers-ci mcp`", () => {
    const reqBody = JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" })
    const framed = `Content-Length: ${Buffer.byteLength(reqBody, "utf8")}\r\n\r\n${reqBody}`
    const res = spawnSync(process.execPath, ["--experimental-strip-types", CLI_ENTRY, "mcp"], {
      cwd: workspace(),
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
    expect(payload.result.tools.length).toBe(15)
  })
})

it("answers GET on both local MCP endpoints with 405", async () => {
  const local = await startLocalMcpHttpServer({ repoRoot: workspace() })
  onTestFinished(() => local.close())
  for (const path of ["/mcp", `/${local.repository}/mcp`]) {
    const res = await fetch(`${local.baseUrl}${path}`, { headers: { accept: "text/event-stream" } })
    const body: unknown = await res.json()
    expect(res.status, path).toBe(405)
    expect(res.headers.get("allow"), path).toBe("POST")
    expect(body, path).toEqual({ error: "method_not_allowed" })
  }
})

it("names unexpected store prune-audits arguments on stderr", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  onTestFinished(() => { error.mockRestore() })
  expect(await runCli(["store", "prune-audits", "--json"], workspace())).toBe(2)
  expect(error).toHaveBeenCalledWith(expect.stringContaining("--json"))
})

it("applies stdio limits to individual frames regardless of chunk boundaries", async () => {
  const root = workspace()
  const run = async (pieces: string[], split = false) => {
    const input = new PassThrough()
    const output = new PassThrough()
    let text = ""
    output.on("data", (buf) => { text += buf.toString() })
    const server = runMcpStdioServer({ repoRoot: root, input, output })
    for (const piece of pieces) {
      if (split) {
        const bytes = Buffer.from(piece)
        for (let i = 0; i < bytes.length; i++) input.write(bytes.subarray(i, i + 1))
      } else input.write(piece)
    }
    input.end()
    await server
    return text
  }
  const ping = JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" })
  const line = ping.padEnd(140 * 1024) + "\n"
  const answer = '{"jsonrpc":"2.0","id":9,"result":{}}'
  for (const chunks of [[line, line], [line + line]]) {
    expect(await run(chunks)).toBe((answer + "\n").repeat(2))
  }
  expect(await run([line + line], true)).toBe((answer + "\n").repeat(2))
  const body = ping.padEnd(256 * 1024)
  const framed = `Content-Length: ${body.length}\r\n\r\n${body}`
  const expected = `Content-Length: ${answer.length}\r\n\r\n${answer}`
  expect(await run([framed])).toBe(expected)
  expect(await run([framed], true)).toBe(expected)
  expect(await run([body + "x\n" + ping + "\n"])).toContain("maximum size")
})
