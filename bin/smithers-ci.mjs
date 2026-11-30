#!/usr/bin/env node
const [command, ...rest] = process.argv.slice(2)
const cloudCommands = ["audit", "auth", "wiki", "home", "history", "store", "mcp"]
if (command === "cloud" || cloudCommands.includes(command)) {
  const { runCli } = await import("../src/cli/main.ts")
  process.exitCode = await runCli(command === "cloud" ? rest : [command, ...rest], process.cwd())
} else {
  await import("#incremental-bin")
}
