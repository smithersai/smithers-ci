import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { describe, expect, it, onTestFinished } from "vitest"
import { inspectTsconfig } from "./Tsconfig.ts"
import { inventoryGithubWorkflows } from "./WorkflowInventory.ts"
import type { WorkflowFileInventory, WorkflowJobSummary } from "./WorkflowInventory.ts"

type Files = Readonly<Record<string, string>>
type Random = (limit: number) => number
type SecretFlag = "usesCacheWriteSecret" | "usesDeploySecret" | "usesNpmSecret" | "usesControlSecret"

const SECRETS: ReadonlyArray<{ readonly secret: string; readonly flag: SecretFlag }> = [
  { secret: "SMITHERS_CACHE_WRITE_TOKEN", flag: "usesCacheWriteSecret" },
  { secret: "CLOUDFLARE_API_TOKEN", flag: "usesDeploySecret" },
  { secret: "NPM_TOKEN", flag: "usesNpmSecret" },
  { secret: "SMITHERS_CONTROL_SECRET", flag: "usesControlSecret" }
]

const SAFE_CHECKOUT: ReadonlyArray<string> = [
  "      - uses: actions/checkout@v4",
  "        with:",
  "          persist-credentials: false"
]

const UNKNOWN = { exists: true, strict: null, noUncheckedIndexedAccess: null }

function makeRepo(files: Files): string {
  const root = mkdtempSync(join(tmpdir(), "smithers-ci-inventory-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return root
}

function inventory(files: Files) {
  const entries = Object.entries(files).map(([file, text]): [string, string] => [`.github/workflows/${file}`, text])
  return inventoryGithubWorkflows(makeRepo(Object.fromEntries(entries)))
}

function parseWorkflow(text: string): WorkflowFileInventory {
  const workflow = inventory({ "ci.yml": text }).workflows[0]
  if (!workflow) throw new Error("Expected one inventoried workflow")
  return workflow
}

function parseLines(...lines: ReadonlyArray<string>): WorkflowFileInventory {
  return parseWorkflow(lines.join("\n"))
}

function parseJob(...body: ReadonlyArray<string>): WorkflowJobSummary {
  const job = parseLines("on: push", "jobs:", "  build:", ...body).jobs[0]
  if (!job) throw new Error("Expected one inventoried job")
  return job
}

function secretRef(name: string): string {
  return "${{ secrets." + name + " }}"
}

function inspectFiles(files: Files) {
  return inspectTsconfig(makeRepo(files))
}

function inspectConfig(config: unknown) {
  return inspectFiles({ "tsconfig.json": JSON.stringify(config) })
}

function createRandom(seed: number): Random {
  let state = seed >>> 0
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * limit)
  }
}

function pick<T>(random: Random, values: readonly [T, ...T[]]): T {
  return values[random(values.length)] ?? values[0]
}

function shuffle<T>(random: Random, values: ReadonlyArray<T>): T[] {
  return values
    .map((value) => ({ value, key: random(1_000_000) }))
    .sort((left, right) => left.key - right.key)
    .map(({ value }) => value)
}

function forEachSeed(check: (random: Random, label: string) => void): void {
  for (let seed = 1; seed <= 30; seed++) check(createRandom(seed), `seed ${seed}`)
}

function generateWorkflow(random: Random) {
  const trigger = pick(random, ["push", "pull_request", "pull_request_target"])
  const lines = ["name: Generated", "on:", `  ${trigger}:`, "jobs:"]
  const findings: string[] = []
  const jobCount = 1 + random(4)
  for (let index = 0; index < jobCount; index++) {
    const id = `job-${index}`
    const safeCheckout = random(2) === 0
    const secrets = SECRETS.filter(() => random(2) === 0)
    lines.push(`  ${id}:`, "    runs-on: ubuntu-latest", "    steps:", "      - uses: actions/checkout@v4")
    if (safeCheckout) {
      lines.push("        with:", "          persist-credentials: false")
    } else {
      findings.push(`ci.yml:${id} checkout does not set persist-credentials: false`)
    }
    lines.push("      - run: echo ok")
    if (secrets.length > 0) lines.push("        env:")
    for (const { secret } of secrets) {
      lines.push(`          ${secret}: ${secretRef(secret)}`)
      if (trigger !== "push") findings.push(`ci.yml:${id} exposes ${secret} to untrusted pull_request`)
    }
  }
  return { lines, findings }
}

