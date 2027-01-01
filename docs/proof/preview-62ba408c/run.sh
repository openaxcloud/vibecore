#!/bin/bash
set -eu
cd "$(git rev-parse --show-toplevel)"
base=app/components/workbench/Preview.load-evidence.spec.tsx
spec=$(mktemp app/components/workbench/Preview.qa62.XXXXXXXX.spec.tsx)
trap 'unlink "$spec"' EXIT
cat "$base" docs/proof/preview-62ba408c/cases.tsx.txt > "$spec"
node_modules/.bin/vitest run "$spec" -t 'QA62|keeps the static document loading|rejects queued diagnostics|does not overwrite an error received|clears a previous document error|isolates console history|labels document load' --reporter=verbose
