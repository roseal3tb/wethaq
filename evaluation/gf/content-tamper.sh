#!/usr/bin/env bash
# WA-68 on a disposable network: gp2:content finds nothing after the A-Z scenario, then finds each edit made straight in
# PostgreSQL together with its stored hash, then finds nothing again after the edit is undone. Run from wethaq-api with the
# API's environment (DATABASE_URL, SERIAL_PEPPER, LEDGER_MODE). Never run it against a network that holds real data.
set -euo pipefail
[ "${GP2_AZ_FRESH:-}" = 1 ] || { echo "Refused: set GP2_AZ_FRESH=1 on a disposable network only"; exit 2; }
sql() { docker exec -i wethaq-pg psql -qAt -v ON_ERROR_STOP=1 -U wethaq -d wethaq -c "$1"; }
fail() { echo "FAIL $1"; exit 1; }
out=$(mktemp)

npm run --silent gp2:content > "$out" || { cat "$out"; fail "differences without any edit"; }
cat "$out"
for object in operation text 'serial number' 'serial movement' 'forecast run'; do
  grep -Eq "^  $object \(.*\): [1-9][0-9]* checked, 0 differ$" "$out" || fail "$object was not checked"
done
echo "PASS no edit: every kind of content was checked and matches"

# name | table | edit | object and detail that must be reported
try() {
  sql "DROP TABLE IF EXISTS wa68_kept; CREATE TABLE wa68_kept AS SELECT * FROM $2" >/dev/null
  [ -n "$(sql "$3 RETURNING 1")" ] || fail "$1: the edit changed no row"
  rebuild=$(npm run --silent gp2:rebuild 2>&1 | head -1 || true)
  code=0; npm run --silent gp2:content > "$out" || code=$?
  sql "BEGIN; DELETE FROM $2; INSERT INTO $2 SELECT * FROM wa68_kept; DROP TABLE wa68_kept; COMMIT" >/dev/null
  [ "$code" = 1 ] || fail "$1: exit code $code"
  grep -Fq "$4" "$out" || { cat "$out"; fail "$1: not reported"; }
  echo "PASS $1: found (gp2:rebuild alone said: ${rebuild#*: })"
}
FORGED="commitment_nonce = NULL, text = 'Another story', text_hash = encode(sha256('Another story'::bytea), 'hex')"
ALTERED='the text does not give the hash on the ledger'
try 'decision text of a purchase need, with its hash' gp2_content "UPDATE gp2_content SET $FORGED WHERE ctid = (SELECT ctid FROM gp2_content WHERE ref_type = 'pn' AND field = 'decision' LIMIT 1)" "$ALTERED"
try 'decision text of a discrepancy, with its hash' gp2_content "UPDATE gp2_content SET $FORGED WHERE ctid = (SELECT ctid FROM gp2_content WHERE ref_type = 'dsc' AND field = 'decision' LIMIT 1)" "$ALTERED"
try 'a text removed' gp2_content "DELETE FROM gp2_content WHERE ctid = (SELECT ctid FROM gp2_content WHERE ref_type = 'pn' AND field = 'decision' LIMIT 1)" 'the ledger has the hash of a text that is missing here'
try 'readable serial number' serial_numbers "UPDATE serial_numbers SET serial_no = 'FORGED-1' WHERE sid = (SELECT sid FROM serials ORDER BY sid LIMIT 1)" 'the readable number does not give the serial id on the ledger'
try 'one serial removed from a shipment' serial_movements "DELETE FROM serial_movements WHERE movement_id = (SELECT max(movement_id) FROM serial_movements)" 'a movement on the ledger that is missing here'
RUN=$(sql "SELECT ledger_args->>'forecastRunId' FROM operations WHERE kind = 'RaisePurchaseNeed' AND state = 'committed' AND ledger_args->>'source' = 'forecast' ORDER BY operation_id LIMIT 1")
[ -n "$RUN" ] || fail 'no converted forecast run'
try 'a converted forecast value' forecast_values "UPDATE forecast_values SET upper = upper + 1 WHERE ctid = (SELECT ctid FROM forecast_values WHERE run_id = '$RUN' LIMIT 1)" 'the stored forecast does not give the hash on the ledger'

npm run --silent gp2:content > "$out" || { cat "$out"; fail "differences after the edits were undone"; }
echo "PASS every edit undone: no differences"
echo "WA-68 content check: 8 PASS, 0 FAIL"
