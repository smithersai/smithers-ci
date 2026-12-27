import { isValidElement, type ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { FactoryBoardView } from "../app/src/components/FactoryBoardView.tsx"
import { McpAuthConsole } from "../app/src/components/McpAuthConsole.tsx"
import { MythicalHistoryView } from "../app/src/components/MythicalHistoryView.tsx"
import { LighthouseAuditView } from "../app/src/components/LighthouseAuditView.tsx"
import { UI_SNAPSHOT as snapshot } from "../app/src/data/generatedSnapshot.ts"

// Exercise the actual event handlers in the Node suite without a DOM. Keep
// state and refs across renders, and run the board's mount effect once.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], index: 0 }))
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>()
  function useState(initial: unknown) {
    const i = hooks.index++
    if (!(i in hooks.slots)) hooks.slots[i] = typeof initial === "function" ? initial() : initial
    return [hooks.slots[i], (next: unknown) => {
      hooks.slots[i] = typeof next === "function" ? next(hooks.slots[i]) : next
    }]
  }
  return {
    ...react, useState,
    useMemo: (compute: () => unknown) => compute(),
    useRef: (value: unknown) => useState({ current: value })[0],
    useEffect: (effect: () => void) => {
      const [mounted, mark] = useState(false) as [boolean, (value: boolean) => void]
      if (!mounted) { mark(true); effect() }
    }
  }
})

interface ElementProps {
  children?: ReactNode
  value?: string
  className?: string
  "aria-expanded"?: boolean
  onChange?: (e: { target: { value: string } }) => void
  onSubmit?: (e: { preventDefault(): void }) => Promise<void>
  onClick?: () => void | Promise<void>
}

function find(node: ReactNode, tag: string): ElementProps[] {
  if (Array.isArray(node)) return node.flatMap((child) => find(child, tag))
  if (!isValidElement<ElementProps>(node)) return []
  return [...(node.type === tag ? [node.props] : []), ...find(node.props.children, tag)]
}

function render(view: "board" | "console" | "audit" | "history" = "board", preview = false) {
  hooks.index = 0
  if (view === "audit") return LighthouseAuditView({ snapshot })
  if (view === "history") return MythicalHistoryView({ snapshot })
  const props = { snapshot, role: "maintainer" as const, preview }
  return view === "board" ? FactoryBoardView(props) : McpAuthConsole(props)
}

afterEach(() => {
  hooks.slots.length = 0
  vi.unstubAllGlobals()
})

const token = { id: "sample", token: "sample", scopes: [], strippedScopes: [], trustTier: "untrusted:community" }
const lease = { ok: true, leaseToken: "sample", leaseId: "confirmed", trustTier: token.trustTier }
const empty = { repository: snapshot.repository, todos: [], issues: [], changesets: [], pulls: [], artifacts: [] }
const submit = { preventDefault() {} }

it.each(["http", "rpc", "malformed", "interrupted"])("keeps all three live drafts on %s failure", async (failure) => {
  const request = vi.fn().mockResolvedValueOnce(Response.json(empty))
  vi.stubGlobal("fetch", request)
  render()
  await vi.waitFor(() => expect(find(render(), "span").some((el) => el.children === "Live board")).toBe(true))
  for (let index = 0; index < 3; index++) {
    request.mockResolvedValueOnce(Response.json(token)).mockResolvedValueOnce(Response.json(lease))
    if (failure === "interrupted") request.mockRejectedValueOnce(new Error("offline"))
    else request.mockResolvedValueOnce(failure === "http" ? new Response("", { status: 500 })
      : failure === "rpc" ? Response.json({ error: { code: -32000 } }) : new Response("{"))
    const title = `draft ${index}`
    const form = () => find(render(), "form")[index]!
    find(form().children, "input")[0]!.onChange!({ target: { value: title } })
    await form().onSubmit!(submit)
    expect(find(form().children, "input")[0]?.value).toBe(title)
    expect(find(render(), "strong").some((el) => el.children === title)).toBe(false)
    expect(find(render(), "span").some((el) => String(el.children).includes("Write unconfirmed"))).toBe(true)
  }
  expect(request).toHaveBeenCalledTimes(10)
})

