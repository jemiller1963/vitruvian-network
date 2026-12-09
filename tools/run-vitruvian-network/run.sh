#!/usr/bin/env bash
# Build + launch a throwaway Vitruvian instance that cannot collide with the
# production service (127.0.0.1:50123, serving dist/, real DB, real openclaw).
#   run.sh build                 vite build -> $W/dist   (never touches dist/)
#   run.sh start [isolated]      API+UI, collectors OFF, empty DB
#   run.sh start collectors      API+UI, collectors ON against fake-openclaw fixtures
#   run.sh stop                  kill whatever listens on $PORT
# Run from the unit root (vitruvian-network/).
set -euo pipefail
cd "$(dirname "$0")/../.."
HARNESS=tools/run-vitruvian-network
W=${VN_WORK:-/tmp/vitruvian-run}
PORT=${VN_PORT:-50200}
# Every /api/ route needs a token (server/app.ts:67). Generated per run, never
# stored: set VN_TOKEN to pin it when a driver session needs it twice.
TOKEN=${VN_TOKEN:-$(python3 -c 'import secrets;print(secrets.token_hex(24))')}
mkdir -p "$W"

# lsof exits 1 when nothing listens; under pipefail+errexit that would abort start.
stop() { { lsof -ti:"$PORT" -sTCP:LISTEN || true; } | xargs -r kill; for _ in $(seq 20); do lsof -ti:"$PORT" -sTCP:LISTEN >/dev/null || return 0; sleep 0.25; done; }

case "${1:-}" in
  build)
    shift
    npx vite build --outDir "$W/dist" --emptyOutDir "$@" ;;
  start)
    mode=${2:-isolated}
    [ "$PORT" = 50123 ] && { echo "refusing to use the production port 50123" >&2; exit 1; }
    [ -f "$W/dist/index.html" ] || { echo "no build at $W/dist - run: $0 build" >&2; exit 1; }
    stop
    rm -rf "$W/db" && mkdir -p "$W/db"   # fresh DB every start
    common=(HOME="$HOME" PATH="$PATH"
      VITRUVIAN_API_PORT="$PORT"
      VITRUVIAN_API_TOKEN="$TOKEN"
      VITRUVIAN_DATABASE_PATH="$W/db/vitruvian.db"
      VITRUVIAN_STATIC_DIR="$W/dist"
      VITRUVIAN_ALLOWED_ORIGINS="http://127.0.0.1:$PORT,http://localhost:$PORT")
    case "$mode" in
      isolated)   extra=(VITRUVIAN_FIXTURE_ISOLATION=true VITRUVIAN_OPENCLAW_BINARY=/bin/false) ;;
      collectors) extra=(VITRUVIAN_FIXTURE_ISOLATION=false
                         VITRUVIAN_OPENCLAW_BINARY="$PWD/$HARNESS/fake-openclaw.mjs"
                         VITRUVIAN_OPENCLAW_CONFIG="$PWD/$HARNESS/fake-openclaw.json"
                         VITRUVIAN_TELEMETRY_HMAC_SECRET="$(python3 -c 'import secrets;print(secrets.token_hex(24))')") ;;
      *) echo "unknown mode: $mode" >&2; exit 1 ;;
    esac
    env -i "${common[@]}" "${extra[@]}" nohup node --import tsx server/index.ts > "$W/api.log" 2>&1 &
    timeout 30 bash -c "until curl -sf -H \"Authorization: Bearer $TOKEN\" http://127.0.0.1:$PORT/api/v1/health >/dev/null; do sleep 0.3; done" \
      || { echo "API did not come up; log:" >&2; cat "$W/api.log" >&2; exit 1; }
    echo "up: http://127.0.0.1:$PORT  mode=$mode  log=$W/api.log"
    echo "token: $TOKEN   (paste it into the login form, or send it as Authorization: Bearer)"
    curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:$PORT/api/v1/health"; echo ;;
  stop) stop; echo stopped ;;
  *) sed -n 2,9p "$0"; exit 1 ;;
esac
