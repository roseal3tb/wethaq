#!/usr/bin/env bash
# WETHAQ demo fixtures — make the running local-eval environment demo-ready.
#
# Applies, idempotently, to the ALREADY-RUNNING demo environment (bringup.sh):
#   1. Configure the ledger warehouse (SetConfig, via the API) so supply
#      requests can commit instead of returning WarehouseNotConfigured.
#   2. Authorise a standard set of unit-item policies (CC-01 SetPolicy, via the
#      API) so evaluators can submit SUCCESSFUL requests, not only rejected ones.
#   3. Load 12 months of synthetic demand history (fixtures/historical-demand.sql)
#      so the forecaster has a real series to work from.
#   4. Queue and compute one forecast run, then report its item-level output.
#
# SAFETY: talks only to the demo API (DEMO_API_PORT) and the demo database
# (DEMO_DB_PORT) as written into demo-env/demo.env by bringup.sh. It never
# touches the original DB (5434), the Fabric network, or any other process.
# Steps 1-2 go through the real API/ledger path; step 3 writes clearly-labelled
# 'RQ-HX-' demonstration rows to the local eval DB only (see the SQL header).
#
# Usage:  ./demo-env/apply-fixtures.sh         (after ./demo-env/bringup.sh)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/.." && pwd)"

# ---- configuration (prefer demo.env written by bringup.sh) --------------------------------
if [ -f "$HERE/demo.env" ]; then set -a; . "$HERE/demo.env"; set +a; fi
DEMO_DB_PORT="${DEMO_DB_PORT:-5440}"
DEMO_API_PORT="${DEMO_API_PORT:-4000}"
DEMO_PASSWORD="${DEMO_PASSWORD:-demo}"
WH="${AZ_WH:-LOC-CW}"
UNIT="${AZ_UNIT:-LOC-DS}"
BASE="http://127.0.0.1:$DEMO_API_PORT"
PARTS=("SP-004" "SP-003" "SP-002" "SP-007" "SP-013")   # kept in step with historical-demand.sql

jqget() { python3 -c 'import sys,json;d=json.load(sys.stdin);print(d'"$1"')' 2>/dev/null || true; }
nkey() { echo "fx-$(date +%s%N)-$RANDOM"; }

echo "== apply-fixtures: demo API $BASE / demo DB port $DEMO_DB_PORT =="
command -v psql >/dev/null || { echo "psql client is required." >&2; exit 1; }
curl -fs "$BASE/api/health" >/dev/null || { echo "Demo API not reachable at $BASE — run ./demo-env/bringup.sh first." >&2; exit 1; }

# ---- 1. login as an ops Management user ---------------------------------------------------
login() { # $1 email, $2 portal
  for _ in 1 2 3 4 5; do
    tok="$(curl -s -X POST "$BASE/api/v1/auth/login" -H 'content-type: application/json' \
      -d "{\"email\":\"$1\",\"password\":\"$DEMO_PASSWORD\",\"portal\":\"$2\"}" | jqget '["token"]')"
    [ -n "${tok:-}" ] && { echo "$tok"; return 0; }
    sleep 12
  done
  echo "" ; return 1
}
MT="$(login management2@wethaq.demo ops)"; [ -n "$MT" ] || { echo "login failed (management2)"; exit 1; }
PT="$(login procurement@wethaq.demo ops)"; [ -n "$PT" ] || { echo "login failed (procurement)"; exit 1; }

# ---- 2. configure warehouse (SetConfig) ---------------------------------------------------
echo "-- configure warehouse $WH"
curl -s -X PUT "$BASE/api/v1/ops/ledger-config/warehouse_id" \
  -H "authorization: Bearer $MT" -H 'content-type: application/json' -H "Idempotency-Key: $(nkey)" \
  -d "{\"value\":\"$WH\"}" | jqget '.get("ledgerStatus","?")' | sed 's/^/   warehouse_id -> /'

# ---- 3. authorise the demo policies (CC-01 SetPolicy) -------------------------------------
echo "-- authorise policies at $UNIT"
for part in "${PARTS[@]}"; do
  st="$(curl -s -X PUT "$BASE/api/v1/ops/policies/$UNIT/$part" \
    -H "authorization: Bearer $MT" -H 'content-type: application/json' -H "Idempotency-Key: $(nkey)" \
    -d '{"authorized":true,"monthlyQuota":1000,"validFrom":"2026-01-01"}' | jqget '.get("ledgerStatus","?")')"
  echo "   $UNIT x $part -> ${st:-?}"
done

# ---- 4. historical demand fixture (local eval DB only) ------------------------------------
echo "-- load 12 months of synthetic demand history"
PGPASSWORD=wethaq psql -h 127.0.0.1 -p "$DEMO_DB_PORT" -U wethaq -d wethaq -v ON_ERROR_STOP=1 \
  -f "$HERE/fixtures/historical-demand.sql" | tail -8

# ---- 5. queue + compute one forecast run --------------------------------------------------
echo "-- queue a forecast run"
RUN="$(curl -s -X POST "$BASE/api/v1/ops/forecasts/runs" -H "authorization: Bearer $PT" \
  -H 'content-type: application/json' -H "Idempotency-Key: $(nkey)" -d '{}' | jqget '.get("runId","")')"
echo "   queued run: ${RUN:-<none>}"
if [ -n "${RUN:-}" ]; then
  echo "-- compute it (forecast service, one pass)"
  (cd "$ROOT/forecast-service" && DATABASE_URL="postgresql://wethaq:wethaq@127.0.0.1:$DEMO_DB_PORT/wethaq" \
    python3 -m wethaq_forecast.service --once) || echo "   (worker already running will pick it up within ~1 min)"
  echo "-- forecast output (item level):"
  PGPASSWORD=wethaq psql -h 127.0.0.1 -p "$DEMO_DB_PORT" -U wethaq -d wethaq -c \
    "select part_id, count(*) months_ahead, round(min(value),2) min_qty, round(max(value),2) max_qty, max(history_months) history
       from forecast_values where run_id='$RUN' group by part_id order by part_id;"
fi

echo "== apply-fixtures complete — evaluators can now submit successful requests and view forecasts =="
