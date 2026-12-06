"""Compare inventoried production files and reviewed content with SAFETY.md."""
import hashlib
from pathlib import Path
import re

entries = {}
for line in Path("SAFETY.md").read_text().splitlines():
    if line.startswith("| `"):
        match = re.fullmatch(r"\| `([^`]+)` \| ([a-f0-9]{64}) \| \[(FV|FUZZ|TEST|ARG)\] (.+) \|", line)
        if not match or match[1] in entries:
            raise SystemExit("Malformed or duplicate safety row: " + line)
        entries[match[1]] = match[2]
actual = {}
for folder in ("src", "worker", "bin", "scripts", "app/src", ".github/workflows", ".smithers"):
    for path in Path(folder).rglob("*"):
        if str(path) == "app/src/data/generatedSnapshot.ts":
            continue
        if path.suffix in {".ts", ".tsx", ".mjs", ".js", ".yml", ".yaml"} and not path.name.endswith(".test.ts"):
            actual[str(path)] = hashlib.sha256(path.read_bytes()).hexdigest()
drift = sorted(k for k in actual.keys() | entries.keys() if actual.get(k) != entries.get(k))
if drift or not entries:
    raise SystemExit(f"Review safety boundaries and update SAFETY.md for {drift}")
print("audit_entries", len(entries))