describe("workflow file discovery", () => {
  it("returns a safe empty inventory when the repository has no workflows directory", () => {
    const root = makeRepo({ "README.md": "fixture" })
    expect(inventoryGithubWorkflows(root)).toEqual({
      workflowsDir: join(root, ".github", "workflows"),
      workflows: [],
      totalJobs: 0,
      totalSteps: 0,
      totalSecurityFindings: 0,
      untrustedSafe: true
    })
  })

  it("sorts yml and yaml files together and ignores other files and nested directories", () => {
    const result = inventory({
      "z.yml": "on: push",
      "a.yaml": "on: push",
      "notes.md": "on: push",
      "b.yml.bak": "on: push",
      "nested/hidden.yml": "on: push"
    })
    expect(result.workflows.map(({ file }) => file)).toEqual(["a.yaml", "z.yml"])
  })

  it("resolves a relative repository root to an absolute workflows directory", () => {
    const root = makeRepo({ ".github/workflows/ci.yml": "on: push" })
    const result = inventoryGithubWorkflows(relative(process.cwd(), root))
    expect(result.workflowsDir).toBe(join(root, ".github", "workflows"))
    expect(result.workflows).toHaveLength(1)
  })

  it("sums jobs, steps and findings across workflow files", () => {
    const result = inventory({
      "a.yml": [
        "on: push", "jobs:", "  one:", "    steps:", ...SAFE_CHECKOUT,
        "  two:", "    steps:", "      - uses: actions/checkout@v4", "      - run: echo two"
      ].join("\n"),
      "b.yaml": ["on: push", "jobs:", "  three:", "    steps:", "      - uses: actions/checkout@v4"].join("\n")
    })
    expect(result).toMatchObject({
      totalJobs: 3, totalSteps: 4, totalSecurityFindings: 2, untrustedSafe: false
    })
  })
})

describe("workflow names", () => {
  it("falls back to the filename instead of borrowing a job name", () => {
    expect(parseLines("on: push", "jobs:", "  build:", "    name: Compile").name).toBe("ci.yml")
  })

  it("removes matching single or double quotes around a workflow name", () => {
    expect(parseLines('name: "Nightly build"', "on: push").name).toBe("Nightly build")
    expect(parseLines("name: 'Nightly build'", "on: push").name).toBe("Nightly build")
  })

  it("preserves a colon inside a quoted workflow name", () => {
    expect(parseLines('name: "Build: Linux"', "on: push").name).toBe("Build: Linux")
  })
})

