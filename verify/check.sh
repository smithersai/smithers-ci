#!/usr/bin/env bash
set -euo pipefail
python3 scripts/check-safety-audit.py
node verify/graph.ts
python3 verify/smt/run_smt_suite.py --check
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/src"
mkdir -p "$scratch/verify"
cp -R verify/smt "$scratch/verify/"
cp -R src/{trust,ci} "$scratch/src/"
echo '// drift' >> "$scratch/src/trust/ExecutionTrust.ts"
(cd "$scratch" && ! python3 verify/smt/run_smt_suite.py --check > negative 2>&1 && grep -q 'ExecutionTrust.ts drifted' negative)
(cd verify/lean && lake build)
verify/lean/.lake/build/bin/Oracle replay | diff -u verify/replay-flags.txt -
verify/lean/.lake/build/bin/Oracle | node verify/fuzz.ts
node verify/bench.ts
