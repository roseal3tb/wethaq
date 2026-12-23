# Disposable Fabric 2.5.12 D3 network used for the post-merge runs (configuration only, no keys)

Native Fabric 2.5.12 binaries (GitHub release), one host, no Docker. Paths are those of the run machine
(`/home/claude/fabd3`); adjust them. No private key or certificate is kept here: everything below is regenerated.

1. `cryptogen generate --config=crypto-config.yaml --output=organizations` (Org1, Org2 with one peer each; Org3, Org4 client-only; orderer org).
2. Role identities: `./make-identities.sh ../../../../../fabric/role-identities.conf identities` (signed by each org's cryptogen CA, `OU=client`, attribute `wq.role`/`wq.unit`/`wq.supplier`/`wq.carrier`).
3. Channel block per configuration: copy `configtx.yaml`, set `BatchTimeout`, then
   `FABRIC_CFG_PATH=<dir> configtxgen -profile WethaqChannel -outputBlock <dir>/wethaq.block -channelID wethaq`
   (D3: Application `Endorsement` and `LifecycleEndorsement` = `AND('Org1MSP.peer','Org2MSP.peer')`).
4. Bring-up per configuration: `../fresh-d3-bt.sh` with `BLOCK=<dir>/wethaq.block LABEL=<label>` (orderer and peers from
   the `*.env` files, `osnadmin channel join`, peers join, chaincode built from the checkout and run as a service
   (ccaas) on 127.0.0.1:9999, approve and commit with the D3 signature policy).
5. Database, API and tasks: `../nfr03_driver.sh "<BatchTimeouts>"` with `TASKS_<bt>="harness az nfr nfr2 nfr3"`
   (fresh scratch database per configuration; the API in `LEDGER_MODE=fabric`; `warehouse_id` set once through the API;
   65 s between tasks because the API allows 10 sign-ins per minute).

`core.yaml` is Fabric's sample peer configuration with the external builder path pointing at the ccaas builder.
The first bring-up (steps 1–2) was run interactively during the PR 4 work; steps 3–5 are the scripts kept here.
