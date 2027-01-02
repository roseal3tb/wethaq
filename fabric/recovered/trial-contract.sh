#!/usr/bin/env bash
# A trial of upgrade-contract.sh on a temporary copy. The recovered environment is stopped while the copy runs and is
# started again, unchanged, at the end.
#
#   ./trial-contract.sh up <commit> <version>   backup, copy restored from it, migrations, contract, application, checks.
#                                               The copy stays open (http://localhost:<WEB_PORT of trial/compose.env>)
#   ./trial-contract.sh prepare <nn>            session data number <nn> on the copy, never on the environment itself
#   ./trial-contract.sh measure <label>         writes and reads on the copy, sequential and 10 at a time (NFR-03, p95)
#   ./trial-contract.sh blocks <1|10>           transactions per block, at most, on the copy
#   ./trial-contract.sh content                 stored texts, serial numbers and forecast runs against the ledger (reads only).
#                                               Differences are reported, not repaired: an old network can hold direct writes
#   ./trial-contract.sh restart-peer            stops and starts peer0.org2 of the copy: writes return and nothing is lost
#   ./trial-contract.sh down                    last checks, the copy is removed, the environment is running as before
set -euo pipefail
KIT="$(cd "${KIT:-$(dirname "$0")}" && pwd)"; MODE="${1:-}"
case "$MODE" in up) [ -n "${3:-}" ] ;; prepare|measure|blocks) [ -n "${2:-}" ] ;; down|content|restart-peer) true ;; *) false ;; esac || { sed -n '2,13p' "$0"; exit 2; }
export CLONE="${CLONE:-trial}"; case "$CLONE" in trial*) ;; *) echo "The copy's name begins with trial." >&2; exit 2 ;; esac
F=$(mktemp); { sed '/^# ---- commands/,$d' "$KIT/recover.sh"; sed -n '/^images()/,/^checkout()/p' "$KIT/upgrade-contract.sh"; } > "$F"; . "$F"; rm -f "$F"; KIT_DIR="$KIT"
docker info >/dev/null 2>&1 || { echo "Docker is not running." >&2; exit 1; }
RUN="$STATE/trial-contract.env"      # the code the environment itself runs; no secret in it
T="tools -w /work/app/wethaq-api tools"

