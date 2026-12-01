import { packCandidates } from "./pack-candidates.mjs"
// Install the publishable artifact outside the repository, as an ordinary consumer would.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const manifest = JSON.parse(readFileSync("package.json", "utf8"))
const work = mkdtempSync(join(tmpdir(), "smithers-ci-package-"))
const consumer = join(work, "consumer")
const output = resolve("dist/npm")
// --offline resolves the consumer install from the npm cache, for reruns with no registry access.
const offline = process.argv.includes("--offline") ? ["--offline"] : []
const node = (args) => execFileSync(process.execPath, args, { cwd: consumer, encoding: "utf8" })

try {
  const entries = packCandidates(work)
  const buildTarballs = entries.filter((entry) => entry.name !== manifest.name).map((entry) => join(work, entry.filename))
  const filename = manifest.name + "-" + manifest.version + ".tgz"
  const tarball = join(work, filename)
  mkdirSync(consumer)
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }))
  execFileSync("npm", ["install", ...offline, "--ignore-scripts", "--no-audit", "--no-fund", ...buildTarballs, tarball, "@types/node@" + manifest.devDependencies["@types/node"]], { cwd: consumer, stdio: "inherit" })
  const ui = join(consumer, "node_modules", manifest.name, "dist", "ui")
  const index = readFileSync(join(ui, "index.html"), "utf8")
  const scripts = [...index.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1])
  assert.ok(scripts.length, "the published Factory UI must load its application")
  for (const script of scripts) assert.ok(statSync(join(ui, script)).isFile(), script)

  const entry = (subpath) => manifest.name + subpath.slice(1)
  const imports = Object.keys(manifest.exports).filter((key) => key !== "./package.json").map(entry)
  for (const path of ["esm/effect-resolution.d.ts", "esm/internal/js-extension-siblings.d.ts", "vendor/platform-node.d.ts", "vendor/node-shared/NodeFileSystem.d.ts"]) {
    assert.ok(statSync(join(consumer, "node_modules/@smthrs/build-cli/dist", path)).isFile(), path)
  }
  const probe = `
    import assert from "node:assert/strict"
    for (const specifier of ${JSON.stringify(imports)}) {
      assert.match(import.meta.resolve(specifier), /\\.js$/)
      const api = await import(specifier)
      assert.ok(Object.keys(api).length, specifier)
    }
    const { createRequire } = await import("node:module")
    const require = createRequire(import.meta.url)
    for (const name of ["@smthrs/build", "@smthrs/targets", "@smthrs/build-cli", "@smthrs/build-cli/TrustedReview"]) {
      assert.ok(Object.keys(await import(name)).length, name)
      assert.ok(Object.keys(require(name)).length, name)
    }
    for (const name of ["@smthrs/build", "@smthrs/targets", "@smthrs/build-cli"]) {
      assert.equal(require(name + "/package.json").version, ${JSON.stringify(manifest.version)})
    }
    import { Audit, Trust, Command } from "smithers-ci"
    assert.equal(Command.name, "smithers-ci")
    import { ratingForScore } from "smithers-ci/audit"
    assert.equal(Audit.ratingForScore, ratingForScore)
    assert.equal(ratingForScore(100), "pass")
    assert.ok(Trust.VALID_TRUST_TIERS.has("untrusted:community"))
  `
  node(["--input-type=module", "-e", probe])
  // Resolve the shared-cache launcher in the installed package and run its real CLI.
  const launch = node(["--input-type=module", "-e", `
    import { smthrsWithToken } from "./node_modules/smithers-ci/packages/ci/dist/esm/cli/Install.js"
    console.log(JSON.stringify(smthrsWithToken()))
  `])
  const [executable, starter, cliScript] = JSON.parse(launch)
  assert.match(execFileSync(executable, [starter, cliScript, "--help"], { cwd: consumer, encoding: "utf8", input: "" }), /smthrs/)
  const types = imports.map((name, index) => `import * as api${index} from ${JSON.stringify(name)}\nvoid api${index}`).join("\n")
  writeFileSync(join(consumer, "check.mts"), types + '\nimport { ratingForScore } from "smithers-ci/audit"\nconst score: "pass" | "average" | "fail" = ratingForScore(90)\nvoid score\n')
  node([resolve("node_modules/typescript/bin/tsc"), "--module", "nodenext", "--target", "es2023", "--types", "node", "--strict", "--noEmit", "check.mts"])
  const cli = join(consumer, "node_modules/.bin/smithers-ci")
  assert.match(execFileSync(cli, ["--help"], { cwd: consumer, encoding: "utf8" }), /inventory/)
  assert.match(execFileSync(cli, ["cloud", "--help"], { cwd: consumer, encoding: "utf8" }), /smithers-ci cloud inventory/)
  const incremental = spawnSync(cli, ["inventory", "--json"], { cwd: consumer, encoding: "utf8" })
  assert.notEqual(incremental.status, 0)
  assert.match(incremental.stderr, /not a git repository with a commit/)
  const inventory = JSON.parse(execFileSync(cli, ["cloud", "inventory", "--json"], { cwd: consumer, encoding: "utf8" }))
  assert.deepEqual(inventory.workflows, [])
  // Consumer projects have no wiki, history or home file: each check names what is missing and writes nothing.
  for (const [args, message] of [[["wiki", "check"], "Missing wiki/"], [["history", "verify"], "Missing history/mythical-history.json"], [["home", "check"], "Missing .smithers/home.json"]]) {
    const run = spawnSync(cli, args, { cwd: consumer, encoding: "utf8" })
    assert.deepEqual([run.status, run.stderr.trim()], [1, message], args.join(" "))
  }
  assert.deepEqual(readdirSync(consumer).sort(), ["check.mts", "node_modules", "package-lock.json", "package.json"])
  // npm marks bins executable on install. A tarball unpacked any other way keeps the packed mode, so pack it executable.
  if (process.platform !== "win32") {
    execFileSync("tar", ["-xzf", tarball, "-C", work])
    const packedBin = join(work, "package", manifest.bin[manifest.name])
    assert.equal(statSync(packedBin).mode & 0o111, 0o111, "packed bin must be executable")
    assert.match(execFileSync(packedBin, ["cloud", "--help"], { cwd: consumer, encoding: "utf8" }), /smithers-ci cloud/)
  }
  mkdirSync(output, { recursive: true })
  for (const entry of entries) copyFileSync(join(work, entry.filename), join(output, entry.filename))
  copyFileSync(join(work, "manifest.json"), join(output, "manifest.json"))
  console.log(`Verified ${filename} on Node ${process.versions.node}: ${imports.length} public imports and their declarations, CLI help, inventory, missing-input checks and the packed executable bin.`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
