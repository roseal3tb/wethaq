# Phase 2 validation on the laptop (2026-12-24, 18:25 UTC)

Every file of the run, failures included, copied from `docs/gp2/evidence/phase2-20261224/` on the laptop, plus its NFR report. Code: before
the identifier fix. The network was started and kept during this run (see `9-network-recreation.txt` for what happened earlier that day). Removed: colour codes, the user name in paths and the demo password.

| File | Result |
|---|---|
| `0-fabric-start.txt` | the start script gave up waiting for the orderer's leader after 60 s; the network answered afterwards (`5-verify-network.txt`) |
| `1-consistency.txt`, `2-checkpoint.txt` | 0 differences over 64 blocks; checkpoint at block 63 |
| `4-demand-fixture.txt` | **failed**: the synthetic history was not loaded (the path does not exist inside the database container) |
| `4-forecast-*.txt` | one run succeeded, SP-004 only, from demand on the ledger, because the synthetic history was missing |
| `5-verify-network.txt` | chaincode sequence 1, version 1.0, approved by Org1 and Org2 |
| `5-fabric-it.txt` | **2 of 9 passed**: `SHP-2026-0001` was already on the ledger |
| `7-*.txt` | full seed in a separate local environment without Fabric: succeeded |
| `8-nfr*` | **16 of 24 passed**. No write committed (0/10 workflows, 0/20 concurrent), so its "36 ms, Pass" line is not a valid result |
| `api-log.txt` | the API log: all 33 ledger submissions refused, "Shipment SHP-2026-0001 already exists" up to `0020` |
| `9-network-recreation.txt` | about 14 hours **before** this run: the original network was deleted and recreated, and the original database reset. The network tested here is therefore the new one, not the original 67-block ledger |
| `SUMMARY.txt` | the script's own summary |

The same checks on code with the fix are in `../phase2-d3-20261224/`.
