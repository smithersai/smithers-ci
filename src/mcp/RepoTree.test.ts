import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { OneTimeTokenStore } from "../auth/OneTimeToken.ts"
import { FactoryState } from "../factory/FactoryState.ts"
import { MythicalHistorySequencer } from "../history/MythicalHistory.ts"
import { SharedObjectStore } from "../store/ObjectStore.ts"
import { SmithersCloudMcpServer } from "./McpServer.ts"

describe("repo_tree prefix and result limit", () => {
  const root = mkdtempSync(join(tmpdir(), "smithers-ci-tree-"))
  const repoRoot = join(root, "repo")
  const baseUrl = "https://smithers.sh"
  const repository = "example/fixture"
  const files = Array.from({ length: 301 }, (_, i) => "assets/" + String(i).padStart(3, "0"))
  const server = new SmithersCloudMcpServer({
    repoRoot, repository, baseUrl, commitSha: "a".repeat(40),
    store: new SharedObjectStore({ rootDir: join(root, "store") }),
    tokens: new OneTimeTokenStore({ baseUrl }),
    factory: new FactoryState(repository),
    history: new MythicalHistorySequencer()
  })

  beforeAll(() => {
    mkdirSync(join(repoRoot, "assets"), { recursive: true })
    mkdirSync(join(repoRoot, "src/lib"), { recursive: true })
    for (const path of [...files, "src/a.ts", "src/lib/b.ts", "src-old.ts"]) {
      writeFileSync(join(repoRoot, path), "")
    }
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  function list(prefix?: string) {
    const response = server.handleRpc({
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "repo_tree", arguments: prefix === undefined ? {} : { prefix } }
    })
    expect(response.error).toBeUndefined()
    const result = response.result as { structuredContent: { paths: string[] } }
    return result.structuredContent.paths
  }

  it("applies the cap to matches, even when an earlier directory exceeds it", () => {
    expect(list("src/")).toEqual(["src/a.ts", "src/lib/b.ts"])
    expect(list("assets/")).toEqual(files.slice(0, 300))
    expect(list()).toEqual(files.slice(0, 300))
  })

  it("uses literal path prefixes including partial filenames and nested paths", () => {
    expect(list("src")).toEqual(["src/a.ts", "src/lib/b.ts", "src-old.ts"])
    expect(list("src/lib/b")).toEqual(["src/lib/b.ts"])
    expect(list("assets/300")).toEqual(["assets/300"])
    expect(list("absent")).toEqual([])
  })
})
