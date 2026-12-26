import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

export interface WorkflowJobSummary {
  readonly id: string
  readonly name: string
  readonly runsOn: string
  readonly stepsCount: number
  readonly usesCacheWriteSecret: boolean
  readonly usesDeploySecret: boolean
  readonly usesNpmSecret: boolean
  readonly usesControlSecret: boolean
  readonly hasPersistCredentialsFalse: boolean
  readonly splitCandidates: ReadonlyArray<string>
}

export interface WorkflowFileInventory {
  readonly file: string
  readonly name: string
  readonly triggers: ReadonlyArray<string>
  readonly handlesUntrustedPrs: boolean
  readonly jobs: ReadonlyArray<WorkflowJobSummary>
  readonly securityFindings: ReadonlyArray<string>
}

export interface RepositoryWorkflowInventory {
  readonly workflowsDir: string
  readonly workflows: ReadonlyArray<WorkflowFileInventory>
  readonly totalJobs: number
  readonly totalSteps: number
  readonly totalSecurityFindings: number
  readonly untrustedSafe: boolean
}

const WRITE_SECRET_RE = /secrets\.SMITHERS_CACHE_WRITE_TOKEN/
const DEPLOY_SECRET_RE = /secrets\.CLOUDFLARE_API_TOKEN/
const NPM_SECRET_RE = /secrets\.NPM_TOKEN/
const CONTROL_SECRET_RE = /secrets\.SMITHERS_CONTROL_SECRET/

