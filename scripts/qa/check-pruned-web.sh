#!/usr/bin/env bash
set -euo pipefail

# Run from the repository root, after the normal web build.
[[ $(node --version) == v22.24.0 && $(pnpm --version) == 9.14.4 ]]
test -s build/server/index.js
stage=$(mktemp -d)
server_pid=
cleanup() {
  if [[ -n $server_pid ]]; then
    kill "$server_pid" 2>/dev/null || true
    kill -KILL "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# Reuse the CI install's populated store. Only the disposable workspace is pruned.
store=$(pnpm store path)
cp --parents package.json pnpm-lock.yaml pnpm-workspace.yaml {packages,apps,services}/*/package.json infra/package.json "$stage"
mkdir "$stage/image"
cp --parents server.mjs legacy-marketing-entry.mjs package.json packages/security/src/qualification-attestation.mjs app/lib/.server/qualification-listener.mjs "$stage/image"
cp -a build "$stage/image/"
root=$PWD
cd "$stage"
export CI=true npm_config_offline=true npm_config_store_dir="${store%/v3}"
pnpm install --offline --frozen-lockfile --ignore-scripts
pnpm prune --prod --ignore-scripts
node "$root/scripts/retirer-compilateur-natif-web.mjs" "$stage" --supprimer
node "$root/scripts/elaguer-magasin-pnpm.mjs" "$stage" --supprimer
mv node_modules image/
cd image
port=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
env -i PATH="$PATH" NODE_ENV=production HOST=127.0.0.1 PORT="$port" node server.mjs >"$stage/server.log" 2>&1 &
server_pid=$!
for ((attempt=0; attempt<40; attempt++)); do
  if ! kill -0 "$server_pid" 2>/dev/null; then
    echo 'Production SSR exited before readiness' >&2
    grep -Eo 'ERR_MODULE_NOT_FOUND|Cannot find package '\''[a-zA-Z0-9@/._-]+' "$stage/server.log" | sort -u >&2 || true
    exit 1
  fi
  if [[ $(curl --noproxy '*' -s --max-time 2 -o "$stage/health" -w '%{http_code}' "http://127.0.0.1:$port/health") == 200 ]]; then
    node -e "if(JSON.parse(require('node:fs').readFileSync(process.argv[1])).status!=='ok')process.exit(1)" "$stage/health"
    [[ $(curl --noproxy '*' -sS --max-time 15 -o "$stage/login" -w '%{http_code}' "http://127.0.0.1:$port/login") == 200 ]]
    grep -qi '<html' "$stage/login"
    kill -0 "$server_pid"
    echo 'Pruned production SSR served /health and /login (200)'
    exit 0
  fi
  sleep 1
done
echo 'Production SSR readiness timed out' >&2
exit 1
