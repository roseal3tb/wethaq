# Matrices 5.1 and 5.2 of the baseline, row by row, with their evidence

2 January 2027. Evidence names a test that fails if the rule is removed. **C** = contract test, **A** = API test (local ledger),
**F** = step on a disposable Fabric network. Sweeps: **R-C** = `evaluation/gf/gf-sec-cc.mts`, every write function called directly on the
chaincode by every role identity that it does not allow; **R-A** = `evaluation/gf/gf-sec-api.mjs`, every API route called by every role it does
not name. Both read the functions and routes from the code, so a new one is included by itself. They run in `gp2-fabric-az.yml` after the A–Z scenario.

## 5.1 Separation of duties

"Account" is the stable account id that the trusted API sends. Two accounts of one person are not detected (WA-03).

| Pair | Rule | Evidence | Limit |
|---|---|---|---|
| Requester + Receiver, same request | allowed | F: the unit account of A–Z requests and receives; A: `gp2-admin` role combinations | – |
| Requester + approver, same request | refused | C: `phase01` CT-06-3, CT-07-1, CT-10-3; F: S2 (b) direct call | – |
| Warehouse who sent + Receiver, same shipment | refused | C: `phase04` CT-23-1 | also refused by role, R-C |
| Delivery + Receiver, same shipment | refused | C: `phase04` CT-23-1 | – |
| Supplier confirms its own shipment | refused | C: `sod-role-change` purchase chain; A: `gp2-phase03` "the supplier cannot receive"; R-C, R-A | – |
| Raised a need + approves it | refused | C: `phase03` CT-14-1, `f03-dbc33` 9 and 10 | A need the system raised may be approved by the manager whose approval caused it (DBC-33) |
| Recorded a stock adjustment + approves it | **not applicable** | – | Stock adjustment (FR-IN-08, Could) is not built |
| Admin + any operational role or Auditor | refused when the account is saved | A: `gp2-admin` SEC-2, in the API and in the database | An administrator can create a second account (WA-03) |
| Warehouse + Management, a request it carries out | refused both ways | C: `sod-role-change` dispatch, cancellation, settlement, discrepancy; A: `sod-visibility`; F: S19 | See old records below |
| Warehouse + approval of a purchase need | refused | C: `phase03` CT-14-2; R-C, R-A | – |
| *Added:* raised or decided a need + orders it; ordered + receives | refused | C: `f03-dbc33` 2 to 4, `sod-role-change`; F: S19 | stricter than 5.1 |
| *Added:* withdrew an order + receives the rest; accepted for the carrier + releases it | refused | C: `phase03`, `phase04` | stricter than 5.1 |

**Old records.** A settlement made before the rule does not name its author on the request. The contract test "a settlement made before this rule"
shows the exact limit: that author can still dispatch the request; the approver cannot; the operation record on the ledger still names the author, so an
auditor can find the case; and every settlement made after the upgrade is covered. The same holds for a dispatch made before the rule.
On the team's network two read-only queries for the known traces of such settlements returned 0 rows, before and after its upgrade
([record](../mac-upgrade-c2859b8-20270102/README.md)). They do not prove that every old record is right.

## 5.2 Visibility

| Information | Evidence | Limit |
|---|---|---|
| Requests of the own unit, of other units | C: `phase01` CT-08-2; R-C and R-A "scope" part, 404 as for a missing id | – |
| Requests: Warehouse once approved, Procurement when a purchase need came from them | C: `sod-role-change` visibility; A: `sod-visibility` list, filters, detail; F: S19 | – |
| Stock: units see availability only | R-A (the stock routes name Operations roles) | the unit's own stock is visible to it on the ledger |
| Purchase needs: units see state and date only | R-A | – |
| Purchase orders: a supplier sees its own | A: `gp2-phase03` CT-17-1; R-A "scope" part | – |
| Discrepancies: Procurement inbound only; supplier its orders | A: `sod-visibility`, `gp2-phase03` | on the ledger a supplier cannot read a discrepancy; it gets it through the API |
| Serial numbers: not for Procurement; a carrier sees the count only | C: `phase04` carrier read; A: `sod-visibility`, `gp2-phase04` "never the request, serials or reasons"; F: S19 | – |
| Shipments: carrier its own, unit its own, Procurement inbound | C: `phase04`; A: `sod-visibility`; F: S19, S21 | – |
| Forecasts and alerts: Operations roles | R-A | – |
| Audit log: Auditor, Management in part | A: `gp2-admin` audit routes; R-A | – |
| Live notices (SSE) | R-A "SSE" part: another unit's stream receives nothing | – |

These rules protect calls through the API and the contract. Whoever operates a peer or the database reads the data directly (CR-15).
