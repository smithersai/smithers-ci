// Residual sources: which edits can a finished test process not have noticed?
//
// A test process that never entered a function cannot depend on that function's
// body. Its residual source is the file with every such body cut out. If a new
// version of the file equals the old one everywhere outside those holes, and
// each hole still holds exactly one function body, a rerun takes the same path
// and never enters a hole, so the recorded verdict still stands.
//
// V8 supplies both facts: precise counts say which functions ran, and its own
// parser says whether replacement text is one function body. Anything this file
// does not understand is kept in the residual, which costs a rerun, never a
// stale pass.
import { stripTypeScriptTypes } from "node:module"
import vm from "node:vm"

const TS = /\.[cm]?ts$/
const WORD = "[\\p{ID_Start}$_][\\p{ID_Continue}$\\u200c\\u200d]*"
const HEAD = new RegExp(`^(?:static\\s+)?(async\\b\\s*)?(?:function\\b\\s*)?(\\*\\s*)?(?:(?:get|set)\\s+)?#?(?:${WORD})?\\s*$`, "u")
const BARE_ARROW = new RegExp(`^(async\\s+)?${WORD}\\s*=>\\s*\\{`, "u")
const make = {
  plain: Function,
  async: (async () => {}).constructor,
  generator: function* () {}.constructor,
  asyncGenerator: async function* () {}.constructor
}

export const isTypeScript = (path) => TS.test(path)

/** Files repeat across tests, so each text is parsed once. */
const memo = (work) => {
  const known = new Map()
  return (text) => {
    if (!known.has(text)) known.set(text, work(text))
    return known.get(text)
  }
}
const strip = memo((text) => stripTypeScriptTypes(text, { mode: "strip" }))

/** The text V8 ran. Type stripping keeps every offset, so counts still line up. */
export function runtimeText(path, text) {
  return isTypeScript(path) ? strip(text) : text
}

/** Index after the bracket that closes the one at `at`, or -1 when unsure. */
function closing(text, at) {
  let depth = 0
  for (let i = at; i < text.length; i++) {
    const c = text[i]
    if (c === "'" || c === '"') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++
    } else if (c === "/" || c === "`") return -1 // a regex, comment or template
    else if (c === "(" || c === "[" || c === "{") depth++
    else if (c === ")" || c === "]" || c === "}") if (--depth === 0) return i + 1
  }
  return -1
}

/** The body of the function V8 reports at [start, end), or null to keep it. */
export function bodyOf(text, start, end) {
  if (text[end - 1] !== "}") return null
  const source = text.slice(start, end)
  let open
  let head
  const bare = BARE_ARROW.exec(source)
  if (bare) {
    open = bare[0].length - 1
    head = [null, bare[1]]
  } else {
    const params = source.indexOf("(")
    if (params < 0) return null
    const prefix = source.slice(0, params)
    head = HEAD.exec(prefix)
    if (!head) return null
    const after = closing(source, params)
    if (after < 0) return null
    const gap = /^\s*(=>\s*)?\{/.exec(source.slice(after))
    if (!gap) return null
    open = after + gap[0].length - 1
    // `async(x) {}` is a method that happens to be named async.
    if (prefix.trim() === "async" && !gap[1]) head = []
  }
  const kind = head[1] ? (head[2] ? "asyncGenerator" : "async") : head[2] ? "generator" : "plain"
  return { start: start + open + 1, end: end - 1, kind }
}

/** Holes no run entered. `runs` is one V8 `functions` array per loaded copy. */
export function holesOf(text, runs) {
  const seen = new Map()
  for (const functions of runs) {
    for (const fn of functions) {
      const { startOffset, endOffset, count } = fn.ranges[0]
      const key = `${startOffset}:${endOffset}`
      const entry = seen.get(key) ?? { startOffset, endOffset, count: 0, copies: 0, synthetic: false }
      entry.count += count
      entry.copies += 1
      if (fn.functionName.startsWith("<")) entry.synthetic = true
      seen.set(key, entry)
    }
  }
  const holes = []
  let covered = 0
  const idle = [...seen.values()]
    .filter((f) => f.count === 0 && !f.synthetic && f.copies === runs.length && f.endOffset <= text.length)
    .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)
  for (const fn of idle) {
    if (fn.startOffset < covered) continue
    const body = bodyOf(text, fn.startOffset, fn.endOffset)
    if (!body) continue
    holes.push(body)
    covered = fn.endOffset
  }
  return holes
}

/** How V8 can load this text, or null when it cannot. */
export const moduleKind = memo((text) => {
  const code = text.replace(/^#!.*/, "")
  try {
    vm.compileFunction(code, ["exports", "require", "module", "__filename", "__dirname"])
    return "commonjs"
  } catch {}
  if (!vm.SourceTextModule) throw new Error("run with --experimental-vm-modules")
  try {
    new vm.SourceTextModule(code)
    return "module"
  } catch {
    return null
  }
})

/** Is `text` exactly one function body? The Function constructor parses it alone. */
function isBody(text, kind, strict) {
  const last = text.slice(text.lastIndexOf("\n") + 1)
  if (last.includes("//") || /<!--|-->|source(?:Mapping)?URL/.test(text)) return false
  try {
    make[kind](strict ? `"use strict";${text}` : text)
    return true
  } catch {
    return false
  }
}

const shape = (text) => `${text.split("\n").length}:${text.length - text.lastIndexOf("\n")}`

/**
 * Can the process that ran `before` with these holes tell `after` from it?
 * `positions` is set when the process read a stack trace, so nothing it kept
 * may move. Returns true only with a proof; a false means "run it".
 */
export function sameResidual(before, after, holes, { positions = false, kind } = {}) {
  if (before === after) return true
  if (holes.length === 0) return false
  kind ??= moduleKind(before)
  if (kind === null || moduleKind(after) !== kind) return false
  const kept = []
  let from = 0
  for (const hole of holes) {
    kept.push(before.slice(from, hole.start))
    from = hole.end
  }
  kept.push(before.slice(from))
  if (!after.startsWith(kept[0])) return false

  const accepts = (hole, next) => {
    const old = before.slice(hole.start, hole.end)
    if (old === next) return true
    if (positions && shape(old) !== shape(next)) return false
    // Named exports of a CommonJS file are found by scanning its whole text.
    if (kind === "commonjs" && /exports|__esModule/.test(old + next)) return false
    return isBody(next, hole.kind, kind === "module")
  }
  let budget = 2000
  // Any alignment is a proof, so search order affects only how much is reused.
  const align = (at, i) => {
    for (; i < holes.length; i++) {
      const same = before.slice(holes[i].start, holes[i].end) + kept[i + 1]
      if (!after.startsWith(same, at)) break
      at += same.length
    }
    if (i === holes.length) return at === after.length
    const tail = kept[i + 1]
    for (let next = after.indexOf(tail, at); next >= 0; next = after.indexOf(tail, next + 1)) {
      if (--budget < 0) return false
      if (accepts(holes[i], after.slice(at, next)) && align(next + tail.length, i + 1)) return true
    }
    return false
  }
  return align(kept[0].length, 0)
}