it.each(["complete", "unavailable", "partial"])("keeps a confirmed draft and reports the source of a delayed %s board read", async (result) => {
  let finish!: (res: Response) => void
  const pending = new Promise<Response>((resolve) => { finish = resolve })
  const request = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(Response.json(token))
    .mockResolvedValueOnce(Response.json(lease)).mockImplementationOnce((_url: string, init: { body: string }) => {
      const rpc = JSON.parse(init.body)
      const todo = { ...snapshot.todos[0], ...rpc.params.arguments, id: "todo-999", author: "fixture" }
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { structuredContent: { todo } } })
    })
  vi.stubGlobal("fetch", request)
  const input = () => find(render(), "input")[0]!
  input().onChange!({ target: { value: "first draft" } })
  const sending = find(render(), "form")[0]!.onSubmit!(submit)
  input().onChange!({ target: { value: "second draft" } })
  await sending
  const label = (name: string) => find(render(), "span").some((el) => el.children === name)
  expect(label("Build snapshot · Loading board")).toBe(true)
  finish(result === "unavailable" ? new Response("", { status: 503 })
    : Response.json(result === "partial" ? { ...empty, pulls: null } : empty))
  const complete = result === "complete"
  await vi.waitFor(() => expect(label(complete ? "Live board" : "Build snapshot · Board unavailable")).toBe(true))
  expect(find(render(), "code").some((el) => el.children === snapshot.todos[0]!.id)).toBe(!complete)
  expect(find(render(), "code").some((el) => el.children === "todo-999")).toBe(true)
  expect(input().value).toBe("second draft")
})

it("only creates a live session after a confirmed exchange", async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json(token))
    .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response("gateway", { status: 502 }))
    .mockResolvedValueOnce(Response.json({ code: "transient" }, { status: 503 })).mockResolvedValueOnce(Response.json(lease))
  vi.stubGlobal("fetch", request)
  const click = (label: string) => find(render("console"), "button").find((el) => el.children === label)!.onClick!()
  await click("Mint Live One-Time smo_ Token")
  for (const detail of ["offline", "502", "transient"]) {
    await click("Redeem Once -> Issue Lease")
    expect(find(render("console"), "strong").some((el) => String(el.children).includes(detail))).toBe(true)
    expect(find(render("console"), "span").some((el) => el.children === "Anonymous (Public Reads)")).toBe(true)
  }
  await click("Redeem Once -> Issue Lease")
  expect(find(render("console"), "span").some((el) => el.children === "Authenticated: confirmed")).toBe(true)
})

it("collapses a default-open warning on the first click", () => {
  const buttons = () => find(render("audit"), "button").filter((el) => el.className === "audit-trigger")
  const index = buttons().findIndex((el) => el["aria-expanded"])
  expect(index).toBeGreaterThanOrEqual(0)
  buttons()[index]!.onClick!()
  expect(buttons()[index]!["aria-expanded"]).toBe(false)
})

it("keeps explicit preview writes local and labels them as simulations", async () => {
  const request = vi.fn()
  vi.stubGlobal("fetch", request)
  const board = () => render("board", true)
  find(board(), "input")[0]!.onChange!({ target: { value: "preview entry" } })
  await find(board(), "form")[0]!.onSubmit!(submit)
  expect(request).not.toHaveBeenCalled()
  expect(find(board(), "strong").some((el) => el.children === "preview entry")).toBe(true)
  expect(find(board(), "span").some((el) => String(el.children).includes("was not saved"))).toBe(true)
})

it("finds each seeded history entry by the displayed lane", () => {
  const entries = snapshot.history.commits.filter((commit) => commit.lane)
  expect(entries.length).toBeGreaterThan(0)
  for (const entry of entries) {
    find(render("history"), "input")[0]!.onChange!({ target: { value: entry.lane! } })
    expect(find(render("history"), "strong").some((el) => el.children === entry.title)).toBe(true)
  }
})
