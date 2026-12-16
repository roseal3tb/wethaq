#!/usr/bin/env bash
# GP2 (DESIGN_BASELINE D3, P0-05): makes Org3 (Supplier) and Org4 (Delivery) client-only members of the channel.
#   1. Sets the channel's Endorsement and LifecycleEndorsement policies to AND(Org1.peer, Org2.peer). This is done
#      while Org1 and Org2 are the only members, so their two admin signatures are a majority. With four members the
#      default MAJORITY policies need three endorsing organizations, and only two have peers (Phase 00A spike, S5).
#   2. Starts a Fabric CA for each client org (ca_org3 on 11054, ca_org4 on 12054), builds its MSP and enrolls its admin.
#   3. Adds each org's MSP to the channel's Application group (signed by the Org1 and Org2 admins). No peer is started.
# Used by up.sh after the channel is created and before the chaincode is deployed. Run on a fresh channel only.
source "$(dirname "$0")/lib.sh"
require_samples
ART="$NET/channel-artifacts"
mkdir -p "$ART"
# Runs a command without its output, but prints the output if it fails.
quiet() { local out; out=$("$@" 2>&1) || { echo "$out" >&2; echo "Failed: $1 $2 $3" >&2; return 1; }; }

# Current channel config as JSON (on stdout).
fetch_config() {
  peer_env 1
  quiet peer channel fetch config "$ART/config_block.pb" -c "$CHANNEL" $(orderer_args)
  configtxlator proto_decode --input "$ART/config_block.pb" --type common.Block --output "$ART/config_block.json"
  jq '.data.data[0].payload.data.config' "$ART/config_block.json"
}

# Submits the change from $1 (current config) to $2 (modified config), signed by the Org1 and Org2 admins.
update_channel() {
  local name="$3"
  configtxlator proto_encode --input "$1" --type common.Config --output "$ART/$name-original.pb"
  configtxlator proto_encode --input "$2" --type common.Config --output "$ART/$name-modified.pb"
  configtxlator compute_update --channel_id "$CHANNEL" --original "$ART/$name-original.pb" --updated "$ART/$name-modified.pb" \
    --output "$ART/$name-update.pb"
  configtxlator proto_decode --input "$ART/$name-update.pb" --type common.ConfigUpdate --output "$ART/$name-update.json"
  jq --arg ch "$CHANNEL" '{payload: {header: {channel_header: {channel_id: $ch, type: 2}}, data: {config_update: .}}}' \
    "$ART/$name-update.json" > "$ART/$name-envelope.json"
  configtxlator proto_encode --input "$ART/$name-envelope.json" --type common.Envelope --output "$ART/$name-envelope.pb"
  peer_env 1
  quiet peer channel signconfigtx -f "$ART/$name-envelope.pb"
  peer_env 2
  # The update is submitted by the Org2 admin, which adds the second signature.
  quiet peer channel update -f "$ART/$name-envelope.pb" -c "$CHANNEL" $(orderer_args)
  echo "  channel update '$name' committed (signed by Org1MSP and Org2MSP admins)"
}

# Signature policy AND(Org1MSP.peer, Org2MSP.peer), in the channel config's JSON form.
endorsers_policy='{"mod_policy":"Admins","policy":{"type":1,"value":{"identities":[
  {"principal":{"msp_identifier":"Org1MSP","role":"PEER"},"principal_classification":"ROLE"},
  {"principal":{"msp_identifier":"Org2MSP","role":"PEER"},"principal_classification":"ROLE"}],
  "rule":{"n_out_of":{"n":2,"rules":[{"signed_by":0},{"signed_by":1}]}},"version":0}},"version":"0"}'

echo "Channel $CHANNEL: Endorsement and LifecycleEndorsement -> $CHANNEL_ENDORSERS"
fetch_config > "$ART/policy-current.json"
if [ "$(jq '.channel_group.groups.Application.groups | keys | length' "$ART/policy-current.json")" != "2" ]; then
  echo "The channel already has more than two application organizations: run this on a fresh channel (./fabric/up.sh)." >&2
  exit 1
fi
# Only the policy body changes; its mod_policy and version stay, and compute_update raises the version.
jq --argjson p "$endorsers_policy" '.channel_group.groups.Application.policies.Endorsement.policy = $p.policy
  | .channel_group.groups.Application.policies.LifecycleEndorsement.policy = $p.policy' \
  "$ART/policy-current.json" > "$ART/policy-modified.json"
if jq -e --argjson p "$endorsers_policy" '.channel_group.groups.Application.policies | .Endorsement.policy == $p.policy and .LifecycleEndorsement.policy == $p.policy' \
  "$ART/policy-current.json" >/dev/null; then
  echo "  already set"
else
  update_channel "$ART/policy-current.json" "$ART/policy-modified.json" endorsement-policy
fi

