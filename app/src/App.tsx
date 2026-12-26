import React, { useEffect, useRef, useState } from "react"
import { UI_SNAPSHOT as FACTORY_SNAPSHOT } from "./data/generatedSnapshot.ts"
import { FactoryBoardView } from "./components/FactoryBoardView.tsx"
import { HomeView, type RoleView } from "./components/HomeView.tsx"
import { LighthouseAuditView } from "./components/LighthouseAuditView.tsx"
import { McpAuthConsole } from "./components/McpAuthConsole.tsx"
import { MythicalHistoryView } from "./components/MythicalHistoryView.tsx"
import { WikiView } from "./components/WikiView.tsx"

type TabId = "home" | "audit" | "factory" | "wiki" | "history" | "mcp"

function parseRoute(pathname: string): { readonly tab: TabId; readonly wikiSlug: string } {
  const clean = pathname
    .replace(/^\/smithersai\/smithers-ci(?=\/|$)/, "")
    .replace(/\/+$/, "") || "/"
  if (clean === "/audit") return { tab: "audit", wikiSlug: "index" }
  if (clean === "/factory") return { tab: "factory", wikiSlug: "index" }
  if (clean === "/history") return { tab: "history", wikiSlug: "index" }
  if (clean === "/mcp") return { tab: "mcp", wikiSlug: "index" }
  if (clean === "/wiki") return { tab: "wiki", wikiSlug: "index" }
  if (clean.startsWith("/wiki/")) {
    const slug = clean.slice("/wiki/".length).replace(/\.md$/, "").trim().toLowerCase()
    return { tab: "wiki", wikiSlug: slug || "index" }
  }
  return { tab: "home", wikiSlug: "index" }
}

function pathForRoute(tab: TabId, wikiSlug = "index"): string {
  if (tab === "home") return "/"
  if (tab === "wiki") return wikiSlug && wikiSlug !== "index" ? `/wiki/${wikiSlug}` : "/wiki"
  return `/${tab}`
}

