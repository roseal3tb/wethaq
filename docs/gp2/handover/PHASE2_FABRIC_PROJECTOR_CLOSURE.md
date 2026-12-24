# Phase 2 — Fabric projector fix: technical closure record

Branch `fix/gp2-fabric-projector` · PR #60. Companion to `../../demo-env/FABRIC_PROJECTOR_ISSUE.md`.

## Defect (confirmed on the real D3 network, not assumed)
In `LEDGER_MODE=fabric`, reads after a write returned 404 indefinitely (the A-to-Z halted at the first
purchase need) although transactions committed on-chain. Root cause: the projector records processed blocks in
`processed_events` keyed by `(block, tx_index)`, unique only within one ledger incarnation. `seed.ts` `--reset`
cleared `event_checkpoints` and the local-mode ledger but **not** the GP2 projection tables. After
`./fabric/up.sh --recreate` (block numbers restart at 0), stale rows shadowed the fresh ledger's blocks, so the
projector recorded each new block as an already-seen duplicate and skipped its write set (checkpoint still
advanced). Evidence: `processed_events` block 44 held tx `8c61…` while the real need tx was `ae8a…`
(`max(block)=67`, 174 rows) on a far-shorter current ledger.

## Fix (smallest, focused — no scope change)
1. `wethaq-api/src/seed.ts`: add the GP2 projection + ledger-derived tables to the `--reset` TABLES list, so a
   reset fully clears projector state and the projection is rebuilt from the current ledger.
2. `wethaq-api/src/gp2/projector.ts`: **ledger-reset guard** — on a `(block, tx_index)` conflict whose stored
   `tx_id` differs from the incoming one, throw `gp2_projector_ledger_reset` (names the fix) instead of silently
   skipping. Turns the silent stall into a loud, diagnostic failure.
3. Opt-in diagnostics (`WETHAQ_PROJECTOR_DEBUG=1`, off by default) in projector + fabric block reader.

No change to endorsement, authorization, separation of duties, or ledger integrity. No `supabase/migrations/`,
`drizzle/`, generated files, or chaincode changes (chaincode is byte-identical to `main`; F-03 intact).

## Verified (automated / already on the laptop)
- **A-to-Z 16/16 in `LEDGER_MODE=fabric`** on the recreated D3 network, with read-after-write succeeding
  (laptop run 2026-12-24, after the fix; `demo-env/fixtures/az-local.mjs`).
- Full API unit suite **320 passed / 9 skipped**; F-02 (`test/f02-history.test.ts`) and F-03
  (`test/f03-dbc33.test.ts`) **12 passed**; new regressions `test/seed-reset-projection.test.ts` and
  `test/projector-ledger-reset.test.ts` pass.
- **CI 14/14 green** on the PR head.
- Chaincode identical to `main` (`git diff main…HEAD -- chaincode/` empty).

## Phase-2 laptop results (2026-12-24, evidence `docs/gp2/evidence/phase2-20261224/`)
1. **Fabric↔PostgreSQL consistency — PASS.** `gp2:rebuild`: "Rebuilt blocks 0..63 (64 blocks): 109 keys,
   0 differences, 0 typed-table differences."
2/3. **Restart recovery + checkpoint — PASS.** After a clean restart the projector resumed from checkpoint
   (block 63, complete); ledger-reset guard not triggered in normal operation (expected).
4. **Forecasting in fabric mode — PASS.** Run `FR-2026-000001` produced a non-zero item-level forecast
   (SP-004, 6 months ahead, 2.00). Only SP-004 carried an authorized policy + demand in the fabric DB after the
   reset, so one item forecast; the local disposable env confirms the full 5-item path.
5. **Chaincode version/seq — PASS** (sequence 1, version 1.0, approved by Org1MSP and Org2MSP).
   **`FABRIC_IT` integration — 2/9 (does not pass on this ledger).** All 7 failures cascade from Case A
   `POST /shipments` → HTTP 502, `ledger_submission_failed … Shipment SHP-2026-0001 already exists`. See the
   limitation below — a test-data precondition, not a defect in this fix.
8. **NFR-03 — performance target PASS, reliability/throughput demos blocked by the same precondition.**
   Ledger write average 36 ms and reads p95 120 ms, both far under the preserved 2000 ms target; 13 security
   checks pass. The "20 concurrent" / "10-workflow" / rule demos fail because every new GP1 shipment collides
   ("already exists"); the lone security FAIL is a 429 rate-limit during the burst (harness artifact, not a
   vulnerability). Report: `wethaq-api/nfr-results/nfr-2026-12-24T18-27-29.md`.
7. **Clean seed on a disposable LOCAL env — PASS** (alternate ports): 6 organizations, 10 users, 60 parts,
   180 inventory positions, 48 shipments replayed (120 transactions) — a complete seed, not partial.

## Known limitation — FABRIC_IT / NFR reliability need a freshly recreated + seeded ledger
The GP1 demonstration shipments `SHP-2026-0001..0048` already exist on the current Fabric ledger (which was
deliberately **not** recreated, per the preservation constraint), while `seed --reset` restarts the PostgreSQL
GP1 shipment-id counter at 1. So every new GP1 shipment create collides on-chain
(`Shipment SHP-2026-0001 already exists`, chaincode 500 → API 502), and the reliability/throughput demos find no
fresh shipment in a suitable state. This is a **test-data precondition, not a defect in the projector fix and not
a regression**: the GP2 A-to-Z (16/16 in fabric) and the Fabric↔PostgreSQL rebuild (0 differences) exercise the
fixed path end-to-end, the chaincode is byte-identical to `main`, and the full unit suite (320 passed) with
F-02/F-03 is green. A clean `FABRIC_IT` 9/9 and full NFR reliability pass is obtained only on a freshly
recreated + seeded network — previously validated on a disposable D3 network — which the safety constraint
(`never up.sh --recreate` against this ledger) correctly forbids here.

## Supported recovery procedure (operational)
- Ordinary restart: just restart the API — the projector resumes from the checkpoint; projection state is
  preserved; nothing is reset.
- Destructive reset is explicit and only for a disposable environment: `npm run seed -- --reset` (now clears the
  projection). When the **Fabric** ledger itself must be cleared, recreate it first on a **disposable** network,
  then reseed. **Never `./fabric/up.sh --recreate` against the team network.**
- If the projection is left behind a recreated ledger, the guard now fails loudly with `gp2_projector_ledger_reset`.

## Merge
Draft lifted to Ready for Review once A-to-Z 16/16 + CI were green. Phase-2 evidence is now captured
(`docs/gp2/evidence/phase2-20261224/`). Recommendation: merge the projector fix; the FABRIC_IT/NFR reliability
items are gated on a fresh ledger recreate that is out of scope here (limitation above), not on this change.
**Hold merge until the user approves the final evidence.**
