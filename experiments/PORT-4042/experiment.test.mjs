// Run with: node --experimental-vm-modules --test experiments/PORT-4042/experiment.test.mjs
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"
import { runSuite } from "./cli.mjs"
import { bodyOf, sameResidual } from "./residual.mjs"

const scratch = mkdtempSync(join(tmpdir(), "port-4042-test-"))
let next = 0
const past = new Date(Date.now() - 60_000)

/** Records `files`, applies `edit`, and says whether a.test.mjs was reused. */
async function after(files, edit, grain = "function") {
  const root = join(scratch, `repo-${next++}`)
  const write = (all) => {
    for (const [name, text] of Object.entries(all)) {
      mkdirSync(dirname(join(root, name)), { recursive: true })
      writeFileSync(join(root, name), text)
      utimesSync(join(root, name), past, past)
    }
  }
  write(files)
  const options = { jobs: 1, scratch: join(scratch, "work"), grain }
  const first = await runSuite(root, options)
  const unit = Object.keys(first.results).find((u) => u.startsWith("a.test"))
  assert.equal(first.results[unit].code, 0, first.results[unit].output)
  write(edit)
  const second = await runSuite(root, { ...options, store: first.store })
  return { ...second.results[unit], uncached: first.results[unit].uncached }
}

const LIB = `export function used(a) {
  return a + 1
}
export function idle(a) {
  return a - 1
}
`
const TEST = `import assert from "node:assert"
import { used } from "./lib.mjs"
assert.equal(used(1), 2)
`
const base = { "lib.mjs": LIB, "a.test.mjs": TEST }
const idleEdit = { "lib.mjs": LIB.replace("a - 1", "a - 2 // longer\n  + 0") }

describe("what is reused", () => {
  it("keeps a pass when only a body it never entered changed", async () => {
    assert.equal((await after(base, idleEdit)).reused, true)
  })
  it("reruns that same edit when whole files are compared", async () => {
    assert.equal((await after(base, idleEdit, "file")).reused, false)
  })
  it("reads through types", async () => {
    const lib = `export function used(a: number): number { return a + 1 }\nexport function idle(a: number, b: string): void { a = 1 }\n`
    const files = { "lib.ts": lib, "a.test.mjs": TEST.replace("lib.mjs", "lib.ts") }
    assert.equal((await after(files, { "lib.ts": lib.replace("a = 1", "a = 2 as number") })).reused, true)
    assert.equal((await after(files, { "lib.ts": lib.replace("a + 1", "a + 2") })).code, 1)
  })
  it("ignores package.json fields the module loader never reads", async () => {
    const pkg = (version, type) => JSON.stringify({ name: "x", version, type })
    const files = { "lib.js": LIB, "a.test.mjs": TEST.replace("lib.mjs", "lib.js"), "package.json": pkg("1.0.0", "module") }
    assert.equal((await after(files, { "package.json": pkg("1.0.1", "module") })).reused, true)
    assert.equal((await after(files, { "package.json": pkg("1.0.0", "commonjs") })).reused, false)
  })
})

