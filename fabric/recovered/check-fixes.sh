#!/usr/bin/env bash
# Checks the audit fixes of 27 December 2026 (WA-19, WA-20, WA-33) on the recovered environment, before and after: the same
# test runs with the application image of the old commit and with the running one.
#
#   ./check-fixes.sh [old commit, default b7d1fb6]
#
# Nothing is written to the ledger or to the live database. Edits and restores happen in database copies named fixcheck_*,
# which are removed at the end. The copies hold the same synthetic data. WA-47 and WA-48 are browser messages: check-messages.mjs.
set -euo pipefail
KIT="$(cd "${KIT:-$(dirname "$0")}" && pwd)"; OLD_TAG="${1:-b7d1fb6}"
F=$(mktemp); sed '/^# ---- commands/,$d' "$KIT/recover.sh" > "$F"; . "$F"; rm -f "$F"; KIT_DIR="$KIT"
docker info >/dev/null 2>&1 || { echo "Docker is not running." >&2; exit 1; }
NEW_TAG=$(get APP_TAG); PW=$(get POSTGRES_PASSWORD); PROBE="$PROJECT-fixcheck-api"
docker image inspect "wethaq-recovered-api:$OLD_TAG" >/dev/null 2>&1 || { echo "The image of $OLD_TAG is not on this machine." >&2; exit 1; }
url() { echo "postgres://wethaq:$PW@postgres:5432/$1"; }
api_of() { local tag=$1 db=$2; shift 2; DATABASE_URL="$(url "$db")" APP_TAG="$tag" dc run --rm -T --no-deps -e DATABASE_URL api node_modules/.bin/tsx "$@" </dev/null 2>&1; }   # a command of that release on that database
admin() { dc exec -T postgres psql -U wethaq -d postgres -v ON_ERROR_STOP=1 -qAtc "$1" </dev/null 2>/dev/null; }
same() { if api_of "$1" "$2" src/cli/rebuild.ts | grep -q ' 0 differences, 0 typed-table differences'; then echo equal; else echo different; fi; }
copy_db() { admin "DROP DATABASE IF EXISTS $2 WITH (FORCE)"; admin "CREATE DATABASE $2"; dc exec -T postgres sh -c "pg_dump -U wethaq -Fc $1 | pg_restore -U wethaq --no-owner --exit-on-error -d $2" </dev/null; }
probe_up() { docker rm -f "$PROBE" >/dev/null 2>&1 || true; DATABASE_URL="$(url "$2")" APP_TAG="$1" dc run -d --no-deps --name "$PROBE" -e DATABASE_URL api node_modules/.bin/tsx src/server.ts </dev/null >/dev/null 2>&1; }
probe_get() { docker exec "$PROBE" node -e "fetch('http://127.0.0.1:4000/api/health/ready').then(r=>r.text().then(t=>console.log(r.status,t))).catch(()=>console.log('no answer'))" 2>/dev/null || echo "no answer"; }
at_block() { DB="$1" q "SELECT block FROM event_checkpoints WHERE name = 'gp2-projector'"; }
settle() { local i b last=-1 same=0; for i in $(seq 1 60); do b=$(at_block "$1"); [ "$b" -lt $((H-1)) ] || break; if [ "$b" = "$last" ]; then same=$((same+1)); else same=0; last=$b; fi; [ $same -lt 12 ] || break; sleep 2; done; at_block "$1"; }   # until the last block, or no progress for 24 s
unknown() { DB="$1" q "SELECT count(*) FROM users WHERE name LIKE 'Unknown account %' AND NOT active"; }
cleanup() { docker rm -f "$PROBE" >/dev/null 2>&1 || true; for d in fixcheck_edit fixcheck_old fixcheck_new; do admin "DROP DATABASE IF EXISTS $d WITH (FORCE)" || true; done; }
trap cleanup EXIT

open_log "14-fixes-$NEW_TAG" "Audit fixes checked on the recovered environment: old release $OLD_TAG, running release $NEW_TAG"
H=$(info 1 | height); X=$(info 1 | bhash); say "INFO  height $H"
check "the projector is at the last block" "$(wait_projector && echo yes || echo no)" yes
LIVE=$(q "SELECT count(*)||' '||coalesce(md5(string_agg(r::text, '|' ORDER BY request_id)), '-') FROM supply_requests r")

