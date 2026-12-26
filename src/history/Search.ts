import type { MythicalCommit } from "./MythicalHistory.ts"

export function normalizeFold(sha: string): string {
  return sha.trim().toLowerCase()
}

export function searchHistory(commits: readonly MythicalCommit[], query: string): readonly MythicalCommit[] {
  const q = query.trim().toLowerCase()
  if (!q) return commits
  return commits.filter((c) =>
    [c.title, c.id, c.lane].some((field) => field?.toLowerCase().includes(q)) ||
    c.notes.some((note) => note.text.toLowerCase().includes(q)) ||
    c.foldedRealCommits.some((fold) => normalizeFold(fold.sha).includes(q) || fold.message.toLowerCase().includes(q))
  )
}
