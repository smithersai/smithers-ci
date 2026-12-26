export const textLimits: Record<string, Record<string, number>> = {
  todo_draft: { title: 200, body: 4000 },
  issue_create: { title: 200, body: 4000 },
  issue_comment: { body: 4000 },
  pull_draft: { title: 200, body: 4000, branch: 120, baseBranch: 80 },
  changeset_propose: { title: 200, branch: 120, diffSummary: 4000 },
  artifact_put: { contentType: 120 }
}

export function checkWorkerInput(name: string, args: Record<string, unknown>): string | null {
  for (const [field, max] of Object.entries(textLimits[name] ?? {})) {
    const value = args[field]
    if (value !== undefined && (typeof value !== "string" || Array.from(value).length > max)) {
      return `${field} must be a string of at most ${max} characters`
    }
  }
  if (name === "issue_create" && args.labels !== undefined &&
      (!Array.isArray(args.labels) || args.labels.length > 10 ||
        args.labels.some((label) => typeof label !== "string" || Array.from(label).length > 40))) {
    return "Expected at most 10 labels of up to 40 characters each"
  }
  if (name === "pull_draft" && args.changesetIds !== undefined &&
      (!Array.isArray(args.changesetIds) || args.changesetIds.length > 20 ||
        args.changesetIds.some((id) => typeof id !== "string"))) return "Expected at most 20 changeset IDs"
  return null
}
