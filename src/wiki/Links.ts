export function wikiLink(source: string) {
  const [target = "", label] = source.split("|")
  const [slug = "", anchor = ""] = target.split("#")
  return {
    slug: slug.trim().toLowerCase(),
    label: (label ?? target).trim(),
    anchor: anchor.trim().toLowerCase().replace(/\s+/g, "-")
  }
}
