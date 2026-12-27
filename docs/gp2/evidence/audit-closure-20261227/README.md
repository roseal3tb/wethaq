# Audit closure, 27 December 2026: evidence

Everything here was run on version `2010bf5` in the cloud, on a throwaway copy of the recovered network with made-up data. Nothing here
comes from the team's Mac yet. The state of each finding is in `docs/gp2/handover/AUDIT_CLOSURE_2026-12-27.md`.

| File | What it shows |
|---|---|
| `01-rehearsal-update.txt` | app-only update `b7d1fb6` to `2010bf5` with a backup first (`fabric/recovered/update-app.sh`) |
| `02-rehearsal-rollback.txt` | going back to `b7d1fb6` from that backup |
| `03-rehearsal-check-fixes.txt` | WA-19, WA-20 and WA-33: the old and the new version on the same data (`fabric/recovered/check-fixes.sh`) |
| `04-rehearsal-messages.txt` | WA-47 and WA-48 in a browser (`fabric/recovered/check-messages.mjs`) |
| `05-probes-repeated.txt` | the audit's probes again: which findings still happen |
| `WA-31_PROTOCOL.md` | rules of the simulation with waiting demand, written before the run. **The run on the project's data is not done yet** |
| `WA-33_late_parts.py`, `.txt` | model 1.2 against 1.3 on parts introduced later. 1.3 is worse there (WA-67) |
| `WA-65_states.py`, `.txt` | figure 7 against the transitions in the contract |
