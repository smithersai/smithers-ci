"""Run from repository root. Always validate whole-module source spans."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument("--check", action="store_true", help="check pins and solve without writing")
parser.parse_args()
root = Path("verify/smt")
pins = json.loads((root / "model_pins.json").read_text())
sources = {"src/trust/ExecutionTrust.ts", "src/ci/ReplayEngine.ts"}
if set(pins) != sources:
    raise SystemExit("Incomplete production model pins")
for name in sources:
    if hashlib.sha256(Path(name).read_bytes()).hexdigest() != pins[name]:
        raise SystemExit(f"{name} drifted. Review model before renewing SHA-256")
proofs = sorted((root / "proofs").glob("*.smt2"))
if not {"cache", "replay"} <= {p.stem for p in proofs}:
    raise SystemExit("Missing required SMT obligations")
for path in proofs:
    result = subprocess.run(["z3", str(path)], capture_output=True, text=True, timeout=15)
    if result.returncode or result.stderr or result.stdout.split() != ["sat", "unsat"]:
        raise SystemExit(f"{path}: expected witness and no counterexample, got {result}")
    print(path, "sat unsat")
