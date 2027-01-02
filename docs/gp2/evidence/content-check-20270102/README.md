# What is compared with the ledger, and what is not (WA-68)

Written 2 January 2027. `npm run gp2:content` (`wethaq-api/src/gp2/contentCheck.ts`) is new. It reads only.

## Why it was needed

`gp2:rebuild` replays every block and compares the 12 typed tables column by column. The audit of December 2026 showed
that it stays silent when somebody edits a purchase-need text, a discrepancy text, a readable serial number, a serial's
movement, or forecast values together with their stored hash (`../audit-closure-20261227/08-not-compared.txt`).

## How the check works

The ledger keeps, for every operation, the SHA-256 of everything the API sent (`op~…payloadHash`). The check replays the
blocks, then follows that commitment down to the stored content:

1. `operations.ledger_args` must give the hash on the ledger. An operation that differs is reported and not trusted further.
2. The trusted arguments hold the hash of each text, the serial ids and the hash of the forecast run.
3. Each stored text (with its private nonce), readable serial (with `SERIAL_PEPPER`) and forecast run must give that hash.
4. Serial movements are derived again from the blocks, with the same function as the projector, and compared row by row.

An edit that also rewrites the hash stored beside it is therefore found. A removed text or movement is found too, and so is an operation
sent to the contract without the API: it is on the ledger and has no stored row. The A–Z scenario makes four such calls on purpose.

## Coverage

| Object | Stored in | On the ledger | Compared by | Verify button | Not checked |
|---|---|---|---|---|---|
| Requests, needs, orders, shipments, receipts, discrepancies, stock, quota, policy, waiting list, current serial status | 12 typed tables | the values themselves | `gp2:rebuild`, every column | the request only | – |
| Reason of a request | `supply_requests`, `gp2_content` | hash | rebuild, Verify, `gp2:content` | yes | – |
| Other texts of a request (decision, reduction, repeat warning, cancellation, settlement) | `gp2_content` | hash | `gp2:content` | no, and the screen says so | – |
| Texts of needs, orders (decline, date, withdrawal), carriers (decline, release, transport note), discrepancy decision and disposition, opening stock, voided operation | `gp2_content` | hash | `gp2:content` | no | – |
| Receipt note, reason of a discrepancy, comment of an accepted order | `gp2_content` | **nothing** | nothing | no | always. Counted and printed as not checked |
| Readable serial number | `serial_numbers` | keyed hash (serial id) | `gp2:content` | no | without `SERIAL_PEPPER` |
| Serial movement history and the list of a shipment | `serial_movements` | derived from the serial's writes | `gp2:content` | no | – |
| Arguments of an operation | `operations.ledger_args` | hash | `gp2:content` | no | operations that are not on the ledger |
| Forecast run a purchase need was made from | `forecast_runs`, `forecast_values` | hash | `gp2:content`; also before conversion | no | – |
| Any other forecast run | the same | **nothing** | its own stored hash only (run page) | no | always. Counted and printed |
| Accounts, roles, names, reference lists, settings, alerts, estimates, demand series, audit log, findings, GP1 tables | PostgreSQL | **nothing** | nothing | no | always. Printed in every run |

## Limits

- It runs when an operator runs it. Nothing runs it on a schedule.
- It finds a change; it does not repair it and does not say who made it. A text cannot be rebuilt from its hash.
- The hash proves that a text is the one sent with the operation, not that the text is true.
- It does not claim that every field in PostgreSQL is protected: the last column lists what is not.
- The blocks are read from one peer, as in `gp2:rebuild`. In local mode they come from PostgreSQL itself, so a local run is no evidence.

## Evidence

- `wethaq-api/test/gp2-phase04.test.ts`, `gp2-phase05.test.ts` (WA-68): each kind of edit, made together with its stored hash, is found
  and nothing is found after it is undone; every kind of text the API stores must have a rule, or a test fails.
- On Fabric: `evaluation/gf/content-tamper.sh`, run by the workflow `gp2-fabric-az.yml` after the A–Z scenario (`content-check.txt`).
