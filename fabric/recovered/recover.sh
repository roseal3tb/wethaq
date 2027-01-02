#!/usr/bin/env bash
# Recovery of the original WETHAQ network (channel wethaq, blocks 0-67) and its database into a persistent, isolated
# environment, and its upgrade to the approved release. See README.md in this folder.
#
#   ./recover.sh all          every step below that has not finished yet, in order (safe to run again after a stop)
#     manifest   SHA-256 of every file in the original folders, kept in ~/wethaq-recovered/integrity
#     prepare    copies of the ledgers, certificates and code; images; nothing is started yet
#     baseline   starts the copies and checks them against the values recorded from the backup, before any change
#     backup1    synchronized backup of the restored baseline
#     upgrade    migrations, chaincode (sequence + 1, same endorsement policy), GP2 account isolation, new application
#     app        the complete application and every portal
#     backup2    synchronized backup of the upgraded environment, before any new operation
#     evaluate   load and acceptance tests on a temporary clone restored from backup2; the clone is removed afterwards
#     accept     the A-to-Z workflow, F-02, F-03 and a forecast on the recovered environment itself (labelled records)
#     final      restart, history and integrity checks, last synchronized backup
#   ./recover.sh start | stop | status          the recovered environment, day to day
#   ./recover.sh backup <name>                  a synchronized backup into ~/wethaq-recovered/backups
#   ./recover.sh record-others "<reason>"        after Docker or the machine restarted the other containers: a new record of them
#   ./recover.sh trial-batch-timeout 100ms 3    NFR-03 with another BatchTimeout, repeated, on a temporary clone
#   ./recover.sh set-batch-timeout 100ms        that setting on the recovered network itself (backup first)
#   ./recover.sh set-block-count 1              one transaction per block (10 = the earlier setting), on the recovered
#                                               network itself (backup first); trial-contract.sh tries it on a copy
#   ./recover.sh psql | peer <1|2> <args...>    database shell; peer CLI as an organization's admin
#
# It only reads the original folders and works on copies. It never runs up.sh, down.sh or restore.sh, and never touches a
# container, volume or network outside the Compose projects wethaq-recovered and wethaq-recovered-$CLONE.
# ~/wethaq-recovered holds private keys, passwords and ledgers: it is created with mode 700 and must stay on this machine.
set -euo pipefail
umask 077
export COPYFILE_DISABLE=1      # macOS tar: no "._" companions of the files
KIT_DIR="$(cd "$(dirname "$0")" && pwd)"
STATE="${WETHAQ_RECOVERED:-$HOME/wethaq-recovered}"
BACKUP="${BACKUP:-$HOME/wethaq-backups-2026-12-23}"      # ledgers, Raft log and the matching database dump
FRESH="${FRESH:-$HOME/wethaq-fresh}"                      # the matching certificates, keys, settings and release
OLDER="${OLDER:-$HOME/wethaq-backup-before-fresh}"        # an older network (27 November): listed, never used
DUMP="${DUMP:-wethaq-db-2026-12-23.dump}"
REPO_URL="${REPO_URL:-https://github.com/roseal3tb/wethaq.git}"
OLD_COMMIT="${OLD_COMMIT:-e879e085b6787002e505cf4ffbf5f427b657dd33}"   # the release the original network was created with
APP_COMMIT="${APP_COMMIT:-b7d1fb6d2b7847fa8e5b44086838ae231ffdabb2}"   # the approved main
NEW_VERSION="${NEW_VERSION:-1.2}"                         # as upgrade-chaincode.sh names it: 1.<next sequence>
# Recorded from the backup on 24 December 2026, before anything was started.
EXPECT_HEIGHT="${EXPECT_HEIGHT:-68}"
EXPECT_HASH="${EXPECT_HASH:-4c0282ea67f8812b43770355ba78b4de3a37b8fe7ccea84470d593cf6b22fe4b}"
EXPECT_STATE_ROWS="${EXPECT_STATE_ROWS:-139}"
EXPECT_SHIPMENTS="${EXPECT_SHIPMENTS:-48}"
EXPECT_SUMS="${EXPECT_SUMS:-7f54b89be8f3216108acd97552a1d37fc601086787388c97f02c32ecf20cd385  compose_orderer.example.com.tgz
3337ae17ffcb8a3c97d2babd4659c47a7ca65251510d016adda461f5f5bb5574  compose_peer0.org1.example.com.tgz
0706212252ed68e83a8143cf656e79a3cbf3c286c25ac9f25885d378d86af196  compose_peer0.org2.example.com.tgz
0a7e4606cef3da861954c5cf27d2547f2e4fab556b2484b35bc8a889ee606a02  wethaq-db-2026-12-23.dump}"
FABRIC_VERSION="${FABRIC_VERSION:-2.5.12}"; CA_VERSION="${CA_VERSION:-1.5.15}"; PG_IMAGE="${PG_IMAGE:-postgres:16-alpine}"
NODE_IMAGE="${NODE_IMAGE:-node:22-bookworm-slim}"; PYTHON_IMAGE="${PYTHON_IMAGE:-python:3.13-slim-bookworm}"; CADDY_IMAGE="${CADDY_IMAGE:-caddy:2-alpine}"
BUILD_NETWORK="${BUILD_NETWORK:-default}"
CHANNEL=wethaq; CC=wethaq; CC_POLICY="AND('Org1MSP.peer','Org2MSP.peer')"
MAIN=wethaq-recovered; CLONE="${CLONE:-eval}"; EVAL="wethaq-recovered-$CLONE"     # the temporary copy: another name leaves an existing one alone
VOLUMES="orderer:compose_orderer.example.com peer0org1:compose_peer0.org1.example.com peer0org2:compose_peer0.org2.example.com"
EV="$STATE/evidence"; APP_DIR="$STATE/app"; OLD_DIR="$STATE/release-original"

