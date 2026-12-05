import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const workflowInventoryAudit = CiJob.make("workflow-inventory-audit", {
  steps: [
    { name: "install", run: "bun install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "inventory-audit", run: "bun run inventory", timeoutSeconds: 120 },
    {
      name: "verify-zero-findings",
      run: "bun run inventory -- --json | node -e 'const fs = process.getBuiltinModule(\"node:fs\"); const inv = JSON.parse(fs.readFileSync(0, \"utf8\")); if (!inv.untrustedSafe || inv.totalSecurityFindings !== 0) { console.error(JSON.stringify(inv, null, 2)); process.exit(1); } console.log(\"WorkflowInventory OK:\", inv.workflows.length, \"workflows, 0 findings\");'"
    }
  ]
})

const fullCheck = CiJob.make("full-check", {
  needs: ["workflow-inventory-audit"],
  steps: [
    { name: "install", run: "bun install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "run-full-check", run: "bun run full-check", timeoutSeconds: 600 }
  ]
})

export default Flow.make("security-audit", {
  description: "Run WorkflowInventory untrusted-PR security audit and full-check (typecheck, tests, init/wiki/home/history/audit, UI build, tarball smoke).",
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
    workflowInventoryAudit: CiJob.Result,
    fullCheck: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      workflowInventoryAudit: workflowInventoryAudit.call(run),
      fullCheck: fullCheck.call(run)
    })
})
