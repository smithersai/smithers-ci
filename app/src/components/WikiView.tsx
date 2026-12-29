import { wikiLink } from "../../../src/wiki/Links.ts"
import React, { useMemo, useRef, useState } from "react"
import type { UiFactorySnapshot } from "../data/FactorySnapshot.ts"
import { WikiDiagram } from "./WikiDiagram.tsx"

interface WikiViewProps {
  readonly snapshot: UiFactorySnapshot
  readonly selectedSlug?: string
  readonly onSelectSlug?: (slug: string) => void
}

function renderInlineText(
  text: string,
  onSelectSlug: (slug: string) => void
): ReadonlyArray<React.ReactNode> {
  const parts: React.ReactNode[] = []
  const tokenRe = /(\[\[[^\]]+\]\]|`[^`]+`|\*\*[^*]+\*\*)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let key = 0

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    if (token.startsWith("[[")) {
      const inner = token.slice(2, -2)
      const { slug, label, anchor } = wikiLink(inner)
      parts.push(
        <button key={key++} className="wikilink-btn" onClick={() => onSelectSlug(anchor ? `${slug}#${anchor}` : slug)}>
          [[{label}]]
        </button>
      )
    } else if (token.startsWith("`")) {
      parts.push(<code key={key++}>{token.slice(1, -1)}</code>)
    } else if (token.startsWith("**")) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>)
    }
    lastIndex = match.index + token.length
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex))
  }
  return parts
}