export function App() {
  const initial = typeof window !== "undefined" ? parseRoute(window.location.pathname) : { tab: "home" as TabId, wikiSlug: "index" }
  const [preview] = useState(() => typeof window !== "undefined" && new URLSearchParams(window.location.search).get("preview") === "1")
  const boardReported = useRef(false)
  const [tab, setTab] = useState<TabId>(initial.tab)
  const [wikiSlug, setWikiSlug] = useState<string>(initial.wikiSlug)
  const [role, setRole] = useState<RoleView>("maintainer")
  const [theme, setTheme] = useState<"dark" | "light">("dark")
  const [todosCount, setTodosCount] = useState(FACTORY_SNAPSHOT.todos.length)
  const [showWaitlist, setShowWaitlist] = useState(false)

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme)
  }, [theme])

  useEffect(() => {
    const onPop = () => {
      const next = parseRoute(window.location.pathname)
      setTab(next.tab)
      setWikiSlug(next.wikiSlug)
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [])

  useEffect(() => {
    if (preview) return
    let cancelled = false
    void fetch("/api/factory")
      .then(async (res) => {
        if (!res.ok || !(res.headers.get("content-type") ?? "").includes("application/json")) return
        const data = (await res.json()) as { todos?: unknown[] }
        if (!cancelled && !boardReported.current && Array.isArray(data.todos)) setTodosCount(data.todos.length)
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [preview])

  const selectTab = (next: TabId) => {
    setTab(next)
    const nextPath = pathForRoute(next, next === "wiki" ? wikiSlug : "index")
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.pushState({}, "", preview ? `${nextPath}?preview=1` : nextPath)
    }
    window.scrollTo({ top: 0 })
  }

  const handleWikiSlugChange = (nextSlug: string) => {
    setWikiSlug(nextSlug)
    const nextPath = pathForRoute("wiki", nextSlug)
    if (typeof window !== "undefined" && window.location.pathname !== nextPath) {
      window.history.pushState({}, "", preview ? `${nextPath}?preview=1` : nextPath)
    }
  }

  const auditScore = FACTORY_SNAPSHOT.audit.overallScore

  return (
    <div className="app-shell">
      <header className="top-header">
        <div className="header-inner">
          <div className="header-row">
            <div className="brand-group">
              <div className="brand-mark" aria-hidden="true">
                S
              </div>
              <div className="repo-crumb">
                <span className="dim">smithers.sh /</span>
                <span className="dim">smithersai /</span>
                <strong>smithers-ci</strong>
              </div>
              <span className={`pill ${FACTORY_SNAPSHOT.audit.gate.satisfied ? "pill-pass" : "pill-warn"}`}>Audit {auditScore}/100 ({FACTORY_SNAPSHOT.audit.policy.provenanceBadge})</span>
              <a
                className="pill"
                href={FACTORY_SNAPSHOT.githubUrl}
                target="_blank"
                rel="noreferrer"
              >
                Mirrored to GitHub
              </a>
            </div>

            <div className="controls-group">
              <span style={{ fontSize: "0.75rem", color: "var(--muted)", fontWeight: 600 }}>View as:</span>
              <div className="role-switcher" role="group" aria-label="Audience personalization switcher">
                <button
                  className={`role-btn ${role === "maintainer" ? "active" : ""}`}
                  aria-pressed={role === "maintainer"}
                  onClick={() => setRole("maintainer")}
                >
                  Maintainer
                </button>
                <button
                  className={`role-btn ${role === "contributor" ? "active" : ""}`}
                  aria-pressed={role === "contributor"}
                  onClick={() => setRole("contributor")}
                >
                  Contributor (3)
                </button>
                <button
                  className={`role-btn ${role === "viewer" ? "active" : ""}`}
                  aria-pressed={role === "viewer"}
                  onClick={() => setRole("viewer")}
                >
                  Viewer
                </button>
              </div>
              <button
                className="icon-btn"
                onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
                aria-label="Use light theme"
                aria-pressed={theme === "light"}
              >
                {theme === "dark" ? "Light" : "Dark"}
              </button>
            </div>
          </div>

          <nav className="nav-tabs" aria-label="Repository factory navigation">
            <button
              className="nav-tab"
              aria-current={tab === "home" ? "page" : undefined}
              onClick={() => selectTab("home")}
            >
              Home
            </button>
            <button
              className="nav-tab"
              aria-current={tab === "audit" ? "page" : undefined}
              onClick={() => selectTab("audit")}
            >
              Lighthouse Audit <span className="tab-count">{auditScore}</span>
            </button>
            <button
              className="nav-tab"
              aria-current={tab === "factory" ? "page" : undefined}
              onClick={() => selectTab("factory")}
            >
              Factory & TODOs <span className="tab-count">{todosCount}</span>
            </button>
            <button
              className="nav-tab"
              aria-current={tab === "wiki" ? "page" : undefined}
              onClick={() => selectTab("wiki")}
            >
              Wiki <span className="tab-count">{FACTORY_SNAPSHOT.wiki.pages.length}</span>
            </button>
            <button
              className="nav-tab"
              aria-current={tab === "history" ? "page" : undefined}
              onClick={() => selectTab("history")}
            >
              Mythical History <span className="tab-count">{FACTORY_SNAPSHOT.history.commits.length}</span>
            </button>
            <button
              className="nav-tab"
              aria-current={tab === "mcp" ? "page" : undefined}
              onClick={() => selectTab("mcp")}
            >
              Cloud MCP & Auth <span className="tab-count">{FACTORY_SNAPSHOT.mcpTools.length}</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="main-wrap">
        {tab === "home" && (
          <HomeView
            snapshot={FACTORY_SNAPSHOT}
            role={role}
            onNavigate={selectTab}
            onRequestWaitlist={() => setShowWaitlist(true)}
          />
        )}
        {tab === "audit" && <LighthouseAuditView snapshot={FACTORY_SNAPSHOT} />}
        {tab === "factory" && (
          <FactoryBoardView
            snapshot={FACTORY_SNAPSHOT}
            role={role}
            preview={preview}
            onTodosCountChange={(count) => {
              boardReported.current = true
              setTodosCount(count)
            }}
          />
        )}
        {tab === "wiki" && (
          <WikiView
            snapshot={FACTORY_SNAPSHOT}
            selectedSlug={wikiSlug}
            onSelectSlug={handleWikiSlugChange}
          />
        )}
        {tab === "history" && <MythicalHistoryView snapshot={FACTORY_SNAPSHOT} />}
        {tab === "mcp" && <McpAuthConsole preview={preview} snapshot={FACTORY_SNAPSHOT} role={role} />}
      </main>

      {showWaitlist && <WaitlistDialog onClose={() => setShowWaitlist(false)} />}

      <footer className="footer">
        <div className="footer-inner">
          <div>
            <strong>smithers.sh/smithersai/smithers-ci</strong> · Shared object store:{" "}
            <code>{FACTORY_SNAPSHOT.objectStoreEndpoint}</code>
          </div>
          <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
            <a href={FACTORY_SNAPSHOT.githubUrl} target="_blank" rel="noreferrer">
              GitHub Mirror
            </a>
            <a href={FACTORY_SNAPSHOT.docsUrl} target="_blank" rel="noreferrer">
              ci.smithers.sh
            </a>
            <a href="/llms.txt" target="_blank" rel="noreferrer">
              llms.txt
            </a>
            <a href="/lighthouse-audit.html" target="_blank" rel="noreferrer">
              Standalone Audit HTML
            </a>
          </div>
        </div>
      </footer>
    </div>
  )
}

/** Only the confirmation for the current repository can complete this form. */
export async function confirmsRequest(response: Response, requested: string) {
  if (!response.ok) return false
  const result = await response.json().catch(() => null)
  return result?.ok === true && result.repo === requested.toLowerCase()
}

function WaitlistDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [repo, setRepo] = useState("")
  const [status, setStatus] = useState<"idle" | "pending" | "accepted" | "error">("idle")
  const pending = status === "pending"

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const requested = repo.trim()
    setStatus("pending")
    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repo: requested })
      })
      setStatus(await confirmsRequest(response, requested) ? "accepted" : "error")
    } catch {
      setStatus("error")
    }
  }

  return (
    <dialog className="card waitlist" ref={dialog} onClose={onClose} aria-labelledby="waitlist-title">
      <h2 id="waitlist-title" className="card-title">Add Your Open-Source Repo to Smithers Cloud</h2>
      {status === "accepted" ? (
        <>
          <p role="status">Request noted for <code>{repo.trim()}</code>. See the <a href="https://ci.smithers.sh/docs/getting-started/quickstart">CLI quickstart</a> for self-hosting.</p>
          <button className="btn btn-primary" autoFocus onClick={() => dialog.current?.close()}>Done</button>
        </>
      ) : (
        <form onSubmit={submit}>
          <p className="card-sub">
            Get kernel-recorded incremental CI, Lighthouse backpressure reports, Cloud MCP, Wiki, and Mythical History at smithers.sh/org/repo.
          </p>
          <label htmlFor="waitlist-repo">GitHub Repository (org/repo)</label>
          <input
            id="waitlist-repo"
            className="input"
            placeholder="your-org/your-repo"
            required
            maxLength={140}
            pattern={String.raw`[a-zA-Z0-9_.\-]+/[a-zA-Z0-9_.\-]+`}
            title="Enter the GitHub owner and repository name separated by a slash"
            readOnly={pending}
            value={repo}
            onChange={(event) => {
              setRepo(event.target.value)
              setStatus("idle")
            }}
          />
          {status === "error" && (
            <p role="alert">We could not confirm your request. Check the repository name and try again.</p>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn" onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={pending}>
              {pending ? "Requesting…" : "Request Access"}
            </button>
          </div>
        </form>
      )}
    </dialog>
  )
}