describe("workflow triggers", () => {
  it("reads a quoted scalar trigger with a trailing comment", () => {
    expect(parseLines('on: "push" # main only').triggers).toEqual(["push"])
  })

  it("trims and deduplicates a flow sequence while preserving first occurrence order", () => {
    expect(parseLines("on: [ release , push, release ] # events").triggers).toEqual(["release", "push"])
  })

  it("does not mistake nested filters or cron entries for events", () => {
    expect(parseLines(
      "on:", "  schedule:", "    - cron: '0 0 * * *'", "  push:", "    branches:", "      - main",
      "  pull_request:", "    types: [opened]"
    ).triggers).toEqual(["schedule", "push", "pull_request"])
  })

  it("reads block mapping events whose configuration is inline", () => {
    expect(parseLines("on:", "  push: { branches: [main] }", "  workflow_dispatch: {}").triggers)
      .toEqual(["push", "workflow_dispatch"])
  })

  it("does not let a leading comment determine the event indentation", () => {
    expect(parseLines("on:", "      # deeply indented note", "", "  push:", "", "  release:").triggers)
      .toEqual(["push", "release"])
  })

  it("accepts quoted event keys with four-space indentation", () => {
    expect(parseLines("on:", '    "push":', "        branches: [main]", "    'pull_request':").triggers)
      .toEqual(["push", "pull_request"])
  })

  it("does not treat a nested on key as a workflow trigger", () => {
    const workflow = parseLines("jobs:", "  build:", "    env:", "      on: pull_request")
    expect(workflow.triggers).toEqual([])
    expect(workflow.handlesUntrustedPrs).toBe(false)
  })

  it("applies triggers declared after the jobs section to every job", () => {
    const workflow = parseLines(
      "jobs:", "  build:", "    env:", `      TOKEN: ${secretRef("NPM_TOKEN")}`,
      "    steps:", ...SAFE_CHECKOUT, "on: pull_request"
    )
    expect(workflow.handlesUntrustedPrs).toBe(true)
    expect(workflow.securityFindings).toEqual(["ci.yml:build exposes NPM_TOKEN to untrusted pull_request"])
  })

  it("does not classify push, schedule or manual events as pull request events", () => {
    const workflow = parseLines("on: [push, schedule, workflow_dispatch]")
    expect(workflow.handlesUntrustedPrs).toBe(false)
  })
})

describe("workflow job structure", () => {
  it("uses the job id and an unknown runner for a reusable workflow call", () => {
    expect(parseJob("    uses: ./.github/workflows/shared.yml")).toMatchObject({
      id: "build", name: "build", runsOn: "unknown", stepsCount: 0
    })
  })

  it("cleans an explicit job name without borrowing step or environment names", () => {
    expect(parseJob(
      '    name: "Unit checks" # displayed', "    env:", "      name: environment",
      "    steps:", "      - name: Compile", "        run: echo ok"
    ).name).toBe("Unit checks")
  })

  it("preserves inline runner labels", () => {
    expect(parseJob("    runs-on: [self-hosted, linux]").runsOn).toBe("[self-hosted, linux]")
  })

  it("reads job properties that follow the steps list", () => {
    expect(parseJob(
      "    steps:", "      - run: echo ok", "    name: Late name", "    runs-on: ubuntu-latest",
      "    needs:", "      - prepare", "      - lint"
    )).toMatchObject({ name: "Late name", runsOn: "ubuntu-latest", stepsCount: 1 })
  })

  it("counts steps aligned with their steps key", () => {
    expect(parseJob("    steps:", "    - run: echo one", "    - run: echo two").stepsCount).toBe(2)
  })

  it("counts bare sequence markers but not dashes inside a run script", () => {
    expect(parseJob(
      "    steps:", "      -", "        run: echo one", "      - run: |", "          - script text",
      "          - more script text"
    ).stepsCount).toBe(2)
  })

  it("excludes commented-out steps", () => {
    expect(parseJob("    steps:", "      # - run: echo disabled", "      - run: echo enabled").stepsCount).toBe(1)
  })

  it("preserves job order and ids containing digits, underscores and hyphens", () => {
    expect(parseLines("on: push", "jobs:", "  z-build_2:", "    needs: []", "  _prepare:", "    needs: []")
      .jobs.map(({ id }) => id)).toEqual(["z-build_2", "_prepare"])
  })

  it("does not mistake nested mappings for jobs with four-space indentation", () => {
    const workflow = parseLines(
      "on: push", "jobs:", "    build:", "        strategy:", "            matrix:",
      "                node: [26]", "    test:", "        steps:", "            - run: echo ok"
    )
    expect(workflow.jobs.map(({ id, stepsCount }) => ({ id, stepsCount }))).toEqual([
      { id: "build", stepsCount: 0 }, { id: "test", stepsCount: 1 }
    ])
  })

  it("continues past flush-left comments but stops at the next top-level key", () => {
    const workflow = parseLines(
      "on: push", "jobs:", "  build:", "    needs: []", "", "# verification", "  test:", "    needs: []",
      "defaults:", "  run:", "    shell: bash"
    )
    expect(workflow.jobs.map(({ id }) => id)).toEqual(["build", "test"])
  })
})

