#!/usr/bin/env bash
# Checks that the Wethaq network is usable: containers running, the channel joined by both peers, the chaincode
# definition committed with both approvals, the chaincode answering a query, and application identities valid.
source "$(dirname "$0")/lib.sh"
require_samples
fail=0
ok() { echo "  ok   $1"; }
bad() { echo "  FAIL $1"; fail=1; }
echo "Wethaq Fabric network ($CHANNEL / $CC_NAME)"
for c in $NETWORK_CONTAINERS $CCAAS_CONTAINERS; do
  if [ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null)" = "true" ]; then ok "container $c"; else bad "container $c is not running"; fi
done
for org in 1 2; do
  peer_env $org
  if peer channel list 2>/dev/null | grep -qx "$CHANNEL"; then ok "peer0.org$org joined $CHANNEL"; else bad "peer0.org$org has not joined $CHANNEL"; fi
done
def=$(committed_definition)
if [ -n "$def" ] && [ "$(echo "$def" | jq -r '.approvals.Org1MSP and .approvals.Org2MSP')" = "true" ]; then
  ok "chaincode definition sequence $(echo "$def" | jq -r .sequence), version $(echo "$def" | jq -r .version), approved by Org1MSP and Org2MSP"
else bad "chaincode definition is not committed with both approvals"; fi
peer_env 1
# macOS has no "timeout" command, so the time limit is used only where it exists. The chaincode containers can
# need a few seconds after a start before they answer, so the query is tried up to five times.
limit() { if command -v timeout >/dev/null 2>&1; then timeout 30 "$@"; else "$@"; fi; }
answered=no
for attempt in 1 2 3 4 5; do
  if limit peer chaincode query -C "$CHANNEL" -n "$CC_NAME" -c '{"function":"GetHistory","Args":["SHP-VERIFY-NETWORK"]}' >/dev/null 2>&1; then answered=yes; break; fi
  sleep 3
done
if [ "$answered" = yes ]; then ok "chaincode answers queries"; else bad "chaincode does not answer queries"; fi
for org in 1 2; do
  cert="$IDENTITIES/org$org/$APP_USER/msp/signcerts/cert.pem"
  if [ ! -f "$cert" ]; then bad "Org${org}MSP application identity missing (run ./fabric/enroll-identities.sh)"; continue; fi
  if openssl x509 -in "$cert" -noout -checkend 2592000 >/dev/null; then ok "Org${org}MSP $APP_USER certificate valid for 30+ days"; else bad "Org${org}MSP $APP_USER certificate expires within 30 days (re-enroll)"; fi
done
# GP2 (P0-05): the client-only organizations, the channel's endorsement policies and the role identities.
peer_env 1
peer channel fetch config "$NET/channel-artifacts/verify_block.pb" -c "$CHANNEL" $(orderer_args) >/dev/null 2>&1
configtxlator proto_decode --input "$NET/channel-artifacts/verify_block.pb" --type common.Block --output "$NET/channel-artifacts/verify_block.json"
cfg=$(jq '.data.data[0].payload.data.config.channel_group.groups.Application' "$NET/channel-artifacts/verify_block.json")
members=$(echo "$cfg" | jq -r '.groups | keys | join(" ")')
if [ "$members" = "Org1MSP Org2MSP Org3MSP Org4MSP" ]; then ok "channel members: $members"; else bad "channel members are '$members' (expected Org1MSP..Org4MSP)"; fi
for p in Endorsement LifecycleEndorsement; do
  rule=$(echo "$cfg" | jq -c --arg p "$p" '.policies[$p].policy | [.type, (.value.identities // [] | map(.principal.msp_identifier + "." + .principal.role)), .value.rule.n_out_of.n]')
  if [ "$rule" = '[1,["Org1MSP.PEER","Org2MSP.PEER"],2]' ]; then ok "channel $p policy is $CHANNEL_ENDORSERS"; else bad "channel $p policy is $rule (expected $CHANNEL_ENDORSERS)"; fi
done
for n in $CLIENT_ORGS; do
  if docker ps --filter "name=^peer0.org$n" --format x | grep -q x; then bad "Org${n}MSP has a peer (it must be client-only)"; else ok "Org${n}MSP has no peer"; fi
done
grep -v '^\s*#' "$ROLE_IDENTITIES" | while read -r org name role scope_attr scope_val; do
  [ -n "${org:-}" ] || continue
  cert="$IDENTITIES/org$org/$name/msp/signcerts/cert.pem"
  if [ ! -f "$cert" ]; then echo "  FAIL Org${org}MSP $name missing (run ./fabric/enroll-identities.sh)"; echo fail; continue; fi
  attrs=$(openssl x509 -in "$cert" -noout -text | grep -o '{"attrs":.*}' || true)
  want_role=$(echo "$attrs" | jq -r '.attrs["wq.role"] // ""')
  want_scope=$([ "$scope_attr" = "-" ] && echo "-" || echo "$attrs" | jq -r --arg a "$scope_attr" '.attrs[$a] // ""')
  if [ "$want_role" = "$role" ] && [ "$want_scope" = "$scope_val" ]; then label="wq.role=$role"; [ "$scope_attr" = "-" ] || label="$label $scope_attr=$scope_val"; echo "  ok   Org${org}MSP $name $label"
  else echo "  FAIL Org${org}MSP $name certificate attributes are $attrs"; echo fail; fi
done > "$NET/channel-artifacts/verify-roles.txt"
grep -v '^fail$' "$NET/channel-artifacts/verify-roles.txt"
grep -qx fail "$NET/channel-artifacts/verify-roles.txt" && fail=1
exit $fail
