#!/usr/bin/env bash
# Start the already-created WETHAQ demo environment (after a reboot or ./stop.sh). Keeps the data volume.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/.." && pwd)"
ENVF="$HERE/demo.env"
[ -f "$ENVF" ] || { echo "No demo.env — run ./demo-env/bringup.sh first." >&2; exit 1; }
cd "$ROOT"; set -a; . "$ENVF"; set +a
export DEMO_DB_PORT="${DEMO_DB_PORT:-5440}"
mkdir -p "$HERE/run"

echo "starting isolated PostgreSQL (wethaq-demo)..."; docker compose -f "$HERE/docker-compose.yml" up -d --wait
echo "starting API..."; (cd wethaq-api && set -a && . "$ENVF" && set +a && nohup npx tsx src/server.ts > "$HERE/run/api.log" 2>&1 & echo $! > "$HERE/run/api.pid")
echo "starting forecast worker..."; (cd forecast-service && DATABASE_URL="$DATABASE_URL" nohup python3 -m wethaq_forecast.service > "$HERE/run/forecast.log" 2>&1 & echo $! > "$HERE/run/forecast.pid")
echo "starting web app..."; (set -a && . "$ENVF" && set +a && nohup npm run dev:live -- --port "${DEMO_WEB_PORT:-5173}" --strictPort > "$HERE/run/web.log" 2>&1 & echo $! > "$HERE/run/web.pid")
for i in $(seq 1 40); do curl -fs "http://127.0.0.1:${DEMO_API_PORT:-4000}/api/health" >/dev/null 2>&1 && break; sleep 1; done
echo "up: web http://localhost:${DEMO_WEB_PORT:-5173}  ·  api $(curl -s http://127.0.0.1:${DEMO_API_PORT:-4000}/api/health)"
