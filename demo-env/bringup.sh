#!/usr/bin/env bash
# WETHAQ isolated demo/evaluation environment — one-shot bring-up.
#
# What it starts (LEDGER_MODE=local: the development ledger inside PostgreSQL that runs the real
# chaincode logic; NO Hyperledger Fabric, so it never collides with or touches the team's Fabric network):
#   1. an isolated PostgreSQL (Docker, container wethaq-demo-db, host port 5440, volume wethaq-demo-pgdata)
#   2. the WETHAQ API on http://localhost:4000/api
#   3. the WETHAQ web app (Vite) on http://localhost:5173
#
# SAFETY: it only ever uses the names/ports/volume above. It does not read, write, start, stop or delete
# the original database (wethaq-api-db / 5434), the Fabric containers, their volumes, or the certificates.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
cd "$ROOT"

echo "== 0. safety check =="
# Refuse to run if something is already bound to our demo ports (avoid clobbering anything).
for port in 5440 4000 5173; do
  if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port $port is already in use. Stop whatever uses it, or run ./demo-env/stop.sh, then retry." >&2; exit 1
  fi
done

echo "== 1. isolated PostgreSQL (Docker) =="
docker compose -f "$HERE/docker-compose.yml" up -d --wait

echo "== 2. API environment file (secrets generated locally, gitignored) =="
ENVF="$HERE/demo.env"
if [ ! -f "$ENVF" ]; then
  cat > "$ENVF" <<EOF
DATABASE_URL=postgres://wethaq:wethaq@127.0.0.1:5440/wethaq
LEDGER_MODE=local
PORT=4000
PORTAL=all
DEMO_PASSWORD=${DEMO_PASSWORD:-demo}
DEMO_ROLE_SWITCH=true
JWT_SECRET=$(openssl rand -hex 32)
SERIAL_PEPPER=$(openssl rand -hex 16)
EOF
  echo "  wrote $ENVF"
else
  echo "  reusing existing $ENVF"
fi
set -a; . "$ENVF"; set +a

echo "== 3. install dependencies (first run only) =="
[ -d node_modules ] || npm ci
[ -d wethaq-api/node_modules ] || (cd wethaq-api && npm ci)

echo "== 4. migrate + seed + demo accounts =="
(cd wethaq-api && npx tsx src/cli/migrate.ts)
(cd wethaq-api && npx tsx src/cli/seed.ts --reset)
PGPASSWORD=wethaq psql -h 127.0.0.1 -p 5440 -U wethaq -d wethaq -f evaluation/demo/gp2-demo-reference.sql >/dev/null
echo "  demo accounts applied"

echo "== 5. start API + web app (background) =="
mkdir -p "$HERE/run"
(cd wethaq-api && set -a && . "$ENVF" && set +a && nohup npx tsx src/server.ts > "$HERE/run/api.log" 2>&1 & echo $! > "$HERE/run/api.pid")
nohup npm run dev:live > "$HERE/run/web.log" 2>&1 & echo $! > "$HERE/run/web.pid"

echo "== 6. wait for health =="
for i in $(seq 1 30); do
  if curl -fs http://127.0.0.1:4000/api/health >/dev/null 2>&1; then break; fi; sleep 1
done
curl -s http://127.0.0.1:4000/api/health && echo

cat <<EOF

================ WETHAQ demo environment is up ================
  Web app:   http://localhost:5173
  API:       http://localhost:4000/api   (ledger: local)
  Accounts:  see demo-env/DEMO_ACCOUNTS.md  (password: ${DEMO_PASSWORD:-demo})
  Health:    ./demo-env/health.sh
  Stop:      ./demo-env/stop.sh     Start again: ./demo-env/start.sh
===============================================================
EOF
