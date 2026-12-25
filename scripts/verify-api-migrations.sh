#!/usr/bin/env bash
# Validate the exact local API image offline. Never connect to the deployment database.
set -euo pipefail
image=$(docker image inspect --format '{{.Id}}' "${1:?expected local API image}")
[[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || exit 1
manifest=$(
  cd packages/database || exit 1
  sha256sum prisma.config.ts prisma/schema.prisma prisma/migrations/migration_lock.toml prisma/migrations/*/migration.sql
)
verdict=$(printf '%s\n' "$manifest" | docker run --rm -i --pull=never --network none \
  --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,mode=1777 --entrypoint sh "$image" -ec '
    test "$(id -u):$(id -g)" = 1000:1000
    db=$(node -e "process.stdout.write(require(\"path\").dirname(require.resolve(\"@vibecore/database/package.json\")))")
    test -n "$db"
    cd "$db"
    cli=$(node -e "process.stdout.write(require.resolve(\"prisma/build/index.js\"))")
    test -f "$cli"
    sha256sum --strict --status -c -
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
