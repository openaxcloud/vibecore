#!/usr/bin/env bash
set -euo pipefail
project="e2e-$(cat /proc/sys/kernel/random/uuid)"
echo "E2E_COMPOSE_PROJECT=$project" >> "$GITHUB_ENV"
compose() {
  POSTGRES_PORT=127.0.0.1:0 REDIS_PORT=127.0.0.1:0 SMTP_PORT=127.0.0.1:0 MAILPIT_UI_PORT=127.0.0.1:0 \
    docker compose -p "$project" --env-file .env -f docker-compose.dev.yml "$@"
}
trap 'compose ps; compose logs --tail=120 postgres redis mailpit' ERR
touch .env
if ! compose up -d --wait --wait-timeout 180 postgres redis mailpit; then
  echo '::warning::Les dépendances ne sont pas devenues saines ; on repart proprement pour une seconde et dernière tentative.'
  compose logs --tail=80 postgres redis mailpit || true
  compose down -v || true
  compose up -d --wait --wait-timeout 180 postgres redis mailpit
fi
port() {
  local binding
  binding=$(compose port "$1" "$2") || return 1
  [[ $binding =~ ^127\.0\.0\.1:([1-9][0-9]{0,4})$ ]] && (( BASH_REMATCH[1] <= 65535 )) || return 1
  echo "${BASH_REMATCH[1]}"
}
pg=$(port postgres 5432)
redis=$(port redis 6379)
smtp=$(port mailpit 1025)
ui=$(port mailpit 8025)
# Keep the TCP check after Compose's service-specific health checks.
deadline=$((SECONDS + 180))
for published in "$pg" "$redis" "$smtp" "$ui"; do
  until (exec 3<>"/dev/tcp/127.0.0.1/$published") 2>/dev/null; do
    if (( SECONDS >= deadline )); then
      echo "Timed out waiting for loopback port $published" >&2
      exit 1
    fi
    sleep 1
  done
done
{
  echo "DATABASE_URL=postgresql://vibecore:vibecore@127.0.0.1:$pg/vibecore"
  echo "REDIS_URL=redis://127.0.0.1:$redis"
  echo "POSTGRES_PORT=$pg"
  echo "REDIS_PORT=$redis"
  echo "SMTP_PORT=$smtp"
  echo "MAILPIT_UI_PORT=$ui"
} >> "$GITHUB_ENV"
