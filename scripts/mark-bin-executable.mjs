// tsc emits the bin with mode 644 and npm pack records the mode on disk.
// npm repairs it on install; a tarball unpacked any other way would hit EACCES.
import { chmodSync, readFileSync } from "node:fs"

const manifest = JSON.parse(readFileSync("package.json", "utf8"))
for (const path of Object.values(manifest.bin)) chmodSync(path, 0o755)
