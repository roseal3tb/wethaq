#!/usr/bin/env bash
# WA-68: data that has a value or a hash on the ledger, edited by hand in PostgreSQL, and what the consistency command of the
# running release says. The Verify button is not run here: it compares one request and that request's own reason only.
# A forecast run has its own check, on the run page: the hash is computed again and compared with the one stored beside the run.
#   WA-68_not_compared.sh <folder of fabric/recovered>
# Works on a database copy named fixcheck_edit, removed at the end. Nothing is written to the ledger or to the live database.
set -euo pipefail
KIT="$(cd "$1" && pwd)"; F=$(mktemp); sed '/^# ---- commands/,$d' "$KIT/recover.sh" > "$F"; . "$F"; KIT_DIR="$KIT"
sed -n '/^url()/,/^copy_db()/p' "$KIT/check-fixes.sh" > "$F"; NEW_TAG=$(get APP_TAG); PW=$(get POSTGRES_PASSWORD); . "$F"; rm -f "$F"
trap 'unset DB; admin "DROP DATABASE IF EXISTS fixcheck_edit WITH (FORCE)"' EXIT
result() { api_of "$NEW_TAG" fixcheck_edit src/cli/rebuild.ts | grep -oE '[0-9]+ differences, [0-9]+ typed-table differences' || true; }
edit() { # edit <what> <table> <condition> <change>: one change, the answer of the command, and back
  local n; q "CREATE TABLE kept AS SELECT * FROM $2 WHERE $3" >/dev/null; n=$(q "SELECT count(*) FROM kept"); [ "$n" -gt 0 ] || { echo "$1: no row in this database, not tested"; q "DROP TABLE kept" >/dev/null; return; }
  if [ "$4" = remove ]; then q "DELETE FROM $2 WHERE $3" >/dev/null; else q "UPDATE $2 SET $4 WHERE $3" >/dev/null; fi
  echo "$1 ($n row(s)): $(result)"; copy_db wethaq fixcheck_edit; }
echo "# WA-68 on release $NEW_TAG, $(now), copy of the disposable network's database"
copy_db wethaq fixcheck_edit; export DB=fixcheck_edit
echo "no edit: $(result)"
first() { echo "$2 = (SELECT min($2) FROM $1 WHERE $3)"; }
echo "--- not compared"
edit "movement history, event of a received serial changed to Held" serial_movements "$(first serial_movements movement_id "event = 'Received'")" "event = 'Held'"
edit "movement history, one serial removed from a shipment's list" serial_movements "$(first serial_movements movement_id "event = 'Listed'")" remove
edit "readable serial number changed" serial_numbers "$(first serial_numbers sid true)" "serial_no = 'EDITED-1'"
edit "decision text of a purchase need" gp2_content "ref_type = 'pn' AND field = 'decision' AND $(first gp2_content ref_id "ref_type = 'pn' AND field = 'decision'")" "text = 'edited'"
edit "reason text of a discrepancy" gp2_content "ref_type = 'dsc' AND field = 'reason' AND $(first gp2_content ref_id "ref_type = 'dsc' AND field = 'reason'")" "text = 'edited'"
echo "--- compared (control)"
LAST="ledger_kind = 'supply' AND request_id = (SELECT max(request_id) FROM supply_requests WHERE ledger_block > 0)"
edit "priority of a request" supply_requests "$LAST" "priority = CASE WHEN priority = 'Urgent' THEN 'Routine' ELSE 'Urgent' END"
edit "reason of a request, as the screens show it" supply_requests "$LAST" "reason = 'edited'"
edit "current status of a serial" serials "$(first serials sid true)" "status = 'Lost'"
echo "--- a forecast run whose hash is on the ledger: the check of the run page (canonicalRun of this release)"
RUN=$(q "SELECT min(r.run_id) FROM forecast_runs r JOIN purchase_needs n ON n.forecast_hash = r.sha256")
page() { api_of "$NEW_TAG" fixcheck_edit --input-type=module -e "
  import { createHash } from 'node:crypto'; import { postgres } from './src/db.ts'; import { canonicalRun } from './src/gp2/forecasting.ts';
  const db = postgres(process.env.DATABASE_URL); const one = async (s) => (await db.query(s)).rows;
  const [run] = await one(\`SELECT * FROM forecast_runs WHERE run_id = '$RUN'\`); const values = await one(\`SELECT * FROM forecast_values WHERE run_id = '$RUN' ORDER BY part_id, month\`);
  const [need] = await one(\`SELECT count(*)::int AS n FROM purchase_needs WHERE forecast_hash = '\${run.sha256}'\`);
  const again = createHash('sha256').update(canonicalRun(run, values)).digest('hex');
  console.log('run page: ' + (again === run.sha256 ? 'matches' : 'does not match') + '; the need on the ledger names this hash: ' + (need.n > 0 ? 'yes' : 'no')); await db.close();"; }
echo "no edit: $(page)"
q "UPDATE forecast_values SET value = value + 5, upper = upper + 5 WHERE run_id = '$RUN'" >/dev/null; echo "values edited: $(page)"
NEWSHA=$(api_of "$NEW_TAG" fixcheck_edit --input-type=module -e "
  import { createHash } from 'node:crypto'; import { postgres } from './src/db.ts'; import { canonicalRun } from './src/gp2/forecasting.ts';
  const db = postgres(process.env.DATABASE_URL); const run = (await db.query(\`SELECT * FROM forecast_runs WHERE run_id = '$RUN'\`)).rows[0];
  console.log(createHash('sha256').update(canonicalRun(run, (await db.query(\`SELECT * FROM forecast_values WHERE run_id = '$RUN' ORDER BY part_id, month\`)).rows)).digest('hex')); await db.close();" | tail -1)
q "UPDATE forecast_runs SET sha256 = '$NEWSHA' WHERE run_id = '$RUN'" >/dev/null; echo "values and the stored hash edited together: $(page)"
echo "consistency command after both edits: $(result)"
