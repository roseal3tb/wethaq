# E-04 task walk by a script, 28 December 2026

A script did the six E-04 tasks once through the portal screens, on a disposable copy of the recovered network with the
same version as the sessions (application `b53bf87`, contract 1.3). It checks the data, the screens and the cards before
the tools go to the ethics committee. **It is not a usability result and says nothing about NFR-04.** No person took part.

| Task | Shortest path from the first page after sign-in | Limit |
|---|---|---|
| T1 | 5 | 5 |
| T2 | 4 | 5 |
| T3 | 4 (the script split the form in two parts and shows 5; the kit counts "quantity and serial numbers" as one) | 5 |
| T4 | 3 without the carrier, **6 with it** | 5 |
| T5 | 4 | 5 |
| T6 | 4 | 5 |

What it showed:

1. **Card T4 could not be done within the limit.** It asked for "carrier CAR-1", but the dispatch screen has no carrier
   field. Assigning one is a second operation on the shipment screen. The carrier was removed from the card, which now
   matches the task in UI/UX section 7. The limit and the 80% target are unchanged. No session had used the old card.
2. **T1 has no margin.** One step back puts it over the limit. Nothing was changed; the pilot P00 will watch it.
3. **New observation, not fixed.** Two writes on the same part at the same moment can stop one of them: the two peers had
   applied different blocks when they signed, so their answers did not match. The API returned 500 without retrying it.
   Nothing was sent or recorded, and the same dispatch passed when run alone. The script had started all tasks together.
   In a session one person uses the system at a time. This is not in the audit register yet; the team decides at the
   final freeze.

`run.txt` has every line, including the failures. `walk.mjs` is the script.
