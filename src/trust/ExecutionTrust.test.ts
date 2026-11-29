import { describe, expect, it } from "vitest"
import { FactoryState } from "../factory/FactoryState.ts"
import { SharedObjectStore } from "../store/ObjectStore.ts"
import * as ExecutionTrustModule from "./ExecutionTrust.ts"
import {
  PERSON_ONLY_ACTIONS,
  ROOT_INPUT_TRACING_TABLE,
  authorizeAction,
  evaluateExecutionPolicy,
  evaluateGate,
  signExecutionClaim,
  verifyExecutionTrust
} from "./ExecutionTrust.ts"

const SECRET = "test-control-plane-signing-secret-0123456789"
const SHA = "46412bca49c3a0f1234567890abcdef123456789"
const NOW = new Date("2026-11-27T08:00:00.000Z")

describe("ExecutionTrust", () => {
  it("accepts a cryptographically signed maintainer claim", () => {
    const claim = signExecutionClaim(
      {
        tier: "trusted:maintainer",
        callerKind: "person",
        actor: "roninjin10",
        repository: "smithersai/smithers-ci",
        commitSha: SHA,
        issuedAt: "2026-11-27T07:55:00.000Z",
        expiresAt: "2026-11-27T08:30:00.000Z"
      },
      SECRET
    )

    const verified = verifyExecutionTrust(claim, { signingSecret: SECRET, now: () => NOW })
    expect(verified.effectiveTier).toBe("trusted:maintainer")
    expect(verified.trusted).toBe(true)
    expect(verified.downgraded).toBe(false)

    const policy = evaluateExecutionPolicy(verified)
    expect(policy.allowCacheWrite).toBe(true)
    expect(policy.canSatisfyGates).toBe(true)
    expect(policy.provenanceBadge).toBe("TRUSTED MAINTAINER")

    const gate = evaluateGate(verified, "release-audit", true)
    expect(gate.satisfied).toBe(true)
    expect(gate.status).toBe("passed")
  })

  it("accepts a cryptographically signed controlled sandbox claim", () => {
    const claim = signExecutionClaim(
      {
        tier: "trusted:sandbox",
        callerKind: "sandbox",
        actor: "ci-runner",
        repository: "smithersai/smithers-ci",
        commitSha: SHA,
        sandboxId: "cfbox-019a7b2c",
        issuedAt: "2026-11-27T07:59:00.000Z",
        expiresAt: "2026-11-27T08:20:00.000Z"
      },
      SECRET
    )

    const verified = verifyExecutionTrust(claim, { signingSecret: SECRET, now: () => NOW })
    expect(verified.effectiveTier).toBe("trusted:sandbox")
    expect(verified.trusted).toBe(true)

    const policy = evaluateExecutionPolicy(verified)
    expect(policy.allowCacheWrite).toBe(true)
    expect(policy.canSatisfyGates).toBe(true)
    expect(policy.provenanceBadge).toBe("TRUSTED SANDBOX")
  })

  it("downgrades forged maintainer or sandbox claims to untrusted:community", () => {
    const forged = {
      tier: "trusted:maintainer" as const,
      callerKind: "person" as const,
      actor: "roninjin10",
      repository: "smithersai/smithers-ci",
      commitSha: SHA,
      issuedAt: "2026-11-27T07:55:00.000Z",
      expiresAt: "2026-11-27T08:30:00.000Z",
      attestation: "a".repeat(64)
    }

    const verified = verifyExecutionTrust(forged, { signingSecret: SECRET, now: () => NOW })
    expect(verified.effectiveTier).toBe("untrusted:community")
    expect(verified.trusted).toBe(false)
    expect(verified.downgraded).toBe(true)
    expect(verified.downgradeReason).toContain("signature")

    const policy = evaluateExecutionPolicy(verified)
    expect(policy.allowExecution).toBe(true)
    expect(policy.allowCacheRead).toBe(true)
    expect(policy.allowCacheWrite).toBe(false)
    expect(policy.allowTrustedArtifactWrite).toBe(false)
    expect(policy.canSatisfyGates).toBe(false)
  })

  it("downgrades signed claim for non-maintainer actor or uncontrolled sandbox", () => {
    const nonMaintainer = signExecutionClaim(
      {
        tier: "trusted:maintainer",
        callerKind: "person",
        actor: "random-contributor",
        repository: "smithersai/smithers-ci",
        commitSha: SHA,
        issuedAt: "2026-11-27T07:55:00.000Z",
        expiresAt: "2026-11-27T08:30:00.000Z"
      },
      SECRET
    )
    const verifiedNonMaintainer = verifyExecutionTrust(nonMaintainer, { signingSecret: SECRET, now: () => NOW })
    expect(verifiedNonMaintainer.effectiveTier).toBe("untrusted:community")
    expect(verifiedNonMaintainer.downgraded).toBe(true)

    const rogueSandbox = signExecutionClaim(
      {
        tier: "trusted:sandbox",
        callerKind: "sandbox",
        actor: "ci-runner",
        repository: "smithersai/smithers-ci",
        commitSha: SHA,
        sandboxId: "untrusted-laptop-box",
        issuedAt: "2026-11-27T07:55:00.000Z",
        expiresAt: "2026-11-27T08:30:00.000Z"
      },
      SECRET
    )
    const verifiedRogue = verifyExecutionTrust(rogueSandbox, { signingSecret: SECRET, now: () => NOW })
    expect(verifiedRogue.effectiveTier).toBe("untrusted:community")
    expect(verifiedRogue.downgraded).toBe(true)
  })

  it("encourages untrusted community runs while strictly preventing gate bypass", () => {
    const verified = verifyExecutionTrust(
      {
        tier: "untrusted:community",
        callerKind: "person",
        actor: "alice-dev",
        repository: "smithersai/smithers-ci",
        commitSha: SHA,
        issuedAt: "2026-11-27T07:55:00.000Z",
        expiresAt: "2026-11-27T08:30:00.000Z"
      },
      { signingSecret: SECRET, now: () => NOW }
    )

    const policy = evaluateExecutionPolicy(verified)
    expect(policy.allowExecution).toBe(true)
    expect(policy.allowCacheRead).toBe(true)
    expect(policy.allowUntrustedArtifactWrite).toBe(true)
    expect(policy.allowCacheWrite).toBe(false)
    expect(policy.canSatisfyGates).toBe(false)
    expect(policy.artifactNamespace).toBe(`untrusted/alice-dev/${SHA}`)

    const gate = evaluateGate(verified, "lighthouse-backpressure", true)
    expect(gate.passed).toBe(true)
    expect(gate.satisfied).toBe(false)
    expect(gate.status).toBe("untrusted_preview")
  })

  it("refuses person-only actions for agents and sandboxes even with maintainer tier", () => {
    const agentClaim = signExecutionClaim(
      {
        tier: "trusted:maintainer",
        callerKind: "agent",
        actor: "roninjin10",
        repository: "smithersai/smithers-ci",
        commitSha: SHA,
        issuedAt: "2026-11-27T07:55:00.000Z",
        expiresAt: "2026-11-27T08:30:00.000Z"
      },
      SECRET
    )
    const verifiedAgent = verifyExecutionTrust(agentClaim, { signingSecret: SECRET, now: () => NOW })

    for (const action of PERSON_ONLY_ACTIONS) {
      const auth = authorizeAction(verifiedAgent, action)
      expect(auth.allowed).toBe(false)
      expect(auth.code).toBe("person_only")
    }
  })

})