describe("workflow trust summaries", () => {
  it.each(SECRETS)("sets only $flag for a $secret reference", ({ secret, flag }) => {
    const job = parseJob("    env:", `      TOKEN: ${secretRef(secret)}`)
    expect(SECRETS.filter((entry) => job[entry.flag]).map((entry) => entry.flag)).toEqual([flag])
  })

  it("allows secret references in a push workflow with a safe checkout", () => {
    const result = inventory({
      "publish.yml": [
        "on: push", "jobs:", "  publish:", "    env:",
        ...SECRETS.map(({ secret }) => `      ${secret}: ${secretRef(secret)}`),
        "    steps:", ...SAFE_CHECKOUT
      ].join("\n")
    })
    expect(result.workflows[0]?.securityFindings).toEqual([])
    expect(result.untrustedSafe).toBe(true)
  })

  it("does not treat an environment variable name as a secret reference", () => {
    expect(parseJob("    env:", "      NPM_TOKEN: placeholder").usesNpmSecret).toBe(false)
  })

  it("attributes a secret finding only to the job that references it", () => {
    const workflow = parseLines(
      "on: pull_request", "jobs:", "  check:", "    steps:", ...SAFE_CHECKOUT,
      "  release:", "    env:", `      TOKEN: ${secretRef("NPM_TOKEN")}`, "    steps:", ...SAFE_CHECKOUT
    )
    expect(workflow.securityFindings).toEqual(["ci.yml:release exposes NPM_TOKEN to untrusted pull_request"])
  })

  it("accepts checkout options before uses and in a named step", () => {
    expect(parseJob(
      "    steps:", "      - with:", "          persist-credentials: false", "        uses: actions/checkout@v4",
      "      - name: Second checkout", "        uses: actions/checkout@v4", "        with:",
      "          persist-credentials: false"
    ).hasPersistCredentialsFalse).toBe(true)
  })

  it("does not accept true or a commented-out false for checkout credentials", () => {
    expect(parseJob(
      "    steps:", "      - uses: actions/checkout@v4", "        with:",
      "          # persist-credentials: false", "          persist-credentials: true"
    ).hasPersistCredentialsFalse).toBe(false)
  })

  it("does not credit an option on another action to checkout", () => {
    expect(parseJob(
      "    steps:", "      - uses: actions/checkout@v4", "      - uses: example/action@v1", "        with:",
      "          persist-credentials: false"
    ).hasPersistCredentialsFalse).toBe(false)
  })
})

describe("workflow split candidates", () => {
  it("recognizes direct and package-script forms of tests and type checks", () => {
    expect(parseJob("    steps:", "      - run: bunx vitest run").splitCandidates).toEqual(["test-shards"])
    expect(parseJob("    steps:", "      - run: bun run test").splitCandidates).toEqual(["test-shards"])
    expect(parseJob("    steps:", "      - run: bunx tsc --noEmit").splitCandidates).toEqual(["typecheck"])
    expect(parseJob("    steps:", "      - run: bun run typecheck").splitCandidates).toEqual(["typecheck"])
  })

  it("lists each candidate once in a stable order", () => {
    expect(parseJob(
      "    steps:", "      - run: bun run typecheck", "      - run: bunx tsc --noEmit",
      "      - run: bun run test", "      - run: bunx vitest run", "      - run: bun run full-check"
    ).splitCandidates).toEqual(["fast-check + medium-check + build:ui", "test-shards", "typecheck"])
  })

  it("ignores commented commands and configuration filenames", () => {
    expect(parseJob(
      "    steps:", "      # - run: bun run full-check", "      - run: cat tsconfig.json"
    ).splitCandidates).toEqual([])
  })

  it("keeps split candidates separate between jobs", () => {
    expect(parseLines(
      "on: push", "jobs:", "  test:", "    steps:", "      - run: bun run test",
      "  types:", "    steps:", "      - run: bun run typecheck"
    ).jobs.map(({ splitCandidates }) => splitCandidates)).toEqual([["test-shards"], ["typecheck"]])
  })
})

