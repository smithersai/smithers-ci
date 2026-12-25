// Runs one test file and records everything its verdict can depend on: the
// kernel's view of files, directories and sockets (strace), and V8's view of
// which functions ran.
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { holesOf, moduleKind, runtimeText } from "./residual.mjs"

const WITNESS = new URL("./witness.mjs", import.meta.url).href
const CALLS = "trace=%file,getdents64,connect,sendto,sendmsg,bind,io_uring_setup"
const MODULE = /\.[cm]?[jt]s$/
// The fields of package.json that Node's module loader looks at.
const LOADER_FIELDS = ["name", "main", "type", "exports", "imports"]

export const digest = (data) => createHash("sha256").update(data).digest("hex")

const fileMemo = new Map()
function fileDigest(path, whole) {
  const st = statSync(path, { throwIfNoEntry: false })
  if (!st) return "absent"
  if (!st.isFile()) return st.isDirectory() ? "directory" : "other"
  const id = `${path}\0${st.size}\0${st.mtimeMs}\0${st.ctimeMs}`
  // Programs and system files are large and stable; repository files are read.
  if (!whole && fileMemo.has(id)) return fileMemo.get(id)
  const value = digest(readFileSync(path))
  fileMemo.set(id, value)
  return value
}
const listing = (path) => {
  try {
    return digest(readdirSync(path).sort().join("\0"))
  } catch {
    return "absent"
  }
}
function loaderView(path) {
  try {
    const json = JSON.parse(readFileSync(path, "utf8"))
    return digest(JSON.stringify(LOADER_FIELDS.map((k) => json[k] ?? null)))
  } catch {
    return "unreadable"
  }
}

export function environment(root) {
  return { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? "/tmp", LANG: "C.UTF-8", TZ: "UTC", PWD: root }
}

// The working directory's own path is left out: a checkout may move.
const setting = () => digest(JSON.stringify([process.version, process.env.PATH, process.env.HOME]))

function run(command, args, options) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] })
    const out = []
    child.stdout.on("data", (c) => out.push(c))
    child.stderr.on("data", (c) => out.push(c))
    child.on("error", fail)
    child.on("close", (code, signal) => done({ code: code ?? 1, signal, output: Buffer.concat(out).toString("utf8") }))
  })
}

/** The plain verdict of one test file, with nothing recorded. */
export const execute = (root, unit, timeout = 0) => run(process.execPath, [unit], { cwd: root, env: environment(root), timeout, killSignal: "SIGKILL" })

function readTrace(dir, root, scratch) {
  const reads = new Map()
  const lists = new Set()
  const writes = new Set()
  const programs = []
  let open = null // why the run cannot be cached
  let moved = false
  const outside = (p) => /^\/(proc|sys|dev)(\/|$)/.test(p) || p === scratch || p.startsWith(`${scratch}/`)
  const touch = (path, opened) => {
    if (!outside(path)) reads.set(path, (reads.get(path) ?? 0) + (opened ? 1 : 0))
  }
  for (const name of readdirSync(dir)) {
    for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
      const call = /^(\w+)\((.*)\)\s+= (-?\d+)/.exec(line)
      if (!call) {
        if (/^\w+\(/.test(line) && !/^exit|^\w+\(.*\)\s+= \?/.test(line)) open ??= "a call that could not be read"
        continue
      }
      const [, op, args, code] = call
      const ok = Number(code) >= 0
      if (op === "io_uring_setup") {
        if (ok) open ??= "io_uring"
        continue
      }
      if (["connect", "sendto", "sendmsg", "bind"].includes(op)) {
        if (/AF_INET/.test(args)) open ??= "network"
        continue
      }
      if (op === "getdents64") {
        const at = /^\d+<([^>]*)>/.exec(args)
        if (!at) open ??= "a directory that could not be named"
        else if (!outside(at[1])) lists.add(at[1])
        continue
      }
      if (op === "chdir") moved = true
      if (op === "getcwd") continue
      const named = [...args.matchAll(/(?:(AT_FDCWD|\d+)<([^>]*)>, )?"((?:[^"\\]|\\.)*)"/g)]
      const paths = op === "execve" ? named.slice(0, 1) : op.startsWith("rename") || op.startsWith("link") || op.startsWith("symlink") ? named : named.slice(0, 1)
      for (const [, , base, raw] of paths) {
        if (raw.includes("\\")) {
          open ??= "a path that could not be read"
          continue
        }
        if (!isAbsolute(raw) && !base && moved) {
          open ??= "a relative path after chdir"
          continue
        }
        const path = raw === "" ? (base ?? root) : resolve(base ?? root, raw)
        const mutates =
          (/^open|^creat/.test(op) && (op.startsWith("creat") || /O_(WRONLY|RDWR|CREAT|TRUNC)/.test(args))) ||
          /^(unlink|rename|mkdir|rmdir|link|symlink|truncate|chmod|fchmodat|chown|fchownat|lchown|utime|futimesat|mknod|setxattr)/.test(op)
        if (mutates) {
          if (!outside(path)) writes.add(path)
          continue
        }
        touch(path, ok && op.startsWith("open"))
        if (op === "execve" && ok) programs.push(path)
      }
    }
  }
  if (writes.size) open ??= `writes ${relative(root, [...writes][0])}`
  return { reads, lists, programs, open }
}

