import { execFileSync } from "node:child_process"
import { join, resolve } from "node:path"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const packages = ["packages/smithers/build", "packages/smithers/build/targets", "packages/smithers/build/build-cli"]

/** Pack the coordinated release with registry-ready manifests before any version exists on npm. */
export function packCandidates(destination) {
  mkdirSync(destination, { recursive: true })
  const entries = []
  for (const directory of [...packages, "."]) {
    const cwd = resolve(root, directory)
    const { name, version } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"))
    if (directory === ".") {
      execFileSync("npm", ["pack", "--pack-destination", destination], { cwd, stdio: "inherit" })
    } else {
      execFileSync("pnpm", ["build"], { cwd, stdio: "inherit" })
      execFileSync("pnpm", ["pack", "--pack-destination", destination], { cwd, stdio: "pipe" })
    }
    const filename = name.replace(/^@/, "").replace("/", "-") + "-" + version + ".tgz"
    entries.push({ name, version, filename })
  }
  writeFileSync(join(destination, "manifest.json"), JSON.stringify(entries, null, 2) + "\n")
  return entries
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("usage: node scripts/pack-candidates.mjs <directory>")
  packCandidates(resolve(process.argv[2]))
}