say "--- WA-20: a request edited by hand in PostgreSQL (on a copy)"
copy_db wethaq fixcheck_edit; DB=fixcheck_edit
ID=$(q "SELECT request_id FROM supply_requests WHERE ledger_kind = 'supply' AND ledger_block > 0 AND decided_by IS NOT NULL ORDER BY ledger_block DESC LIMIT 1"); say "INFO  request $ID"
check "old release, before any edit: ledger and database" "$(same "$OLD_TAG" fixcheck_edit)" equal
check "new release, before any edit: ledger and database" "$(same "$NEW_TAG" fixcheck_edit)" equal
other() { echo "(SELECT user_id FROM users WHERE user_id NOT IN (r.requested_by, r.decided_by) AND active ORDER BY 1 LIMIT 1)"; }
for edit in "requested_by|$(other)" "decided_by|$(other)" "priority|CASE WHEN r.priority = 'Urgent' THEN 'Routine' ELSE 'Urgent' END" "requested_at|r.requested_at + interval '1 day'" "approved_at|r.approved_at + interval '1 day'"; do
  col=${edit%%|*}; q "CREATE TABLE keep AS SELECT * FROM supply_requests WHERE request_id = '$ID'" >/dev/null
  q "UPDATE supply_requests r SET $col = ${edit#*|} WHERE request_id = '$ID'" >/dev/null
  before=$(api_of "$OLD_TAG" fixcheck_edit src/cli/rebuild.ts || true); after=$(api_of "$NEW_TAG" fixcheck_edit src/cli/rebuild.ts || true)
  say "INFO  $col edited, old release: $(echo "$before" | grep -q ' 0 typed-table differences' && echo 'not found' || echo 'found')"
  check "$col edited, new release" "$(echo "$after" | grep "\"$ID\"" | grep -q "\"$col\"" && echo 'found, column named' || echo 'not found')" "found, column named"
  q "UPDATE supply_requests r SET $col = k.$col FROM keep k WHERE r.request_id = k.request_id" >/dev/null; q "DROP TABLE keep" >/dev/null
done
check "new release, with the values put back: ledger and database" "$(same "$NEW_TAG" fixcheck_edit)" equal
q "UPDATE supply_requests SET requested_qty = requested_qty + 1 WHERE request_id = '$ID'" >/dev/null   # the request and the database's own copy of the ledger value, together
q "UPDATE ledger_state SET value = jsonb_set(value, '{requestedQty}', to_jsonb((value->>'requestedQty')::int + 1)) WHERE object_type = 'req' AND attributes[1] = '$ID'" >/dev/null
check "new release, both copies in the database edited the same way: against the blocks" "$(same "$NEW_TAG" fixcheck_edit)" different

say "--- WA-20: every column of the 12 tables derived from the ledger, one at a time (on a copy)"
copy_db wethaq fixcheck_edit
columns() { DATABASE_URL="$(url fixcheck_edit)" APP_TAG="$1" dc run --rm -T --no-deps -v "$KIT/check-columns.mts:/tmp/check-columns.mts:ro" -e DATABASE_URL api node_modules/.bin/tsx /tmp/check-columns.mts </dev/null 2>&1 | clean; }
say "old release $OLD_TAG:"; columns "$OLD_TAG" | sed 's/^/      /' | tee -a "$LOG"
say "new release $NEW_TAG:"; OUT=$(columns "$NEW_TAG" || true); echo "$OUT" | sed 's/^/      /' | tee -a "$LOG"
check "new release: edits not found" "$(echo "$OUT" | sed -n 's/^TOTAL .* found, \([0-9]*\) not found, .*/\1/p')" 0

say "--- WA-19: the database backup of 23 December restored under the ledger of today (on copies)"
for v in old new; do tag=$([ $v = old ] && echo "$OLD_TAG" || echo "$NEW_TAG"); d=fixcheck_$v; copy_db baseline $d
  api_of "$tag" $d src/cli/migrate.ts | tail -1 | clean | tee -a "$LOG"
  probe_up "$tag" $d; b=$(settle $d); say "INFO  $v release: projector at block $b of $((H-1)); readiness $(probe_get | cut -c1-600)"
  if [ $v = new ]; then
    check "new release: the projector reached the last block" "$b" "$((H-1))"
    check "new release: readiness" "$(probe_get | cut -c1-3)" 200
    say "INFO  accounts of the ledger that the old backup does not have: $(unknown $d)"
    docker rm -f "$PROBE" >/dev/null 2>&1; check "new release: ledger and the restored database, every column" "$(same "$tag" $d)" equal
  fi; docker rm -f "$PROBE" >/dev/null 2>&1 || true
done

say "--- WA-33: the forecast model"
unset DB
check "model.py is the evaluated file" "$(hash_of "$APP_DIR/forecast-service/wethaq_forecast/model.py")" "$(sed -n 's/.*"model_py_sha256": *"\([0-9a-f]*\)".*/\1/p' "$APP_DIR/analysis/results/raf_walkforward_service.json" | head -1)"
check "version in the running worker" "$(dc exec -T forecast python3 -c 'from wethaq_forecast.model import MODEL_VERSION; print(MODEL_VERSION)' </dev/null | tr -d '\r')" "wethaq-forecast 1.3"
record "model tests in the running image" tools -w /work/app/forecast-service tools python3 -m unittest tests.test_model

say "--- nothing else changed"
check_ledger "$H" "$X"
check "requests in the live database" "$(q "SELECT count(*)||' '||coalesce(md5(string_agg(r::text, '|' ORDER BY request_id)), '-') FROM supply_requests r")" "$LIVE"
cleanup; check "copies removed" "$(admin "SELECT count(*) FROM pg_database WHERE datname LIKE 'fixcheck%'")" 0
end_log
