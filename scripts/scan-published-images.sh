#!/usr/bin/env bash
# Cloud Build marks this step advisory, but its own status records scan failures.
set -eu
registry=$1
tag=$2
shift 2
(( $# > 0 )) || exit 1
status=0
for image in "$@"; do
  ref="$registry/$image:$tag"
  if receipt=$(gcloud artifacts docker images scan "$ref" --remote --location=europe --format='value(response.scan)') && [[ -n "${receipt//[[:space:]]/}" ]]; then
    printf '%s: %s\n' "$ref" "$receipt"
  else
    printf 'WARN: no successful scan receipt for %s\n' "$ref" >&2
    status=1
  fi
done
exit "$status"
