#!/usr/bin/env bash
# Start the already-created WETHAQ demo environment (after a reboot or ./stop.sh).
# Does not re-seed; the data in the wethaq-demo-pgdata volume is kept.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
ENVF="$HERE/demo.env"
[ -f "$ENVF" ] || { echo "No demo.env — run ./demo-env/bringup.sh first." >&2; exit 1; }
cd "$ROOT"; set -a; . "$ENVF"; set +a
mkdir -p "$HERE/run"

echo "starting isolated PostgreSQL..."; docker compose -f "$HERE/docker-compose.yml" up -d --wait
echo "starting API..."; (cd wethaq-api && set -a && . "$ENVF" && set +a && nohup npx tsx src/server.ts > "$HERE/run/api.log" 2>&1 & echo $! > "$HERE/run/api.pid")
echo "starting web app..."; nohup npm run dev:live > "$HERE/run/web.log" 2>&1 & echo $! > "$HERE/run/web.pid"
for i in $(seq 1 30); do curl -fs http://127.0.0.1:4000/api/health >/dev/null 2>&1 && break; sleep 1; done
echo "up: web http://localhost:5173  ·  api $(curl -s http://127.0.0.1:4000/api/health)"