describe("TypeScript project detection", () => {
  it("does not substitute a parent configuration for a missing project file", () => {
    const root = makeRepo({
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "packages/app/README.md": "fixture"
    })
    expect(inspectTsconfig(join(root, "packages/app"))).toEqual({
      exists: false, strict: null, noUncheckedIndexedAccess: null
    })
  })

  it("reads flags only from compilerOptions", () => {
    expect(inspectConfig({ strict: true, noUncheckedIndexedAccess: true })).toEqual(UNKNOWN)
  })

  it("distinguishes explicit false from an absent flag", () => {
    expect(inspectConfig({ compilerOptions: { strict: false } })).toEqual({
      exists: true, strict: false, noUncheckedIndexedAccess: null
    })
  })

  it("does not coerce nonboolean flag values", () => {
    expect(inspectConfig({ compilerOptions: { strict: "true", noUncheckedIndexedAccess: 1 } })).toEqual(UNKNOWN)
  })

  it("accepts a byte order mark, CRLF comments and trailing commas", () => {
    expect(inspectFiles({
      "tsconfig.json": [
        "\uFEFF{", "  // compiler settings", '  "compilerOptions": {', '    "strict": true, /* required */',
        '    "lib": ["ES2023",],', "  },", "}"
      ].join("\r\n")
    }).strict).toBe(true)
  })

  it("does not remove path globs that resemble block comments", () => {
    expect(inspectFiles({
      "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["./src/*"]},"strict":true},"include":["src/**/*.ts"]}'
    }).strict).toBe(true)
  })

  it("preserves comment markers and trailing-comma patterns in an extends path", () => {
    expect(inspectFiles({
      "tsconfig.json": JSON.stringify({ extends: "./config//base,}.json" }),
      "config/base,}.json": JSON.stringify({ compilerOptions: { strict: true } })
    }).strict).toBe(true)
  })

  it("handles escaped quotes before comment markers in strings", () => {
    expect(inspectConfig({ display: 'A "quoted" // label', compilerOptions: { strict: true } }).strict).toBe(true)
  })

  it("merges inherited and explicit flags independently", () => {
    expect(inspectFiles({
      "tsconfig.json": JSON.stringify({ extends: "./base.json", compilerOptions: { strict: false } }),
      "base.json": JSON.stringify({ compilerOptions: { strict: true, noUncheckedIndexedAccess: true } })
    })).toEqual({ exists: true, strict: false, noUncheckedIndexedAccess: true })
  })

  it("resolves nested bases relative to the file that declares them", () => {
    const root = makeRepo({
      "packages/app/tsconfig.json": JSON.stringify({ extends: "../../config/app.json" }),
      "config/app.json": JSON.stringify({ extends: "./shared/base.json" }),
      "config/shared/base.json": JSON.stringify({ compilerOptions: { strict: true } })
    })
    expect(inspectTsconfig(join(root, "packages/app")).strict).toBe(true)
  })

  it("allows two bases to share an ancestor without reporting a cycle", () => {
    expect(inspectFiles({
      "tsconfig.json": JSON.stringify({ extends: ["./left.json", "./right.json"] }),
      "left.json": JSON.stringify({ extends: "./common.json" }),
      "right.json": JSON.stringify({ extends: "./common.json", compilerOptions: { noUncheckedIndexedAccess: true } }),
      "common.json": JSON.stringify({ compilerOptions: { strict: true } })
    })).toEqual({ exists: true, strict: true, noUncheckedIndexedAccess: true })
  })

  it("prefers an exact extends path over its json-suffixed neighbor", () => {
    expect(inspectFiles({
      "tsconfig.json": JSON.stringify({ extends: "./base" }),
      "base": JSON.stringify({ compilerOptions: { strict: false } }),
      "base.json": JSON.stringify({ compilerOptions: { strict: true } })
    }).strict).toBe(false)
  })

  it("treats an empty extends array as having no base", () => {
    expect(inspectConfig({ extends: [], compilerOptions: { strict: true } }).strict).toBe(true)
  })

  it("reports malformed JSON as an existing project with unknown flags", () => {
    expect(inspectFiles({ "tsconfig.json": '{"compilerOptions":' })).toEqual(UNKNOWN)
  })

  it("rejects nonobject configuration roots", () => {
    for (const config of [null, [], "strict", 1]) expect(inspectConfig(config)).toEqual(UNKNOWN)
  })

  it("rejects nonobject compiler options", () => {
    for (const compilerOptions of [null, [], "strict", true]) {
      expect(inspectConfig({ compilerOptions })).toEqual(UNKNOWN)
    }
  })

  it("keeps flags unknown when any extends entry is invalid", () => {
    for (const base of ["", "   ", null, 1, {}]) {
      expect(inspectConfig({ extends: ["@example/tsconfig", base], compilerOptions: { strict: true } }))
        .toEqual(UNKNOWN)
    }
  })

  it("propagates an unreadable inherited configuration as unknown", () => {
    expect(inspectFiles({
      "tsconfig.json": JSON.stringify({ extends: "./base.json", compilerOptions: { strict: true } }),
      "base.json": "{"
    })).toEqual(UNKNOWN)
  })

  it("detects a cycle spanning multiple files", () => {
    expect(inspectFiles({
      "tsconfig.json": JSON.stringify({ extends: "./a.json", compilerOptions: { strict: true } }),
      "a.json": JSON.stringify({ extends: "./b.json" }),
      "b.json": JSON.stringify({ extends: "./a.json" })
    })).toEqual(UNKNOWN)
  })

  it("resolves 32 inheritance levels and leaves a deeper chain unknown", () => {
    const inspectChain = (length: number) => {
      const files: Record<string, string> = {}
      for (let index = 0; index < length; index++) {
        files[index === 0 ? "tsconfig.json" : `level-${index}.json`] = JSON.stringify(
          index === length - 1 ? { compilerOptions: { strict: true } } : { extends: `./level-${index + 1}.json` }
        )
      }
      return inspectFiles(files).strict
    }
    expect(inspectChain(32)).toBe(true)
    expect(inspectChain(33)).toBeNull()
  })
})

