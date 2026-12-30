# Update of the team computer to `c62d271`, 30 December 2026

Run by Claude on the team computer, with rose's approval. The application changed from `b53bf87` to `c62d271` (PR 80:
readiness check and carrier page). The contract, the ledger, the certificates and the volumes did not change.
The full logs stay on the team computer. This file is a summary without keys or passwords.

| Check | Result |
|---|---|
| Backup before the update (`before-app-c62d271-1230-0534`) | 7 of 7 checksums match, and a temporary copy was restored from it |
| Ledger height before and after | 348 and 348, with the same last block hash on both peers |
| Contract | 1.3, sequence 3, unchanged |
| Readiness: database, two peers, orderer, projector | all ready |
| `rebuild` | 0 differences |
| `blockcheck` | 0 violations |
| Sign-in and portals | 21 of 21 |
| Rows during the update | unchanged. The sign-in checks afterwards added 14 rows to `audit_log` (191 to 205) |
| Prepared data for the pilot and the experts (92, UX03 to UX10) | unchanged and not used |

## The six session tasks

A script did the tasks one after the other, with data number 93, on a temporary copy that was deleted afterwards.
The copy ended at height 381 with 0 differences and 0 violations.

| Task | Result | Steps in the session kit |
|---|---|---|
| T1 | passed | 5 |
| T2 | passed | 4 |
| T3 | passed | 4 (the script itself counted 5) |
| T4 | passed | 3 |
| T5 | passed | 4 |
| T6 | passed | 4 |

This shows that the tasks can be completed on this version. It is not a usability result, because no person did them.

## Seen during the tasks

In T3, after "Confirmed on ledger", the receipt form stays filled and shows "Only 0 units are still awaited in this
shipment." The receipt is recorded correctly, but the message can confuse a participant (KB-17). It was not changed.

## Forecast container

Python 3.13.18, psycopg 3.3.11, pip 26.2.2. It has no numpy or pandas.

## Limits

One update on one computer. The team network was stopped for some minutes during the update and during the copy.
