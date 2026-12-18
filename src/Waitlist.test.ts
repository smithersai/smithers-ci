import { describe, expect, it } from "vitest"
import { confirmsRequest } from "../app/src/App.tsx"

describe("waitlist confirmation", () => {
  it("accepts both a new and an existing request from the same repository", async () => {
    for (const status of [200, 201]) {
      const receipt = Response.json({ ok: true, repo: "owner/repo" }, { status })
      expect(await confirmsRequest(receipt, "Owner/Repo")).toBe(true)
    }
  })

  it("rejects errors, a fallback HTML page and receipts for other repositories", async () => {
    for (const response of [
      Response.json({ ok: true, repo: "owner/repo" }, { status: 503 }),
      Response.json({ ok: false, repo: "owner/repo" }),
      Response.json({ ok: true, repo: "owner/other" }),
      new Response("<html>App shell</html>")
    ]) {
      expect(await confirmsRequest(response, "owner/repo")).toBe(false)
    }
  })
})
