# Recovery and upgrade of the original team network: evidence

Produced by `fabric/recovered/recover.sh` on the team's laptop on 25 December 2026 (Riyadh time), except file 00. The files are the script's own
output, with the home directory written as `~`. They hold no key, certificate, password, dump or ledger archive; those stay on the laptop.

| File | Content |
|---|---|
| `00-isolated-rehearsal.txt` | first rehearsal on copies, 24 December: 18 of 18 |
| `01`, `SUMMARY.txt` | SHA-256 manifest of the three original folders (hash of each full list; the lists stay on the laptop) |
| `02`, `02b` (two) | working copies; new records of the other containers after Docker stopped (02:35) and the laptop shut down (02:49) |
| `03`, `04` | the restored baseline and its synchronized backup, before any change |
| `03-baseline.earlier-023649`, `08-evaluation-clone.earlier-033123` | runs cut off when Docker stopped and when the laptop shut down; repeated from their start |
| `03-baseline.earlier-023958` | a complete baseline run: one check failed, only because Docker had restarted the other containers; repeated in `03` |
| `05` to `07` | upgrade, complete application, backup after the upgrade |
| `08`, `08a` to `08i` | acceptance and NFR-03 (BatchTimeout 500 ms) on a temporary clone, removed afterwards |
| `09`, `10` | acceptance on the recovered network itself (its 31 blocks of labelled records are permanent); final state after a full restart |
| `02b-*-1226-0431`, `11-*` | 26 December: NFR-03 with BatchTimeout 100 ms, three runs on a temporary clone; not adopted. "got '10'" in `11-batch-timeout-trial.txt` counts lines; 8 operations failed |

Results and limits: `docs/gp2/handover/FABRIC_RECOVERY_PLAN.md` §10.
