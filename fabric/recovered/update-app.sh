#!/usr/bin/env bash
# Updates only the application (API, dashboard, forecast worker) of the recovered WETHAQ environment to an approved commit
# of main. The ledger, the chaincode, the certificates and the original folders are not changed.
#
#   ./update-app.sh update <commit>     backup first, then code, images, migrations, checks
#   ./update-app.sh rollback <commit>   back to the code of an earlier commit (its images are kept; the database stays,
#                                       because migration 021 only adds)
# It refuses a commit that is not on main, or whose chaincode or migrations up to now differ from the running ones.
set -euo pipefail
KIT="$(cd "${KIT:-$(dirname "$0")}" && pwd)"; MODE="${1:-}"; WANT="${2:-}"
case "$MODE" in update|rollback) [ -n "$WANT" ] || { echo "a commit is needed" >&2; exit 2; } ;; *) sed -n '2,9p' "$0"; exit 2 ;; esac
F=$(mktemp); sed '/^# ---- commands/,$d' "$KIT/recover.sh" > "$F"; . "$F"; rm -f "$F"; KIT_DIR="$KIT"     # its functions, not its commands
docker info >/dev/null 2>&1 || { echo "Docker is not running." >&2; exit 1; }
[ -f "$STATE/.done-app" ] || { echo "The recovered environment is not complete." >&2; exit 1; }
tables() { q "SELECT string_agg(format('%s=%s', relname, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I', relname), false, true, '')))[1]), E'\n' ORDER BY relname) FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname NOT IN ('schema_migrations','ledger_state_rebuild')"; }
images() { docker image inspect "wethaq-recovered-api:$1" "wethaq-recovered-web:$1" "wethaq-recovered-tools:$1" >/dev/null 2>&1; }

OLD=$(git -C "$APP_DIR" rev-parse HEAD); git -C "$APP_DIR" fetch -q origin main
NEW=$(git -C "$APP_DIR" rev-parse --verify "$WANT^{commit}"); TAG=$(git -C "$APP_DIR" rev-parse --short "$NEW")
open_log "13-app-$MODE-$TAG" "Application $MODE of the recovered environment: $OLD to $NEW"
say "--- before"
check "the commit is on the repository's main branch" "$(git -C "$APP_DIR" merge-base --is-ancestor "$NEW" origin/main && echo yes || echo no)" yes
check "the chaincode is the same in both commits" "$(git -C "$APP_DIR" diff --quiet "$OLD" "$NEW" -- chaincode && echo yes || echo no)" yes
check "the working copy has no local changes" "$(git -C "$APP_DIR" status --porcelain --untracked-files=no | grep -c . || true)" 0
[ "$MODE" = rollback ] || check "existing migrations are unchanged" "$(git -C "$APP_DIR" diff --name-status "$OLD" "$NEW" -- wethaq-api/migrations | grep -vc '^A' || true)" 0
[ $FAILS -eq 0 ] || die "nothing was changed"
start_fabric; check "the projector is at the last block" "$(wait_projector && echo yes || echo no)" yes
check "operations without a final result" "$(q 'SELECT count(*) FROM operations WHERE resolved_at IS NULL')" 0
[ $FAILS -eq 0 ] || die "nothing was changed"
H=$(info 1 | height); X=$(info 1 | bhash); CCB=$(committed | cksum); others > "$STATE/others.update-before"; say "INFO  height $H"

if [ "$MODE" = update ]; then say "--- backup"; backup_env "before-app-$TAG-$(date +%m%d-%H%M)"; [ $FAILS -eq 0 ] || die "the backup is not good; the application is stopped and unchanged: recover.sh start"; fi
dc stop api forecast web >/dev/null 2>&1 || true
tables > "$ENV_DIR/out/tables-before.txt"
back() { [ $? -eq 0 ] || echo "The update did not finish. Back to the old code: KIT=$KIT $0 rollback $OLD"; }; trap back EXIT
say "--- code and images"
(umask 022; git -C "$APP_DIR" checkout -q --detach "$NEW"); put APP_TAG "$TAG"
images "$TAG" || dc --profile tools build -q api web tools 2>&1 | tail -5
check "images of $TAG" "$(images "$TAG" && echo ready || echo missing)" ready
[ "$MODE" = rollback ] || { say "--- database"; record "migrations" tools -w /work/app/wethaq-api tools tsx src/cli/migrate.ts; }
[ $FAILS -eq 0 ] || die "the application is stopped"
say "--- after"
tables > "$ENV_DIR/out/tables-after.txt"
check "row counts of every table are unchanged ($(grep -c . "$ENV_DIR/out/tables-before.txt") tables)" "$(diff "$ENV_DIR/out/tables-before.txt" "$ENV_DIR/out/tables-after.txt" | grep -c '^[<>]' || true)" 0
start_all; check "the projector is at the last block" "$(wait_projector && echo yes || echo no)" yes
check "running application" "$(docker inspect -f '{{.Config.Image}}' "$(dc ps -q api)")" "wethaq-recovered-api:$TAG"
say "INFO  readiness $(curl -s --max-time 5 "http://127.0.0.1:$(get API_PORT)/api/health/ready" | sed -n 's/.*\("projector":{[^}]*}\).*/\1/p')"
check "committed chaincode (version, sequence, policy)" "$(committed | cksum)" "$CCB"
check_ledger "$H" "$X"; check_blocks; check_services
record "the original rows are still there" tools -w /work/kit tools node history.mjs
record "rebuild of every block, every column compared (0 differences)" tools -w /work/app/wethaq-api tools tsx src/cli/rebuild.ts
record "invariants after every block (0 violations)" tools -w /work/app/wethaq-api tools tsx src/cli/blockcheck.ts
record "dashboard and portals" tools -w /work/kit tools node portals.mjs
others > "$STATE/others.update-after"; check "containers of other environments" "$(cmp -s "$STATE/others.update-before" "$STATE/others.update-after" && echo unchanged || echo changed)" unchanged
say "INFO  back to the old code, if needed: update-app.sh rollback $(git -C "$APP_DIR" rev-parse --short "$OLD")"
end_log
