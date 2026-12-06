import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const promptCheck = CiJob.make("gardening-prompt", {
  steps: [
    {
      name: "verify-prompt",
      run: "test -s .smithers/prompts/gardening.md && head -n 5 .smithers/prompts/gardening.md"
    }
  ]
})

const coreChecks = CiJob.make("core-checks", {
  steps: [
    { name: "install", run: "bun install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "fast-check", run: "bun run fast-check", timeoutSeconds: 300 },
    { name: "bench-smoke", run: "bun run bench -- --smoke", timeoutSeconds: 120 },
    { name: "workflow-inventory", run: "bun run inventory", timeoutSeconds: 120 }
  ]
})

const factoryHygiene = CiJob.make("factory-hygiene", {
  needs: ["core-checks"],
  steps: [
    { name: "install", run: "bun install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "init-check", run: "bun run init:check" },
    { name: "wiki-check", run: "bun run wiki:check" },
    { name: "home-check", run: "bun run home:check" },
    { name: "history-verify", run: "bun run history:verify" },
    { name: "lighthouse-audit", run: "bun run audit" }
  ]
})

export default Flow.make("gardening", {
  description: "Daily smithers-ci gardening: verify prompt, typecheck, tests, WorkflowInventory audit, init/wiki/home/history parity, and Lighthouse audit.",
  capabilities: ["sandbox:job"],
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    promptCheck: CiJob.Result,
    coreChecks: CiJob.Result,
    factoryHygiene: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      promptCheck: promptCheck.call(run),
      coreChecks: coreChecks.call(run),
      factoryHygiene: factoryHygiene.call(run)
    })
})
