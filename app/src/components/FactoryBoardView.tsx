import React, { useEffect, useRef, useState } from "react"
import { mergeRecords, writeLive } from "./LiveFactory.ts"
import type { FactorySnapshot, UiFactorySnapshot } from "../data/FactorySnapshot.ts"
import type { RoleView } from "./HomeView.tsx"

interface FactoryBoardViewProps {
  readonly snapshot: UiFactorySnapshot
  readonly preview?: boolean
  readonly role: RoleView
  readonly onTodosCountChange?: (count: number) => void
}

export function FactoryBoardView({ snapshot, role, onTodosCountChange, preview = false }: FactoryBoardViewProps) {
  const [todos, setTodos] = useState(() => [...snapshot.todos])
  const [issues, setIssues] = useState(() => [...snapshot.issues])
  const [changesets, setChangesets] = useState(() => [...snapshot.changesets])
  const [pulls, setPulls] = useState(() => [...snapshot.pulls])
  const [artifacts, setArtifacts] = useState(() => [...snapshot.artifacts])
  const [liveSynced, setLiveSynced] = useState(false)
  const [newTodoTitle, setNewTodoTitle] = useState("")
  const [newTodoBody, setNewTodoBody] = useState("")
  const [draftBusy, setDraftBusy] = useState(false)
  const [newIssueTitle, setNewIssueTitle] = useState("")
  const [newIssueBody, setNewIssueBody] = useState("")
  const [issueBusy, setIssueBusy] = useState(false)
  const [newCsTitle, setNewCsTitle] = useState("")
  const [newCsBranch, setNewCsBranch] = useState("")
  const [csBusy, setCsBusy] = useState(false)
  const [actionBanner, setActionBanner] = useState<string | null>(null)
  const [artifactFilter, setArtifactFilter] = useState<"all" | "trusted" | "untrusted">("all")

  const actor = role === "maintainer" ? "roninjin10" : role === "contributor" ? "alice-dev" : "guest"
  const edits = useRef({ todo: 0, issue: 0, cs: 0 })
  const confirmed = useRef({
    todos: [] as typeof todos,
    issues: [] as typeof issues,
    changesets: [] as typeof changesets
  })
  const unconfirmed = "Write unconfirmed. Your draft is still here. Check the board before retrying."

  useEffect(() => {
    if (liveSynced || preview) onTodosCountChange?.(todos.length)
  }, [liveSynced, preview, todos.length, onTodosCountChange])

  useEffect(() => {
    if (preview) return
    let cancelled = false
    const hydrate = async () => {
      try {
        const res = await fetch("/api/factory")
        const ct = res.headers.get("content-type") ?? ""
        if (!res.ok || !ct.includes("application/json")) return
        const data = (await res.json()) as {
          todos?: FactorySnapshot["todos"]
          issues?: FactorySnapshot["issues"]
          changesets?: FactorySnapshot["changesets"]
          pulls?: FactorySnapshot["pulls"]
          artifacts?: FactorySnapshot["artifacts"]
        }
        if (cancelled || !Array.isArray(data.todos) || !Array.isArray(data.issues) || !Array.isArray(data.changesets)) return
        setTodos(mergeRecords(confirmed.current.todos, data.todos, (t) => t.id))
        setIssues(mergeRecords(confirmed.current.issues, data.issues, (i) => i.number))
        setChangesets(mergeRecords(confirmed.current.changesets, data.changesets, (cs) => cs.id)
          .sort((a, b) => a.stackPosition - b.stackPosition))
        if (Array.isArray(data.pulls)) setPulls([...data.pulls])
        if (Array.isArray(data.artifacts)) setArtifacts([...data.artifacts])
        setLiveSynced(true)
      } catch {
        // Static Vite dev mode without Worker backend
      }
    }
    void hydrate()
    return () => {
      cancelled = true
    }
  }, [preview])

  const handleDraftTodo = async (e: React.FormEvent) => {
    e.preventDefault()
    const title = newTodoTitle.trim()
    if (title.length < 3) return
    const body = newTodoBody.trim() || "Drafted via Smithers Cloud MCP todo_draft."
    const version = edits.current.todo
    setDraftBusy(true)
    const created = preview ? {
      id: `preview-todo-${todos.length + 1}`, title, body, status: "draft" as const, priority: "P1" as const,
      author: actor, visibility: "public" as const, linkedIssue: null, createdAt: new Date().toISOString()
    } : await writeLive<FactorySnapshot["todos"][number]>(actor, "todo:draft", "todo_draft", { title, body, priority: "P1" })
    setDraftBusy(false)
    if (!created) return setActionBanner(unconfirmed)
    confirmed.current.todos.unshift(created)
    setTodos((prev) => mergeRecords([created], prev, (item) => item.id))
    if (!preview) setLiveSynced(true)
    if (edits.current.todo === version) {
      setNewTodoTitle("")
      setNewTodoBody("")
    }
    setActionBanner(preview ? "Local preview only. TODO was not saved." : `Saved draft ${created.id}.`)
  }

  const handleCommitTodo = (id: string) => {
    if (!preview || role !== "maintainer") {
      setActionBanner(`Refused (403 maintainer_required): Only a repository maintainer acting in person can commit ${id}.`)
      return
    }
    setTodos((prev) => prev.map((t) => (t.id === id ? { ...t, status: "committed" } : t)))
    setActionBanner(`Local preview only. Simulated committing ${id}.`)
  }

  const handleCreateIssue = async (e: React.FormEvent) => {
    e.preventDefault()
    const title = newIssueTitle.trim()
    if (title.length < 3) return
    const body = newIssueBody.trim() || "Opened via live Smithers Cloud MCP issue_create."
    const version = edits.current.issue
    setIssueBusy(true)
    const created = preview ? {
      number: Math.max(0, ...issues.map((issue) => issue.number)) + 1,
      title, body, author: actor, state: "open" as const, triage: "untriaged" as const,
      labels: ["community"], comments: [], createdAt: new Date().toISOString()
    } : await writeLive<FactorySnapshot["issues"][number]>(actor, "issue:create", "issue_create", { title, body, labels: ["community"] })
    setIssueBusy(false)
    if (!created) return setActionBanner(unconfirmed)
    confirmed.current.issues.unshift(created)
    setIssues((prev) => mergeRecords([created], prev, (item) => item.number))
    if (!preview) setLiveSynced(true)
    if (edits.current.issue === version) {
      setNewIssueTitle("")
      setNewIssueBody("")
    }
    setActionBanner(preview ? "Local preview only. Issue was not saved." : `Opened public issue #${created.number}.`)
  }

  const handleProposeChangeset = async (e: React.FormEvent) => {
    e.preventDefault()
    const title = newCsTitle.trim()
    // The hub lists only the newest changesets, so the count can be lower than the top position.
    const pos = changesets.reduce((max, c) => Math.max(max, c.stackPosition), 0) + 1
    const branch = newCsBranch.trim() || `community/stack-${pos}`
    if (title.length < 3) return
    const version = edits.current.cs
    setCsBusy(true)
    const diffSummary = "Community proposal awaiting a trusted sandbox run"
    const created = preview ? {
      id: `preview-cs-${pos}`, stackPosition: pos, parentId: changesets.at(-1)?.id ?? null,
      branch, title, commitSha: snapshot.commitSha, author: actor, trustTier: "untrusted:community" as const,
      auditScore: 0, gateSatisfied: false, gateReceipt: null, state: "draft" as const, diffSummary,
      updatedAt: new Date().toISOString()
    } : await writeLive<FactorySnapshot["changesets"][number]>(actor, "changeset:propose", "changeset_propose", { title, branch, diffSummary })
    setCsBusy(false)
    if (!created) return setActionBanner(unconfirmed)
    confirmed.current.changesets.push(created)
    setChangesets((prev) => mergeRecords([created], prev, (item) => item.id).sort((a, b) => a.stackPosition - b.stackPosition))
    if (!preview) setLiveSynced(true)
    if (edits.current.cs === version) {
      setNewCsTitle("")
      setNewCsBranch("")
    }
    setActionBanner(preview ? "Local preview only. Changeset was not saved." : `Proposed changeset ${created.id}.`)
  }

  const visibleArtifacts = artifacts.filter((a) => {
    if (artifactFilter === "trusted") return a.trusted
    if (artifactFilter === "untrusted") return !a.trusted
    return true
  })

  return (
    <div>
      {actionBanner ? (
        <div className="card" style={{ marginBottom: "1rem", borderColor: "var(--info)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.75rem" }}>
            <span>{actionBanner}</span>
            <button className="btn btn-sm" onClick={() => setActionBanner(null)}>
              Close
            </button>
          </div>
        </div>
      ) : null}

      {/* Public TODO Stack */}
      <section className="card">
        <div className="card-head">
          <div>
            <h2 className="card-title">Public TODO Stack</h2>
            <p className="card-sub">
              Visible to everyone. Agents draft TODOs over Cloud MCP while maintainers commit them in person.
            </p>
          </div>
          <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
            <span className={`pill ${liveSynced ? "pill-pass" : "pill-info"}`}>
              {preview ? "Local preview only" : liveSynced ? "Live SQLite DO" : "Snapshot"}
            </span>
            <span className="pill pill-pass">{todos.length} public items</span>
          </div>
        </div>

        <form onSubmit={handleDraftTodo} className="grid-3" style={{ marginBottom: "1rem", alignItems: "end" }}>
          <div>
            <label style={{ fontSize: "0.78rem", color: "var(--muted)", display: "block", marginBottom: "0.25rem" }}>
              Draft TODO title (MCP `todo_draft`)
            </label>
            <input
              className="input"
              value={newTodoTitle}
              onChange={(e) => { edits.current.todo++; setNewTodoTitle(e.target.value) }}
              placeholder="Example: Add Cargo workspace shard hints"
            />
          </div>
          <div>
            <label style={{ fontSize: "0.78rem", color: "var(--muted)", display: "block", marginBottom: "0.25rem" }}>
              Notes
            </label>
            <input
              className="input"
              value={newTodoBody}
              onChange={(e) => { edits.current.todo++; setNewTodoBody(e.target.value) }}
              placeholder="Acceptance criteria and backpressure gate"
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={draftBusy}>
            {draftBusy ? "Drafting via MCP..." : preview ? "Preview TODO" : "Draft TODO via MCP"}
          </button>
        </form>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>Title</th>
                <th>Priority</th>
                <th>Status</th>
                <th>Author</th>
                <th className="num">Action</th>
              </tr>
            </thead>
            <tbody>
              {todos.map((todo) => (
                <tr key={todo.id}>
                  <td className="nowrap">
                    <code>{todo.id}</code>
                  </td>
                  <td>
                    <strong>{todo.title}</strong>
                    <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>{todo.body}</div>
                  </td>
                  <td>
                    <span className="pill">{todo.priority}</span>
                  </td>
                  <td>
                    <span
                      className={`pill ${
                        todo.status === "done" || todo.status === "committed"
                          ? "pill-pass"
                          : todo.status === "in_progress"
                            ? "pill-info"
                            : "pill-warn"
                      }`}
                    >
                      {todo.status}
                    </span>
                  </td>
                  <td className="nowrap">
                    <code>{todo.author}</code>
                  </td>
                  <td className="num">
                    {preview && todo.status === "draft" ? (
                      <button className="btn btn-sm" onClick={() => handleCommitTodo(todo.id)}>
                        Commit (person-only)
                      </button>
                    ) : (
                      <span style={{ color: "var(--muted)", fontSize: "0.78rem" }}>{todo.status === "draft" ? "Person-only" : "Active"}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Stacked Changesets & Pull Requests */}
      <section className="card">
        <div className="card-head">
          <div>
            <h2 className="card-title">Stacked Changesets & Pull Requests</h2>
            <p className="card-sub">
              Linear changeset stack showing trusted sandbox gates vs untrusted community previews
            </p>
          </div>
          <span className="pill">{changesets.length} changesets · {pulls.length} PRs</span>
        </div>

        <form onSubmit={handleProposeChangeset} className="grid-3" style={{ marginBottom: "1rem", alignItems: "end" }}>
          <div>
            <label style={{ fontSize: "0.78rem", color: "var(--muted)", display: "block", marginBottom: "0.25rem" }}>
              Propose changeset title (MCP `changeset_propose`)
            </label>
            <input
              className="input"
              value={newCsTitle}
              onChange={(e) => { edits.current.cs++; setNewCsTitle(e.target.value) }}
              placeholder="Example: feat(replay): add Go module closure strategy"
            />
          </div>
          <div>
            <label style={{ fontSize: "0.78rem", color: "var(--muted)", display: "block", marginBottom: "0.25rem" }}>
              Branch
            </label>
            <input
              className="input"
              value={newCsBranch}
              onChange={(e) => { edits.current.cs++; setNewCsBranch(e.target.value) }}
              placeholder="community/go-closure"
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={csBusy}>
            {csBusy ? "Stacking..." : preview ? "Preview changeset" : "Propose Changeset via MCP"}
          </button>
        </form>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Stack</th>
                <th>Changeset & Branch</th>
                <th>Trust Tier</th>
                <th className="num">Lighthouse</th>
                <th>Gate</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {changesets.map((cs) => (
                <tr key={cs.id}>
                  <td className="nowrap">
                    <code>#{cs.stackPosition} {cs.id}</code>
                    {cs.parentId ? (
                      <div style={{ fontSize: "0.73rem", color: "var(--muted)" }}>parent: {cs.parentId}</div>
                    ) : null}
                  </td>
                  <td>
                    <strong>{cs.title}</strong>
                    <div style={{ fontSize: "0.78rem", color: "var(--muted)" }}>
                      <code>{cs.branch}</code> · {cs.diffSummary}
                    </div>
                  </td>
                  <td>
                    <span className={`pill ${cs.trustTier === "untrusted:community" ? "pill-warn" : "pill-pass"}`}>
                      {cs.trustTier}
                    </span>
                  </td>
                  <td className="num" style={{ fontWeight: 700, color: cs.auditScore >= 90 ? "var(--lh-pass)" : "var(--lh-avg)" }}>
                    {cs.auditScore > 0 ? `${cs.auditScore}/100` : "Pending"}
                  </td>
                  <td>
                    <span className={`pill ${cs.gateSatisfied ? "pill-pass" : "pill-warn"}`}>
                      {cs.gateSatisfied ? "SATISFIED" : "PREVIEW ONLY"}
                    </span>
                  </td>
                  <td>
                    <span className="pill">{cs.state}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Shared Object Store Artifacts */}
      <section className="card">
        <div className="card-head">
          <div>
            <h2 className="card-title">Shared Smithers Cloud Object Store Artifacts</h2>
            <p className="card-sub">
              Endpoint: <code>{snapshot.objectStoreEndpoint}</code> · Trusted artifacts live under <code>trusted/</code> and community previews isolate under <code>untrusted/</code>
            </p>
          </div>
          <div className="role-switcher">
            {(["all", "trusted", "untrusted"] as const).map((f) => (
              <button
                key={f}
                className={`role-btn ${artifactFilter === f ? "active" : ""}`}
                onClick={() => setArtifactFilter(f)}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Object Key</th>
                <th>Trust Tier</th>
                <th>SHA-256</th>
                <th className="num">Size</th>
                <th>Visibility</th>
              </tr>
            </thead>
            <tbody>
              {visibleArtifacts.map((art) => (
                <tr key={art.key}>
                  <td>
                    <code>{art.key}</code>
                  </td>
                  <td>
                    <span className={`pill ${art.trusted ? "pill-pass" : "pill-warn"}`}>{art.trustTier}</span>
                  </td>
                  <td>
                    <code>{art.sha256.slice(0, 16)}</code>
                  </td>
                  <td className="num">{(art.bytes / 1024).toFixed(1)} KB</td>
                  <td>
                    <span className="pill">{art.visibility}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Public Issues */}
      <section className="card">
        <div className="card-head">
          <div>
            <h2 className="card-title">Public Issues</h2>
            <p className="card-sub">Synced two-way between Smithers Cloud and GitHub. Policy smithers:* labels are stripped on agent creates.</p>
          </div>
          <span className="pill pill-info">{issues.length} issues</span>
        </div>

        <form onSubmit={handleCreateIssue} className="grid-3" style={{ marginBottom: "1rem", alignItems: "end" }}>
          <div>
            <label style={{ fontSize: "0.78rem", color: "var(--muted)", display: "block", marginBottom: "0.25rem" }}>
              Open public issue (MCP `issue_create`)
            </label>
            <input
              className="input"
              value={newIssueTitle}
              onChange={(e) => { edits.current.issue++; setNewIssueTitle(e.target.value) }}
              placeholder="Example: Add Nix flake target discovery"
            />
          </div>
          <div>
            <label style={{ fontSize: "0.78rem", color: "var(--muted)", display: "block", marginBottom: "0.25rem" }}>
              Details
            </label>
            <input
              className="input"
              value={newIssueBody}
              onChange={(e) => { edits.current.issue++; setNewIssueBody(e.target.value) }}
              placeholder="Repro steps or proposal summary"
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={issueBusy}>
            {issueBusy ? "Opening..." : preview ? "Preview issue" : "Open Issue via MCP"}
          </button>
        </form>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Issue</th>
                <th>Triage</th>
                <th>Author</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {issues.map((issue) => (
                <tr key={issue.number}>
                  <td className="nowrap">
                    <code>#{issue.number}</code>
                  </td>
                  <td>
                    <strong>{issue.title}</strong>
                    <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>{issue.body}</div>
                  </td>
                  <td>
                    <span className="pill">{issue.triage}</span>
                  </td>
                  <td>
                    <code>{issue.author}</code>
                  </td>
                  <td>
                    <span className={`pill ${issue.state === "open" ? "pill-info" : "pill-pass"}`}>
                      {issue.state}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
