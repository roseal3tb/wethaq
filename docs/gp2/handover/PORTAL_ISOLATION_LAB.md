# KB-5: GP2 portal isolation lab (isolated CI executed; partial acceptance)

## What changes
The combined server remains unchanged for the team demo. The opt-in portal-server starts only GP2, uses Fabric only, and serves exactly one portal. GP1 routes and its legacy two-organization ledger/sync are not loaded. Runtime restricts signing clients and the Resumer to the portal's organization; ops alone runs projection and forecast/allocation jobs. All four may read the shared PostgreSQL reporting copy and use the Org1 gateway; metadata for other identities is public configuration, not private keys.

The new Compose file creates its own PostgreSQL volume and four API containers on localhost ports 8401–8404. Each only mounts its own identity directory and the public gateway CA. JWT signing secrets must be independent. Run only against an independently provisioned disposable Fabric network and channel, never the recovered/team network. No UI proxy, account provisioning/reset flow or inter-organization DB isolation is provided in this lab. A database administrator can still see the shared data. This is not evidence of separate organizations operating production infrastructure.

## Prerequisites and execution
- Provision a disposable Fabric network/channel with GP2 contract and enrolled role identities (refer to the existing Fabric runbook). Do not reuse the team's network or private keys.
- Set LAB_FABRIC_NETWORK, LAB_FABRIC_CHANNEL (the channel on that network), LAB_PEER_TLS_CA (absolute path to public CA), LAB_IDENTITY_DIR (absolute path containing org1..org4; keys readable by container UID 1000), LAB_DB_PASSWORD (random URL-safe password), and four **different** random LAB_JWT_OPS/UNIT/SUPPLIER/DELIVERY secrets, at least 32 characters each. Use a local untracked env file outside the repository. Optional LAB_GATEWAY_ENDPOINT and LAB_FABRIC_CHAINCODE override defaults.
- Validate and start from repo root (do not print expanded secret configuration):
  ```sh
  docker compose --env-file /path/to/lab.env -f deploy/compose.portal-isolation.yml config --quiet
  docker compose --env-file /path/to/lab.env -f deploy/compose.portal-isolation.yml up -d --build
  ```
- The migration service creates schema only. Provision authorized, disposable GP2 test accounts, policies, catalog and opening stock following the runbook; do not copy production credentials or use the GP1 demo seeder directly with the isolated server. Verify ledger and DB refer to the same lab. Serialized parts additionally require consistent SERIAL_PEPPER configuration; they are outside this profile's initial test.
- Check /api/health/ready on each port. The readiness checks PostgreSQL, a Fabric block-height query, and ops projector health; not a full transaction or credential audit.

## Acceptance plan
1. On each container, verify only its own numbered org directory exists under /fabric/identities; record directory names, not credentials. Verify container IDs are different and no combined legacy API connects to this network.
2. Test the 4×4 portal-health and login matrix (own 200, foreign routes 404 and cross-portal login 403 with valid credentials). Foreign JWTs must be rejected by shared auth/me and auth/logout (401 with independent secrets, 403 with common test secret). Verify /api/state and /api/auth/login return 404.
3. Execute one full procurement/fulfillment cycle through four distinct HTTP endpoints: unit request; ops approval and purchase order; supplier response and shipment; delivery pickup/transit; receipt, discrepancy if applicable, and closure. Record transaction IDs, validation code, block, projection/checkpoint, and final quantity reconciliation. Repeat an idempotency key and confirm no double write.
4. Interrupt one portal only after a submitted operation and restart it; verify only the owner Resumer retries its identity, the other processes remain available, and the ledger has one final outcome. Record logs with no tokens or key material.
5. Confirm an unavailable peer causes readiness failure, and an unserved route is never forwarded.
6. Stop the lab via the same compose file/project name; do not use down -v unless the disposable DB can be deleted.

Automated test portal-isolation.test.ts exercises four Express applications in one process with a local ledger and PGlite. It deliberately shares a test JWT secret to show the router rejects another portal's token even if signature verification succeeds. That is HTTP-boundary evidence only, not Docker, Fabric, restart, or distributed-security evidence. The original local-only test remains distinct from the isolated Fabric evidence below.

## Verified isolated lab — 1 January 2027, PR #104

[Run 53079948130](https://github.com/roseal3tb/wethaq/actions/runs/53079948130), job 164367054877, artifact [18378365285](https://github.com/roseal3tb/wethaq/actions/runs/53079948130/artifacts/18378365285). PR head `33cdafed9d140535a09d7271b0d0e37d4c51e0b0`; checkout `311a7d3eb0076fc5233b5d83747e42feb134f834`; squash merge `8d8b5d53bc78c7acd19ed47d3bb049f0d18cd395`. 44 PASS, 0 FAIL; 13/13 ordinary checks. Each of four distinct Docker containers exposed only its own organization mount, passed readiness and auth; the 4×4 portal health/login/operations/token matrix passed with independent secrets, and legacy GP1 routes were absent. The nonserialized part SP-004 began with 1 on hand, a request for 2 created a need for 1, supplier replenished 1, carrier delivered 2 and receiver closed the request. PO closed, warehouse on-hand/reserved/in-transit all 0; replay of the same request key retained the same operation. All 16 attempt rows were VALID, committed, blocks 9–24. Evidence logs do not contain signing keys or tokens. Synthetic runner only, shared DB and gateway, no proof of separate physical organizations. Acceptance items 1–3 covered; interruption after submitted operation (item 4) and portal-specific peer fault (item 5) remain untested in this lab. No change to the combined team deployment.
