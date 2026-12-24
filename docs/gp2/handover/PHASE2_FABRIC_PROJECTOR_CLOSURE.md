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

## Pending the laptop Phase-2 sequence (run `phase2-validate.sh`)
Captured under `docs/gp2/evidence/phase2-<date>/`:
1. Fabric↔PostgreSQL consistency (`npm run gp2:rebuild` → 0 differences).
2/3. Restart recovery: checkpoint persists, projector resumes, no reprocessing; ledger-reset guard silent in
   normal operation.
4. Forecasting in fabric mode with historical demand → non-zero item-level forecasts.
5. `./fabric/verify-network.sh` chaincode sequence 1 / version 1.0; `FABRIC_IT=1` integration test.
8. NFR-03 measurement (`npm run nfr`) — target preserved at the default; measured vs the pending team decision
   on the concurrent-latency target recorded in `CLOSURE_READINESS_REPORT.md`.
7. Clean seed verified on a disposable **local** demo-env (alternate ports) — a complete seed, not partial.

## Supported recovery procedure (operational)
- Ordinary restart: just restart the API — the projector resumes from the checkpoint; projection state is
  preserved; nothing is reset.
- Destructive reset is explicit and only for a disposable environment: `npm run seed -- --reset` (now clears the
  projection). When the **Fabric** ledger itself must be cleared, recreate it first on a **disposable** network,
  then reseed. **Never `./fabric/up.sh --recreate` against the team network.**
- If the projection is left behind a recreated ledger, the guard now fails loudly with `gp2_projector_ledger_reset`.

## Merge
Draft lifted to Ready for Review once A-to-Z 16/16 + CI were green. Hold merge until the Phase-2 evidence above
is captured and approved.
