#!/usr/bin/env bash
# Health check for the WETHAQ demo environment. Read-only.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ENVF="$HERE/demo.env"; [ -f "$ENVF" ] && { set -a; . "$ENVF"; set +a; }
DB=${DEMO_DB_PORT:-5440}; API=${DEMO_API_PORT:-4000}; WEB=${DEMO_WEB_PORT:-5173}; PW=${DEMO_PASSWORD:-demo}
B="http://127.0.0.1:$API"
ok=0; bad=0
chk(){ if eval "$2" >/dev/null 2>&1; then echo "  ok   $1"; ok=$((ok+1)); else echo "  FAIL $1"; bad=$((bad+1)); fi; }

echo "WETHAQ demo environment health (local-ledger mode; ports db=$DB api=$API web=$WEB)"
chk "demo PostgreSQL container running"       "docker ps --format '{{.Names}}' | grep -qx wethaq-demo-db"
chk "DB reachable on $DB"                      "PGPASSWORD=wethaq psql -h 127.0.0.1 -p $DB -U wethaq -d wethaq -c 'select 1'"
chk "all 20 migrations applied"               "[ \"\$(PGPASSWORD=wethaq psql -h 127.0.0.1 -p $DB -U wethaq -d wethaq -At -c 'select count(*) from schema_migrations')\" = 20 ]"
chk "API health (ledger: local)"             "curl -fs $B/api/health | grep -q '\"ok\":true'"
chk "GP1 login (management@)"                 "curl -fs -o /dev/null -X POST $B/api/auth/login -H 'content-type: application/json' -d '{\"email\":\"management@wethaq.demo\",\"password\":\"'$PW'\"}'"
chk "GP2 supplier portal login"              "[ \"\$(curl -s -o /dev/null -w '%{http_code}' -X POST $B/api/v1/auth/login -H 'content-type: application/json' -d '{\"email\":\"supplier1@wethaq.demo\",\"password\":\"'$PW'\",\"portal\":\"supplier\"}')\" = 200 ]"
chk "forecast worker process alive"           "[ -f $HERE/run/forecast.pid ] && kill -0 \$(cat $HERE/run/forecast.pid)"
chk "web app serving on $WEB"                 "curl -fs -o /dev/null http://127.0.0.1:$WEB"
echo "----"
echo "isolation: demo DB container is $(docker ps --format '{{.Names}} ({{.Ports}})' | grep wethaq-demo-db || echo 'not running'); original wethaq-api-db is NOT managed here."
echo "ok=$ok fail=$bad"
[ "$bad" = 0 ]
