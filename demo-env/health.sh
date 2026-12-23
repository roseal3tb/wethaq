#!/usr/bin/env bash
# Health check for the WETHAQ demo environment. Read-only.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
B=http://127.0.0.1:4000
ok=0; bad=0
chk(){ if eval "$2" >/dev/null 2>&1; then echo "  ok   $1"; ok=$((ok+1)); else echo "  FAIL $1"; bad=$((bad+1)); fi; }

echo "WETHAQ demo environment health"
chk "demo PostgreSQL container running"      "docker ps --format '{{.Names}}' | grep -qx wethaq-demo-db"
chk "DB reachable on 5440"                   "PGPASSWORD=wethaq psql -h 127.0.0.1 -p 5440 -U wethaq -d wethaq -c 'select 1'"
chk "all 20 migrations applied"              "[ \"\$(PGPASSWORD=wethaq psql -h 127.0.0.1 -p 5440 -U wethaq -d wethaq -At -c 'select count(*) from schema_migrations')\" = 20 ]"
chk "API health (ledger: local)"            "curl -fs $B/api/health | grep -q '\"ok\":true'"
chk "GP1 login (management@)"                "curl -fs -o /dev/null -X POST $B/api/auth/login -H 'content-type: application/json' -d '{\"email\":\"management@wethaq.demo\",\"password\":\"'\${DEMO_PASSWORD:-demo}'\"}'"
chk "GP2 supplier portal login"             "[ \"\$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/v1/auth/login -H 'content-type: application/json' -d '{\"email\":\"supplier1@wethaq.demo\",\"password\":\"'\${DEMO_PASSWORD:-demo}'\",\"portal\":\"supplier\"}')\" = 200 ]"
chk "web app serving on 5173"                "curl -fs -o /dev/null http://127.0.0.1:5173"
echo "----"; echo "ok=$ok fail=$bad"
[ "$bad" = 0 ]
