# Phase scripts (GP2 Phases 00A to 05)

These are the scripts that produced the phase logs in `docs/gp2/evidence/phases/`. They were run on Claude's
sandbox during development and are kept here so the evidence can be traced and re-run. They are not part of the
application.

| Folder | What it holds | Logs |
|---|---|---|
| `p00a/` | Fabric spike (Org3/Org4, S1..S9), client tests, Node 22 image with the CA | `docs/gp2/evidence/phases/p00a/` |
| `p00b/` | crash and restart tests, HTTP smoke tests on Fabric | `docs/gp2/evidence/phases/p00b/` |
| `p01/` .. `p05/` | `e2e-pN.mjs`: the phase's end-to-end run on Fabric through the API | `docs/gp2/evidence/phases/p01/` .. `p05/` |
| `p03/`, `p04/` | `p3-demo-accounts.sql`, `p4-demo-accounts.sql`: sandbox accounts for those runs | |
| `p04/pw-setup.mjs` | sets policy and opening stock for the Playwright delivery specs | |
| `p05/p5-demo-parts.sql` | demo parts used by the forecasting run | |

Notes:

- Every script that signs in needs `PASS` set to the demo password of your installation (`DEMO_PASSWORD` in
  `wethaq-api/.env`). The password is never written in the repository.
- Part numbers, operation ids and request ids in the scripts and logs belong to the sandbox database at the time
  of the run. On a fresh installation, use new part numbers as the usage line at the top of each script says.
- For the closure and GF evaluation use the newer scripts in `evaluation/gf/`, `evaluation/closure/` and
  `evaluation/demo/` (see `docs/gp2/INDEX.md`).