# ---- helpers ------------------------------------------------------------------------------------------------------------
sum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
hash_of() { sum "$1" | cut -d' ' -f1; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
LOG=/dev/null; FAILS=0
clean() { sed -e "s#$HOME#~#g"; }
say() { echo "$*" | clean | tee -a "$LOG"; }
check() { if [ "$2" = "$3" ]; then say "PASS  $1: $2"; else say "FAIL  $1: got '$2', expected '$3'"; FAILS=$((FAILS+1)); fi; }
die() { say "STOP  $*"; exit 1; }
open_log() { LOG="$EV/$1.txt"; [ ! -f "$LOG" ] || mv "$LOG" "$EV/$1.earlier-$(date +%H%M%S).txt"; FAILS=0; say "# $2"; say "# $(now), recover.sh $(git -C "$KIT_DIR" rev-parse --short HEAD 2>/dev/null || echo -)"; }
end_log() { if [ $FAILS -eq 0 ]; then say "RESULT: PASS"; else say "RESULT: $FAILS check(s) failed"; exit 1; fi; }
# Runs a command, keeps its output as evidence and turns its exit code into a check.
record() { local name="$1" code; shift; say "## $name"; if "$@" 2>&1 | clean | tee -a "$LOG"; then code=0; else code=${PIPESTATUS[0]}; [ "$code" != 0 ] || code=1; fi; check "$name, exit code" "$code" 0; }

use() { # use <project>: selects the environment the helpers below work on
  PROJECT="$1"; ENV_DIR="$STATE/$([ "$1" = $MAIN ] && echo env || echo "$CLONE")"; CONF="$ENV_DIR/compose.env"; }
use $MAIN
dc() { docker compose --progress quiet -p "$PROJECT" --env-file "$CONF" -f "$KIT_DIR/compose.yml" "$@"; }
get() { sed -n "s/^$1='\(.*\)'\$/\1/p" "$CONF"; }
put() { local rest; rest=$(grep -v "^$1=" "$CONF" 2>/dev/null || true); { [ -z "$rest" ] || echo "$rest"; echo "$1='$2'"; } > "$CONF.new"; mv "$CONF.new" "$CONF"; }
tools() { dc run --rm -T "$@"; }
q() { dc exec -T postgres psql -U wethaq -d "${DB:-wethaq}" -v ON_ERROR_STOP=1 -Atc "$1" </dev/null; }
org_port() { [ "$1" = 1 ] && echo 7051 || echo 9051; }
OARGS="-o orderer.example.com:7050 --tls --cafile /o/ordererOrganizations/example.com/orderers/orderer.example.com/tls/ca.crt"
cli() { # cli <1|2> <command...>: the peer CLI as that organization's admin, inside the isolated network
  local o=$1; shift
  docker run --rm -i --network "${PROJECT}_fabric" -v "$ENV_DIR/organizations":/o:ro -v "$ENV_DIR/peercfg":/etc/hyperledger/peercfg:ro -v "$ENV_DIR/out":/out \
    -e FABRIC_CFG_PATH=/etc/hyperledger/peercfg -e FABRIC_LOGGING_SPEC=ERROR -e CORE_PEER_TLS_ENABLED=true -e CORE_PEER_LOCALMSPID="Org${o}MSP" \
    -e CORE_PEER_MSPCONFIGPATH="/o/peerOrganizations/org$o.example.com/users/Admin@org$o.example.com/msp" \
    -e CORE_PEER_TLS_ROOTCERT_FILE="/o/peerOrganizations/org$o.example.com/peers/peer0.org$o.example.com/tls/ca.crt" \
    -e CORE_PEER_ADDRESS="peer0.org$o.example.com:$(org_port "$o")" "hyperledger/fabric-peer:$FABRIC_VERSION" "$@"
}
info() { cli "$1" peer channel getinfo -c $CHANNEL </dev/null 2>/dev/null | sed -n 's/^Blockchain info: //p'; }
height() { sed -n 's/.*"height":\([0-9]*\).*/\1/p'; }
bhash() { sed -n 's/.*"currentBlockHash":"\([^"]*\)".*/\1/p' | { base64 -d 2>/dev/null || base64 -D; } | od -An -tx1 | tr -d ' \n'; }
committed() { cli 1 peer lifecycle chaincode querycommitted -C $CHANNEL -n $CC --output json </dev/null 2>/dev/null | tr -d ' \n\t'; }
field() { sed -n "s/.*\"$1\":\"\{0,1\}\([^\",}]*\).*/\1/p"; }
wait_fabric() { # both peers answer and the orderer has a Raft leader since its last start
  local o since
  for o in 1 2; do for _ in $(seq 1 60); do [ -n "$(info $o || true)" ] && break; sleep 2; done; done
  since=$(docker inspect -f '{{.State.StartedAt}}' "$(dc ps -q orderer.example.com)")
  for _ in $(seq 1 60); do dc logs --no-log-prefix --since "$since" orderer.example.com 2>&1 | grep -q "Raft leader changed: 0 -> [0-9]* channel=$CHANNEL" && return 0; sleep 1; done
  return 1
}
wait_pg() { for _ in $(seq 1 60); do dc exec -T postgres pg_isready -q -h 127.0.0.1 -U wethaq </dev/null 2>/dev/null && return 0; sleep 1; done; die "PostgreSQL did not start"; }
wait_api() { for _ in $(seq 1 90); do curl -fs --max-time 3 "http://127.0.0.1:$(get API_PORT)/api/health/ready" >/dev/null 2>&1 && return 0; sleep 1; done; dc logs --tail 20 api | clean; die "the API did not become ready"; }
checkpoint() { q "SELECT block FROM event_checkpoints WHERE name = 'gp2-projector'"; }
wait_projector() { local h; h=$(info 1 | height); for _ in $(seq 1 90); do [ "$(checkpoint)" -ge $((h-1)) ] && return 0; sleep 1; done; return 1; }
# The first bytes of a peer's block file, which is append-only: blocks 0..67 exactly as they are in the backup.
BLOCKS=ledgersData/chains/chains/$CHANNEL/blockfile_000000
prefix_hash() { docker run --rm --network none -v "${PROJECT}_peer0org$1":/d:ro "$PG_IMAGE" sh -c "head -c $2 /d/$BLOCKS | sha256sum | cut -d' ' -f1"; }
check_blocks() { local o; for o in 1 2; do check "peer0.org$o: blocks 0-$((EXPECT_HEIGHT-1)) are byte for byte those of the original backup" "$(prefix_hash $o "$(get "BLOCKS_SIZE_$o")")" "$(get "BLOCKS_SHA_$o")"; done; }
others() { docker ps -a --format '{{.Names}}' | grep -v "^$MAIN" | LC_ALL=C sort | while read -r c; do docker inspect -f '{{.Name}} {{.Id}} running={{.State.Running}} started={{.State.StartedAt}}' "$c"; done; }
check_others() { others > "$STATE/others.now"; if cmp -s "$STATE/others.before" "$STATE/others.now"; then check "the $(grep -c . "$STATE/others.before") containers of other environments (same ids, state and start time)" unchanged unchanged; else diff "$STATE/others.before" "$STATE/others.now" | clean | tee -a "$LOG" || true; check "containers of other environments" changed unchanged; fi; }

cmd_record_others() { # after something outside the kit restarted the other containers: they must still be the same ones
  open_log "02b-other-environments-$(date +%m%d-%H%M)" "New record of the containers of other environments. Reason given: $1"
  others > "$STATE/others.now"
  check "the same containers as in the first record (names and ids)" "$(cut -d' ' -f1,2 "$STATE/others.now" | sum | cut -c1-16)" "$(cut -d' ' -f1,2 "$STATE/others.before" | sum | cut -c1-16)"
  check "containers that ran before and do not run now" "$(grep 'running=true' "$STATE/others.before" | cut -d' ' -f1 | while read -r n; do grep "^$n .*running=true" "$STATE/others.now" >/dev/null || echo "$n"; done | tr '\n' ' ')" ""
  if [ $FAILS -eq 0 ]; then
    say "--- before (<) and now (>)"; diff "$STATE/others.before" "$STATE/others.now" | clean | tee -a "$LOG" || true
    mv "$STATE/others.before" "$STATE/others.before-$(date +%m%d-%H%M%S)"; mv "$STATE/others.now" "$STATE/others.before"
  fi
  end_log
}

# ---- 1. integrity manifest ------------------------------------------------------------------------------------------------
manifest_of() { (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 "${SUM[@]}"; cd "$1" && find . -type l -print0 | LC_ALL=C sort -z | while IFS= read -r -d '' l; do echo "link  $l -> $(readlink "$l")"; done); }
SUM=(shasum -a 256); command -v sha256sum >/dev/null 2>&1 && SUM=(sha256sum)
cmd_manifest() {
  open_log 01-integrity-manifest "Integrity manifest of the original folders (SHA-256 of every file; read only)"
  local d n
  : > "$STATE/integrity/SUMMARY.txt"
  for d in "$BACKUP" "$FRESH" "$OLDER"; do
    n=$(basename "$d"); if [ ! -d "$d" ]; then say "INFO  $n is not on this machine"; continue; fi
    [ ! -f "$STATE/integrity/$n.sha256" ] || die "$n.sha256 exists already; the first manifest is kept"
    manifest_of "$d" > "$STATE/integrity/$n.sha256"; chmod 400 "$STATE/integrity/$n.sha256"
    echo "$(hash_of "$STATE/integrity/$n.sha256")  $n  files=$(grep -vc '^link ' "$STATE/integrity/$n.sha256")  bytes=$(find "$d" -type f -ls | awk '{s+=$7} END {printf "%.0f", s}')" >> "$STATE/integrity/SUMMARY.txt"
  done
  say "Manifest file hash, folder, number of files, bytes (the full lists stay on this machine):"; clean < "$STATE/integrity/SUMMARY.txt" | tee -a "$LOG"
  say "The backup folder:"; (cd "$BACKUP" && for f in *; do [ -f "$f" ] && sum "$f"; done) | tee -a "$LOG"
  check "backup files equal the values recorded on 24 December" "$(cd "$BACKUP" && echo "$EXPECT_SUMS" | while read -r _ f; do sum "$f"; done)" "$EXPECT_SUMS"
  local ORG="$FRESH/fabric/fabric-samples/test-network/organizations"
  check "matching materials: files under peerOrganizations, ordererOrganizations, fabric-ca and identities present" "$([ -d "$ORG/peerOrganizations/org4.example.com" ] && [ -d "$ORG/ordererOrganizations" ] && [ -d "$ORG/fabric-ca/org1" ] && [ -d "$FRESH/fabric/identities/org4" ] && echo yes || echo no)" yes
  others > "$STATE/others.before"
  end_log
}
check_originals() { local d n; for d in "$BACKUP" "$FRESH" "$OLDER"; do n=$(basename "$d"); [ -f "$STATE/integrity/$n.sha256" ] || continue
  check "$n is unchanged ($(grep -vc '^link ' "$STATE/integrity/$n.sha256") files)" "$(manifest_of "$d" | sum | cut -d' ' -f1)" "$(hash_of "$STATE/integrity/$n.sha256")"; done; }

# ---- 2. copies ------------------------------------------------------------------------------------------------------------
fresh_env() { sed -n "s/^$1=//p" "$FRESH/wethaq-api/.env" | tail -1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"; }
write_conf() { # write_conf <web port> <api port>
  : > "$CONF"; put ENV_DIR "$ENV_DIR"; put KIT_DIR "$KIT_DIR"; put APP_DIR "$APP_DIR"; put OLD_DIR "$OLD_DIR"; put PROJECT "$PROJECT"
  put WEB_PORT "$1"; put API_PORT "$2"; put HOST_UID "$(id -u)"; put APP_TAG "$(git -C "$APP_DIR" rev-parse --short HEAD)"
  put FABRIC_VERSION "$FABRIC_VERSION"; put CA_VERSION "$CA_VERSION"; put PG_IMAGE "$PG_IMAGE"; put NODE_IMAGE "$NODE_IMAGE"; put PYTHON_IMAGE "$PYTHON_IMAGE"; put CADDY_IMAGE "$CADDY_IMAGE"; put BUILD_NETWORK "$BUILD_NETWORK"
}
port_free() { ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
free_port() { local p=$1; while ! port_free "$p"; do p=$((p+1)); done; echo "$p"; }
load_volumes() { # load_volumes <folder with compose_*.tgz>
  local v
  dc create orderer.example.com peer0.org1.example.com peer0.org2.example.com >/dev/null 2>&1
  for v in $VOLUMES; do
    docker run --rm --network none -v "${PROJECT}_${v%%:*}":/data -v "$1":/b:ro "$PG_IMAGE" sh -c "find /data -mindepth 1 -delete && tar xzf /b/${v#*:}.tgz -C /data"
  done
}
cmd_prepare() {
  open_log 02-prepare "Working copies for the recovered environment"
  [ -f "$STATE/.done-manifest" ] || die "run the manifest step first"
  [ ! -e "$ENV_DIR/compose.env" ] || die "$ENV_DIR exists. A half-made copy is removed with: recover.sh discard"
  local ORG="$FRESH/fabric/fabric-samples/test-network/organizations" o size
  mkdir -p "$ENV_DIR/organizations" "$ENV_DIR/peercfg" "$ENV_DIR/out"
  # Code: the approved release and the original one, from the repository. Source files are not secret, and the images need to read them.
  if [ ! -d "$APP_DIR/.git" ]; then (umask 022; git clone -q "$REPO_URL" "$APP_DIR"; git -C "$APP_DIR" checkout -q --detach "$APP_COMMIT"; mkdir -p "$APP_DIR/wethaq-api/nfr-results"); fi
  if [ ! -d "$OLD_DIR/.git" ]; then (umask 022; git clone -q "$APP_DIR" "$OLD_DIR"; git -C "$OLD_DIR" checkout -q --detach "$OLD_COMMIT"); fi
  say "INFO  approved release $(git -C "$APP_DIR" rev-parse HEAD), original release $(git -C "$OLD_DIR" rev-parse HEAD)"
  check "the approved release is on the repository's main branch" "$(git -C "$APP_DIR" merge-base --is-ancestor HEAD origin/main && echo yes || echo no)" yes
  check "the original clone's chaincode equals the original release" "$(cd "$FRESH/chaincode/shipment" && find src package.json package-lock.json tsconfig.json Dockerfile -type f | LC_ALL=C sort | xargs cat | sum)" "$(cd "$OLD_DIR/chaincode/shipment" && find src package.json package-lock.json tsconfig.json Dockerfile -type f | LC_ALL=C sort | xargs cat | sum)"
  cp -R "$ORG/peerOrganizations" "$ORG/ordererOrganizations" "$ORG/fabric-ca" "$ENV_DIR/organizations/"
  cp -R "$FRESH/fabric/identities" "$ENV_DIR/identities"
  cp "$FRESH/fabric/fabric-samples/test-network/compose/docker/peercfg/core.yaml" "$ENV_DIR/peercfg/"
  write_conf "$(free_port "${WEB_PORT:-8180}")" "$(free_port "${API_PORT:-4100}")"
  put POSTGRES_PASSWORD "$(openssl rand -hex 24)"; put JWT_SECRET "$(openssl rand -hex 32)"
  # The original secret for serial ids and the original demonstration password: copied, never printed.
  put SERIAL_PEPPER "$(fresh_env SERIAL_PEPPER)"; put DEMO_PASSWORD "$(fresh_env DEMO_PASSWORD)"
  check "the original serial-id secret was found" "$([ -n "$(get SERIAL_PEPPER)" ] && echo yes || echo no)" yes
  local pkg; pkg=$(tar tzf "$BACKUP/compose_peer0.org1.example.com.tgz" | sed -n "s#.*lifecycle/chaincodes/\(${CC}_[^/]*\)\.\([0-9a-f]\{64\}\)\.tar\.gz\$#\1:\2#p" | tail -1)
  [ -n "$pkg" ] || die "no installed chaincode package in the peer backup"
  put CC_PACKAGE_ID "$pkg"; put CC_IMAGE "wethaq-recovered-cc:original"; say "INFO  installed chaincode package: $pkg"
  for o in 1 2; do
    tar xzOf "$BACKUP/compose_peer0.org$o.example.com.tgz" "$(tar tzf "$BACKUP/compose_peer0.org$o.example.com.tgz" | grep "$BLOCKS\$")" > "$STATE/block.tmp"
    size=$(wc -c < "$STATE/block.tmp" | tr -d ' '); put "BLOCKS_SIZE_$o" "$size"; put "BLOCKS_SHA_$o" "$(hash_of "$STATE/block.tmp")"; rm -f "$STATE/block.tmp"
    say "INFO  peer0.org$o block file in the backup: $size bytes, sha256 $(get "BLOCKS_SHA_$o")"
  done
  say "Building the images"
  build() { docker build -q --network "$BUILD_NETWORK" "$@" >/dev/null; }
  build -t wethaq-recovered-cc:original --build-arg NODE_IMAGE="$NODE_IMAGE" "$OLD_DIR/chaincode/shipment"
  build -t "wethaq-recovered-cc:$(get APP_TAG)" --build-arg NODE_IMAGE="$NODE_IMAGE" "$APP_DIR/chaincode/shipment"
  dc --profile tools build -q api web tools 2>&1 | tail -5
  load_volumes "$BACKUP"
  check "images and copies are ready" yes yes
  end_log
}

# ---- 3. the restored baseline ----------------------------------------------------------------------------------------------
restore_db() { # restore_db <folder> <dump file> <database>
  local r
  for r in wq_app wq_projector wq_forecast; do q "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$r') THEN CREATE ROLE $r NOLOGIN; END IF; END \$\$" >/dev/null; done
  [ "$3" = wethaq ] || dc exec -T postgres createdb -U wethaq "$3" </dev/null
  dc exec -T postgres pg_restore --exit-on-error --single-transaction --no-owner -U wethaq -d "$3" < "$1/$2"
}
check_ledger() { # check_ledger <height> <hash>
  local o i
  for o in 1 2; do i=$(info $o || true); check "peer0.org$o channel height" "$(echo "$i" | height)" "$1"; check "peer0.org$o last block hash" "$(echo "$i" | bhash)" "$2"; done
}
check_shipments() { # every confirmed shipment, read from the chaincode on both peers
  local n o same
  q "SELECT shipment_id||'|'||status FROM shipments WHERE ledger_state = 'confirmed' ORDER BY 1" > "$ENV_DIR/out/pg-shipments.txt"; n=$(grep -c . "$ENV_DIR/out/pg-shipments.txt")
  check "confirmed shipments in PostgreSQL" "$n" "$1"
  for o in 1 2; do
    cli $o sh -c 'while IFS="|" read -r id st; do printf "%s|" "$id"; peer chaincode query -C '$CHANNEL' -n '$CC' -c "{\"Args\":[\"ReadShipment\",\"$id\"]}" 2>/dev/null </dev/null | sed -n "s/.*\"status\":\"\([^\"]*\)\".*/\1/p" | grep . || echo; done' < "$ENV_DIR/out/pg-shipments.txt" > "$ENV_DIR/out/cc-shipments-$o.txt"
    same=$(LC_ALL=C comm -12 <(LC_ALL=C sort "$ENV_DIR/out/pg-shipments.txt") <(LC_ALL=C sort "$ENV_DIR/out/cc-shipments-$o.txt") | grep -c . || true)
    check "shipments whose state on peer0.org$o equals PostgreSQL" "$same" "$n"
  done
}
check_cas() {
  local c f home=/etc/hyperledger/fabric-ca-server
  for c in ca_org1:7054:org1 ca_org2:8054:org2 ca_orderer:9054:ordererOrg ca_org3:11054:org3 ca_org4:12054:org4; do
    f=${c#*:}; f=${f%%:*}
    check "${c%%:*} answers and can issue with its original key" "$(for _ in $(seq 1 30); do dc exec -T "${c%%:*}" sh -c "t=$home/tls-cert.pem; [ ${c##*:} = org3 ] || [ ${c##*:} = org4 ] || t=$home/ca-cert.pem; fabric-ca-client enroll -u https://admin:adminpw@localhost:$f --tls.certfiles \$t -M /tmp/check -H /tmp/check-home >/dev/null 2>&1 && cmp -s /tmp/check/cacerts/*.pem $home/ca-cert.pem && rm -rf /tmp/check /tmp/check-home && echo yes" </dev/null && break; sleep 1; done | tail -1)" yes
  done
}
cmd_baseline() {
  open_log 03-baseline "The restored original network and database, before any change"
  dc up -d orderer.example.com peer0.org1.example.com peer0.org2.example.com peer0org1_wethaq_ccaas peer0org2_wethaq_ccaas ca_org1 ca_org2 ca_orderer ca_org3 ca_org4 postgres >/dev/null 2>&1
  say "--- ledger"; check "orderer elected a Raft leader for the channel" "$(wait_fabric && echo yes || echo no)" yes
  check_ledger "$EXPECT_HEIGHT" "$EXPECT_HASH"
  check_blocks
  check "orderer serves its newest block" "$([ "$(cli 1 sh -c "peer channel fetch newest /tmp/b -c $CHANNEL $OARGS >/dev/null 2>&1; wc -c < /tmp/b" </dev/null | tail -1 | tr -d ' ')" -gt 0 ] 2>/dev/null && echo yes || echo no)" yes
  local d; d=$(committed); put POLICY_BEFORE "$(echo "$d" | field validation_parameter)"; put SEQUENCE_BEFORE "$(echo "$d" | field sequence)"
  say "INFO  committed chaincode: version $(echo "$d" | field version), sequence $(echo "$d" | field sequence), approvals $(echo "$d" | sed -n 's/.*"approvals":\({[^}]*}\).*/\1/p')"
  say "--- certificate authorities"; check_cas
  say "--- PostgreSQL"; wait_pg
  if [ ! -f "$ENV_DIR/.db-restored" ]; then   # "baseline" is never changed: the reference for every later comparison
    for d in baseline wethaq; do dc exec -T postgres dropdb -U wethaq --maintenance-db=postgres --if-exists --force $d </dev/null 2>/dev/null; done   # what an interrupted restore left
    dc exec -T postgres createdb -U wethaq --maintenance-db=postgres wethaq </dev/null
    restore_db "$BACKUP" "$DUMP" wethaq; restore_db "$BACKUP" "$DUMP" baseline; touch "$ENV_DIR/.db-restored"
  fi
  check "database restored (tables)" "$(q "SELECT count(*) > 40 FROM pg_tables WHERE schemaname = 'public'")" t
  check "projector checkpoint block" "$(checkpoint)" "$((EXPECT_HEIGHT-1))"
  check "ledger_state records" "$(q 'SELECT count(*) FROM ledger_state')" "$EXPECT_STATE_ROWS"
  say "INFO  last migration $(q 'SELECT max(name) FROM schema_migrations' 2>/dev/null || q 'SELECT count(*) FROM schema_migrations'); $(q "SELECT (SELECT count(*) FROM users)||' users, '||(SELECT count(*) FROM parts)||' parts, '||(SELECT count(*) FROM operations)||' operations, '||(SELECT count(*) FROM ledger_records)||' ledger records, '||(SELECT count(*) FROM purchase_needs)||' purchase needs'")"
  say "--- ledger against PostgreSQL"; check_shipments "$EXPECT_SHIPMENTS"
  record "original release: rebuild of ledger_state from every block (0 differences)" tools -w /work/old/wethaq-api tools tsx src/cli/rebuild.ts
  record "original release: invariants after every block (0 violations)" tools -w /work/old/wethaq-api tools tsx src/cli/blockcheck.ts
  check_ledger "$EXPECT_HEIGHT" "$EXPECT_HASH"
  check_others
  end_log
}

# ---- synchronized backup ----------------------------------------------------------------------------------------------------
backup_env() { # backup_env <name>: writers stopped, then the database and the ledgers of the same block
  local dir="$STATE/backups/$1" v h
  [ ! -e "$dir" ] || die "$dir exists already"
  mkdir -p "$dir"
  dc stop api forecast web >/dev/null 2>&1 || true
  h=$(info 1 | height); check "both peers and PostgreSQL are at the same block" "$h/$(info 2 | height)/$(($(checkpoint)+1))" "$h/$h/$h"
  dc exec -T postgres pg_dump -U wethaq -Fc wethaq </dev/null > "$dir/wethaq-db.dump"
  dc exec -T postgres pg_dump -U wethaq -Fc baseline </dev/null > "$dir/baseline-db.dump"
  dc stop peer0org1_wethaq_ccaas peer0org2_wethaq_ccaas peer0.org1.example.com peer0.org2.example.com >/dev/null 2>&1; dc stop orderer.example.com ca_org1 ca_org2 ca_orderer ca_org3 ca_org4 >/dev/null 2>&1
  for v in $VOLUMES; do docker run --rm --network none -v "${PROJECT}_${v%%:*}":/data:ro -v "$dir":/b "$PG_IMAGE" sh -c "tar czf /b/${v#*:}.tgz -C /data . && chown $(id -u):$(id -g) /b/${v#*:}.tgz"; done
  tar czf "$dir/materials-PRIVATE.tgz" -C "$ENV_DIR" organizations identities peercfg compose.env
  echo "block height $h, chaincode $(get CC_PACKAGE_ID), image $(get CC_IMAGE), application $(git -C "$APP_DIR" rev-parse HEAD), $(now)" > "$dir/ABOUT.txt"
  (cd "$dir" && sum *.tgz *.dump ABOUT.txt > SHA256SUMS)
  start_fabric
  check "archives and dumps can be read back" "$(for v in "$dir"/*.tgz; do tar tzf "$v" >/dev/null || echo bad; done; dc exec -T postgres pg_restore --list < "$dir/wethaq-db.dump" | grep -c 'TABLE DATA' | sed 's/^[1-9][0-9]*$/readable/')" readable
  say "Backup $1 at height $h (kept in ~/wethaq-recovered/backups; it holds private keys):"; tee -a "$LOG" < "$dir/SHA256SUMS"
}
start_fabric() { dc up -d orderer.example.com peer0.org1.example.com peer0.org2.example.com peer0org1_wethaq_ccaas peer0org2_wethaq_ccaas ca_org1 ca_org2 ca_orderer ca_org3 ca_org4 postgres >/dev/null 2>&1; wait_pg; wait_fabric || die "the orderer has no Raft leader"; }
start_all() { start_fabric; dc up -d api forecast web >/dev/null 2>&1; wait_api; }
cmd_backup1() { open_log 04-backup-of-the-baseline "Synchronized backup of the restored baseline, before the upgrade"; backup_env 1-restored-baseline; check_ledger "$EXPECT_HEIGHT" "$EXPECT_HASH"; end_log; }

# ---- 4. upgrade ---------------------------------------------------------------------------------------------------------------
LEGACY=docs/gp2/handover/F03_LEGACY_NEEDS.sql
legacy_needs() { dc exec -T postgres psql -U wethaq -d wethaq -At < "$APP_DIR/$LEGACY"; }
cmd_upgrade() {
  open_log 05-upgrade "Upgrade of the restored environment to $(git -C "$APP_DIR" rev-parse HEAD)"
  (cd "$STATE/backups/1-restored-baseline" && sum -c SHA256SUMS >/dev/null) || die "the baseline backup does not verify"
  local seq new label pkg d o a
  seq=$(committed | field sequence); new=$(($(get SEQUENCE_BEFORE)+1)); label="${CC}_$NEW_VERSION"
  if [ "$seq" = "$(get SEQUENCE_BEFORE)" ]; then
    say "--- before"; check "operations without a final result" "$(q 'SELECT count(*) FROM operations WHERE resolved_at IS NULL')" 0
    check "results not applied to the read model" "$(q "SELECT count(*) FROM operations WHERE state IN ('committed','rejected') AND projection_status <> 'applied'")" 0
    check "operations to reconcile" "$(q "SELECT count(*) FROM operations WHERE state IN ('unknown','needs_reconciliation','failed')")" 0
    [ $FAILS -eq 0 ] || die "unfinished operations must be settled before the upgrade"
    legacy_needs > "$ENV_DIR/out/legacy-needs-before.txt"
    say "--- database"; record "migrations" tools -w /work/app/wethaq-api tools tsx src/cli/migrate.ts
    say "--- chaincode $NEW_VERSION, sequence $new"
    tools -w /work/out tools sh -c "rm -rf pkg && mkdir pkg && cd pkg && printf '{\"address\":\"{{.peername}}_${CC}_ccaas:9999\",\"dial_timeout\":\"10s\",\"tls_required\":false}' > connection.json && printf '{\"type\":\"ccaas\",\"label\":\"$label\"}' > metadata.json && tar czf code.tar.gz connection.json && tar czf ../$label.tar.gz metadata.json code.tar.gz"
    pkg=$(cli 1 peer lifecycle chaincode calculatepackageid "/out/$label.tar.gz" </dev/null | tr -d '\r\n'); say "INFO  package $pkg"
    for o in 1 2; do cli $o peer lifecycle chaincode install "/out/$label.tar.gz" </dev/null >/dev/null 2>&1 || true
      check "installed on peer0.org$o" "$(cli $o peer lifecycle chaincode queryinstalled </dev/null 2>/dev/null | grep -c "$pkg")" 1; done
    for o in 1 2; do cli $o peer lifecycle chaincode approveformyorg $OARGS --channelID $CHANNEL --name $CC --version "$NEW_VERSION" --package-id "$pkg" --sequence "$new" --signature-policy "$CC_POLICY" </dev/null >/dev/null 2>"$ENV_DIR/out/approve$o.log" || { tail -2 "$ENV_DIR/out/approve$o.log"; die "Org${o}MSP approval failed"; }; done
    a=$(cli 1 peer lifecycle chaincode checkcommitreadiness --channelID $CHANNEL --name $CC --version "$NEW_VERSION" --sequence "$new" --signature-policy "$CC_POLICY" --output json </dev/null | tr -d ' \n\t'); say "INFO  readiness $a"
    check "approved by the Org1 and Org2 admins" "$(echo "$a" | grep -c '"Org1MSP":true,"Org2MSP":true')" 1
    a="/o/peerOrganizations/org"; cli 1 peer lifecycle chaincode commit $OARGS --channelID $CHANNEL --name $CC --version "$NEW_VERSION" --sequence "$new" --signature-policy "$CC_POLICY" \
      --peerAddresses peer0.org1.example.com:7051 --tlsRootCertFiles "${a}1.example.com/peers/peer0.org1.example.com/tls/ca.crt" --peerAddresses peer0.org2.example.com:9051 --tlsRootCertFiles "${a}2.example.com/peers/peer0.org2.example.com/tls/ca.crt" </dev/null >/dev/null 2>"$ENV_DIR/out/commit.log" || { tail -2 "$ENV_DIR/out/commit.log"; die "commit failed"; }
    put CC_PACKAGE_ID "$pkg"; put CC_IMAGE "wethaq-recovered-cc:$(get APP_TAG)"
  else say "INFO  sequence $seq is committed already; continuing after the commit"; fi
  dc up -d peer0org1_wethaq_ccaas peer0org2_wethaq_ccaas >/dev/null 2>&1
  d=$(committed); check "committed version and sequence" "$(echo "$d" | field version) $(echo "$d" | field sequence)" "$NEW_VERSION $new"
  check "endorsement policy is the original one ($CC_POLICY)" "$(echo "$d" | field validation_parameter)" "$(get POLICY_BEFORE)"
  say "--- accounts (F-01: portal-only demonstration accounts lose the original screens' role)"
  record "GP2 demonstration account isolation" tools -w /work/app/wethaq-api tools tsx src/cli/isolate-gp2-demo-accounts.ts --apply --rollback-file /work/out/isolation-rollback.sql
  say "--- after"; start_all; check "the projector reached the last block" "$(wait_projector && echo yes || echo no)" yes
  local h; h=$(info 1 | height); check "height: the original blocks plus two approvals and one commit" "$h" "$((EXPECT_HEIGHT+3))"
  check "both peers have the same last block" "$(info 1 | bhash)" "$(info 2 | bhash)"
  check_blocks
  legacy_needs > "$ENV_DIR/out/legacy-needs-after.txt"; check "open needs raised before the upgrade are unchanged ($(grep -c . "$ENV_DIR/out/legacy-needs-after.txt" || true))" "$(cat "$ENV_DIR/out/legacy-needs-after.txt")" "$(cat "$ENV_DIR/out/legacy-needs-before.txt")"
  record "every original database row is preserved" tools -w /work/kit tools node history.mjs strict
  record "approved release: rebuild of ledger_state from every block (0 differences)" tools -w /work/app/wethaq-api tools tsx src/cli/rebuild.ts
  record "approved release: invariants after every block (0 violations)" tools -w /work/app/wethaq-api tools tsx src/cli/blockcheck.ts
  check_shipments "$EXPECT_SHIPMENTS"
  end_log
}

# ---- 5. the complete application ------------------------------------------------------------------------------------------------
check_services() { local s n=0; for s in $(dc config --services | grep -v '^tools$'); do n=$((n+1)); [ "$(docker inspect -f '{{.State.Running}}' "$(dc ps -q "$s")" 2>/dev/null)" = true ] || check "service $s" stopped running; done; check "services running" "$(dc ps --status running -q | grep -c .)" "$n"; dc ps --format 'table {{.Service}}\t{{.Status}}' | tee -a "$LOG"; }
cmd_app() {
  open_log 06-application "The complete application: services, dashboard, sign-in and portals"
  start_all; check_services; check_cas
  record "dashboard and portals" tools -w /work/kit tools node portals.mjs
  end_log
}
cmd_backup2() { open_log 07-backup-after-the-upgrade "Synchronized backup of the upgraded environment, before any new operation"; backup_env 2-upgraded; start_all; check_ledger "$(info 1 | height)" "$(info 2 | bhash)"; end_log; }

# ---- 6. evaluation on a temporary clone ------------------------------------------------------------------------------------------
clone_up() {
  local from="$STATE/backups/${CLONE_FROM:-2-upgraded}"; use $MAIN; dc stop >/dev/null 2>&1    # nothing else of this project uses the machine while it is measured
  use $EVAL; [ ! -e "$ENV_DIR" ] || die "the evaluation clone exists: remove it with recover.sh discard-clone"
  (cd "$from" && sum -c SHA256SUMS >/dev/null) || die "the backup does not verify"
  mkdir -p "$ENV_DIR/out"; tar xzf "$from/materials-PRIVATE.tgz" -C "$ENV_DIR"
  put ENV_DIR "$ENV_DIR"; put PROJECT "$EVAL"; put WEB_PORT "$(free_port 8280)"; put API_PORT "$(free_port 4200)"; put JWT_SECRET "$(openssl rand -hex 32)"
  load_volumes "$from"; start_fabric; restore_db "$from" wethaq-db.dump wethaq; restore_db "$from" baseline-db.dump baseline; start_all
}
clone_down() { use $EVAL; [ -f "$CONF" ] || return 0; dc --profile tools down -v --remove-orphans >/dev/null 2>&1; case "$ENV_DIR" in "$STATE/$CLONE") rm -rf "$ENV_DIR" ;; esac; use $MAIN; }
summary() { if grep -q '"verdict": {' "$1"; then echo "targets met: $(sed -n '/"verdict": {/,$p' "$1" | grep -c ': true'), not met: $(sed -n '/"verdict": {/,$p' "$1" | grep ': false' | cut -d'"' -f2 | paste -sd';' - | sed 's/^$/none/')"
  elif grep -q 'x10 concurrent' "$1"; then grep -E 'x10 concurrent.*[{] n:' "$1" | sed 's/^[0-9:.]* //' | paste -s -d';' -
  elif grep -q '"ok": true' "$1"; then echo "$(grep -c '"ok": true' "$1") PASS, $(grep -c '"ok": false' "$1" || true) FAIL"; else grep -vE '^(exit=|#)' "$1" | grep -E 'PASS|FAIL|passed|target|differences|violations' | tail -1 | cut -c1-160; fi; }
run_one() { # run_one <evidence name> <title> <command...>: its own file, one line in this log
  local f="$EV/$1.txt" title="$2" code; shift 2; { echo "# $title"; echo "# $(now), application $(git -C "$APP_DIR" rev-parse HEAD), on the evaluation clone of the recovered network"; } > "$f"
  if "$@" 2>&1 | clean >> "$f"; then code=0; else code=1; fi; echo "exit=$code" >> "$f"
  say "$([ $code = 0 ] && echo "${DONE:-PASS}" || echo FAIL)  $title ($(basename "$f")): $(summary "$f")"; [ $code = 0 ] || FAILS=$((FAILS+1)); sleep "${PAUSE:-61}"; }
cmd_evaluate() {
  open_log 08-evaluation-clone "Evaluation on a temporary clone restored from the backup of the upgraded environment"
  local h k T="tools -w /work/app/wethaq-api"
  clone_up
  h=$(info 1 | height); check "the clone starts at the upgraded height" "$h" "$((EXPECT_HEIGHT+3))"; check_blocks
  say "INFO  machine: $(docker info --format '{{.NCPU}} CPUs, {{.MemTotal}} bytes of memory for Docker, {{.OperatingSystem}}'); other running containers: $(docker ps --format '{{.Names}}' | grep -vc "^$EVAL")"
  run_one 08a-f03-separation-of-duties "F-03 separation of duties, all cases" $T tools node ../evaluation/upgrade/f03-fabric-checks.mjs SP-021
  run_one 08b-f02-request-history "F-02 request history read from Fabric" $T tools node ../evaluation/f02/probe-history.mjs
  dc stop forecast >/dev/null 2>&1       # the scenario runs the forecast service itself
  run_one 08c-a-to-z-acceptance "Acceptance scenario S0..S15 with its invariants" $T tools node ../evaluation/gf/gf-az.mjs "${AZ_PART:-P-1042}"
  dc up -d forecast >/dev/null 2>&1
  PAUSE=0 run_one 08d-read-after-write "Read after write, 100 consecutive ledger writes" tools -w /work/kit tools node live-checks.mjs read-after-write 100
  sleep "${PAUSE:-61}"
  say "--- NFR-03: at least 100 operations of each main type one at a time, then 10 at once; writes p95 <= 2,000 ms, reads p95 <= 500 ms"
  # Its last five checks call the demonstration tool, which production mode keeps off: development mode for this script only.
  put API_NODE_ENV development; dc up -d api >/dev/null 2>&1; wait_api
  run_one 08e-nfr-original-screens "Original workflow, 10 runs and 20 concurrent (npm run nfr)" $T tools tsx src/cli/nfr.ts
  put API_NODE_ENV production; dc up -d api >/dev/null 2>&1; wait_api
  DONE="MEASURED" run_one 08f-nfr03-main "NFR-03: requests, approvals, reads; 100 each, then 10 concurrent" $T tools node ../evaluation/gf/gf-nfr03.mjs SP-041 100
  DONE="MEASURED" run_one 08g-nfr03-dispatch-receipt "NFR-03: dispatch and unit receipt, 10 concurrent" $T tools node ../evaluation/gf/gf-nfr03-conc2.mjs P-2101
  DONE="MEASURED" run_one 08h-nfr03-receive-supply "NFR-03: supplier receipt, 10 concurrent" $T tools node ../evaluation/gf/gf-nfr03-receive-supply.mjs P-2102
  say "--- the clone after all of it"; check "the projector reached the last block" "$(wait_projector && echo yes || echo no)" yes
  record "rebuild of ledger_state from every block (0 differences)" $T tools tsx src/cli/rebuild.ts
  record "invariants after every block (0 violations)" $T tools tsx src/cli/blockcheck.ts
  record "the original rows are still there" tools -w /work/kit tools node history.mjs
  check_blocks; say "INFO  height $(info 1 | height)"
  # Last, because this demand is written to PostgreSQL only: it is on no ledger.
  PAUSE=0 run_one 08i-forecast-synthetic-demand "Forecast from 12 months of synthetic demand (loaded on the clone only)" forecast_synthetic
  clone_down; start_all; say "INFO  the clone was removed; the recovered environment is running again"; check_others
  end_log
}

# ---- the orderer's batch timeout (NFR-03): a trial on a temporary clone, and the change itself -----------------------------------
channel_config() { # channel_config <file>: the current channel configuration as JSON in $ENV_DIR/out
  orderer_admin "peer channel fetch config /out/c.pb $OARGS -c $CHANNEL >/dev/null 2>&1 && configtxlator proto_decode --input /out/c.pb --type common.Block | jq -S .data.data[0].payload.data.config > /out/$1"; }
orderer_admin() { # a command of the Fabric tools as the orderer organization's administrator, inside the isolated network
  docker run --rm -i --network "${PROJECT}_fabric" -v "$ENV_DIR/organizations":/o:ro -v "$ENV_DIR/peercfg":/etc/hyperledger/peercfg:ro -v "$ENV_DIR/out":/out -e FABRIC_CFG_PATH=/etc/hyperledger/peercfg \
    -e FABRIC_LOGGING_SPEC=ERROR -e CORE_PEER_TLS_ENABLED=true -e CORE_PEER_LOCALMSPID=OrdererMSP -e CORE_PEER_MSPCONFIGPATH=/o/ordererOrganizations/example.com/users/Admin@example.com/msp \
    "hyperledger/fabric-tools:$FABRIC_VERSION" bash -c "set -eo pipefail; $1" </dev/null; }
batch_timeout() { channel_config now.json && sed -n 's/.*"timeout": "\([0-9a-z]*\)".*/\1/p' "$ENV_DIR/out/now.json" | head -1; }
block_count() { channel_config now.json && sed -n 's/.*"max_message_count": \([0-9]*\).*/\1/p' "$ENV_DIR/out/now.json" | head -1; }
set_batch_timeout() { set_orderer_value BatchTimeout timeout "\"$1\""; check "BatchTimeout" "$(batch_timeout)" "$1"; }
set_block_count() { set_orderer_value BatchSize max_message_count "$1"; check "transactions per block, at most" "$(block_count)" "$1"; }
set_orderer_value() { # set_orderer_value <group> <key> <JSON value>: one signed channel configuration update that changes this value and nothing else
  local h skip="\"$2\""; h=$(info 1 | height); channel_config before.json
  printf '%s' ".channel_group.groups.Orderer.values.$1.value.$2=$3" > "$ENV_DIR/out/change.jq"
  orderer_admin "cd /out; jq -S -f change.jq before.json > wanted.json
    for f in before wanted; do configtxlator proto_encode --input \$f.json --type common.Config --output \$f.pb; done
    configtxlator compute_update --channel_id $CHANNEL --original before.pb --updated wanted.pb --output u.pb
    configtxlator proto_decode --input u.pb --type common.ConfigUpdate | jq '{payload:{header:{channel_header:{channel_id:\"$CHANNEL\",type:2}},data:{config_update:.}}}' > e.json
    configtxlator proto_encode --input e.json --type common.Envelope --output e.pb
    peer channel update -f e.pb -c $CHANNEL $OARGS" >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do [ "$(info 1 | height)/$(info 2 | height)" = "$((h+1))/$((h+1))" ] && break; sleep 1; done
  check "the configuration update is one new block on both peers" "$(info 1 | height)/$(info 2 | height)" "$((h+1))/$((h+1))"
  channel_config now.json
  check "nothing else in the channel configuration changed" "$(diff <(grep -v -e "$skip" -e '"version"' -e '"sequence"' "$ENV_DIR/out/before.json") <(grep -v -e "$skip" -e '"version"' -e '"sequence"' "$ENV_DIR/out/now.json") | grep -c '^[<>]' || true)" 0
  check "endorsement policy is the original one ($CC_POLICY)" "$(committed | field validation_parameter)" "$(get POLICY_BEFORE)"
}
p95s() { grep -hE '^[0-9:.]+ .*[{] n:' "$1" | sed 's/^[0-9:.]* //'; }
cmd_trial() { # cmd_trial <timeout> <repetitions>
  open_log 11-batch-timeout-trial "NFR-03 with BatchTimeout $1, $2 repetitions, on a temporary clone (the same backup as the 500 ms evaluation)"
  local T="tools -w /work/app/wethaq-api" k f h
  [ ! -e "$STATE/$CLONE" ] || die "the evaluation clone exists: remove it with recover.sh discard-clone"
  clone_up; dc stop forecast >/dev/null 2>&1
  h=$(info 1 | height); say "INFO  the clone starts at height $h with BatchTimeout $(batch_timeout); machine: $(docker info --format '{{.NCPU}} CPUs, {{.MemTotal}} bytes of memory for Docker'); other running containers: $(docker ps --format '{{.Names}}' | grep -vc "^$EVAL")"
  set_batch_timeout "$1"
  for k in $(seq 1 "$2"); do
    q "INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized) VALUES ('P-31$k', 'NFR-03 trial part (synthetic)', 'Smooth', 'Standard', 'units', false)" >/dev/null
    DONE=MEASURED PAUSE="${PAUSE:-20}" run_one "11-run$k-a-main" "Run $k: requests, approvals, reads; 100 each, then 10 concurrent" $T tools node ../evaluation/gf/gf-nfr03.mjs "P-31$k" 100
    DONE=MEASURED PAUSE="${PAUSE:-20}" run_one "11-run$k-b-receive-supply" "Run $k: supplier receipt, 10 concurrent" $T tools node ../evaluation/gf/gf-nfr03-receive-supply.mjs "P-32$k"
    DONE=MEASURED PAUSE="${PAUSE:-40}" run_one "11-run$k-c-dispatch-receipt" "Run $k: dispatch and unit receipt, 10 concurrent" $T tools node ../evaluation/gf/gf-nfr03-conc2.mjs "P-33$k"
    DONE=MEASURED PAUSE="${PAUSE:-50}" run_one "11-run$k-d-throughput" "Run $k: throughput and double-allocation check on one stock key" $T -e "NETWORK=BatchTimeout $1" tools node ../evaluation/gf/nfr03-batch-experiment.mjs "P-34$k" 10 30
  done
  say "--- every measured group (milliseconds)"; for f in "$EV"/11-run*.txt; do case "$f" in (*earlier*) continue ;; esac; p95s "$f" | sed "s/^/$(basename "$f" | cut -d- -f2)  /"; done | tee -a "$LOG"
  local writes; writes=$(for f in "$EV"/11-run*-[abcd]-*.txt; do case "$f" in (*earlier*) continue ;; esac; p95s "$f" | grep -v '^GET'; done | sed 's/.*p95: \([0-9]*\).*/\1/')
  check "groups of writes measured" "$(echo "$writes" | grep -c .)" "$((12*$2))"
  say "$([ "$(echo "$writes" | sort -n | tail -1)" -le 2000 ] && echo "TARGET MET     " || echo "TARGET NOT MET ") writes p95 <= 2,000 ms in every group: $(echo "$writes" | awk '$1<=2000' | grep -c . || true) of $(echo "$writes" | grep -c .), highest p95 $(echo "$writes" | sort -n | tail -1) ms"
  check "failed operations" "$(cat "$EV"/11-run[0-9]-*.txt | grep -cE '"(http|rule)":' || true)" 0
  check "runs without double allocation (reserved = approved, within stock)" "$(cat "$EV"/11-run[0-9]-d-*.txt | grep -cE '"(reservedEqualsApproved|reservedWithinOnHand)": true')" "$((2*$2))"
  say "--- the clone after all of it"
  run_one 11-z-acceptance "Acceptance scenario S0..S15 at BatchTimeout $1" $T tools node ../evaluation/gf/gf-az.mjs "${AZ_PART:-P-1042}"
  check "the projector reached the last block" "$(wait_projector && echo yes || echo no)" yes
  check "both peers have the same last block" "$(info 1 | bhash)" "$(info 2 | bhash)"
  record "rebuild of ledger_state from every block (0 differences)" $T tools tsx src/cli/rebuild.ts
  record "invariants after every block (0 violations)" $T tools tsx src/cli/blockcheck.ts
  record "the original rows are still there" tools -w /work/kit tools node history.mjs
  check_blocks; clone_down; start_all; say "INFO  the clone was removed; the recovered environment is running again, BatchTimeout $(batch_timeout)"; check_others
  end_log
}
cmd_set_timeout() {
  open_log 12-batch-timeout-change "BatchTimeout $1 on the recovered network"
  say "INFO  BatchTimeout before: $(batch_timeout)"; backup_env "4-before-batch-timeout-$1"; start_all; set_batch_timeout "$1"
  check "the projector reached the last block" "$(wait_projector && echo yes || echo no)" yes; check_blocks
  record "the original rows are still there" tools -w /work/kit tools node history.mjs
  end_log
}
cmd_set_block() {
  open_log 13-block-count-change "At most $1 transaction(s) per block on the recovered network"
  local was; was=$(block_count); say "INFO  transactions per block, at most: $was, BatchTimeout $(batch_timeout)"; [ "$was" != "$1" ] || die "it is set already; nothing was changed"
  start_fabric; backup_env "before-block-count-$1-$(date +%m%d-%H%M)"; [ $FAILS -eq 0 ] || die "the backup is not good: recover.sh start"
  start_all; set_block_count "$1"
  check "the projector reached the last block" "$(wait_projector && echo yes || echo no)" yes; check_blocks; check_services
  record "the original rows are still there" tools -w /work/kit tools node history.mjs
  record "rebuild of ledger_state from every block (0 differences)" tools -w /work/app/wethaq-api tools tsx src/cli/rebuild.ts
  say "INFO  back: recover.sh set-block-count $was"; end_log
}
forecast_synthetic() {
  dc exec -T postgres psql -U wethaq -d wethaq -v ON_ERROR_STOP=1 < "$APP_DIR/demo-env/fixtures/historical-demand.sql" | tail -4
  tools -w /work/kit tools node live-checks.mjs forecast synthetic
}

# ---- 7. acceptance on the recovered environment itself ----------------------------------------------------------------------------
cmd_accept() {
  open_log 09-acceptance "The A-to-Z workflow, F-02, F-03 and a forecast on the recovered environment itself"
  say "These operations are permanent records on the recovered ledger, labelled as acceptance checks in their reasons."
  local before; before=$(info 1 | height); start_all
  record "A-to-Z workflow (S0..S16)" tools -w /work/app tools node demo-env/fixtures/az-local.mjs; sleep "${PAUSE:-61}"
  record "F-02: histories of the original requests, read from Fabric" tools -w /work/kit tools node live-checks.mjs original-history
  record "F-03: automatic need, decision and order" tools -w /work/kit tools node live-checks.mjs f03 SP-022
  record "read after write" tools -w /work/kit tools node live-checks.mjs read-after-write 10; sleep "${PAUSE:-61}"
  record "forecast run" tools -w /work/kit tools node live-checks.mjs forecast
  check "the projector reached the last block" "$(wait_projector && echo yes || echo no)" yes
  record "rebuild of ledger_state from every block (0 differences)" tools -w /work/app/wethaq-api tools tsx src/cli/rebuild.ts
  record "invariants after every block (0 violations)" tools -w /work/app/wethaq-api tools tsx src/cli/blockcheck.ts
  say "INFO  height $before before, $(info 1 | height) after"
  end_log
}
cmd_final() {
  open_log 10-final "Final state of the recovered environment"
  local h x; h=$(info 1 | height); x=$(info 1 | bhash)
  backup_env 3-accepted; start_all
  say "--- after a complete stop and start"; check_ledger "$h" "$x"; check_blocks; check_services
  record "the original rows are still there" tools -w /work/kit tools node history.mjs
  record "dashboard and portals" tools -w /work/kit tools node portals.mjs
  say "--- the originals and the other environments"; check_originals; check_others
  say "INFO  dashboard http://localhost:$(get WEB_PORT), API http://localhost:$(get API_PORT)"
  end_log
}

# ---- commands ----------------------------------------------------------------------------------------------------------------------
STEPS="manifest prepare baseline backup1 upgrade app backup2 evaluate accept final"
step() { [ ! -f "$STATE/.done-$1" ] || { echo "== $1: done already"; return 0; }; echo "== $1 ($(date '+%H:%M'))"; "cmd_$1"; touch "$STATE/.done-$1"; }
for t in docker git tar curl openssl; do command -v $t >/dev/null || { echo "$t is not installed." >&2; exit 1; }; done
docker info >/dev/null 2>&1 || { echo "Docker is not running." >&2; exit 1; }
mkdir -p "$STATE" "$EV" "$STATE/integrity" "$STATE/backups"
case "${1:-}" in
  all) for s in $STEPS; do step "$s"; done; echo "Finished. Evidence (no keys or passwords): $EV" ;;
  manifest|prepare|baseline|backup1|upgrade|app|backup2|evaluate|accept|final) step "$1" ;;
  start) start_all; echo "Dashboard: http://localhost:$(get WEB_PORT)" ;;
  stop) dc stop ;;
  status) dc ps -a; for o in 1 2; do echo "peer0.org$o height $(info $o | height)"; done; echo "projector at block $(checkpoint)" ;;
  backup) [ -n "${2:-}" ] || { echo "Usage: recover.sh backup <name>" >&2; exit 2; }; open_log "backup-$2" "Synchronized backup $2"; backup_env "$2"; start_all; end_log ;;
  psql) dc exec postgres psql -U wethaq -d wethaq ;;
  peer) o=$2; shift 2; cli "$o" peer "$@" </dev/null ;;
  trial-batch-timeout) cmd_trial "${2:-100ms}" "${3:-3}" ;;
  set-batch-timeout) [ -n "${2:-}" ] || { echo "Usage: recover.sh set-batch-timeout <100ms|500ms>" >&2; exit 2; }; cmd_set_timeout "$2" ;;
  set-block-count) case "${2:-}" in 1|10) cmd_set_block "$2" ;; *) echo "Usage: recover.sh set-block-count <1|10>" >&2; exit 2 ;; esac ;;
  record-others) [ -n "${2:-}" ] || { echo 'Usage: recover.sh record-others "<what restarted them>"' >&2; exit 2; }; cmd_record_others "$2" ;;
  discard-clone) clone_down; start_all ;;
  discard) # only a recovery that was never accepted
    [ ! -f "$STATE/.done-accept" ] || { echo "This environment has been accepted; it is not removed by this command." >&2; exit 1; }
    [ "${2:-}" = --yes ] || { echo "This removes the copies (containers, volumes and env folder), not the originals or the backups. Repeat with --yes." >&2; exit 1; }
    clone_down; use $MAIN; if [ -f "$CONF" ]; then dc --profile tools down -v --remove-orphans; fi; rm -rf "$STATE/env"
    for s in prepare baseline upgrade app backup2 evaluate final; do rm -f "$STATE/.done-$s"; done
    for b in 2-upgraded 3-accepted; do [ ! -d "$STATE/backups/$b" ] || mv "$STATE/backups/$b" "$STATE/backups/discarded-$(date +%m%d%H%M%S)-$b"; done ;;
  *) sed -n '2,27p' "$0"; exit 2 ;;
esac