/** Runs `unit` (a path from `root`) and returns its verdict and record. */
export async function record(root, unit, { scratch }) {
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, "rec-"))
  const env = {
    ...environment(root),
    TMPDIR: scratch,
    NODE_V8_COVERAGE: join(dir, "v8"),
    NODE_OPTIONS: `--import=${WITNESS}`,
    PORT4042_NOTES: join(dir, "notes")
  }
  mkdirSync(join(dir, "trace"))
  const started = Date.now()
  const result = await run(
    "strace",
    ["-ff", "--seccomp-bpf", "-qq", "-y", "-s", "0", "-e", CALLS, "-e", "inject=io_uring_setup:error=ENOSYS", "-e", "signal=none", "-o", join(dir, "trace", "t"), process.execPath, unit],
    { cwd: root, env }
  )
  const verdict = { code: result.code, output: result.output }
  if (result.code !== 0) return { verdict, record: null, why: "failed" }

  const seen = readTrace(join(dir, "trace"), root, scratch)
  if (seen.open) return { verdict, record: null, why: seen.open }
  const notes = existsSync(join(dir, "notes")) ? new Set(readFileSync(join(dir, "notes"), "utf8").trim().split("\n")) : new Set()

  // One coverage file per process; a process that left none was not seen.
  const reports = existsSync(join(dir, "v8")) ? readdirSync(join(dir, "v8")).filter((f) => f.endsWith(".json")) : []
  const loaded = new Map()
  const scopes = new Map()
  for (const file of reports) {
    const nearest = new Set()
    for (const script of JSON.parse(readFileSync(join(dir, "v8", file), "utf8")).result) {
      if (!script.url.startsWith("file://")) continue
      const path = fileURLToPath(script.url.replace(/[?#].*$/, ""))
      loaded.set(path, [...(loaded.get(path) ?? []), script.functions])
      for (let at = dirname(path); ; at = dirname(at)) {
        if (seen.reads.has(join(at, "package.json")) && existsSync(join(at, "package.json"))) {
          nearest.add(join(at, "package.json"))
          break
        }
        if (at === dirname(at)) break
      }
    }
    for (const path of nearest) scopes.set(path, (scopes.get(path) ?? 0) + 1)
  }
  const node = seen.programs.filter((p) => basename(p) === "node").length
  const functions = !notes.has("source") && reports.length === node

  const files = {}
  const modules = {}
  for (const [path, opens] of seen.reads) {
    const inside = path === root || path.startsWith(`${root}/`)
    const now = statSync(path, { throwIfNoEntry: false })
    if (inside && now?.isFile() && now.mtimeMs > started) {
      return { verdict, record: null, why: `${relative(root, path)} changed during the run` }
    }
    const name = inside ? relative(root, path) || "." : path
    files[name] = fileDigest(path, inside)
    if (!functions || !inside) continue
    // Exactly the loader's own reads. One more, and the program read the file as data.
    if (basename(path) === "package.json" && opens > 0 && opens <= (scopes.get(path) ?? 0)) {
      modules[name] = { view: loaderView(path) }
    } else if (MODULE.test(path) && loaded.has(path) && opens <= loaded.get(path).length && !path.includes("/node_modules/")) {
      const raw = readFileSync(path, "utf8")
      if (raw.charCodeAt(0) === 0xfeff) continue
      const text = runtimeText(path, raw)
      modules[name] = { text, kind: moduleKind(text), holes: holesOf(text, loaded.get(path)), positions: notes.has("positions") }
    }
  }
  const lists = Object.fromEntries([...seen.lists].map((p) => [p.startsWith(`${root}/`) || p === root ? relative(root, p) || "." : p, listing(p)]))
  return { verdict, record: { unit, setting: setting(), files, lists, modules, functions, notes: [...notes] }, why: null }
}

/** Current digests of a checkout, read at most once per path. */
export class Checkout {
  constructor(root) {
    this.root = root
    this.memo = new Map()
  }
  get(what, name) {
    const key = `${what}\0${name}`
    if (!this.memo.has(key)) {
      const path = resolve(this.root, name)
      const value =
        what === "file" ? fileDigest(path, !isAbsolute(name))
        : what === "list" ? listing(path)
        : what === "view" ? loaderView(path)
        : existsSync(path) ? readFileSync(path, "utf8") : null
      this.memo.set(key, value)
    }
    return this.memo.get(key)
  }
}

/** Why a recorded pass no longer stands, or null while it does. */
export function staleBecause(record, checkout, grain, compare) {
  if (record.setting !== setting()) return "the environment"
  for (const [name, was] of Object.entries(record.lists)) if (checkout.get("list", name) !== was) return `${name}/`
  for (const [name, was] of Object.entries(record.files)) {
    if (checkout.get("file", name) === was) continue
    const module = grain === "function" ? record.modules[name] : undefined
    if (module?.view && checkout.get("view", name) === module.view) continue
    if (module?.text !== undefined) {
      const raw = checkout.get("text", name)
      if (raw !== null) {
        let text
        try {
          text = runtimeText(name, raw)
        } catch {
          return name
        }
        if (compare(module.text, text, module.holes, module)) continue
      }
    }
    return name
  }
  return null
}
