#!/usr/bin/env bash
set -euo pipefail

source_script=scripts/verifier-mode-runtime-bundle.mjs
expected=5d24e6580f3d251c6c1407f65e9016921788b719c319c45d7b30264c97beb28e
check_source() {
  printf '%s  %s\n' "$expected" "$1" | sha256sum -c -
}

check_source "$source_script"
image_id=$(docker image inspect --format '{{.Id}}' "${1:?expected local web image}")
[[ $image_id =~ ^sha256:[0-9a-f]{64}$ ]]

work=$(mktemp -d)
container=''
cleanup() {
  if [[ -n $container ]]; then
    docker rm -fv "$container" >/dev/null || return 1
  fi
  rm -rf -- "$work"
}
trap 'status=$?; cleanup || exit 1; exit "$status"' EXIT

# Staging uses umask 077. docker cp preserves mode but creates a root-owned
# file, so USER node must be able to read this verified script as "other".
cp "$source_script" "$work/guard.mjs"
chmod 0644 "$work/guard.mjs"
guard=/tmp/verifier-mode-runtime-bundle.mjs
container=$(docker create --network none --entrypoint node "$image_id" "$guard" /app/build/client)
docker cp "$work/guard.mjs" "$container:$guard"
docker cp "$container:$guard" "$work/copied.mjs"
check_source "$work/copied.mjs"

client_status=0
docker start -a "$container" >"$work/verdict" || client_status=$?
cat "$work/verdict"
state=$(docker inspect --format '{{.State.Status}} {{.State.ExitCode}}' "$container")
[[ $state =~ ^exited\ ([0-9]+)$ ]]
container_status=${BASH_REMATCH[1]}
if (( container_status != 0 )); then
  exit "$container_status"
fi
if (( client_status != 0 )); then
  exit "$client_status"
fi
grep -Fxq '  ✅ bundle en mode remote-kubernetes' "$work/verdict"
