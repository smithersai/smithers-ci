import { describe, expect, it } from "vitest"
import type { CheckoutIdentity } from "../cli/CheckoutIdentity.ts"
import { type ExecutionClaim, type VerifiedExecution, signExecutionClaim, verifyExecutionTrust } from "./ExecutionTrust.ts"
import { type TrustReceiptVerificationRequest, resolveCliExecutionTrust } from "./TrustReceipt.ts"

const SECRET = "unit-test-only-signing-key-0123456789"
const COMMIT = "0617b070eb12a1b2c3d4e5f60718293a4b5c6d7e"
const NOW = new Date("2026-11-27T12:00:00.000Z")
const EXPIRES = new Date("2026-11-27T12:10:00.000Z")
const checkout: CheckoutIdentity = {
  repository: "smithersai/smithers-ci",
  repositorySource: "git-config",
  commitSha: COMMIT,
  commitSource: "git",
  commitVerified: true,
  dirty: false,
  ref: "refs/heads/main",
  envCommitMismatch: null
}
const execution = (overrides: Partial<ExecutionClaim> = {}): VerifiedExecution => {
  const claim: ExecutionClaim = {
    tier: "trusted:sandbox",
    callerKind: "sandbox",
    actor: "cfbox-01",
    repository: checkout.repository,
    commitSha: COMMIT,
    sandboxId: "cfbox-01",
    issuedAt: NOW.toISOString(),
    expiresAt: EXPIRES.toISOString(),
    ...overrides
  }
  return verifyExecutionTrust(signExecutionClaim(claim, SECRET), { signingSecret: SECRET, now: () => NOW })
}

type Options = Parameters<typeof resolveCliExecutionTrust>[0]
async function resolveWith(verified: VerifiedExecution, overrides: Partial<Options> = {}) {
  const requests: TrustReceiptVerificationRequest[] = []
  const verifyReceipt = (request: TrustReceiptVerificationRequest) => {
    requests.push(request)
    return { ok: true, adapterId: "test-verifier", execution: verified } as const
  }
  const result = await resolveCliExecutionTrust({
    checkout,
    receiptPath: " receipt.json ",
    adapter: { id: "test-verifier", verifyReceipt },
    env: {},
    now: () => NOW,
    ...overrides
  })
  return { requests, result }
}

describe("resolveCliExecutionTrust", () => {
  it("elevates from a receipt alone and hands the adapter the actual checkout identity", async () => {
    const { requests, result } = await resolveWith(execution())
    expect(result).toMatchObject({ ok: true, elevated: true, execution: { effectiveTier: "trusted:sandbox" } })
    expect(requests).toEqual([
      {
        requestedTier: null,
        receiptPath: "receipt.json",
        repository: checkout.repository,
        commitSha: COMMIT,
        commitVerified: true,
        dirty: false
      }
    ])
  })

  it("rejects a genuine receipt issued for another repository at the same commit", async () => {
    const { result } = await resolveWith(execution({ repository: "smithersai/smithers" }))
    expect(result).toMatchObject({ ok: false, code: "identity_mismatch" })
  })

  it("rejects a receipt that expires between verification and use", async () => {
    const inTime = await resolveWith(execution(), { now: () => new Date(EXPIRES.getTime() - 1) })
    expect(inTime.result.ok).toBe(true)
    const late = await resolveWith(execution(), { now: () => EXPIRES })
    expect(late.result).toMatchObject({ ok: false, code: "receipt_rejected" })
  })

  it("does not take the adapter's word for an execution that is not trusted", async () => {
    for (const verified of [execution({ sandboxId: "laptop-01" }), { ...execution(), trusted: false }]) {
      expect((await resolveWith(verified)).result).toMatchObject({ ok: false, code: "receipt_rejected" })
    }
  })

  it.each<[Partial<CheckoutIdentity>, string]>([
    [{ repositorySource: "local-directory" }, "identity_mismatch"],
    [{ dirty: null }, "dirty_checkout"],
    [{ commitSha: "main" }, "unverified_checkout_commit"]
  ])("refuses checkout %j before calling the adapter", async (overrides, code) => {
    const { requests, result } = await resolveWith(execution(), { checkout: { ...checkout, ...overrides } })
    expect(result).toMatchObject({ ok: false, code })
    expect(requests).toEqual([])
  })

  it("propagates a verifier outage instead of falling back", async () => {
    const adapter = { id: "down", verifyReceipt: () => Promise.reject(new Error("verifier offline")) }
    await expect(resolveWith(execution(), { adapter })).rejects.toThrow("verifier offline")
  })
})
