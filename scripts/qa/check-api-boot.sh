#!/bin/sh
# Run from the final API package as its runtime user. All values are local fixtures.
set -eu
[ "$(id -u)" != 0 ]
[ "${START_CMD:?}" = 'tsx dist/server.js' ]
scratch=$(mktemp -d)
pid=
cleanup() {
  if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
export NODE_ENV=production API_HOST=127.0.0.1
# Choose a free loopback port in this disposable CI job.
API_PORT=$(node -e "const s=require('net').createServer(); s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
export API_PORT
export API_CORS_ORIGINS=https://api-smoke.invalid WORKSPACE_MANAGER_URL=https://manager.invalid
export DATABASE_URL=postgresql://vibecore:vibecore@127.0.0.1:55432/vibecore
case "${REDIS_URL:-}" in ""|redis://127.0.0.1:56379) ;; *) exit 1 ;; esac
export EMAIL_HTTP_ENDPOINT=http://127.0.0.1:1/emails EMAIL_FROM=smoke@example.invalid
export PROJECT_STORAGE_DIR="$scratch/projects" STATIC_DEPLOY_STORAGE_DIR="$scratch/deployments"
# Synthetic per-process signing material never leaves this network-isolated smoke.
COOKIE_SECRET=$(node -p "require('node:crypto').randomBytes(32).toString('hex')")
JWT_SECRET=$(node -p "require('node:crypto').randomBytes(32).toString('hex')")
export COOKIE_SECRET JWT_SECRET EMAIL_HTTP_TOKEN=local-smoke-only
# Match the final image CMD, including the tsx loader for workspace TS packages.
sh -c 'exec $START_CMD' >"$scratch/server.log" 2>&1 &
pid=$!
for i in $(seq 1 45); do
  if ! kill -0 "$pid" 2>/dev/null; then
    # Only module names or error codes; never print application configuration.
    grep -m 1 -E 'Error \[ERR_MODULE_NOT_FOUND\]|^Error: Cannot find module' "$scratch/server.log" >&2 || :
    echo 'API exited before /health' >&2
    exit 1
  fi
  if curl --noproxy '*' --max-time 1 -fsS "http://127.0.0.1:$API_PORT/health" >"$scratch/health" 2>/dev/null; then
    node -e "if (JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).status !== 'ok') process.exit(1)" "$scratch/health"
    curl --noproxy '*' --max-time 5 -fsS "http://127.0.0.1:$API_PORT/ready" >"$scratch/ready"
    node -e "const r=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); if(r.status!=='ready'||r.checks.database.status!=='ok'||r.checks.redis.status!==(process.env.REDIS_URL?'ok':'unconfigured')) process.exit(1)" "$scratch/ready"
    kill -0 "$pid"
    echo 'API_RUNTIME_BOOT_OK (/health and /ready)'
    exit 0
  fi
  sleep 1
done
echo 'API /health did not become available' >&2
exit 1
