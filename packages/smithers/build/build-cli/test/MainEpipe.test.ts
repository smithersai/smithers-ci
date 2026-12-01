import { spawn } from "node:child_process"
import { EventEmitter, once } from "node:events"
import { fileURLToPath } from "node:url"
import { describe, expect, it, vi } from "vitest"
import { installEpipeHandler } from "../src/Reporter.ts"

describe("installEpipeHandler", () => {
  it.skipIf(process.platform === "win32")(
    "exits successfully when the caller closes the help output pipe",
    async () => {
      const main = fileURLToPath(new URL("../src/main.js", import.meta.url))
      const child = spawn(process.execPath, [main, "--help"], { stdio: ["ignore", "pipe", "pipe"] })
      const closed = once(child, "close")
      const diagnostics: Array<Buffer> = []
      child.stderr.on("data", (bytes: Buffer) => diagnostics.push(bytes))
      child.stdout.destroy()
      expect(await closed, Buffer.concat(diagnostics).toString()).toEqual([0, null])
    }
  )

  it("invokes onPipeClose cleanly on EPIPE errors", () => {
    const stream = new EventEmitter()
    const onPipeClose = vi.fn()
    installEpipeHandler(stream as unknown as NodeJS.WriteStream, onPipeClose)
    const err = Object.assign(new Error("write EPIPE"), { code: "EPIPE" })
    stream.emit("error", err)
    expect(onPipeClose).toHaveBeenCalledTimes(1)
  })

  it("rethrows non-EPIPE stream errors", () => {
    const stream = new EventEmitter()
    const onPipeClose = vi.fn()
    installEpipeHandler(stream as unknown as NodeJS.WriteStream, onPipeClose)
    const err = Object.assign(new Error("ENOSPC"), { code: "ENOSPC" })
    expect(() => stream.emit("error", err)).toThrow("ENOSPC")
    expect(onPipeClose).not.toHaveBeenCalled()
  })
})
