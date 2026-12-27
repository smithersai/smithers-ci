import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, onTestFinished } from "vitest"
import { inspectTsconfig } from "./Tsconfig.ts"

describe("tsconfig package bases", () => {
  const base = "@tsconfig/node22/tsconfig.json"

  function inspect(config: object) {
    const root = mkdtempSync(join(tmpdir(), "smithers-ci-tsconfig-"))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    writeFileSync(join(root, "tsconfig.json"), JSON.stringify(config))
    writeFileSync(join(root, "local.json"), JSON.stringify({ compilerOptions: { strict: true } }))
    writeFileSync(join(root, "nested.json"), JSON.stringify({ extends: base }))
    return inspectTsconfig(root)
  }

  it("preserves explicit flags and leaves unknown inherited flags unresolved", () => {
    expect(inspect({ extends: base, compilerOptions: { strict: true } })).toEqual({
      exists: true, strict: true, noUncheckedIndexedAccess: null
    })
    expect(inspect({ extends: base, compilerOptions: { noUncheckedIndexedAccess: false } })).toEqual({
      exists: true, strict: null, noUncheckedIndexedAccess: false
    })
  })

  it("applies bases in order, including nested unresolved settings", () => {
    expect(inspect({ extends: [base, "./local"] }).strict).toBe(true)
    expect(inspect({ extends: ["./local", base] }).strict).toBeNull()
    expect(inspect({ extends: ["./local", "./nested"] }).strict).toBeNull()
  })

  it("keeps cycles and missing local configurations unknown", () => {
    for (const path of ["./tsconfig", "./missing"]) {
      expect(inspect({ extends: path, compilerOptions: { strict: true } }).strict).toBeNull()
    }
  })
})
