#!/usr/bin/env bash
# Validate the exact local API image offline. Never connect to the deployment database.
set -euo pipefail
image=$(docker image inspect --format '{{.Id}}' "${1:?expected local API image}")
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || exit 1
# Run the same closed inventory on staged Git inputs and inside the image.
# Include dotfiles and reject links before following any path component.
IFS= read -r -d '' inventory <<'SH' || :
inventory() {
  export LC_ALL=C
  root=prisma/migrations
  for dir in prisma "$root"; do
    [ ! -L "$dir" ] && [ -d "$dir" ] && [ -r "$dir" ] && [ -x "$dir" ] || return 1
  done
  set -- prisma.config.ts prisma/schema.prisma "$root/migration_lock.toml"
  for dir in "$root"/* "$root"/.[!.]* "$root"/..?*; do
    [ ! -L "$dir" ] || return 1
    [ -e "$dir" ] || continue
    case "${dir##*/}" in
      migration_lock.toml) continue ;;
      [!0-9]*|*[!0-9A-Za-z_]*) return 1 ;;
    esac
    [ -d "$dir" ] && [ -r "$dir" ] && [ -x "$dir" ] || return 1
    for file in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
      [ ! -L "$file" ] || return 1
      [ ! -e "$file" ] || [ "$file" = "$dir/migration.sql" ] || return 1
    done
    set -- "$@" "$dir/migration.sql"
  done
  [ "$#" -gt 3 ] || return 1
  for file do
    [ ! -L "$file" ] && [ -f "$file" ] && [ -r "$file" ] || return 1
  done
  sha256sum "$@"
}
SH
manifest=$(
  cd packages/database || exit 1
  sh -ec "$inventory
inventory"
) || exit 1
verdict=$(printf '%s\n' "$manifest" | docker run --rm -i --pull=never --network none \
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,mode=1777 --entrypoint sh "$image" -ec "$inventory"'
    test "$(id -u):$(id -g)" = 1000:1000
    db=$(node -e "process.stdout.write(require(\"path\").dirname(require.resolve(\"@vibecore/database/package.json\")))")
    test -n "$db"
    cd "$db"
    cli=$(node -e "process.stdout.write(require.resolve(\"prisma/build/index.js\"))")
    test -f "$cli"
    expected=$(cat)
    actual=$(inventory) || exit 1
    test -n "$expected" && test "$expected" = "$actual" || exit 1
    export HOME=/tmp NO_COLOR=1 CHECKPOINT_DISABLE=1
    export DATABASE_URL=postgresql://localhost:1/offline_validation
    result=$(node "$cli" validate --config ./prisma.config.ts)
    case "$result" in
      *"is valid"*) echo API_MIGRATION_INPUTS_OK ;;
      *) exit 1 ;;
    esac
  ')
[[ $verdict == API_MIGRATION_INPUTS_OK ]] || exit 1
printf '%s\n' "$verdict"
