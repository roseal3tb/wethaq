# Upgrade of the team computer to `c2859b8`, 2 January 2027

Run by Claude with rose's approval: first a trial on a temporary copy, then the team network itself. The team network now runs
application `c2859b8` (tree `c6825a1`) and contract 1.4, sequence 4, with one transaction per block, at height 352.

The scripts are `fabric/recovered/trial-contract.sh`, `upgrade-contract.sh` and `recover.sh`, as of `d0d240f`. The full logs stay on
the team computer (`~/wethaq-recovered/evidence`). The numbers below are copied from the report of that run, without keys or passwords.

## The team network

| Check | Result |
|---|---|
| Backup before the upgrade | made, height 348 |
| Contract 1.3 (sequence 3) to 1.4 (sequence 4), migrations 023 and 024 | passed, height 348 to 351 |
| Endorsement policy | unchanged |
| Rebuild of the database from the ledger | 0 differences |
| Record checks after every block | 0 violations in 22,232 |
| Sign-in and portals | 21 of 21 |
| Shipments on each peer | 48 of 48 |
| At most 10 transactions per block to 1, after its own backup | passed, one configuration block, nothing else in the channel configuration changed, 0 differences |
| State afterwards | height 352 and the same last block on both peers, readiness 200, portal 200, projector at the last block, 14 services running |
| Data prepared for the sessions (UX92, UX03 to UX10) | 603 rows compared on their original columns, 0 tables differ |
| Folders with the original recovered files | match their SHA-256 lists |

**Older settlements (NFR-01).** Two read-only queries looked for records left behind by the settlement fault that was fixed in the
contract: requests with a settled and an unallocated quantity at the same time, and requests with a resolved discrepancy that still
hold an unallocated, reserved, in-transit or disputed quantity. Both returned **0 rows**, on the copy and on the team network.

No load test, session task or data preparation was run on the team network itself.

## The trial on a copy, before it

The copy was restored from a new backup, upgraded, tested and removed.

| Check | Result |
|---|---|
| Upgrade to contract 1.4, migrations 023 and 024 | passed, height 348 to 351, 0 differences, 0 violations in 22,232 record checks, portals 21 of 21 |
| Content check (`contentcheck`) | 0 differences: 308 operations, 98 texts, 33 serial numbers, 40 serial movements. **Not checked:** 20 texts whose hash is never sent to the ledger, and 3 forecast runs that no purchase need came from, so no forecast run was compared |
| `peer0.org2` stopped and started again | first run **failed**, second run passed: see below |
| The six session tasks, data number 93 | 6 of 6, by a script: not a usability result |
| End of the copy, after all measurements | height 3,697, rebuild 0 differences, 0 violations in 3,349,046 record checks |

**The failed check.** `readiness while the peer is stopped: got '000', expected '503'`. The API answers 503 after about 5.02 seconds,
because it waits up to 5 seconds for the peer, and the script stopped listening after 5 seconds. Four direct calls gave 503 each
time. The check was repeated with a limit of 15 seconds and passed: 503 while stopped, ready again after 16 seconds. The
application was not changed. The limit is corrected in `trial-contract.sh`.

## NFR-03, measured on the copy

Target: p95 of writes within 2,000 ms. Milliseconds. This time the run with one transaction per block came first.

| Operation | n | 1: p50 | 1: p95 | 10: p50 | 10: p95 |
|---|---|---|---|---|---|
| SubmitRequest, one at a time | 100 | 104 | 150 | 601 | 619 |
| ApproveRequest, one at a time | 100 | 121 | 169 | 620 | 646 |
| DispatchShipment, one at a time | 100 | 108 | 131 | 609 | 631 |
| RaisePurchaseNeed, one at a time | 100 | 72 | 96 | 573 | 596 |
| ConfirmReceipt, one at a time | 100 | 107 | 139 | 617 | 654 |
| SubmitRequest, 10 at a time | 100 | 322 | 384 | 376 | 564 |
| ApproveRequest, 10 at a time | 100 | 517 | 840 | 3,611 | **6,018** |
| ReceiveSupply, 10 at a time | 100 | 504 | 857 | 2,986 | **5,871** |
| DispatchShipment, 10 at a time | 100 | 460 | 758 | 3,466 | **5,771** |
| ConfirmReceipt, 10 at a time | 100 | 460 | 752 | 2,953 | **5,768** |
| ApproveRequest, one at a time (throughput script) | 30 | 118 | 142 | 619 | 626 |
| ApproveRequest, 10 at a time, one stock key (throughput script) | 100 | 523 | 857 | 3,065 | **5,902** |

- Write groups within the target: **12 of 12** with one transaction per block (now the setting of the team network), **7 of 12** with
  the earlier setting of 10.
- Ten at a time on one stock key: 11.48 and 1.69 operations a second. Conflicts that were tried again: 0 and 32. Failed operations: 0
  and 0.
- Largest single value: 11,182 ms, a `DispatchShipment` with the earlier setting. Its cause was not investigated.
- Reads, p95: at most 19 ms and 66 ms. The target is 500 ms.
- The [earlier trial](../mac-trial-20270102/README.md) of `dca4975` ran the settings in the other order and also gave 12 of 12 and 7 of 12
  (highest p95 887 ms and 5,907 ms).

## Limits

- The latencies come from a copy on the same computer with the same version and setting, not from the team network itself. A load test
  there would fill its ledger with test records.
- One run of each setting for this version, on battery power. One computer with both organizations on it, one API process, synthetic data.
- The two older-settlement queries look for the known traces of one fault. They do not prove that every old record is right.
- The status of NFR-01 and NFR-03 is the team's decision. This record changes no requirement count.
- Five detail files of the earlier `dca4975` trial were overwritten on the team computer by this run (four for one transaction per
  block, one for ten). Their p50 and p95 values are kept in that trial's summary logs and its README. The script now keeps earlier files.

## The way back

Two backups were made on the team network: one before the contract upgrade (height 348) and one before the block setting (height 351).
They hold private keys and are never shared. Back to ten transactions per block: `recover.sh set-block-count 10`. Back to contract 1.3 on
the same ledger: `upgrade-contract.sh revert`. Back to the saved state: `upgrade-contract.sh restore`, which drops everything recorded after the
backup. Revert was rehearsed for this version on a cloud copy, not on the team computer.
