import { Package } from "../PACKAGE.ts"
import assert from "node:assert/strict"

const ranks = new Map([["audit", 1], ["buildUi", 2], ["ci", 3]])
for (const [name, target] of Object.entries(Package.targets)) {
  if (!("deps" in target)) continue
  for (const dep of target.deps) {
    assert(Object.hasOwn(Package.targets, dep), dep)
    assert((ranks.get(dep) ?? 0) < (ranks.get(name) ?? 0), name + " -> " + dep)
  }
}
