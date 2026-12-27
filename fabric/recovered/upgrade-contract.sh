#!/usr/bin/env bash
# Upgrades the contract and the application of the recovered WETHAQ environment together, and goes back. The channel's
# blocks, the endorsement policy, the certificates and the original folders are not changed.
#
#   ./upgrade-contract.sh upgrade <commit> <version>   backup first, then migrations, contract (next sequence), application, checks
#   ./upgrade-contract.sh revert                       the contract and application from before the upgrade, as the next
#                                                      sequence on the same ledger: nothing recorded since is lost
#   ./upgrade-contract.sh restore <backup name> --yes  ledger and database exactly as in that backup. What was recorded
#                                                      after it leaves the environment; a new backup keeps it first
# It refuses a commit that is not on main. A ledger never forgets a contract version, so "revert" is a new sequence.
set -euo pipefail
KIT="$(cd "${KIT:-$(dirname "$0")}" && pwd)"; MODE="${1:-}"
case "$MODE" in upgrade) [ -n "${3:-}" ] ;; revert) true ;; restore) [ "${3:-}" = --yes ] ;; *) false ;; esac || { sed -n '2,11p' "$0"; exit 2; }
F=$(mktemp); sed '/^# ---- commands/,$d' "$KIT/recover.sh" > "$F"; . "$F"; rm -f "$F"; KIT_DIR="$KIT"     # its functions, not its commands
docker info >/dev/null 2>&1 || { echo "Docker is not running." >&2; exit 1; }
[ -f "$STATE/.done-app" ] || { echo "The recovered environment is not complete." >&2; exit 1; }
PREV="$ENV_DIR/before-contract-upgrade.env"      # what "revert" goes back to; no secret in it
STAMP=$(date +%m%d-%H%M)

images() { docker image inspect "wethaq-recovered-api:$1" "wethaq-recovered-web:$1" "wethaq-recovered-tools:$1" "wethaq-recovered-cc:$1" >/dev/null 2>&1; }
settled() { # nothing half done, everything projected
  start_fabric; check "the projector is at the last block" "$(wait_projector && echo yes || echo no)" yes
  check "operations without a final result" "$(q 'SELECT count(*) FROM operations WHERE resolved_at IS NULL')" 0
  [ $FAILS -eq 0 ] || die "nothing was changed"
}
approve_and_commit() { # approve_and_commit <version> <package id> <sequence>
  local o a
  for o in 1 2; do cli $o peer lifecycle chaincode approveformyorg $OARGS --channelID $CHANNEL --name $CC --version "$1" --package-id "$2" --sequence "$3" --signature-policy "$CC_POLICY" </dev/null >/dev/null 2>"$ENV_DIR/out/approve$o.log" || { tail -2 "$ENV_DIR/out/approve$o.log"; die "Org${o}MSP approval failed"; }; done
  a="/o/peerOrganizations/org"; cli 1 peer lifecycle chaincode commit $OARGS --channelID $CHANNEL --name $CC --version "$1" --sequence "$3" --signature-policy "$CC_POLICY" \
    --peerAddresses peer0.org1.example.com:7051 --tlsRootCertFiles "${a}1.example.com/peers/peer0.org1.example.com/tls/ca.crt" --peerAddresses peer0.org2.example.com:9051 --tlsRootCertFiles "${a}2.example.com/peers/peer0.org2.example.com/tls/ca.crt" </dev/null >/dev/null 2>"$ENV_DIR/out/commit.log" || { tail -2 "$ENV_DIR/out/commit.log"; die "commit failed"; }
}
after() { # after <version> <sequence> <application tag>
  local d; say "--- after"; start_all; check "the projector is at the last block" "$(wait_projector && echo yes || echo no)" yes
  d=$(committed); check "committed version and sequence" "$(echo "$d" | field version) $(echo "$d" | field sequence)" "$1 $2"
  check "endorsement policy is the original one ($CC_POLICY)" "$(echo "$d" | field validation_parameter)" "$(get POLICY_BEFORE)"
  check "running application" "$(docker inspect -f '{{.Config.Image}}' "$(dc ps -q api)")" "wethaq-recovered-api:$3"
  check "running contract" "$(docker inspect -f '{{.Config.Image}}' "$(dc ps -q peer0org1_wethaq_ccaas)") $(docker inspect -f '{{.Config.Image}}' "$(dc ps -q peer0org2_wethaq_ccaas)")" "$(get CC_IMAGE) $(get CC_IMAGE)"
  check "both peers have the same last block" "$(info 1 | bhash)" "$(info 2 | bhash)"
  check_blocks; check_services; check_shipments "$(q "SELECT count(*) FROM shipments WHERE ledger_state = 'confirmed'")"
  record "the original rows are still there" tools -w /work/kit tools node history.mjs
  record "rebuild of every block, every column compared (0 differences)" tools -w /work/app/wethaq-api tools tsx src/cli/rebuild.ts
  record "invariants after every block (0 violations)" tools -w /work/app/wethaq-api tools tsx src/cli/blockcheck.ts
  record "dashboard and portals" tools -w /work/kit tools node portals.mjs
  others > "$STATE/others.update-after"; check "containers of other environments" "$(cmp -s "$STATE/others.update-before" "$STATE/others.update-after" && echo unchanged || echo changed)" unchanged
}
checkout() { (umask 022; git -C "$APP_DIR" checkout -q --detach "$1"); }