# CA data of the client orgs lives next to the samples' own CA folders. The CA containers write it as root, so it
# is removed through a container (as network.sh down does for Org1 and Org2).
docker run --rm -v "$NET/organizations/fabric-ca:/data" busybox sh -c 'rm -rf /data/org3 /data/org4'
for n in $CLIENT_ORGS; do
  port=$(ca_port "$n"); dir=$(org_dir "$n"); tls="$NET/organizations/fabric-ca/org$n/tls-cert.pem"
  echo "Org${n}MSP: Fabric CA ca-org$n on port $port (client-only, no peer)"
  docker rm -f "ca_org$n" >/dev/null 2>&1 || true
  # The label lets the samples' network.sh down remove the container with the rest of the network.
  docker run -d --name "ca_org$n" --network fabric_test --label service=hyperledger-fabric -p "$port:$port" \
    -e FABRIC_CA_HOME=/etc/hyperledger/fabric-ca-server -e "FABRIC_CA_SERVER_CA_NAME=ca-org$n" \
    -e FABRIC_CA_SERVER_TLS_ENABLED=true -e "FABRIC_CA_SERVER_PORT=$port" \
    -e "FABRIC_CA_SERVER_CSR_HOSTS=localhost,ca_org$n" \
    -v "$NET/organizations/fabric-ca/org$n:/etc/hyperledger/fabric-ca-server" \
    hyperledger/fabric-ca:latest sh -c 'fabric-ca-server start -b admin:adminpw' >/dev/null
  for _ in $(seq 1 30); do [ -f "$tls" ] && curl -sf --cacert "$tls" "https://localhost:$port/cainfo" >/dev/null && break; sleep 1; done
  mkdir -p "$dir"
  export FABRIC_CA_CLIENT_HOME="$dir"
  # The CA's bootstrap registrar (as in the samples' registerEnroll.sh); it only registers identities on this CA.
  quiet fabric-ca-client enroll -u "https://admin:adminpw@localhost:$port" --caname "ca-org$n" --tls.certfiles "$tls"
  cacert="cacerts/localhost-$port-ca-org$n.pem"
  printf 'NodeOUs:\n  Enable: true\n' > "$dir/msp/config.yaml"
  for ou in client peer admin orderer; do
    cap=$(echo "${ou:0:1}" | tr a-z A-Z)${ou:1}
    printf '  %sOUIdentifier:\n    Certificate: %s\n    OrganizationalUnitIdentifier: %s\n' "$cap" "$cacert" "$ou" >> "$dir/msp/config.yaml"
  done
  mkdir -p "$dir/msp/tlscacerts"
  # The CA root (the TLS server certificate is not a CA certificate, so the channel MSP would reject it).
  cp "$NET/organizations/fabric-ca/org$n/ca-cert.pem" "$dir/msp/tlscacerts/ca.crt"
  # The organization's admin: needed later to sign channel updates (with four members, Admins = 3 of 4).
  secret=$(openssl rand -hex 16)
  quiet fabric-ca-client register --caname "ca-org$n" --id.name "org${n}admin" --id.secret "$secret" --id.type admin \
    --tls.certfiles "$tls"
  admin="$dir/users/Admin@org$n.example.com/msp"
  quiet fabric-ca-client enroll -u "https://org${n}admin:$secret@localhost:$port" --caname "ca-org$n" -M "$admin" \
    --tls.certfiles "$tls"
  cp "$dir/msp/config.yaml" "$admin/config.yaml"
  # The MSP definition for the channel, printed by configtxgen from a one-organization configtx.yaml.
  cfg=$(mktemp -d)
  cat > "$cfg/configtx.yaml" <<YAML
Organizations:
  - &Org$n
    Name: Org${n}MSP
    ID: Org${n}MSP
    MSPDir: $dir/msp
    Policies:
      Readers: {Type: Signature, Rule: "OR('Org${n}MSP.admin', 'Org${n}MSP.peer', 'Org${n}MSP.client')"}
      Writers: {Type: Signature, Rule: "OR('Org${n}MSP.admin', 'Org${n}MSP.client')"}
      Admins: {Type: Signature, Rule: "OR('Org${n}MSP.admin')"}
      Endorsement: {Type: Signature, Rule: "OR('Org${n}MSP.peer')"}
YAML
  FABRIC_CFG_PATH="$cfg" configtxgen -printOrg "Org${n}MSP" > "$ART/org$n.json" 2>"$ART/org$n-configtxgen.log" || { cat "$ART/org$n-configtxgen.log" >&2; exit 1; }
  rm -rf "$cfg"
  fetch_config > "$ART/org$n-current.json"
  jq --slurpfile o "$ART/org$n.json" --arg msp "Org${n}MSP" '.channel_group.groups.Application.groups[$msp] = $o[0]' \
    "$ART/org$n-current.json" > "$ART/org$n-modified.json"
  update_channel "$ART/org$n-current.json" "$ART/org$n-modified.json" "add-org$n"
done
echo "Org3MSP and Org4MSP are channel members without peers; transactions are endorsed by Org1 and Org2 peers only."
