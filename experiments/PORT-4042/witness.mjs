// Preloaded into every node process of a recorded test. It notes the ways a
// program can see source text or positions without entering a function.
import { appendFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import util from "node:util"

const out = process.env.PORT4042_NOTES
const seen = new Set()
const note = (what) => {
  if (!out || seen.has(what)) return
  seen.add(what)
  appendFileSync(out, `${what}\n`)
}
if (out) {
  const toString = Function.prototype.toString
  const patched = {
    toString() {
      note("source")
      return Reflect.apply(toString, this, [])
    }
  }.toString
  Object.defineProperty(Function.prototype, "toString", { value: patched, writable: true, configurable: true })

  let own
  const format = (error, frames) => {
    note("positions")
    if (typeof own === "function") return own(error, frames)
    let head
    try {
      head = String(Error.prototype.toString.call(error))
    } catch {
      head = "Error"
    }
    return frames.length ? `${head}\n    at ${frames.join("\n    at ")}` : head
  }
  Object.defineProperty(Error, "prepareStackTrace", {
    configurable: true,
    enumerable: false,
    get: () => (typeof own === "function" ? own : format),
    set(value) {
      note("positions")
      own = value
    }
  })
  if (util.getCallSites) {
    const sites = util.getCallSites
    util.getCallSites = (...args) => {
      note("positions")
      return sites(...args)
    }
    syncBuiltinESMExports()
  }
  process.on("worker", () => note("source"))
}
