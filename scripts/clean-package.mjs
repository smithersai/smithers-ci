import { rmSync } from "node:fs"

// These two directories belong to tsconfig.package.json. Keep independent
// UI builds and previously checked tarballs outside the compiler output.
for (const dir of ["bin", "src"]) {
  rmSync(new URL(`../dist/${dir}/`, import.meta.url), { recursive: true, force: true })
}
