#!/usr/bin/env bash
# Isolated upgrade drill for migrations 019 + 020 on a copy of a populated GP2 database (scratch server only).
# Usage: upgrade_drill.sh <template db with data at schema 018>   (env from sandbox.env; secrets never printed)
set -uo pipefail
TPL=$1; R=/home/claude/wethaq
set -a; . /home/claude/sandbox.env; set +a
url() { python3 -c "import sys,urllib.parse as u;p=u.urlparse(sys.argv[1]);print(p._replace(path='/'+sys.argv[2]).geturl())" "$DATABASE_URL" "$1"; }
ADMIN=$(url postgres); SRC=$(url drill_src); RST=$(url drill_restore); FAIL=$(url drill_fail)
counts() { psql "$1" -Atc "SELECT string_agg(t||'='||(xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM public.'||quote_ident(t), false, true, '')))[1]::text, ' ' ORDER BY t) FROM (SELECT tablename t FROM pg_tables WHERE schemaname='public') x"; }
step() { echo; echo "## $*"; }
for d in drill_src drill_restore drill_fail; do psql "$ADMIN" -qc "DROP DATABASE IF EXISTS $d" 2>/dev/null; done
echo "# $(date -u +%FT%TZ) upgrade drill · code $(git -C $R rev-parse --short HEAD) · source data: copy of scratch '$TPL' (GP2 install from the PR #52 run: seed, demo SQL, fixtures, forecasts)"
step "1. copy the populated database (stands for the team database at schema 018)"
psql "$ADMIN" -qc "CREATE DATABASE drill_src TEMPLATE $TPL" && echo created
echo "last migration: $(psql "$SRC" -Atc "SELECT max(name) FROM schema_migrations")"
BEFORE=$(counts "$SRC"); echo "tables: $(echo "$BEFORE" | wc -w)"
step "2. backup (pg_dump custom format)"
pg_dump --format=custom --no-owner "$SRC" > /tmp/drill_backup.dump && echo "backup bytes: $(stat -c %s /tmp/drill_backup.dump)"
step "3. failure case on another copy: a conflicting object makes 020 fail; 019 stays, 020 rolls back; fix, rerun"
psql "$ADMIN" -qc "CREATE DATABASE drill_fail TEMPLATE $TPL"
psql "$FAIL" -qc "CREATE TABLE forecast_manual_estimates (x int)"
(cd $R/wethaq-api && DATABASE_URL="$FAIL" npm run -s migrate 2>&1 | tail -2 | cut -c1-200); echo "exit=$?"
echo "applied now: $(psql "$FAIL" -Atc "SELECT string_agg(name, ',' ORDER BY name) FROM schema_migrations WHERE name >= '019'")"
echo "claimed_by column present: $(psql "$FAIL" -Atc "SELECT count(*) FROM information_schema.columns WHERE table_name='forecast_runs' AND column_name='claimed_by'")"
psql "$FAIL" -qc "DROP TABLE forecast_manual_estimates"
(cd $R/wethaq-api && DATABASE_URL="$FAIL" npm run -s migrate 2>&1 | tail -1)
echo "applied after fix: $(psql "$FAIL" -Atc "SELECT string_agg(name, ',' ORDER BY name) FROM schema_migrations WHERE name >= '019'")"
step "4. migrate the populated copy"
(cd $R/wethaq-api && DATABASE_URL="$SRC" npm run -s migrate 2>&1 | tail -1)
(cd $R/wethaq-api && DATABASE_URL="$SRC" npm run -s migrate 2>&1 | tail -1)
AFTER=$(counts "$SRC")
python3 - "$BEFORE" "$AFTER" <<'P'
import sys
b=dict(x.split('=') for x in sys.argv[1].split()); a=dict(x.split('=') for x in sys.argv[2].split())
changed={k:(b[k],a.get(k)) for k in b if k!='schema_migrations' and b[k]!=a.get(k)}
print("existing tables:", len(b), "| row counts changed (excluding schema_migrations):", changed or "none")
print("new tables:", sorted(set(a)-set(b)), "| schema_migrations rows:", b.get('schema_migrations'), "->", a.get('schema_migrations'))
P
echo "forecast_runs rows with claimed_by NULL (history kept as is): $(psql "$SRC" -Atc "SELECT count(*) FROM forecast_runs WHERE claimed_by IS NULL")"
echo "grants: wq_forecast SELECT estimates=$(psql "$SRC" -Atc "SELECT has_table_privilege('wq_forecast','forecast_manual_estimates','SELECT')") INSERT=$(psql "$SRC" -Atc "SELECT has_table_privilege('wq_forecast','forecast_manual_estimates','INSERT')"); wq_app INSERT=$(psql "$SRC" -Atc "SELECT has_table_privilege('wq_app','forecast_manual_estimates','INSERT')"); wq_forecast UPDATE forecast_runs=$(psql "$SRC" -Atc "SELECT has_table_privilege('wq_forecast','forecast_runs','UPDATE')")"
step "5. application start after migration, sign-in, forecast pass as wq_forecast"
(cd $R/wethaq-api && DATABASE_URL="$SRC" LEDGER_MODE=local DEMO_ROLE_SWITCH=false PORT=4011 nohup npm start > /tmp/drill-api.log 2>&1 &)
sleep 12
echo "health: $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4011/api/health)"
echo "GP2 sign-in (management, ops): $(curl -s -o /dev/null -w '%{http_code}' -H 'content-type: application/json' -d "{\"email\":\"management@wethaq.demo\",\"password\":\"$DEMO_PASSWORD\",\"portal\":\"ops\"}" http://127.0.0.1:4011/api/v1/auth/login)"
psql "$SRC" -qc "INSERT INTO forecast_runs (run_id, trigger, state) VALUES ('FR-2026-980001','manual','queued')"
(cd $R/forecast-service && DATABASE_URL="$SRC" FORECAST_DB_ROLE=wq_forecast python3 -m wethaq_forecast.service --once --no-monthly 2>&1 | grep -v INFO)
echo "run: $(psql "$SRC" -Atc "SELECT state||' '||code_version||' claimed_by='||coalesce(claimed_by,'-') FROM forecast_runs WHERE run_id='FR-2026-980001'" | sed -E 's/:[0-9]+:pg[0-9]+/:<pid>:<pg pid>/')"
pkill -f "PORT=4011" 2>/dev/null; pkill -f "tsx src/server.ts" 2>/dev/null
step "6. rollback path: restore the backup into a new database; it must equal the pre-migration state"
psql "$ADMIN" -qc "CREATE DATABASE drill_restore"
pg_restore --no-owner --exit-on-error -d "$RST" /tmp/drill_backup.dump && echo restored
RESTORED=$(counts "$RST")
[ "$RESTORED" = "$BEFORE" ] && echo "restored row counts identical to the pre-migration copy" || echo "RESTORE DIFFERS"
echo "restored last migration: $(psql "$RST" -Atc "SELECT max(name) FROM schema_migrations")"
rm -f /tmp/drill_backup.dump