up() { # up <commit> <version>
  local old new tag seq h pkg o label name
  [ ! -e "$STATE/$CLONE" ] || die "a copy exists already: trial-contract.sh down"
  old=$(git -C "$APP_DIR" rev-parse HEAD); git -C "$APP_DIR" fetch -q origin main; new=$(git -C "$APP_DIR" rev-parse --verify "$1^{commit}"); tag=$(git -C "$APP_DIR" rev-parse --short "$new"); label="${CC}_$2"
  open_log "17-contract-trial-$tag" "Trial of the upgrade $old to $new, contract $2, on a temporary copy"
  check "the commit is on the repository's main branch" "$(git -C "$APP_DIR" merge-base --is-ancestor "$new" origin/main && echo yes || echo no)" yes
  check "the working copy has no local changes" "$(git -C "$APP_DIR" status --porcelain --untracked-files=no | grep -c . || true)" 0; [ $FAILS -eq 0 ] || die "nothing was changed"
  start_fabric; check "the projector is at the last block" "$(wait_projector && echo yes || echo no)" yes
  check "operations without a final result" "$(q 'SELECT count(*) FROM operations WHERE resolved_at IS NULL')" 0; [ $FAILS -eq 0 ] || die "nothing was changed"
  name="trial-$tag-$(date +%m%d-%H%M)"; printf 'OLD=%s\nNAME=%s\n' "$old" "$name" > "$RUN"
  others > "$STATE/others.update-before"; backup_env "$name"; [ $FAILS -eq 0 ] || die "the backup is not good: recover.sh start"
  say "--- the copy"; CLONE_FROM="$name" clone_up; wait_projector || die "the copy did not catch up"
  h=$(info 1 | height); seq=$(committed | field sequence); say "INFO  the copy is at height $h, contract $(committed | field version), sequence $seq"
  dc stop api forecast web >/dev/null 2>&1; (umask 022; git -C "$APP_DIR" checkout -q --detach "$new"); put APP_TAG "$tag"
  images "$tag" || { docker build -q --network "$(get BUILD_NETWORK)" -t "wethaq-recovered-cc:$tag" --build-arg NODE_IMAGE="$(get NODE_IMAGE)" "$APP_DIR/chaincode/shipment" >/dev/null; dc --profile tools build -q api web tools 2>&1 | tail -5; }
  check "images of $tag" "$(images "$tag" && echo ready || echo missing)" ready; [ $FAILS -eq 0 ] || die "trial-contract.sh down"
  record "migrations" $T tsx src/cli/migrate.ts
  tools -w /work/out tools sh -c "rm -rf pkg && mkdir pkg && cd pkg && printf '{\"address\":\"{{.peername}}_${CC}_ccaas:9999\",\"dial_timeout\":\"10s\",\"tls_required\":false}' > connection.json && printf '{\"type\":\"ccaas\",\"label\":\"$label\"}' > metadata.json && tar czf code.tar.gz connection.json && tar czf ../$label.tar.gz metadata.json code.tar.gz"
  pkg=$(cli 1 peer lifecycle chaincode calculatepackageid "/out/$label.tar.gz" </dev/null | tr -d '\r\n')
  for o in 1 2; do cli $o peer lifecycle chaincode install "/out/$label.tar.gz" </dev/null >/dev/null 2>&1 || true; check "installed on peer0.org$o of the copy" "$(cli $o peer lifecycle chaincode queryinstalled </dev/null 2>/dev/null | grep -c "$pkg")" 1; done
  [ $FAILS -eq 0 ] || die "trial-contract.sh down"
  approve_and_commit "$2" "$pkg" "$((seq+1))"; put CC_PACKAGE_ID "$pkg"; put CC_IMAGE "wethaq-recovered-cc:$tag"
  after "$2" "$((seq+1))" "$tag"; check "height: the blocks before plus two approvals and one commit" "$(info 1 | height)" "$((h+3))"
  say "INFO  the copy: http://localhost:$(get WEB_PORT), API port $(get API_PORT)"; end_log
}
prepare() { on_copy
  local o; o=$(sed -n "s/^DEMO_PASSWORD='\(.*\)'\$/\1/p" "$CONF"); PASS="$o" API=http://api:4000 tools -e PASS -e API -w /work/app/wethaq-api tools node ../evaluation/gf/e04-prep.mjs "$1"; }
on_copy() { use $EVAL; [ -f "$CONF" ] || { echo "No copy is open." >&2; exit 1; }; }
measure() { # measure <label>: the scripts of recover.sh trial-batch-timeout, once; new synthetic parts on every call
  on_copy; local n k w f; n=$(find "$ENV_DIR/out" -name "measured-*" | wc -l | tr -d ' '); : > "$ENV_DIR/out/measured-$1"; k=$((n+1)); f="17-measure-$1"
  for w in a b c d; do [ ! -f "$EV/$f-$w.txt" ] || mv "$EV/$f-$w.txt" "$EV/$f-$w.before-$(date +%Y%m%d-%H%M%S).txt"; done # an earlier trial's details stay
  open_log "$f" "NFR-03 on the copy, $1: at most $(block_count) transaction(s) per block, BatchTimeout $(batch_timeout)"
  say "INFO  machine: $(docker info --format '{{.NCPU}} CPUs, {{.MemTotal}} bytes of memory for Docker'); application $(get APP_TAG), contract $(committed | field version)"; dc stop forecast >/dev/null 2>&1
  q "INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized) VALUES ('P-41$k', 'NFR-03 trial part (synthetic)', 'Smooth', 'Standard', 'units', false)" >/dev/null
  DONE=MEASURED PAUSE=20 run_one "$f-a" "requests, approvals, reads; 100 each, then 10 concurrent" $T node ../evaluation/gf/gf-nfr03.mjs "P-41$k" 100
  DONE=MEASURED PAUSE=20 run_one "$f-b" "supplier receipt, 10 concurrent" $T node ../evaluation/gf/gf-nfr03-receive-supply.mjs "P-42$k"
  DONE=MEASURED PAUSE=40 run_one "$f-c" "dispatch and unit receipt, 10 concurrent" $T node ../evaluation/gf/gf-nfr03-conc2.mjs "P-43$k"
  DONE=MEASURED PAUSE=20 run_one "$f-d" "throughput on one stock key" tools -w /work/app/wethaq-api -e "NETWORK=$1" tools node ../evaluation/gf/nfr03-batch-experiment.mjs "P-44$k" 10 30
  for w in a b c d; do p95s "$EV/$f-$w.txt"; done | tee -a "$LOG"
  w=$(cat "$EV/$f"-[abcd].txt | grep -hE '^[0-9:.]+ .*[{] n:' | sed 's/^[0-9:.]* //' | grep -v '^GET' | sed 's/.*p95: \([0-9]*\).*/\1/')
  say "INFO  writes with p95 <= 2,000 ms: $(echo "$w" | awk '$1<=2000' | grep -c . || true) of $(echo "$w" | grep -c .), highest p95 $(echo "$w" | sort -n | tail -1) ms"
  dc up -d forecast >/dev/null 2>&1; end_log
}
blocks() { on_copy; open_log "17-blocks-$1" "At most $1 transaction(s) per block on the copy"; set_block_count "$1"; check "the projector reached the last block" "$(wait_projector && echo yes || echo no)" yes; end_log; }
content() { on_copy; open_log "17-content" "Content check of the copy (WA-68)"; say "INFO  exit code 1 means differences: read them one by one"; $T tsx src/cli/contentcheck.ts 2>&1 | clean | tee -a "$LOG" || true; end_log; }
# The API may take 5 seconds, its own limit for a question to a peer, before it answers 503: curl waits longer than that.
restart_peer() { on_copy; open_log "17-restart-peer" "peer0.org2 of the copy stops and starts while the API runs"; local port t0 code; port=$(get API_PORT)
  ready() { curl -s -o /dev/null --max-time 15 -w '%{http_code}' "http://127.0.0.1:$port/api/health/ready" || true; }
  check "ready before" "$(ready)" 200; dc stop peer0.org2.example.com >/dev/null 2>&1; for _ in $(seq 1 20); do code=$(ready); [ "$code" = 503 ] && break; sleep 1; done; check "readiness while the peer is stopped" "$code" 503
  t0=$(date +%s); dc up -d peer0.org2.example.com >/dev/null 2>&1; wait_api; say "INFO  ready again $(( $(date +%s)-t0 )) seconds after the start"; check "ready after" "$(ready)" 200
  check "both peers have the same last block" "$(info 1 | bhash)" "$(info 2 | bhash)"; check "the projector is at the last block" "$(wait_projector && echo yes || echo no)" yes
  say "INFO  next: trial-contract.sh prepare <nn> writes through both peers"; end_log
}
down() {
  [ -f "$RUN" ] || { echo "No trial to end." >&2; exit 1; }; . "$RUN"; use $EVAL
  open_log "18-contract-trial-end" "End of the trial: last checks of the copy, then the environment as it was"
  if [ -f "$CONF" ] && [ -n "$(dc ps -q api)" ]; then
    check "the projector of the copy is at the last block" "$(wait_projector && echo yes || echo no)" yes
    record "rebuild of every block of the copy (0 differences)" $T tsx src/cli/rebuild.ts
    record "invariants after every block of the copy (0 violations)" $T tsx src/cli/blockcheck.ts
    say "INFO  the copy ended at height $(info 1 | height)"; fi
  clone_down; (umask 022; git -C "$APP_DIR" checkout -q --detach "$OLD"); start_all
  check "the environment's height is the one of the backup" "$(info 1 | height)" "$(sed -n 's/^block height \([0-9]*\),.*/\1/p' "$STATE/backups/$NAME/ABOUT.txt")"
  check "its application" "$(docker inspect -f '{{.Config.Image}}' "$(dc ps -q api)")" "wethaq-recovered-api:$(get APP_TAG)"
  check "its code" "$(git -C "$APP_DIR" rev-parse --short HEAD)" "$(get APP_TAG)"; check_services; rm -f "$RUN"; end_log
}
case "$MODE" in up) up "$2" "$3" ;; prepare|measure|blocks) "$MODE" "$2" ;; down|content) "$MODE" ;; restart-peer) restart_peer ;; esac
