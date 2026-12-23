#!/usr/bin/env bash
# Stop the WETHAQ demo environment. SAFE BY DESIGN:
#   - kills ONLY the processes this environment started (tracked by PID files in demo-env/run/).
#   - brings down ONLY the Docker Compose project "wethaq-demo".
#   It can never stop or delete the original API, Fabric containers, their volumes, certificates, or the
#   original database — none of those are referenced here.
#
#   ./stop.sh            stop API, forecast worker, web app, and the demo PostgreSQL (data volume kept)
#   ./stop.sh --wipe     also delete ONLY the demo data volume (wethaq-demo_wethaq-demo-pgdata)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ENVF="$HERE/demo.env"; [ -f "$ENVF" ] && { set -a; . "$ENVF"; set +a; }
export DEMO_DB_PORT="${DEMO_DB_PORT:-5440}"

for n in api forecast web; do
  pf="$HERE/run/$n.pid"
  if [ -f "$pf" ]; then
    pid="$(cat "$pf")"
    # only kill if the PID is still alive; we never touch any other process
    kill "$pid" 2>/dev/null && echo "stopped $n (pid $pid)" || echo "$n not running"
    rm -f "$pf"
  fi
done

if [ "${1:-}" = "--wipe" ]; then
  docker compose -f "$HERE/docker-compose.yml" down -v     # -v removes ONLY this project's volume
  echo "stopped; demo data volume wiped (demo DB only)."
else
  docker compose -f "$HERE/docker-compose.yml" down        # container down, demo volume kept
  echo "stopped; demo data volume kept."
fi
