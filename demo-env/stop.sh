#!/usr/bin/env bash
# Stop the WETHAQ demo environment. SAFE BY DESIGN — verifies ownership before acting:
#   - kills a PID from demo-env/run/ ONLY after confirming the live process's command line still
#     matches the program this environment started (guards against PID reuse: the OS may have
#     recycled that PID for an unrelated process since bring-up).
#   - brings down the Docker Compose project ONLY after confirming it is named "wethaq-demo", and
#     on --wipe removes ONLY a volume that belongs to that project.
#   It can never stop or delete the original API, the Fabric containers, their volumes, the
#   certificates, or the original database — none of those are referenced here.
#
#   ./stop.sh            stop API, forecast worker, web app, and the demo PostgreSQL (data volume kept)
#   ./stop.sh --wipe     also delete ONLY the demo data volume
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ENVF="$HERE/demo.env"; [ -f "$ENVF" ] && { set -a; . "$ENVF"; set +a; }
export DEMO_DB_PORT="${DEMO_DB_PORT:-5440}"
COMPOSE="$HERE/docker-compose.yml"
PROJECT="wethaq-demo"

# Expected command-line signature for each PID we track. A live PID is killed only if its command
# line still contains the matching signature — otherwise it was reused and we leave it alone.
sig_api='src/server.ts'
sig_forecast='wethaq_forecast'
sig_web='vite'   # `npm run dev:live` runs vite; the stored PID is the vite/npm process

cmdline() { ps -o command= -p "$1" 2>/dev/null || ps -o args= -p "$1" 2>/dev/null || true; }

for n in api forecast web; do
  pf="$HERE/run/$n.pid"
  [ -f "$pf" ] || continue
  pid="$(cat "$pf" 2>/dev/null || true)"
  if [ -z "${pid:-}" ] || ! kill -0 "$pid" 2>/dev/null; then
    echo "$n not running"; rm -f "$pf"; continue
  fi
  eval "sig=\$sig_$n"
  cl="$(cmdline "$pid")"
  if printf '%s' "$cl" | grep -Fq -- "$sig" || printf '%s' "$cl" | grep -Eq -- "dev:live|--port[ =]?$DEMO_WEB_PORT"; then
    kill "$pid" 2>/dev/null && echo "stopped $n (pid $pid)" || echo "could not signal $n (pid $pid)"
    # also stop direct children (e.g. npm -> vite) if they share the signature
    for child in $(pgrep -P "$pid" 2>/dev/null || true); do
      ccl="$(cmdline "$child")"
      printf '%s' "$ccl" | grep -Eq -- "$sig|vite|wethaq_forecast|server.ts" && kill "$child" 2>/dev/null || true
    done
  else
    echo "SKIP $n: pid $pid is now a different process (PID reuse) — not touching it"
    echo "      live cmd: ${cl:-<unreadable>}"
  fi
  rm -f "$pf"
done

# ---- Docker: act only on the project named "wethaq-demo" ----------------------------------
if ! command -v docker >/dev/null 2>&1; then
  echo "docker CLI not found — skipped container teardown (processes handled above)."; exit 0
fi
# Confirm the compose file really declares this project before we down anything.
proj="$(docker compose -f "$COMPOSE" config --format json 2>/dev/null | python3 -c 'import sys,json;print(json.load(sys.stdin).get("name",""))' 2>/dev/null || true)"
if [ -z "$proj" ]; then
  proj="$(grep -E '^[[:space:]]*name:' "$COMPOSE" | head -1 | sed 's/.*name:[[:space:]]*//; s/[[:space:]]*$//' || true)"
fi
if [ "$proj" != "$PROJECT" ]; then
  echo "REFUSING docker teardown: compose project is '${proj:-<unknown>}', expected '$PROJECT'." >&2
  echo "Processes were stopped; leaving containers/volumes untouched." >&2
  exit 1
fi

if [ "${1:-}" = "--wipe" ]; then
  docker compose -f "$COMPOSE" down -v     # -v removes ONLY this project's own volume
  echo "stopped; demo data volume wiped (project $PROJECT only)."
else
  docker compose -f "$COMPOSE" down        # container down, demo volume kept
  echo "stopped; demo data volume kept (project $PROJECT)."
fi
