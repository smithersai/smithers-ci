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
  const pack = () => {
    const json = execFileSync("npm", ["pack", "--json", "--pack-destination", work], { encoding: "utf8" })
    return JSON.parse(json)[0].files.map((file) => file.path).sort()
  }
  const first = pack()
  assert(!first.some((path) => path.startsWith("dist/ui/")), "UI belongs to the Worker deployment")
  // Simulate an emitted module whose source was removed after a prior build.
  const stale = mkdtempSync(resolve("dist/src/removed-source-"))
  writeFileSync(join(stale, "deleted.js"), "export {}")
  writeFileSync(join(stale, "deleted.d.ts"), "export {}")
  assert.deepEqual(pack(), first, "the tarball must be independent of previous compiler output")
  const filename = manifest.name + "-" + manifest.version + ".tgz"
  const tarball = join(work, filename)
  mkdirSync(consumer)
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }))
  execFileSync("npm", ["install", ...offline, "--ignore-scripts", "--no-audit", "--no-fund", tarball, "@types/node@" + manifest.devDependencies["@types/node"]], { cwd: consumer, stdio: "inherit" })

  const entry = (subpath) => manifest.name + subpath.slice(1)
  const imports = Object.keys(manifest.exports).map(entry)
  const probe = `
    import assert from "node:assert/strict"
    for (const specifier of ${JSON.stringify(imports)}) {
      assert.match(import.meta.resolve(specifier), /\\.js$/)
      const api = await import(specifier)
      assert.ok(Object.keys(api).length, specifier)
    }
    import { Audit, Init, Trust } from "smithers-ci"
    import { ratingForScore } from "smithers-ci/audit"
    import { DEFAULT_TARGET_SPEEDUP_FACTOR, initializeRepository } from "smithers-ci/init"
    assert.equal(Audit.ratingForScore, ratingForScore)
    assert.equal(Init.initializeRepository, initializeRepository)
    assert.equal(DEFAULT_TARGET_SPEEDUP_FACTOR, 10)
    assert.equal(ratingForScore(100), "pass")
    assert.ok(Trust.VALID_TRUST_TIERS.has("untrusted:community"))
  `
  node(["--input-type=module", "-e", probe])
  const types = imports.map((name, index) => `import * as api${index} from ${JSON.stringify(name)}\nvoid api${index}`).join("\n")
  writeFileSync(join(consumer, "check.mts"), types + '\nimport { ratingForScore } from "smithers-ci/audit"\nconst score: "pass" | "average" | "fail" = ratingForScore(90)\nvoid score\n')
  node([resolve("node_modules/typescript/bin/tsc"), "--module", "nodenext", "--target", "es2023", "--types", "node", "--strict", "--noEmit", "check.mts"])
  const cli = join(consumer, "node_modules/.bin/smithers-ci")
  assert.match(execFileSync(cli, ["--help"], { cwd: consumer, encoding: "utf8" }), /smithers-ci audit/)
  const inventory = JSON.parse(execFileSync(cli, ["inventory", "--json"], { cwd: consumer, encoding: "utf8" }))
  assert.deepEqual(inventory.workflows, [])
  // Consumer projects have no wiki, history or home file: each check names what is missing and writes nothing.
  for (const [args, message] of [[["wiki", "check"], "Missing wiki/"], [["history", "verify"], "Missing history/mythical-history.json"], [["home", "check"], "Missing .smithers/home.json"]]) {
    const run = spawnSync(cli, args, { cwd: consumer, encoding: "utf8" })
    assert.deepEqual([run.status, run.stderr.trim()], [1, message], args.join(" "))
  }
  assert.deepEqual(readdirSync(consumer).sort(), ["check.mts", "node_modules", "package-lock.json", "package.json"])
  // Initializing a fresh consumer project prints the 10x brief without writing, then scaffolds skills + workflows cleanly.
  const briefOut = execFileSync(cli, ["init", "--print"], { cwd: consumer, encoding: "utf8" })
  assert.match(briefOut, /10x\+ Initialization & Acceleration Brief/)
  assert.match(briefOut, /Code Review Issues That Will No Longer Happen/)
  assert.deepEqual(readdirSync(consumer).sort(), ["check.mts", "node_modules", "package-lock.json", "package.json"])
  const initOut = execFileSync(cli, ["init"], { cwd: consumer, encoding: "utf8" })
  assert.match(initOut, /Target Speedup: 10x\+/)
  assert.match(initOut, /\.agents\/skills\/smithers-ci-10x\/SKILL\.md/)
  assert.match(initOut, /\.smithers\/flows\/ci-accelerate\/flow\.mdx/)
  assert.match(initOut, /Code Review Issues That Will No Longer Happen/)
  const checkOut = execFileSync(cli, ["init", "--check"], { cwd: consumer, encoding: "utf8" })
  assert.match(checkOut, /CHECK PASSED/)
  // npm marks bins executable on install. A tarball unpacked any other way keeps the packed mode, so pack it executable.
  if (process.platform !== "win32") {
    // Preserve the archive mode even when an agent runs with a restrictive umask.
    execFileSync("tar", ["-xzpf", tarball, "-C", work])
    const packedBin = join(work, "package", manifest.bin[manifest.name])
    assert.equal(statSync(packedBin).mode & 0o111, 0o111, "packed bin must be executable")
    assert.match(execFileSync(packedBin, ["--help"], { cwd: consumer, encoding: "utf8" }), /smithers-ci audit/)
  }
  mkdirSync(output, { recursive: true })
  copyFileSync(tarball, join(output, filename))
  console.log(`Verified ${filename} on Node ${process.versions.node}: ${imports.length} public imports and their declarations, CLI help, inventory, missing-input checks and the packed executable bin.`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
