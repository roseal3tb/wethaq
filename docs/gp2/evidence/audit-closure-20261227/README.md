# Audit closure, 27 December 2026: evidence

Files 01 to 10 were run in the cloud, most of them on a throwaway network built like the recovered one, with made-up data, on version `2010bf5`.
Files 11 to 13 come from the team's Mac: the recovered network, now on `207eb47`, and the project's own simulation panel. The state of each finding is in
`docs/gp2/handover/AUDIT_CLOSURE_2026-12-27.md`.

| File | What it shows |
|---|---|
| `01-rehearsal-update.txt` | app-only update `b7d1fb6` to `2010bf5` with a backup first (`fabric/recovered/update-app.sh`) |
| `02-rehearsal-rollback.txt` | going back to `b7d1fb6` from that backup |
| `03-rehearsal-check-fixes.txt` | WA-19, WA-20 and WA-33: the old and the new version on the same data (`fabric/recovered/check-fixes.sh`) |
| `04-rehearsal-messages.txt` | WA-47 and WA-48 in a browser (`fabric/recovered/check-messages.mjs`) |
| `06-every-column.txt` | WA-20: each of the 189 columns of the twelve tables that mirror the ledger, edited one at a time on data from Fabric blocks. `2010bf5` finds 189, `b7d1fb6` finds 94. The complete second run of `check-fixes.sh`, which now contains this check |
| `07-every-column-test.txt` | WA-20: the automated test on a clean checkout of `2010bf5`, 29 of 29; it also invents and removes rows |
| `08-not-compared.txt`, `WA-68_not_compared.sh` | WA-68: content with a value or hash on the ledger whose edit is **not** found by `2010bf5` |
| `09-missing-part-or-account.txt` | WA-19 on the throwaway network, in two cases: a backup without a later **part** stops the projector (still so on `2010bf5`, reported with 503, continues when the part is put back), and one without a later **account** (fixed) |
| `05-probes-repeated.txt` | the audit's probes again: which findings still happen |
| `WA-31_PROTOCOL.md` | rules of the simulation with waiting demand, written before the run |
| `11-mac-wa31.txt` | WA-31 on the team's Mac with the original panel: the published figures were reproduced, then demand waited. Result file `analysis/results/inventory_backorder.json` |
| `12-mac-checks.txt` | the Mac: both updates with their backups, and WA-19, WA-20, WA-33 and WA-69 on copies of its database, including the two runs that failed |
| `13-mac-messages.txt` | the Mac: WA-47 and WA-48 in a browser |
| `10-stays-stopped.txt`, `WA-69_lock.mts` | WA-69: after a stop the projector could wait for its own lock and not continue; before and after PR #66; and WA-23, two projectors with an idle connection |
| `WA-33_late_parts.py`, `.txt` | model 1.2 against 1.3 on parts introduced later. 1.3 is worse there (WA-67) |
| `WA-65_states.py`, `.txt` | figure 7 against the transitions in the contract |