function MarkdownBlocks({
  slug,
  markdown,
  onSelectSlug
}: {
  readonly slug: string
  readonly markdown: string
  readonly onSelectSlug: (slug: string) => void
}) {
  const lines = markdown.split("\n")
  const blocks: React.ReactNode[] = []
  let i = 0
  let key = 0
  let renderedPrimaryDiagram = false

  while (i < lines.length) {
    const line = lines[i] ?? ""
    if (line.startsWith("```")) {
      const lang = line.slice(3).trim()
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !(lines[i] ?? "").startsWith("```")) {
        codeLines.push(lines[i] ?? "")
        i += 1
      }
      i += 1
      if (!renderedPrimaryDiagram && (lang === "mermaid" || lang === "text")) {
        renderedPrimaryDiagram = true
        blocks.push(<WikiDiagram key={`diagram-${slug}`} slug={slug} source={codeLines.join("\n")} />)
      } else {
        blocks.push(
          <div key={key++} style={{ margin: "0.75rem 0 1rem" }}>
            {lang ? (
              <div style={{ fontSize: "0.72rem", fontFamily: "var(--mono)", color: "var(--muted)", marginBottom: "0.25rem" }}>
                {lang.toUpperCase()}
              </div>
            ) : null}
            <pre className="code-block">{codeLines.join("\n")}</pre>
          </div>
        )
      }
      continue
    }

    if (line.startsWith("# ")) {
      blocks.push(
        <h2 key={key++} tabIndex={-1} id={wikiLink(`#${line.slice(2)}`).anchor} style={{ margin: "0 0 0.65rem", fontSize: "1.4rem", letterSpacing: "-0.02em" }}>
          {line.slice(2)}
        </h2>
      )
      i += 1
      continue
    }
    if (line.startsWith("## ")) {
      blocks.push(
        <h3 key={key++} tabIndex={-1} id={wikiLink(`#${line.slice(3)}`).anchor} style={{ margin: "1.25rem 0 0.5rem", fontSize: "1.05rem" }}>
          {line.slice(3)}
        </h3>
      )
      i += 1
      continue
    }
    if (line.startsWith("### ")) {
      blocks.push(<h4 key={key++} tabIndex={-1} id={wikiLink(`#${line.slice(4)}`).anchor}>{line.slice(4)}</h4>)
      i += 1
      continue
    }
    if (line.startsWith("- ")) {
      const items: string[] = []
      while (i < lines.length && (lines[i] ?? "").startsWith("- ")) {
        items.push((lines[i] ?? "").slice(2))
        i += 1
      }
      blocks.push(
        <ul key={key++} style={{ margin: "0.4rem 0 0.85rem", paddingLeft: "1.2rem" }}>
          {items.map((item, idx) => (
            <li key={idx} style={{ margin: "0.25rem 0" }}>
              {renderInlineText(item, onSelectSlug)}
            </li>
          ))}
        </ul>
      )
      continue
    }
    if (/^\d+\.\s/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s/.test(lines[i] ?? "")) {
        items.push((lines[i] ?? "").replace(/^\d+\.\s/, ""))
        i += 1
      }
      blocks.push(
        <ol key={key++} style={{ margin: "0.4rem 0 0.85rem", paddingLeft: "1.25rem" }}>
          {items.map((item, idx) => (
            <li key={idx} style={{ margin: "0.25rem 0" }}>
              {renderInlineText(item, onSelectSlug)}
            </li>
          ))}
        </ol>
      )
      continue
    }
    if (line.startsWith("|")) {
      const tableLines: string[] = []
      while (i < lines.length && (lines[i] ?? "").startsWith("|")) {
        tableLines.push(lines[i] ?? "")
        i += 1
      }
      const rows = tableLines
        .filter((row) => !/^\|\s*---/.test(row))
        .map((row) =>
          row
            .split(/(?<!\\)\|/)
            .slice(1, -1)
            .map((cell) => cell.trim().replaceAll("\\|", "|"))
        )
      const [header, ...body] = rows
      blocks.push(
        <div key={key++} className="table-wrap" style={{ margin: "0.75rem 0 1rem" }}>
          <table>
            {header ? (
              <thead>
                <tr>
                  {header.map((cell, ci) => (
                    <th key={ci}>{cell}</th>
                  ))}
                </tr>
              </thead>
            ) : null}
            <tbody>
              {body.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{renderInlineText(cell, onSelectSlug)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
      continue
    }
    if (line.trim() === "") {
      i += 1
      continue
    }
    blocks.push(
      <p key={key++} style={{ margin: "0.5rem 0" }}>
        {renderInlineText(line, onSelectSlug)}
      </p>
    )
    i += 1
  }

  return <div>{blocks}</div>
}

export function WikiView({ snapshot, selectedSlug: controlledSlug, onSelectSlug }: WikiViewProps) {
  const [localSlug, setLocalSlug] = useState<string>(controlledSlug ?? "index")
  const [search, setSearch] = useState("")
  const article = useRef<HTMLElement>(null)
  const selectedSlug = controlledSlug ?? localSlug

  const filteredPages = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return snapshot.wiki.pages
    return snapshot.wiki.pages.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.summary.toLowerCase().includes(q) ||
        p.markdown.toLowerCase().includes(q)
    )
  }, [snapshot.wiki.pages, search])

  const selectPage = (target: string) => {
    const { slug, anchor } = wikiLink(target)
    setLocalSlug(slug || selectedSlug)
    onSelectSlug?.(slug || selectedSlug)
    window.requestAnimationFrame(() => {
      const page = article.current
      if (!page) return
      const heading = anchor ? document.getElementById(anchor) : null
      const target = heading && page.contains(heading) ? heading : page
      const header = document.querySelector(".top-header")
      const inset = header && getComputedStyle(header).position === "sticky" ? header.getBoundingClientRect().height : 0
      target.focus({ preventScroll: true })
      window.scrollBy({ top: target.getBoundingClientRect().top - inset - 12 })
    })
  }

  const pages = snapshot.wiki.pages
  const firstPage = pages[0]
  if (!firstPage) {
    return <div className="card">No wiki pages found.</div>
  }

  const activePage = pages.find((page) => page.slug === selectedSlug)
  if (!activePage) {
    const home = pages.find((page) => page.slug === "index") ?? firstPage
    return (
      <section ref={article} className="card" tabIndex={-1}>
        <h2 className="card-title">Wiki page not found</h2>
        <p style={{ overflowWrap: "anywhere" }}>
          This wiki has no page named <code>{selectedSlug}</code>.
        </p>
        <a
          className="btn btn-primary"
          href={home.slug === "index" ? "/wiki" : `/wiki/${home.slug}`}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            selectPage(home.slug)
          }}
        >
          {home.slug === "index" ? "Go to wiki index" : `Open ${home.title}`}
        </a>
      </section>
    )
  }

  return (
    <div className="wiki-layout">
      {/* Left Sidebar */}
      <aside className="card" style={{ padding: "0.95rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.6rem" }}>
          <strong style={{ fontSize: "0.86rem" }}>Obsidian Wiki</strong>
          <span className="pill pill-pass">{snapshot.wiki.pages.length} pages</span>
        </div>
        <input
          className="input"
          aria-label="Search wiki"
          style={{ marginBottom: "0.7rem" }}
          placeholder="Search wiki..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
          {filteredPages.map((page) => (
            <button
              key={page.slug}
              className={`wiki-nav-item ${page.slug === activePage.slug ? "active" : ""}`}
              aria-current={page.slug === activePage.slug ? "page" : undefined}
              onClick={() => selectPage(page.slug)}
            >
              {page.title}
            </button>
          ))}
        </div>
        <div style={{ marginTop: "0.85rem", paddingTop: "0.7rem", borderTop: "1px solid var(--line)", fontSize: "0.74rem", color: "var(--muted)" }}>
          Broken links: <strong>{snapshot.wiki.brokenLinks.length}</strong> · Digest:{" "}
          <code>{snapshot.wiki.digest.slice(0, 10)}</code>
        </div>
      </aside>

      {/* Center Document */}
      <article ref={article} className="card" tabIndex={-1}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", marginBottom: "0.75rem", flexWrap: "wrap" }}>
          <span className="pill">{activePage.filePath}</span>
          <span className="pill pill-pass">{activePage.hasDiagram ? "Visual-first diagram verified" : "No diagram"}</span>
        </div>
        <MarkdownBlocks slug={activePage.slug} markdown={activePage.markdown} onSelectSlug={selectPage} />
      </article>

      {/* Right Backlinks & Graph */}
      <aside className="card" style={{ padding: "0.95rem" }}>
        <strong style={{ fontSize: "0.84rem", display: "block", marginBottom: "0.5rem" }}>
          Backlinks ({activePage.backlinks.length})
        </strong>
        {activePage.backlinks.length === 0 ? (
          <p style={{ fontSize: "0.8rem", color: "var(--muted)", margin: 0 }}>No incoming links.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
            {activePage.backlinks.map((slug) => (
              <button key={slug} className="wiki-nav-item wiki-link-row" onClick={() => selectPage(slug)}>
                ← {slug}
              </button>
            ))}
          </div>
        )}

        <strong style={{ fontSize: "0.84rem", display: "block", margin: "1rem 0 0.5rem" }}>
          Outgoing Links ({activePage.linksOut.length})
        </strong>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.35rem" }}>
          {activePage.linksOut.map((slug) => (
            <button key={slug} className="wiki-nav-item wiki-link-row" onClick={() => selectPage(slug)}>
              → {slug}
            </button>
          ))}
        </div>
      </aside>
    </div>
  )
}
