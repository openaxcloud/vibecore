#!/usr/bin/env bash
# Keep the gated tree and its actual .gcloudignore. Never archive runner-generated files.
set -euo pipefail
umask 077
sha=$(git rev-parse --verify HEAD)
[[ "$sha" == "${1:?expected gated SHA}" ]] || exit 1
git cat-file -e "$sha:.gcloudignore"
# Require review before relying on git archive with links, submodules or archive attributes.
git ls-tree -rz "$sha" | python3 -c '
import sys
for entry in sys.stdin.buffer.read().split(b"\0"):
    if entry:
        hdr, name = entry.split(b"\t", 1)
        if hdr.split()[0] not in (b"100644", b"100755") or name.split(b"/")[-1] == b".gitattributes":
            sys.exit("Unsupported archive entry; review before staging")
'
skip=()
for name in '.env' '.env.*' '*.env' 'gha-creds-*.json' 'application_default_credentials.json' 'credentials.json' '.netrc' '.npmrc' '.dev.vars' 'id_rsa' 'id_ed25519' 'id_ecdsa' 'id_dsa' '*.pem' '*.key' '*.p12' '*.pfx'; do
  skip+=(":(exclude,icase,glob)**/$name")
done
# Historical UI evidence only. Keep it in Git and in repository scans, outside build inputs.
skip+=(
  # Limit the exclusion to dated capture campaigns. Keep adjacent reports,
  # scripts, non-PNG fixtures and images in any other documentation tree.
  ':(exclude,top,glob)docs/bugs/*-2026-09-28/**/*.png'
  ':(exclude,top,glob)docs/bugs/*-2026-10-2[135678]/**/*.png'
  ':(exclude,top,glob)docs/bugs/*-2026102[89]/**/*.png'
  ':(exclude,top,glob)docs/bugs/*-20261030/**/*.png'
  ':(exclude,top,glob)docs/bugs/*-20261101/**/*.png'
  ':(exclude,top,literal)docs/bugs/ui-priority-coverage-2026-10-26/README.md'
  ':(exclude,top,literal)docs/qa/ui-ide-coverage-20261028.md'
  ':(exclude,top,literal)docs/deploy-evidence/2026-07-22-gallery-pricing-har/pricing-dom.html'
  ':(exclude,top,literal)docs/deploy-evidence/2026-07-21-gallery-pricing-v4/replit-pricing-dom.html'
)
dest=$(mktemp -d "${RUNNER_TEMP:?}/build-source.XXXXXXXX")
# Keep the staging root private. Inside it preserve normal Git source modes:
# Docker COPY as root must allow USER node to read Prisma config and migrations.
git -c tar.umask=0022 archive "$sha" -- . "${skip[@]}" | (umask 022; tar -x -C "$dest")
printf 'BUILD_SOURCE_DIR=%s\n' "$dest" >> "${GITHUB_ENV:?}"
