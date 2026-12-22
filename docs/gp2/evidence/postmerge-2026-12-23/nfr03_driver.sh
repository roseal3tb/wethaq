#!/usr/bin/env bash
# For each BatchTimeout: new channel block (same D3 policies, only BatchTimeout differs), fresh disposable network with
# chaincode from the current checkout, fresh scratch database, API on Fabric, then the tasks for that configuration.
# Usage: nfr03_driver.sh "<bt> <bt> ..." ; tasks per bt in TASKS_<bt> (space list: harness az nfr)
set -uo pipefail
F=/home/claude/fabd3; R=/home/claude/wethaq; E=/home/claude/evidence/final/nfr03; mkdir -p $E
set -a; . /home/claude/sandbox.env; set +a
url() { python3 -c "import sys,urllib.parse as u;p=u.urlparse(sys.argv[1]);print(p._replace(path='/'+sys.argv[2]).geturl())" "$DATABASE_URL" "$1"; }
ADMIN=$(url postgres)
stop_all() { pkill -f "tsx src/server.ts"; pkill -f "fabric-chaincode-node server"; pkill -f "$F/bin/peer"; pkill -f "$F/bin/orderer"; sleep 3; }
HEAD=$(git -C $R rev-parse HEAD)
for BT in $1; do
  tag=${BT//[^0-9a-z]/}
  echo "### $(date -u +%FT%TZ) BatchTimeout=$BT"
  stop_all
  C=$F/cfg-bt-$tag; mkdir -p $C
  sed -E "s/^(\s*BatchTimeout:).*/\1 $BT/" $F/configtx.yaml > $C/configtx.yaml
  grep -E "BatchTimeout|MaxMessageCount" $C/configtx.yaml
  FABRIC_CFG_PATH=$C $F/bin/configtxgen -profile WethaqChannel -outputBlock $C/wethaq.block -channelID wethaq 2>&1 | tail -1
  BLOCK=$C/wethaq.block LABEL=wethaq_pm_$tag /home/claude/final/fresh-d3-bt.sh > $E/network-$tag.log 2>&1 || { echo "network failed"; tail -5 $E/network-$tag.log; continue; }
  grep -E "package id|Version: 1.0" $E/network-$tag.log
  DB=$(url pm_bt_$tag)
  psql "$ADMIN" -qc "DROP DATABASE IF EXISTS pm_bt_$tag" 2>/dev/null; psql "$ADMIN" -qc "CREATE DATABASE pm_bt_$tag"
  ( cd $R/wethaq-api && DATABASE_URL="$DB" npm run -s migrate >/dev/null && DATABASE_URL="$DB" npm run -s seed -- --reset >/dev/null 2>&1 \
    && psql "$DB" -q -v ON_ERROR_STOP=1 -f ../evaluation/demo/gp2-demo-reference.sql >/dev/null && psql "$DB" -q -v ON_ERROR_STOP=1 -f ../evaluation/gf/gf-demo.sql >/dev/null && echo "db ready: pm_bt_$tag" )
  ( cd $R/wethaq-api && DATABASE_URL="$DB" LEDGER_MODE=fabric FABRIC_TEST_NETWORK=$F FABRIC_IDENTITY_DIR=$F/identities DEMO_ROLE_SWITCH=false nohup npm start > $E/api-$tag.log 2>&1 & )
  sleep 14; curl -s -o /dev/null -w "api health %{http_code}\n" http://127.0.0.1:4000/api/health
  # a new channel has no warehouse configured (WarehouseNotConfigured): set it once, as Management, through the API
  T=$(curl -s -H 'content-type: application/json' -d "{\"email\":\"management@wethaq.demo\",\"password\":\"$DEMO_PASSWORD\",\"portal\":\"ops\"}" http://127.0.0.1:4000/api/v1/auth/login | python3 -c "import sys,json;print(json.load(sys.stdin)['token'])")
  curl -s -o /dev/null -w "ledger-config warehouse_id %{http_code}\n" -X PUT -H "Authorization: Bearer $T" -H 'content-type: application/json' -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid)" -d '{"value":"LOC-CW"}' http://127.0.0.1:4000/api/v1/ops/ledger-config/warehouse_id; sleep 5
  NET="disposable Fabric 2.5.12 (native binaries, one host): orderer etcdraft x1, peer0.org1 + peer0.org2 (goleveldb, history on), D3 AND(Org1.peer,Org2.peer); BatchTimeout=$BT, MaxMessageCount=10; chaincode from $HEAD; API LEDGER_MODE=fabric on scratch db pm_bt_$tag"
  var="TASKS_$tag"; for task in ${!var:-nfr}; do
    sleep 65   # the API allows 10 sign-ins per minute per address
    case $task in
      harness) ( cd /home/claude/pr52hf && GP2_PASSWORD="$DEMO_PASSWORD" WETHAQ_DISPOSABLE_D3=1 FABRIC_QUERY_WRAPPER=$F/query-as.sh DATABASE_URL= timeout 900 node in/Wethaq_PR52_empty_range_hotfix/validate-pagination-after-hotfix.mjs > $E/harness-$tag.json 2> $E/harness-$tag.stderr; echo "harness exit=$?" )
               node -e 'const r=require(process.argv[1]); console.log("harness checks", r.report.length, "failures", r.failures)' $E/harness-$tag.json ;;
      az) ( cd $R/wethaq-api && API=http://127.0.0.1:4000 PASS="$DEMO_PASSWORD" DATABASE_URL="$DB" FORECAST_DIR=$R/forecast-service ROOT=/home/claude/final/azroot timeout 1500 node ../evaluation/gf/gf-az.mjs P-1043 > $E/az-$tag.log 2>&1; echo "az exit=$?" ); grep -E "PASS, |FAIL" $E/az-$tag.log | tail -2 ;;
      nfr2) ( cd $R/wethaq-api && API=http://127.0.0.1:4000 PASS="$DEMO_PASSWORD" DATABASE_URL="$DB" NETWORK="$NET (repeat)" timeout 2400 node ../evaluation/gf/nfr03-batch-experiment.mjs SP-085 10 30 > $E/nfr2-$tag.log 2>&1; echo "nfr2 exit=$?" ); grep -E "ApproveRequest" $E/nfr2-$tag.log ;;
      nfr3) ( cd $R/wethaq-api && API=http://127.0.0.1:4000 PASS="$DEMO_PASSWORD" DATABASE_URL="$DB" NETWORK="$NET (repeat)" timeout 2400 node ../evaluation/gf/nfr03-batch-experiment.mjs SP-086 10 30 > $E/nfr3-$tag.log 2>&1; echo "nfr3 exit=$?" ); grep -E "ApproveRequest" $E/nfr3-$tag.log ;;
      nfr) ( cd $R/wethaq-api && API=http://127.0.0.1:4000 PASS="$DEMO_PASSWORD" DATABASE_URL="$DB" NETWORK="$NET" timeout 2400 node ../evaluation/gf/nfr03-batch-experiment.mjs SP-084 10 30 > $E/nfr-$tag.log 2>&1; echo "nfr exit=$?" ); grep -E "ApproveRequest" $E/nfr-$tag.log ;;
    esac
  done
done
stop_all
echo "### done $(date -u +%FT%TZ)"