cmd_up() { # cmd_up <commit> <version>
  local old new tag seq h label pkg o
  old=$(git -C "$APP_DIR" rev-parse HEAD); git -C "$APP_DIR" fetch -q origin main
  new=$(git -C "$APP_DIR" rev-parse --verify "$1^{commit}"); tag=$(git -C "$APP_DIR" rev-parse --short "$new"); label="${CC}_$2"
  open_log "14-contract-upgrade-$tag" "Contract and application upgrade of the recovered environment: $old to $new, contract $2"
  say "--- before"
  check "the commit is on the repository's main branch" "$(git -C "$APP_DIR" merge-base --is-ancestor "$new" origin/main && echo yes || echo no)" yes
  check "the working copy has no local changes" "$(git -C "$APP_DIR" status --porcelain --untracked-files=no | grep -c . || true)" 0
  check "existing migrations are unchanged" "$(git -C "$APP_DIR" diff --name-status "$old" "$new" -- wethaq-api/migrations | grep -vc '^A' || true)" 0
  [ $FAILS -eq 0 ] || die "nothing was changed"
  settled; seq=$(committed | field sequence); h=$(info 1 | height); others > "$STATE/others.update-before"
  check "another version label than the committed one" "$([ "$(committed | field version)" != "$2" ] && echo yes || echo no)" yes; [ $FAILS -eq 0 ] || die "nothing was changed"
  say "INFO  height $h, contract $(committed | field version), sequence $seq"
  say "--- backup"; backup_env "before-contract-$tag-$STAMP"; [ $FAILS -eq 0 ] || die "the backup is not good; the application is stopped and unchanged: recover.sh start"
  printf "COMMIT=%s\nTAG=%s\nVERSION=%s\nPACKAGE=%s\nIMAGE=%s\nBACKUP_NAME=%s\n" "$old" "$(get APP_TAG)" "$(committed | field version)" "$(get CC_PACKAGE_ID)" "$(get CC_IMAGE)" "before-contract-$tag-$STAMP" > "$PREV"
  back() { [ $? -eq 0 ] || echo "The upgrade did not finish. Back to the state of the backup: KIT=$KIT $0 restore $BACK_TO --yes"; }; BACK_TO="before-contract-$tag-$STAMP"; trap back EXIT
  dc stop api forecast web >/dev/null 2>&1 || true
  say "--- code and images"; checkout "$new"; put APP_TAG "$tag"
  images "$tag" || { docker build -q --network "$(get BUILD_NETWORK)" -t "wethaq-recovered-cc:$tag" --build-arg NODE_IMAGE="$(get NODE_IMAGE)" "$APP_DIR/chaincode/shipment" >/dev/null; dc --profile tools build -q api web tools 2>&1 | tail -5; }
  check "images of $tag" "$(images "$tag" && echo ready || echo missing)" ready; [ $FAILS -eq 0 ] || die "the application is stopped"
  say "--- database"; record "migrations" tools -w /work/app/wethaq-api tools tsx src/cli/migrate.ts; [ $FAILS -eq 0 ] || die "the application is stopped"
  say "--- contract $2, sequence $((seq+1))"
  tools -w /work/out tools sh -c "rm -rf pkg && mkdir pkg && cd pkg && printf '{\"address\":\"{{.peername}}_${CC}_ccaas:9999\",\"dial_timeout\":\"10s\",\"tls_required\":false}' > connection.json && printf '{\"type\":\"ccaas\",\"label\":\"$label\"}' > metadata.json && tar czf code.tar.gz connection.json && tar czf ../$label.tar.gz metadata.json code.tar.gz"
  pkg=$(cli 1 peer lifecycle chaincode calculatepackageid "/out/$label.tar.gz" </dev/null | tr -d '\r\n'); say "INFO  package $pkg"
  for o in 1 2; do cli $o peer lifecycle chaincode install "/out/$label.tar.gz" </dev/null >/dev/null 2>&1 || true
    check "installed on peer0.org$o" "$(cli $o peer lifecycle chaincode queryinstalled </dev/null 2>/dev/null | grep -c "$pkg")" 1; done
  [ $FAILS -eq 0 ] || die "the contract was not committed"
  approve_and_commit "$2" "$pkg" "$((seq+1))"
  put CC_PACKAGE_ID "$pkg"; put CC_IMAGE "wethaq-recovered-cc:$tag"
  after "$2" "$((seq+1))" "$tag"
  check "height: the blocks before plus two approvals and one commit" "$(info 1 | height)" "$((h+3))"
  say "INFO  back, keeping what is recorded: upgrade-contract.sh revert. Back to the backup: upgrade-contract.sh restore before-contract-$tag-$STAMP --yes"
  end_log
}
cmd_revert() {
  [ -f "$PREV" ] || { echo "No upgrade to go back from." >&2; exit 1; }
  local seq; . "$PREV"
  open_log "15-contract-revert-$TAG" "Back to contract $VERSION and application $COMMIT on the same ledger"
  docker image inspect "$IMAGE" "wethaq-recovered-api:$TAG" "wethaq-recovered-web:$TAG" "wethaq-recovered-tools:$TAG" >/dev/null 2>&1 || die "the earlier images are gone; nothing was changed"
  settled; seq=$(committed | field sequence); others > "$STATE/others.update-before"
  say "--- backup"; backup_env "before-revert-$STAMP"; [ $FAILS -eq 0 ] || die "the backup is not good; the application is stopped and unchanged: recover.sh start"
  dc stop api forecast web >/dev/null 2>&1 || true
  say "--- contract $VERSION, sequence $((seq+1))"; approve_and_commit "$VERSION" "$PACKAGE" "$((seq+1))"
  checkout "$COMMIT"; put APP_TAG "$TAG"; put CC_PACKAGE_ID "$PACKAGE"; put CC_IMAGE "$IMAGE"
  after "$VERSION" "$((seq+1))" "$TAG"
  end_log
}
cmd_restore() { # cmd_restore <backup name>
  local from="$STATE/backups/$1" h commit k
  [ -f "$from/SHA256SUMS" ] || { echo "No backup $1 in $STATE/backups." >&2; exit 1; }
  open_log "16-restore-$1" "The ledger and the database of the backup $1"
  check "the backup's checksums" "$( (cd "$from" && sum -c SHA256SUMS >/dev/null 2>&1) && echo match || echo differ)" match; [ $FAILS -eq 0 ] || die "nothing was changed"
  say "INFO  $(cat "$from/ABOUT.txt")"
  h=$(sed -n 's/^block height \([0-9]*\),.*/\1/p' "$from/ABOUT.txt"); commit=$(sed -n 's/.*application \([0-9a-f]\{40\}\),.*/\1/p' "$from/ABOUT.txt")
  others > "$STATE/others.update-before"
  start_fabric; if wait_projector; then say "--- backup of the present state"; backup_env "before-restore-$STAMP"; [ $FAILS -eq 0 ] || die "nothing was changed: recover.sh start"
  else die "the projector is behind, so the present state cannot be kept first; nothing was changed"; fi
  say "--- restore"; dc stop >/dev/null 2>&1; dc rm -f orderer.example.com peer0.org1.example.com peer0.org2.example.com peer0org1_wethaq_ccaas peer0org2_wethaq_ccaas api web forecast >/dev/null 2>&1
  tar xzOf "$from/materials-PRIVATE.tgz" compose.env > "$ENV_DIR/out/backup.env"
  for k in APP_TAG CC_PACKAGE_ID CC_IMAGE; do put $k "$(sed -n "s/^$k='\(.*\)'\$/\1/p" "$ENV_DIR/out/backup.env")"; done; rm -f "$ENV_DIR/out/backup.env"
  checkout "$commit"; load_volumes "$from"; start_fabric
  dc exec -T postgres dropdb -U wethaq --maintenance-db=postgres --force wethaq </dev/null; dc exec -T postgres createdb -U wethaq --maintenance-db=postgres wethaq </dev/null
  restore_db "$from" wethaq-db.dump wethaq
  check "height of both peers" "$(info 1 | height) $(info 2 | height)" "$h $h"
  after "$(committed | field version)" "$(committed | field sequence)" "$(get APP_TAG)"
  end_log
}
case "$MODE" in upgrade) cmd_up "$2" "$3" ;; revert) cmd_revert ;; restore) cmd_restore "$2" ;; esac