// The table is documentation. These tests check that it is well-formed and that
// it names code that exists. They prove nothing about enforcement; the tests
// above and the adversarial suite exercise the boundaries themselves.
describe("Documented trust-boundary reference table", () => {
  const DOCUMENTED_KEYS = ["enforcementMechanism", "originInput", "privilegedStep", "trustBoundary"]

  // Each name the table may put before a `.member` reference, and where that member must be defined.
  const REFERENCE_OWNERS: Readonly<Record<string, object>> = {
    ExecutionTrust: ExecutionTrustModule,
    ObjectStore: SharedObjectStore.prototype,
    FactoryState: FactoryState.prototype
  }

  it("serializes every row as exactly four non-empty text fields", () => {
    expect(ROOT_INPUT_TRACING_TABLE.length).toBeGreaterThanOrEqual(5)
    const serialized = JSON.parse(JSON.stringify(ROOT_INPUT_TRACING_TABLE)) as Array<Record<string, unknown>>
    for (const row of serialized) {
      expect(Object.keys(row).sort()).toEqual(DOCUMENTED_KEYS)
      for (const key of DOCUMENTED_KEYS) {
        const value = row[key]
        expect(typeof value, `${key} must be text`).toBe("string")
        expect((value as string).trim().length, `${key} must not be empty`).toBeGreaterThan(0)
        expect(value, `${key} must not carry stray whitespace`).toBe((value as string).trim())
      }
    }
    const steps = ROOT_INPUT_TRACING_TABLE.map((row) => row.privilegedStep)
    expect(new Set(steps).size, "each privileged step is documented once").toBe(steps.length)
  })

  it("carries no per-row verdict field that could read as a measured result", () => {
    for (const row of ROOT_INPUT_TRACING_TABLE) {
      for (const [key, value] of Object.entries(row)) {
        expect(typeof value, `${key} is descriptive text, not a boolean verdict`).toBe("string")
      }
      expect(Object.keys(row)).not.toContain("untrustedCanBypass")
    }
  })

  it("names only functions and methods that exist in the code it documents", () => {
    const checked: string[] = []
    for (const row of ROOT_INPUT_TRACING_TABLE) {
      for (const match of row.trustBoundary.matchAll(/\b([A-Z][A-Za-z]+)\.([a-z][A-Za-z]+)\b/g)) {
        const [reference, owner, member] = match
        const target = REFERENCE_OWNERS[owner ?? ""]
        expect(target, `${reference}: unknown owner in "${row.privilegedStep}"`).toBeDefined()
        expect(
          typeof (target as Record<string, unknown>)[member ?? ""],
          `${reference} in "${row.privilegedStep}" must be a real function`
        ).toBe("function")
        checked.push(match[0])
      }
    }
    // Guards against the pattern silently matching nothing.
    expect(checked).toEqual([
      "ExecutionTrust.verifyExecutionTrust",
      "ObjectStore.putCas",
      "ObjectStore.putActionCache",
      "ExecutionTrust.evaluateGate",
      "FactoryState.mergePull",
      "ExecutionTrust.authorizeAction"
    ])
  })

  it("lists only real person-only actions in the person-only row", () => {
    const row = ROOT_INPUT_TRACING_TABLE.find((r) => r.privilegedStep.startsWith("Person-Only Actions"))
    expect(row).toBeDefined()
    const listed = /\(([^)]*)\)/.exec(row?.privilegedStep ?? "")?.[1]?.split(",").map((s) => s.trim()) ?? []
    expect(listed.length).toBeGreaterThanOrEqual(4)
    for (const action of listed) {
      expect(PERSON_ONLY_ACTIONS as ReadonlyArray<string>, `${action} must be a person-only action`).toContain(action)
    }
    expect(row?.trustBoundary).toContain("ExecutionTrust.authorizeAction")
  })
})