describe("what must rerun", () => {
  const cases = {
    "a body that ran": [base, { "lib.mjs": LIB.replace("a + 1", "a + 2") }],
    "a parameter list of an idle function": [base, { "lib.mjs": LIB.replace("idle(a)", "idle(a, b)") }],
    "code smuggled out of an idle body": [base, { "lib.mjs": LIB.replace("return a - 1", "return a - 1\n}\nglobalThis.x = 1\nfunction more() {") }],
    "a syntax error in an idle body": [base, { "lib.mjs": LIB.replace("a - 1", "a - ") }],
    "an early error only the whole file shows": [base, { "lib.mjs": LIB.replace("return a - 1", "let a = 1; return a") }],
    "a new statement at the top level": [base, { "lib.mjs": `globalThis.x = 1\n${LIB}` }],
    "an idle function whose text was printed": [
      { ...base, "a.test.mjs": `${TEST}import { idle } from "./lib.mjs"\nassert.match(String(idle), /a - 1/)\n` }, idleEdit
    ],
    "lines that moved under a stack trace": [
      { "lib.mjs": "export function idle() {\n  return 1\n}\nexport function used() { throw new Error('x') }\n",
        "a.test.mjs": `import assert from "node:assert"\nimport { used } from "./lib.mjs"\ntry { used() } catch (e) { assert.match(e.stack, /lib.mjs:4:/) }\n` },
      { "lib.mjs": "export function idle() {\n  return 1\n  + 1\n}\nexport function used() { throw new Error('x') }\n" }
    ],
    "a source file read as data": [
      { ...base, "a.test.mjs": `${TEST}import { readFileSync } from "node:fs"\nassert.match(readFileSync(new URL("./lib.mjs", import.meta.url), "utf8"), /a - 1/)\n` }, idleEdit
    ],
    "a body entered only while the process exits": [
      { ...base, "a.test.mjs": `${TEST}import { idle } from "./lib.mjs"\nprocess.on("exit", () => { if (idle(2) !== 1) process.exitCode = 1 })\n` }, idleEdit
    ],
    "a body entered only in a child process": [
      { ...base, "child.mjs": `import { idle } from "./lib.mjs"\nprocess.exit(idle(1))\n`,
        "a.test.mjs": `${TEST}import { spawnSync } from "node:child_process"\nassert.equal(spawnSync(process.execPath, ["child.mjs"]).status, 0)\n` }, idleEdit
    ],
    "a child that was killed before it could report": [
      { ...base, "child.mjs": `import { idle } from "./lib.mjs"\nidle(1)\nprocess.kill(process.pid, "SIGKILL")\n`,
        "a.test.mjs": `${TEST}import { spawnSync } from "node:child_process"\nassert.equal(spawnSync(process.execPath, ["child.mjs"]).signal, "SIGKILL")\n` }, idleEdit
    ],
    "a body entered only in a worker": [
      { ...base, "w.mjs": `import { idle } from "./lib.mjs"\nprocess.exit(idle(1))\n`,
        "a.test.mjs": `${TEST}import { Worker } from "node:worker_threads"\nnew Worker(new URL("./w.mjs", import.meta.url)).on("exit", (c) => assert.equal(c, 0))\n` }, idleEdit
    ],
    "an export added to CommonJS from an idle body": [
      { "lib.cjs": "exports.used = (a) => a + 1\nfunction idle() { return 1 }\n",
        "a.test.mjs": `import assert from "node:assert"\nimport * as lib from "./lib.cjs"\nassert.equal("extra" in lib, false)\n` },
      { "lib.cjs": "exports.used = (a) => a + 1\nfunction idle() { exports.extra = 1 }\n" }
    ],
    "a file that was missing": [
      { ...base, "a.test.mjs": `${TEST}import { existsSync } from "node:fs"\nassert.equal(existsSync("flag"), false)\n` }, { flag: "" }
    ],
    "a directory that gained a file": [
      { ...base, "d/one": "", "a.test.mjs": `${TEST}import { readdirSync } from "node:fs"\nassert.equal(readdirSync("d").length, 1)\n` }, { "d/two": "" }
    ],
    "data a shell command read": [
      { ...base, "data.txt": "1", "a.test.mjs": `${TEST}import { execSync } from "node:child_process"\nassert.equal(String(execSync("cat data.txt")), "1")\n` }, { "data.txt": "2" }
    ]
  }
  for (const [name, [files, edit]] of Object.entries(cases)) {
    it(name, async () => {
      const result = await after(files, edit)
      assert.equal(result.uncached, null, "the first run must have been kept, or this proves nothing")
      assert.equal(result.reused, false)
    })
  }
  it("a test that writes into the repository or uses the network, always", async () => {
    const wrote = await after({ ...base, "a.test.mjs": `${TEST}import { writeFileSync } from "node:fs"\nwriteFileSync("out", "1")\n` }, {})
    assert.equal(wrote.reused, false)
    assert.match(wrote.uncached, /writes out/)
    const net = await after({ ...base, "a.test.mjs": `${TEST}import { createServer } from "node:net"\nconst s = createServer().listen(0, "127.0.0.1", () => s.close())\n` }, {})
    assert.equal(net.reused, false)
    assert.match(net.uncached, /network/)
  })
})

describe("bodies", () => {
  const body = (text) => {
    const b = bodyOf(text, 0, text.length)
    return b && [b.kind, text.slice(b.start, b.end)]
  }
  it("finds the body and kind of each function form", () => {
    assert.deepEqual(body("function f(a, b = ')') {1}"), ["plain", "1"])
    assert.deepEqual(body("async (x) => {1}"), ["async", "1"])
    assert.deepEqual(body("x => {1}"), ["plain", "1"])
    assert.deepEqual(body("async *g() {1}"), ["asyncGenerator", "1"])
    assert.deepEqual(body("async() {1}"), ["plain", "1"])
    assert.deepEqual(body("get q() {1}"), ["plain", "1"])
  })
  it("keeps what it cannot read", () => {
    for (const text of ["(x) => x + 1", "['a' + 1]() {1}", "f(a = /[)]/) {1}", "f(a = `)`) {1}"]) assert.equal(body(text), null, text)
  })
  it("proves edits in several bodies at once, and refuses one that is not a body", () => {
    const before = "function a() { 1 }\nfunction b() { 2 }\n"
    const holes = [{ start: 14, end: 17, kind: "plain" }, { start: 33, end: 36, kind: "plain" }]
    assert.equal(sameResidual(before, "function a() { 10 }\nfunction b() { 20 }\n", holes), true)
    assert.equal(sameResidual(before, "function a() { 1 // }\nfunction b() { 2 }\n", holes), false, "swallowed brace")
    assert.equal(sameResidual(before, "function a() { 1 // }\n}\nfunction b() { 2 }\n", holes), true, "only a comment")
    assert.equal(sameResidual(before, "function a() { 10 }\nx()\nfunction b() { 20 }\n", holes), false)
  })
})