function cleanTriggerToken(raw: string): string {
  const withoutComment = raw.replace(/\s+#.*$/, "").trim()
  return withoutComment.replace(/^["']|["']$/g, "").trim()
}

function stripYamlCommentLines(block: string): string {
  return block
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join("\n")
}

function checkCheckoutPersistCredentials(uncommentedBlock: string): boolean {
  const stepBlocks = uncommentedBlock.split(/^(?=      - )/m)
  const checkoutSteps = stepBlocks.filter((step) => /\buses:\s*actions\/checkout(?:@|\s|$)/.test(step))
  if (checkoutSteps.length > 0) {
    return checkoutSteps.every((step) => /persist-credentials:\s*false\b/.test(step))
  }
  return /persist-credentials:\s*false\b/.test(uncommentedBlock)
}

/**
 * Lightweight, zero-dependency GitHub Actions workflow inventory and trust-boundary
 * auditor. Parses `.github/workflows/*.{yml,yaml}`, discovers triggers, jobs, steps,
 * split candidates, and verifies that untrusted pull_request workflows never touch
 * write, deploy, or publish secrets.
 */
export function inventoryGithubWorkflows(repoRoot: string): RepositoryWorkflowInventory {
  const workflowsDir = join(resolve(repoRoot), ".github", "workflows")
  if (!existsSync(workflowsDir)) {
    return {
      workflowsDir,
      workflows: [],
      totalJobs: 0,
      totalSteps: 0,
      totalSecurityFindings: 0,
      untrustedSafe: true
    }
  }

  const files = readdirSync(workflowsDir)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .sort()

  const workflows: WorkflowFileInventory[] = []

  for (const file of files) {
    const raw = readFileSync(join(workflowsDir, file), "utf8")
    const lines = raw.split(/\r?\n/).map((line) =>
      line.replace(/^( *)["']([\w-]+)["']\s*:/, "$1$2:").replace(/^(\s*[\w-]+:)\s+#.*$/, "$1")
    )
    const nameMatch = raw.match(/^name:\s*(.+)$/m)
    const workflowName = nameMatch ? nameMatch[1]!.trim().replace(/^["']|["']$/g, "") : file

    // Parse top-level `on:` triggers (supports scalar, flow array, block map, and block sequence forms)
    const triggers: string[] = []
    const addTrigger = (candidate: string) => {
      const clean = cleanTriggerToken(candidate)
      if (clean && !triggers.includes(clean)) triggers.push(clean)
    }
    let inOn = false
    let triggerIndent: number | undefined
    for (const line of lines) {
      if (/^on:\s*(?:#.*)?$/.test(line)) {
        inOn = true
        continue
      }
      if (/^on:\s*(.+)$/.test(line)) {
        const inline = line.replace(/^on:\s*/, "").replace(/\s+#.*$/, "").trim()
        if (inline.startsWith("[") && inline.endsWith("]")) {
          for (const t of inline.slice(1, -1).split(",")) {
            addTrigger(t)
          }
        } else if (inline) {
          addTrigger(inline)
        }
        inOn = false
        continue
      }
      if (inOn) {
        if (/^[^\s#-]/.test(line)) {
          inOn = false
          continue
        }
        if (/^\s*#/.test(line) || line.trim() === "") continue
        const indent = line.length - line.trimStart().length
        triggerIndent ??= indent
        if (indent !== triggerIndent) continue
        const token = line.replace(/\s+#.*$/, "").trim()
        const matched = token.match(/^([a-z_]+):/)?.[1] ?? token.match(/^-\s+["']?([a-z_]+)["']?$/)?.[1]
        if (matched) addTrigger(matched)
      }
    }

    const handlesUntrustedPrs = triggers.includes("pull_request") || triggers.includes("pull_request_target")

    // Parse top-level `jobs:` blocks
    const jobs: WorkflowJobSummary[] = []
    let inJobs = false
    let jobIndent: number | undefined
    let currentJobId: string | null = null
    let currentJobLines: string[] = []

    const flushJob = () => {
      if (!currentJobId) return
      const block = currentJobLines.join("\n")
      const uncommented = stripYamlCommentLines(block)
      const content = currentJobLines.filter((line) => line.trim() && !line.trimStart().startsWith("#"))
      const propertyIndent = content[0]?.search(/\S/) ?? 0
      let jobName = currentJobId
      let runsOn = "unknown"
      let stepsCount = 0
      let inSteps = false
      let stepIndent: number | undefined
      for (const line of content) {
        const depth = line.search(/\S/)
        const value = line.trim()
        if (depth === propertyIndent && !value.startsWith("-")) {
          inSteps = /^steps:\s*$/.test(value)
          if (value.startsWith("name:")) jobName = cleanTriggerToken(value.slice(5))
          if (value.startsWith("runs-on:")) runsOn = value.slice(8).trim() || "unknown"
        } else if (inSteps && /^-(?:\s|$)/.test(value)) {
          stepIndent ??= depth
          if (depth === stepIndent) stepsCount++
        }
      }
      const usesCacheWriteSecret = WRITE_SECRET_RE.test(uncommented)
      const usesDeploySecret = DEPLOY_SECRET_RE.test(uncommented)
      const usesNpmSecret = NPM_SECRET_RE.test(uncommented)
      const usesControlSecret = CONTROL_SECRET_RE.test(uncommented)
      const hasPersistCredentialsFalse = checkCheckoutPersistCredentials(uncommented)

      const splitCandidates: string[] = []
      if (/\bbun run full-check\b/.test(uncommented)) splitCandidates.push("fast-check + medium-check + build:ui")
      if (/\bvitest\b|\bbun run test\b/.test(uncommented)) splitCandidates.push("test-shards")
      if (/\btsc\b|\bbun run typecheck\b/.test(uncommented)) splitCandidates.push("typecheck")

      jobs.push({
        id: currentJobId,
        name: jobName,
        runsOn,
        stepsCount,
        usesCacheWriteSecret,
        usesDeploySecret,
        usesNpmSecret,
        usesControlSecret,
        hasPersistCredentialsFalse,
        splitCandidates
      })
    }

    for (const line of lines) {
      if (/^jobs:\s*$/.test(line)) {
        inJobs = true
        continue
      }
      if (inJobs) {
        if (/^\S/.test(line) && !line.startsWith("#")) {
          flushJob()
          currentJobId = null
          inJobs = false
          continue
        }
        const jobMatch = line.match(/^ +([A-Za-z0-9_-]+):\s*$/)
        if (jobMatch?.[1] && (jobIndent ??= line.search(/\S/)) === line.search(/\S/)) {
          flushJob()
          currentJobId = jobMatch[1]
          currentJobLines = []
          continue
        }
        if (currentJobId) {
          currentJobLines.push(line)
        }
      }
    }
    flushJob()

    const securityFindings: string[] = []
    for (const job of jobs) {
      if (!job.hasPersistCredentialsFalse) {
        securityFindings.push(`${file}:${job.id} checkout does not set persist-credentials: false`)
      }
      if (handlesUntrustedPrs && job.usesCacheWriteSecret) {
        securityFindings.push(`${file}:${job.id} exposes SMITHERS_CACHE_WRITE_TOKEN to untrusted pull_request`)
      }
      if (handlesUntrustedPrs && job.usesDeploySecret) {
        securityFindings.push(`${file}:${job.id} exposes CLOUDFLARE_API_TOKEN to untrusted pull_request`)
      }
      if (handlesUntrustedPrs && job.usesNpmSecret) {
        securityFindings.push(`${file}:${job.id} exposes NPM_TOKEN to untrusted pull_request`)
      }
      if (handlesUntrustedPrs && job.usesControlSecret) {
        securityFindings.push(`${file}:${job.id} exposes SMITHERS_CONTROL_SECRET to untrusted pull_request`)
      }
    }

    workflows.push({
      file,
      name: workflowName,
      triggers,
      handlesUntrustedPrs,
      jobs,
      securityFindings
    })
  }

  const totalJobs = workflows.reduce((s, w) => s + w.jobs.length, 0)
  const totalSteps = workflows.reduce((s, w) => s + w.jobs.reduce((js, j) => js + j.stepsCount, 0), 0)
  const totalSecurityFindings = workflows.reduce((s, w) => s + w.securityFindings.length, 0)

  return {
    workflowsDir,
    workflows,
    totalJobs,
    totalSteps,
    totalSecurityFindings,
    untrustedSafe: totalSecurityFindings === 0
  }
}
