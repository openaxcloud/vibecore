#!/usr/bin/env bash
set -euo pipefail

# The selector creates this list only on Ubuntu Noble x64. Retry 2 uses a
# separately hosted Ubuntu archive; retry 3 returns to the canonical origins.
[[ -n "${BROWSER_APT_SOURCES:-}" ]] || exit 0
list=.github/scripts/browser-noble.list
case "$1" in
  1) sed -E 's@https://(archive|security)\.ubuntu\.com/ubuntu @https://mirror.math.princeton.edu/pub/ubuntu @' "$list" |
       sudo tee "$BROWSER_APT_SOURCES" >/dev/null ;;
  2) sudo install -m 0644 "$list" "$BROWSER_APT_SOURCES" ;;
  *) exit 2 ;;
esac
