#!/usr/bin/env bash
# Changes the block settings of a RUNNING Wethaq channel without touching its ledger, chaincode or identities:
#   ./fabric/block-per-transaction.sh --apply    one transaction per block (what up.sh sets on a new network, NFR-03)
#   ./fabric/block-per-transaction.sh --revert   the earlier setting: up to 10 transactions, or 500 ms
#   ./fabric/block-per-transaction.sh            only shows the current values
# It is a channel configuration update signed by the orderer's administrator, recorded as one block.
source "$(dirname "$0")/lib.sh"
require_samples
case "${1:-}" in --apply) count=1 ;; --revert) count=10 ;; "") count="" ;; *) echo "usage: $0 [--apply|--revert]" >&2; exit 2 ;; esac
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
orderer_values='.channel_group.groups.Orderer.values'
fetch() {
  peer_env 1
  peer channel fetch config "$T/block.pb" -c "$CHANNEL" $(orderer_args) 2> "$T/log" || { cat "$T/log" >&2; exit 1; }
  configtxlator proto_decode --input "$T/block.pb" --type common.Block | jq '.data.data[0].payload.data.config' > "$T/$1.json"
}
show() { jq -r "\"  MaxMessageCount \" + ($orderer_values.BatchSize.value.max_message_count|tostring) + \", BatchTimeout \" + $orderer_values.BatchTimeout.value.timeout" "$T/$1.json"; }
fetch current
echo "Channel $CHANNEL now:"; show current
[ -n "$count" ] || exit 0
jq --argjson n "$count" "$orderer_values.BatchSize.value.max_message_count = \$n | $orderer_values.BatchTimeout.value.timeout = \"500ms\"" "$T/current.json" > "$T/wanted.json"
if cmp -s "$T/current.json" "$T/wanted.json"; then echo "Already set. Nothing was changed."; exit 0; fi
for f in current wanted; do configtxlator proto_encode --input "$T/$f.json" --type common.Config --output "$T/$f.pb"; done
configtxlator compute_update --channel_id "$CHANNEL" --original "$T/current.pb" --updated "$T/wanted.pb" --output "$T/update.pb"
configtxlator proto_decode --input "$T/update.pb" --type common.ConfigUpdate \
  | jq --arg ch "$CHANNEL" '{payload: {header: {channel_header: {channel_id: $ch, type: 2}}, data: {config_update: .}}}' > "$T/envelope.json"
configtxlator proto_encode --input "$T/envelope.json" --type common.Envelope --output "$T/envelope.pb"
CORE_PEER_LOCALMSPID=OrdererMSP CORE_PEER_MSPCONFIGPATH="$NET/organizations/ordererOrganizations/example.com/users/Admin@example.com/msp" \
  peer channel update -f "$T/envelope.pb" -c "$CHANNEL" $(orderer_args) 2> "$T/log" || { cat "$T/log" >&2; exit 1; }
sleep 2; fetch after
echo "Changed:"; show after
