# Trial upgrade on a temporary copy, team computer, 2 January 2027

> Later the same day the team network itself was upgraded, to `c2859b8`: see [that record](../mac-upgrade-c2859b8-20270102/README.md).
> The text below describes the earlier trial as it was written.

Run by Claude with rose's approval. **The team network itself was not upgraded.** It still runs application `c62d271` and
contract 1.3 at height 348, with the earlier block setting. Only a temporary copy, restored from a new backup, was upgraded,
measured and removed. The commit tried here is `dca4975`. It is not the version the team computer will get: the contract
changed again afterwards (WA-13, WA-14), so the trial is repeated on the final commit before the real upgrade.

The scripts are `fabric/recovered/trial-contract.sh` and `recover.sh` (PR 120). The full logs stay on the team computer. The
numbers below are copied from them, without keys or passwords.

| Check | Result |
|---|---|
| Backup of the team network, restored as the copy | height 348 |
| Copy: contract 1.3 (sequence 3) to 1.4 (sequence 4), migration 023 | passed, height 351 |
| Original rows after the upgrade | 1,412 compared, 0 missing, 0 tables with an unexpected difference |
| Sign-in and portals on the copy | 21 of 21 |
| The six session tasks, one at a time, data number 93 | 6 of 6, by a script: not a usability result |
| End of the copy, after all measurements | height 3,699, rebuild 0 differences, 0 violations in 3,740,084 record checks |
| Team network afterwards | height 348, `c62d271`, contract 1.3, 14 services running |

## NFR-03 on the copy

Target: p95 of writes within 2,000 ms. Write latency in milliseconds, n = 100 (the last but one row: n = 30).
"10" is the setting the team network has now, "1" is one transaction per block.

| Operation | 10: p50 | 10: p95 | 1: p50 | 1: p95 |
|---|---|---|---|---|
| SubmitRequest, one at a time | 603 | 625 | 99 | 144 |
| ApproveRequest, one at a time | 623 | 653 | 120 | 169 |
| DispatchShipment, one at a time | 609 | 633 | 109 | 133 |
| RaisePurchaseNeed, one at a time | 574 | 595 | 73 | 80 |
| ConfirmReceipt, one at a time | 609 | 633 | 106 | 147 |
| SubmitRequest, 10 at a time | 311 | 393 | 319 | 422 |
| ApproveRequest, 10 at a time | 3,512 | **5,862** | 523 | 861 |
| ReceiveSupply, 10 at a time | 3,003 | **5,864** | 517 | 846 |
| DispatchShipment, 10 at a time | 2,986 | **5,781** | 452 | 781 |
| ConfirmReceipt, 10 at a time | 2,979 | **5,801** | 444 | 768 |
| ApproveRequest, one at a time (throughput script) | 622 | 656 | 122 | 125 |
| ApproveRequest, 10 at a time, one stock key (throughput script) | 3,542 | **5,907** | 513 | 887 |

- Write groups within the target: **7 of 12** with the present setting, **12 of 12** with one transaction per block.
- Ten at a time on one stock key: 1.69 and 11.21 operations a second. Conflicts that were tried again: 31 and 7 in 100
  operations. Failed operations: 0 and 0. Reserved equals approved and stays within stock in both.
- Reads, p95: 20 ms or less, and 33 ms or less. The target is 500 ms.

## Limits

- One run of each setting, on battery power. The run with one transaction per block came second, on a longer ledger.
- One computer, both organizations on it, one API process, synthetic data.
- It shows what the setting does on a copy. **NFR-03 stays partially met on the team network** until that network itself is
  upgraded and set, and the measurement is repeated with the final version.

## The same steps on a cloud machine

A synthetic copy of the recovered network, not the team's data.

| Commit | What | Result |
|---|---|---|
| `dca4975` | trial on a copy, six tasks, one transaction per block | passed; 12 of 12 write groups within the target, highest p95 486 ms |
| `dca4975` | setting changed to 1 and back to 10 on the network itself | one configuration block each, nothing else in the channel configuration changed, 0 differences |
| `928488f` | trial on a copy with migrations 023 and 024, six tasks | passed, 0 differences, 0 violations |
| `928488f` | real upgrade, then back to contract 1.3 and `c62d271` on the same ledger | passed both ways, portals 21 of 21 |
| `928488f` | `contentcheck` on the upgraded copy | texts, serial numbers, movements and forecast run: 0 differ. 18 operations are on the ledger but not in the API's table. This fixture had contract tests that wrote without the API, which is the probable reason. They were not traced one by one |

`928488f` is not the final version either: its guide workflow failed in the peer-loss step
([runs of that commit](https://github.com/roseal3tb/wethaq/actions?query=head_sha%3A928488f52df6061742cdeae34701017c7421c636)).
