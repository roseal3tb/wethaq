# Exceptions of the closed supply loop — 2 January 2027

> **Later the same day:** the team's network was upgraded to `c2859b8`, contract 1.4, one transaction per block ([record](../mac-upgrade-c2859b8-20270102/README.md)). What this page says about that network describes the time before.

A record of automated technical validation with synthetic data. It is not a human evaluation and nothing was deployed to the team's network. Historical dispositions (`AUDIT_CLOSURE_2026-12-27.csv`, `RTM_FINAL.csv`) are unchanged.

The existing tests were read first. Most exceptions were already covered; three sequences had never been followed from the first step to the last. They are now tests. **No product defect was found in them, and no product code changed.**

## What was covered already, and what is new

`C` = contract tests in `chaincode/shipment/test/supply/`, `A` = API tests in `wethaq-api/test/`, `F` = `evaluation/gf/gf-az.mjs` on Fabric.

| Case | Already covered | Added now |
|---|---|---|
| Management rejects a purchase and the shortage lasts | C `phase03` (the need is Rejected, nothing left to order); A `gp2-phase05` and F S18 for a need that came from a forecast | A and F S20: the need came from an approved request. Nothing is ordered or raised again by itself, the shortage stays visible, Warehouse raises a new need and the loop closes through it |
| Duplicate prevention | C `phase03` CT-15-4 (two needs for one shortfall); F S14 (one alert converted once); A `gp2-operations` (idempotency) | A and F S20: the same receipt sent twice is one operation, a second receipt of the same shipment is refused, stock rises once |
| Partial fulfilment | C `phase02`, `phase03` CT-22-2, `phase04` CT-23-3; F S3 to S13 | none needed |
| Damaged, short or wrong goods | C `phase03` CT-22-1, `phase04` CT-23-7; F S8, S11 | none needed |
| Replacement and reissue | C `phase03` CT-PO-1, `phase04` CT-24-7; F S9, S12 | none needed |
| Cancellation before the purchase | C `phase01` CT-09, CT-10, `phase03` CT-15-3; A `gp2-phase01` | none needed |
| Cancellation after the supply was ordered | not followed to the end | A and F S20: the shortage disappears, the order stays open, the goods become available stock, the next request uses them without another purchase |
| Stale or altered forecast | A `gp2-phase05` (stale forecast, expired run), F S17 | none needed |
| Ledger and projection agree | A phase tests; F S15 and the workflow's invariant, rebuild and repair steps | the new API test also rebuilds and compares |

## The five quantities stay apart

S20 reads them after every step: physical stock on hand, reserved, available (on hand minus reserved), shortfall (outstanding) and on order (which includes goods in transit). Ordered or travelling goods never count as stock, and a receipt never counts as demand: demand is the approved quantity only (`approved_demand_monthly`).

## Runs

- API test `closed-loop-exceptions.test.ts`: 2 passed (local ledger, in-process PostgreSQL).
- Fabric, a new disposable network: 224 PASS, 0 FAIL with S20. The run on GitHub is in the pull request that adds this file.

## Limits that remain

- After a rejected purchase nothing raises the shortage again by itself. That is the design (a person decides again), so a forgotten shortage depends on someone reading the screen.
- A manual need is not limited by a need that is already open for the same part. Warehouse can therefore ask for more than the shortage; the separate approval by Management is the control.
- Demand for the forecast is the approved quantity in the month of approval. A later cancellation does not reduce it, so a cancelled request still raises the next forecast a little.
