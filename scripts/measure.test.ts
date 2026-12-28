import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, matchesGlob } from "node:path"
import { expect, it } from "vitest"
import { Package } from "../PACKAGE.ts"

const files = ["package.json", ".uphill/measure.sh", "scripts/check-safety-audit.py", "verify/graph.ts"]

it("runs the hosted measurements before expensive local checks", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"))
  expect(scripts["fast-check"]).toMatch(/^bun run measure && /)
  expect(scripts.measure).toBe("bash .uphill/measure.sh")
  for (const file of files) {
    expect(Package.targets.test.inputs.some(pattern => matchesGlob(file, pattern)), file).toBe(true)
  }
})

it("rejects stale reviews and broken dependencies with independent results", () => {
  const root = mkdtempSync(join(tmpdir(), "smithers-measure-"))
  try {
    for (const file of files) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      copyFileSync(file, join(root, file))
    }
    const write = (file: string, text: string) => writeFileSync(join(root, file), text)
    const metrics = join(root, "metrics")
    const run = (status: number, audit: string, dag: string) => {
      write("metrics", "")
      const result = spawnSync("bash", [".uphill/measure.sh"], {
        cwd: root, encoding: "utf8", env: { ...process.env, UPHILL_METRICS: metrics }
      })
      expect(result.status, result.stderr).toBe(status)
      expect(readFileSync(metrics, "utf8")).toBe("audit SAFETY.md " + audit + "\ndag PACKAGE.ts " + dag + "\n")
      return result.stderr
    }
    mkdirSync(join(root, "src"))
    const source = "export const size = 1"
    const digest = createHash("sha256").update(source).digest("hex")
    write("src/example.ts", source)
    write("SAFETY.md", "| `src/example.ts` | " + digest + " | [TEST] Reviewed fixture |\n")
    write("PACKAGE.ts", "export const Package = { targets: { test: {}, ci: { deps: ['test'] } } }")
    run(0, "pass", "pass")
    write("src/example.ts", source + "0")
    expect(run(1, "fail", "pass")).toContain("src/example.ts")
    write("src/example.ts", source)
    write("PACKAGE.ts", "export const Package = { targets: { ci: { deps: ['missing'] } } }")
    expect(run(1, "pass", "fail")).toContain("missing")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
