import { describe, expect, it } from "vitest"
import {
  type ExecutionClaim,
  type GateReceipt,
  createGateReceipt,
  evaluateExecutionPolicy,
  evaluateGate,
  signExecutionClaim,
  verifyExecutionTrust,
  verifyGateReceipt
} from "./ExecutionTrust.ts"

const SECRET = "unit-test-only-signing-key-0123456789"
const REPO = "smithersai/smithers-ci"
const COMMIT = "0617b070eb12a1b2c3d4e5f60718293a4b5c6d7e"
const ISSUED = Date.parse("2026-11-27T08:00:00.000Z")
const EXPIRES = ISSUED + 600_000
const iso = (ms: number) => new Date(ms).toISOString()

type Claim = Omit<ExecutionClaim, "attestation">
const base: Claim = {
  tier: "trusted:sandbox",
  callerKind: "sandbox",
  actor: "cfbox-01",
  repository: REPO,
  commitSha: COMMIT,
  sandboxId: "cfbox-01",
  issuedAt: iso(ISSUED),
  expiresAt: iso(EXPIRES)
}
const sign = (overrides: Partial<Claim> = {}) => signExecutionClaim({ ...base, ...overrides }, SECRET)
const verifyAt = (signed: ExecutionClaim, at = ISSUED) =>
  verifyExecutionTrust(signed, { signingSecret: SECRET, now: () => new Date(at) })
const refused = (downgradeReason: string) => ({ trusted: false, effectiveTier: "untrusted:community", downgradeReason })

describe("ExecutionTrust claim boundaries", () => {
  it("trusts a signed claim until, but not at, its expiry instant", () => {
    expect(verifyAt(sign(), EXPIRES - 1).trusted).toBe(true)
    expect(verifyAt(sign(), EXPIRES)).toMatchObject(refused("attestation has expired"))
  })

  it("tolerates exactly 60 seconds of issuer clock skew", () => {
    expect(verifyAt(sign(), ISSUED - 60_000).trusted).toBe(true)
    expect(verifyAt(sign(), ISSUED - 60_001)).toMatchObject(refused("attestation issued in the future"))
  })

  it("rejects an inverted window even while the skew allowance would accept both ends", () => {
    const inverted = sign({ expiresAt: iso(ISSUED - 10_000) })
    expect(verifyAt(inverted, ISSUED - 30_000)).toMatchObject(refused("attestation expiry precedes issuance"))
  })

  it.each<Partial<Claim>>([
    { sandboxId: "cfbox-02" },
    { callerKind: "person" },
    { repository: "smithersai/smithers" },
    { commitSha: "f".repeat(40) },
    { expiresAt: iso(EXPIRES + 1) }
  ])("rejects a signature reused with %j", (overrides) => {
    expect(verifyAt({ ...sign(), ...overrides })).toMatchObject(refused("attestation signature verification failed"))
  })

  it.each<[Partial<Claim>, string]>([
    [{ repository: "smithers-ci" }, "invalid repository identifier"],
    [{ commitSha: COMMIT.slice(1) }, "commit sha must be a full 40-character hex digest"],
    [{ expiresAt: "never" }, "invalid attestation timestamps"]
  ])("rejects a correctly signed but malformed claim %j", (overrides, reason) => {
    expect(verifyAt(sign(overrides))).toMatchObject(refused(reason))
  })
})

describe("ExecutionTrust policy and gate receipts", () => {
  const sandbox = verifyAt(sign())
  const passedGate = evaluateGate(sandbox, "lighthouse-backpressure", true)
  const receipt = createGateReceipt(sandbox, passedGate, 90)
  const expected = { repository: REPO, commitSha: COMMIT }
  const powerless = { allowCacheWrite: false, allowTrustedArtifactWrite: false, canSatisfyGates: false }

  it("withdraws every trusted capability at expiry or without a full commit", () => {
    expect(evaluateExecutionPolicy(sandbox, new Date(EXPIRES - 1)).allowCacheWrite).toBe(true)
    expect(evaluateExecutionPolicy(sandbox, new Date(EXPIRES))).toMatchObject({
      ...powerless,
      artifactNamespace: `untrusted/cfbox-01/${COMMIT}`
    })
    expect(evaluateExecutionPolicy({ ...sandbox, commitSha: "main" })).toMatchObject({
      ...powerless,
      artifactNamespace: "untrusted/cfbox-01/workspace"
    })
  })

  it("accepts a receipt at the default threshold and honours a stricter one", () => {
    expect(verifyGateReceipt(receipt, expected)).toBe(true)
    expect(verifyGateReceipt(receipt, { ...expected, minScore: 91 })).toBe(false)
  })

  it.each<Partial<GateReceipt>>([
    { repository: "smithersai/smithers" },
    { commitSha: "f".repeat(40) },
    { score: 89 },
    { score: Number.NaN },
    { satisfied: false },
    { passed: false },
    { trustTier: "untrusted:community" }
  ])("rejects a receipt altered with %o", (overrides) => {
    expect(verifyGateReceipt({ ...receipt, ...overrides }, expected)).toBe(false)
  })

  it("does not let an untrusted execution reuse a trusted gate result", () => {
    const community = verifyAt(sign({ tier: "untrusted:community", callerKind: "person", actor: "alice" }))
    const reused = createGateReceipt(community, passedGate, 100)
    expect(reused).toMatchObject({ satisfied: false, trustTier: "untrusted:community" })
    expect(verifyGateReceipt(reused, expected)).toBe(false)
  })
})
