#!/usr/bin/env bash
set -euo pipefail
out=${UPHILL_METRICS:-/dev/stdout}
status=0
measure() {
  local metric=$1 file=$2
  shift 2
  if "$@"; then
    echo "$metric $file pass" >> "$out"
  else
    echo "$metric $file fail" >> "$out"
    status=1
  fi
}
measure audit SAFETY.md python3 scripts/check-safety-audit.py
measure dag PACKAGE.ts node verify/graph.ts
exit "$status"
