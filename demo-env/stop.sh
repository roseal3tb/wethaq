#!/usr/bin/env bash
# Stop the WETHAQ demo environment. Keeps the data volume (wethaq-demo-pgdata) by default.
#   ./stop.sh            stop API, web app, and the demo PostgreSQL container (data kept)
#   ./stop.sh --wipe     also delete the demo data volume (fresh DB next bring-up) — demo DB only
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
for n in api web; do
  pf="$HERE/run/$n.pid"
  [ -f "$pf" ] && kill "$(cat "$pf")" 2>/dev/null || true
  rm -f "$pf"
done
# belt-and-braces: stop our own processes only
pkill -f "tsx src/server.ts" 2>/dev/null || true
if [ "${1:-}" = "--wipe" ]; then
  docker compose -f "$HERE/docker-compose.yml" down -v     # -v removes ONLY wethaq-demo-pgdata
  echo "stopped; demo data volume wiped."
else
  docker compose -f "$HERE/docker-compose.yml" down        # container down, volume kept
  echo "stopped; demo data volume kept."
fi
