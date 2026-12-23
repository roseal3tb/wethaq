#!/usr/bin/env bash
# Isolated rehearsal of the team maintenance window: a disposable Fabric network and scratch database first run the
# PRE-F-03 release (bf0e72d: chaincode, API, migrations up to 017) with real traffic (old A–Z + a legacy need), then go
# through TEAM_EXECUTION_RUNBOOK steps 3–8 to the current main (migrations 018–020, chaincode sequence 2), then verify.
set -uo pipefail
F=/home/claude/fabd3; NEW=/home/claude/wethaq; OLD=/home/claude/old; E=/home/claude/evidence/final/rehearsal; mkdir -p $E
set -a; . /home/claude/sandbox.env; set +a
url() { python3 -c "import sys,urllib.parse as u;p=u.urlparse(sys.argv[1]);print(p._replace(path='/'+sys.argv[2]).geturl())" "$DATABASE_URL" "$1"; }
ADMIN=$(url postgres); DB=$(url rh_team)
step() { echo; echo "## $(date -u +%T) $*"; }
api_start() { ( cd $1/wethaq-api && DATABASE_URL="$DB" LEDGER_MODE=fabric FABRIC_TEST_NETWORK=$F FABRIC_IDENTITY_DIR=$F/identities DEMO_ROLE_SWITCH=false RESUME_INTERVAL_S=5 nohup npm start > $E/api-$2.log 2>&1 & ); sleep 15; curl -s -o /dev/null -w "api ($2) health %{http_code}\n" http://127.0.0.1:4000/api/health; }
api_stop() { pkill -f "tsx src/server.ts"; sleep 3; }
committed() { ( set -a; . $F/admin1.env; set +a; FABRIC_CFG_PATH=$F/cfg $F/bin/peer lifecycle chaincode querycommitted -C wethaq -n wethaq 2>&1 | tail -1 ); }
pkill -f "tsx src/server.ts"; pkill -f "fabric-chaincode-node server"; pkill -f "$F/bin/peer"; pkill -f "$F/bin/orderer"; sleep 3
echo "# rehearsal · old release bf0e72d (pre-F-03) -> new main $(git -C $NEW rev-parse --short HEAD) · BatchTimeout 500 ms (as the team network) · D3"

step "A1. disposable network with the OLD chaincode (sequence 1)"
R=$OLD BLOCK=$F/cfg-bt-500ms/wethaq.block LABEL=wethaq_old /home/claude/final/fresh-d3-rh.sh > $E/network-old.log 2>&1; grep -E "package id|Version" $E/network-old.log
step "A2. database at the old schema (migrations up to 017), seed and demo data, OLD API"
psql "$ADMIN" -qc "DROP DATABASE IF EXISTS rh_team" 2>/dev/null; psql "$ADMIN" -qc "CREATE DATABASE rh_team"
( cd $OLD/wethaq-api && DATABASE_URL="$DB" npm run -s migrate | tail -1 && DATABASE_URL="$DB" npm run -s seed -- --reset >/dev/null 2>&1 && psql "$DB" -q -v ON_ERROR_STOP=1 -f ../evaluation/demo/gp2-demo-reference.sql >/dev/null && psql "$DB" -q -v ON_ERROR_STOP=1 -f ../evaluation/gf/gf-demo.sql >/dev/null && echo "db ready (last: $(psql "$DB" -Atc "SELECT max(name) FROM schema_migrations"))" )
api_start $OLD old
T=$(curl -s -H 'content-type: application/json' -d "{\"email\":\"management@wethaq.demo\",\"password\":\"$DEMO_PASSWORD\",\"portal\":\"ops\"}" http://127.0.0.1:4000/api/v1/auth/login | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")
curl -s -o /dev/null -w "warehouse_id %{http_code}\n" -X PUT -H "Authorization: Bearer $T" -H 'content-type: application/json' -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid)" -d '{"value":"LOC-CW"}' http://127.0.0.1:4000/api/v1/ops/ledger-config/warehouse_id
sleep 65
step "A3. traffic on the old release: old A–Z script (P-1043)"
( cd $OLD/wethaq-api && API=http://127.0.0.1:4000 PASS="$DEMO_PASSWORD" DATABASE_URL="$DB" FORECAST_DIR=$OLD/forecast-service ROOT=/home/claude/final/azroot timeout 1500 node ../evaluation/gf/gf-az.mjs P-1043 > $E/az-old.log 2>&1; echo "old A–Z exit=$?" ); grep -E "PASS, " $E/az-old.log | tail -1
sleep 65
step "A4. a legacy shortfall need left Raised on the old chaincode (P-1045)"
( cd $NEW && API=http://127.0.0.1:4000 PASS="$DEMO_PASSWORD" node evaluation/upgrade/f03-upgrade-checks.mjs before P-1045 > $E/f03-before.log 2>&1; echo "exit=$?" ); cat $E/f03-before.log
LEGACY=$(grep -o '"legacyNeed":"[^"]*"' $E/f03-before.log | cut -d'"' -f4)

step "B1 (runbook 3-5). stop writes and workers, record state, back up"
api_stop
echo "committed before: $(committed)"
psql "$DB" -Atc "SELECT 'blocks projected: '||max(ledger_block) FROM supply_requests"
psql "$DB" -Atc "SELECT 'open operations: '||count(*) FROM operations WHERE state IN ('pending','in_flight','unknown')"
psql "$DB" -c "\copy ($(grep -v '^--' $NEW/docs/gp2/handover/F03_LEGACY_NEEDS.sql | tr '\n' ' ' | sed 's/;\s*$//')) TO STDOUT WITH CSV HEADER" > $E/legacy-needs-before.csv 2>&1; echo "legacy needs (F03_LEGACY_NEEDS.sql): $(($(wc -l < $E/legacy-needs-before.csv)-1))"
pg_dump --format=custom --no-owner "$DB" > /tmp/rh_backup.dump && echo "backup bytes $(stat -c %s /tmp/rh_backup.dump) sha256 $(sha256sum /tmp/rh_backup.dump | cut -c1-16)"
step "B2 (runbook 4). migrations 018-020 with the new release"
( cd $NEW/wethaq-api && DATABASE_URL="$DB" npm run -s migrate | tail -1; DATABASE_URL="$DB" npm run -s migrate | tail -1 )
step "B3 (runbook 6). chaincode upgrade: new package, sequence 2, D3 policy unchanged"
( cd $NEW/chaincode/shipment && rm -rf dist && npm run -s build && echo "new chaincode built" )
P=$F/ccpkg-new; rm -rf $P; mkdir -p $P/src
echo '{ "address": "127.0.0.1:9998", "dial_timeout": "10s", "tls_required": false }' > $P/src/connection.json
( cd $P/src && tar czf ../code.tar.gz connection.json ); printf '{ "type": "ccaas", "label": "wethaq_main" }\n' > $P/metadata.json; ( cd $P && tar czf $F/wethaq_main.tgz metadata.json code.tar.gz )
for o in 1 2; do ( set -a; . $F/admin$o.env; set +a; export FABRIC_CFG_PATH=$F/cfg; $F/bin/peer lifecycle chaincode install $F/wethaq_main.tgz 2>&1 | tail -1 | grep -o "identifier: .*" ); done
PKG=$(set -a; . $F/admin1.env; set +a; FABRIC_CFG_PATH=$F/cfg $F/bin/peer lifecycle chaincode calculatepackageid $F/wethaq_main.tgz)
( cd $NEW/chaincode/shipment && CHAINCODE_SERVER_ADDRESS=127.0.0.1:9998 CHAINCODE_ID=$PKG nohup npx fabric-chaincode-node server --chaincode-address=127.0.0.1:9998 --chaincode-id=$PKG > $E/chaincode-new.log 2>&1 & ); sleep 4
POL="AND('Org1MSP.peer','Org2MSP.peer')"
T1=$F/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt; T2=$F/organizations/peerOrganizations/org2.example.com/peers/peer0.org2.example.com/tls/ca.crt
for o in 1 2; do ( set -a; . $F/admin$o.env; set +a; export FABRIC_CFG_PATH=$F/cfg; $F/bin/peer lifecycle chaincode approveformyorg -o localhost:7050 --tls --cafile $ORDERER_CA -C wethaq -n wethaq -v 2.0 --sequence 2 --package-id $PKG --signature-policy "$POL" 2>&1 | tail -1 | grep -o "txid.*committed with status.*" ); done
sleep 3
( set -a; . $F/admin1.env; set +a; export FABRIC_CFG_PATH=$F/cfg
  $F/bin/peer lifecycle chaincode checkcommitreadiness -C wethaq -n wethaq -v 2.0 --sequence 2 --signature-policy "$POL" 2>&1 | tail -4
  $F/bin/peer lifecycle chaincode commit -o localhost:7050 --tls --cafile $ORDERER_CA -C wethaq -n wethaq -v 2.0 --sequence 2 --signature-policy "$POL" --peerAddresses localhost:7051 --tlsRootCertFiles $T1 --peerAddresses localhost:9051 --tlsRootCertFiles $T2 2>&1 | grep -o "committed with status.*" )
sleep 4; echo "committed after: $(committed)"
pkill -f "chaincode-id=wethaq_old" ; echo "old chaincode server stopped"
step "B4 (runbook 5). new forecast worker pass on the migrated database"
( cd $NEW/forecast-service && DATABASE_URL="$DB" python3 -m wethaq_forecast.service --once 2>&1 | grep -v INFO | tail -3 )
step "C1. new API on the upgraded network and migrated database"
api_start $NEW new
sleep 65
step "C2 (runbook 7, F-03). legacy need keeps the old rule; new system need follows DBC-33; order issued"
( cd $NEW && API=http://127.0.0.1:4000 PASS="$DEMO_PASSWORD" node evaluation/upgrade/f03-upgrade-checks.mjs after P-1045 $LEGACY > $E/f03-after.log 2>&1; echo "exit=$?" ); cat $E/f03-after.log
sleep 65
step "C3 (runbook 7, F-02). ledger history probe (auditor1)"
( cd /home/claude/pr52hf/probe && API=http://127.0.0.1:4000 GP2_PASSWORD="$DEMO_PASSWORD" timeout 600 node probe-history-auditor1.mjs > $E/probe-history-after.log 2>&1; echo "exit=$?" ); grep -o '"failures": *[0-9]*' $E/probe-history-after.log; echo "ok checks: $(grep -c '"ok": true' $E/probe-history-after.log)"
sleep 65
step "C4 (runbook 8). A–Z with the new script on the upgraded ledger (P-1044)"
( cd $NEW/wethaq-api && API=http://127.0.0.1:4000 PASS="$DEMO_PASSWORD" DATABASE_URL="$DB" FORECAST_DIR=$NEW/forecast-service ROOT=/home/claude/final/azroot timeout 1500 node ../evaluation/gf/gf-az.mjs P-1044 > $E/az-new.log 2>&1; echo "new A–Z exit=$?" ); grep -E "PASS, " $E/az-new.log | tail -1
step "C5 (runbook 8). blockcheck and rebuild over the whole chain (old and new blocks)"
( cd $NEW/wethaq-api && DATABASE_URL="$DB" LEDGER_MODE=fabric FABRIC_TEST_NETWORK=$F FABRIC_IDENTITY_DIR=$F/identities timeout 900 npx tsx src/cli/blockcheck.ts > $E/blockcheck.log 2>&1; echo "blockcheck exit=$?"; tail -2 $E/blockcheck.log )
( cd $NEW/wethaq-api && DATABASE_URL="$DB" LEDGER_MODE=fabric FABRIC_TEST_NETWORK=$F FABRIC_IDENTITY_DIR=$F/identities timeout 900 npx tsx src/cli/rebuild.ts > $E/rebuild.log 2>&1; echo "rebuild exit=$?"; tail -2 $E/rebuild.log )
step "D. rollback path: restore the backup into a new database"
psql "$ADMIN" -qc "DROP DATABASE IF EXISTS rh_restore" 2>/dev/null; psql "$ADMIN" -qc "CREATE DATABASE rh_restore"
pg_restore --no-owner --exit-on-error -d "$(url rh_restore)" /tmp/rh_backup.dump && echo "restored; last migration $(psql "$(url rh_restore)" -Atc "SELECT max(name) FROM schema_migrations")"; rm -f /tmp/rh_backup.dump
api_stop; pkill -f "fabric-chaincode-node server"; pkill -f "$F/bin/peer"; pkill -f "$F/bin/orderer"
echo "## done $(date -u +%FT%TZ)"