describe("generated inventory properties", () => {
  it("property: equivalent trigger syntaxes produce the same ordered events", () => {
    forEachSeed((random, label) => {
      const pool = ["push", "pull_request", "workflow_dispatch", "release", "schedule", "issues"]
      const events = shuffle(random, pool).slice(0, 1 + random(pool.length))
      const quote = pick(random, ["", "'", '"'])
      const quoted = events.map((event) => `${quote}${event}${quote}`)
      const forms = [
        [`on: [${quoted.join(", ")}]`],
        ["on:", ...quoted.map((event) => `  - ${event}`)],
        ["on:", ...quoted.map((event) => `  ${event}:`)]
      ]
      for (const form of forms) expect(parseLines(...form).triggers, label).toEqual(events)
    })
  })

  it("property: step counts follow sequence structure across valid indentation", () => {
    forEachSeed((random, label) => {
      const jobIndent = pick(random, [2, 4])
      const stepOffset = pick(random, [0, 2, 4])
      const counts = Array.from({ length: 1 + random(4) }, () => random(5))
      const lines = ["on: push", "jobs:"]
      counts.forEach((count, index) => {
        lines.push(`${" ".repeat(jobIndent)}job-${index}:`)
        lines.push(`${" ".repeat(jobIndent * 2)}steps:${count === 0 ? " []" : ""}`)
        for (let step = 0; step < count; step++) {
          const indent = jobIndent * 2 + stepOffset
          lines.push(`${" ".repeat(indent)}- run: |`, `${" ".repeat(indent + 4)}- script text`)
        }
      })
      const result = inventory({ "ci.yml": lines.join("\n") })
      expect(result.workflows[0]?.jobs.map(({ stepsCount }) => stepsCount), label).toEqual(counts)
      expect(result.totalSteps, label).toBe(counts.reduce((sum, count) => sum + count, 0))
    })
  })

  it("property: findings match each job's checkout, secret references and event", () => {
    forEachSeed((random, label) => {
      const generated = generateWorkflow(random)
      expect(parseLines(...generated.lines).securityFindings, label).toEqual(generated.findings)
    })
  })

  it("property: LF and CRLF workflows have identical inventories", () => {
    forEachSeed((random, label) => {
      const { lines } = generateWorkflow(random)
      expect(parseWorkflow(lines.join("\r\n")), label).toEqual(parseWorkflow(lines.join("\n")))
    })
  })

  it("property: blank and comment lines do not change workflow meaning", () => {
    forEachSeed((random, label) => {
      const { lines } = generateWorkflow(random)
      const decorated = lines.flatMap((line) => [
        pick(random, ["", "# note", "    # secrets.NPM_TOKEN", "          # - run: bun run full-check"]),
        line
      ])
      expect(parseLines(...decorated), label).toEqual(parseLines(...lines))
    })
  })

  it("property: combining workflow files preserves their individual inventories", () => {
    forEachSeed((random, label) => {
      const entries = Array.from({ length: 2 + random(3) }, (_, index): [string, string] => [
        `workflow-${index}.yml`, generateWorkflow(random).lines.join("\n")
      ])
      const combined = inventory(Object.fromEntries(shuffle(random, entries)))
      const separate = entries.map(([file, text]) => inventory({ [file]: text }))
      expect(combined.workflows, label).toEqual(separate.flatMap(({ workflows }) => workflows))
      expect(combined.totalJobs, label).toBe(separate.reduce((sum, item) => sum + item.totalJobs, 0))
      expect(combined.totalSecurityFindings, label)
        .toBe(separate.reduce((sum, item) => sum + item.totalSecurityFindings, 0))
    })
  })

  it("property: the nearest explicit compiler flag wins in an inheritance chain", () => {
    forEachSeed((random, label) => {
      const levels = Array.from({ length: 1 + random(6) }, () => ({
        strict: pick<boolean | undefined>(random, [undefined, true, false]),
        noUncheckedIndexedAccess: pick<boolean | undefined>(random, [undefined, true, false])
      }))
      const files = Object.fromEntries(levels.map((compilerOptions, index): [string, string] => [
        index === 0 ? "tsconfig.json" : `level-${index}.json`,
        JSON.stringify({
          compilerOptions,
          ...(index + 1 < levels.length ? { extends: `./level-${index + 1}.json` } : {})
        })
      ]))
      expect(inspectFiles(files), label).toEqual({
        exists: true,
        strict: levels.find(({ strict }) => strict !== undefined)?.strict ?? null,
        noUncheckedIndexedAccess: levels.find(({ noUncheckedIndexedAccess }) =>
          noUncheckedIndexedAccess !== undefined
        )?.noUncheckedIndexedAccess ?? null
      })
    })
  })

  it("property: JSONC trivia and trailing commas do not change compiler flags", () => {
    forEachSeed((random, label) => {
      const strict = random(2) === 0
      const indexed = random(2) === 0
      const trivia = () => pick(random, [
        "", " ", "\n", "\r\n", "// note, }\n", '/* "quoted" ] */', "/* multiple\nlines */"
      ])
      const tokens = [
        "{", '"compilerOptions"', ":", "{", '"strict"', ":", String(strict), ",",
        '"noUncheckedIndexedAccess"', ":", String(indexed), ",", "}", ",", "}"
      ]
      const text = tokens.map((token) => `${trivia()}${token}`).join("") + trivia()
      expect(inspectFiles({ "tsconfig.json": text }), label).toEqual({
        exists: true, strict, noUncheckedIndexedAccess: indexed
      })
    })
  })
})
