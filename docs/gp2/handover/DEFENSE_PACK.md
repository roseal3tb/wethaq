# WETHAQ GP2 — Demonstration script and defense preparation

For the team. English is what you say to examiners; **بالعربي** is how to understand it. Every claim here is backed
by the RTM (`RTM_FINAL.md`) or the audit register (`FINAL_AUDIT_REGISTER.md`). Where something is not proven, the
answer says so: an honest limitation is safer than a claim an examiner can break.

## 1. The project in one minute

**Problem.** A central supply organisation serves many units. Today a unit asks by phone or paper, the warehouse
cannot see eligibility or previous requests, nobody can follow the request to delivery, and records can be changed
by whoever controls the database.

**What Wethaq does.** One traceable loop from a unit's request to its verified receipt: eligibility and monthly
quota, management approval with reasons, atomic stock reservation, automatic purchase needs for shortages,
procurement and supplier fulfilment, delivery, and receipt confirmed only by the receiving unit. Every state change
in the portals is a Hyperledger Fabric transaction endorsed by the peers of two organisations, which in the prototype run on
one host. A forecast warns before stock runs out; a person always decides.

**بالعربي:** وثاق يربط الجهة الطالبة بالمستودع والإدارة والمشتريات والمورد والناقل في حلقة واحدة. كل خطوة مسجلة
على Fabric بتوقيع طرفين. أي تعديل في قاعدة البيانات على الكميات أو الحالات أو الأشخاص أو التواريخ أو المبررات ينكشف.
ولأن الشبكة في النموذج على جهاز واحد نديره نحن، فاستقلال الجهتين تصميم لم يُطبّق بعد. والذكاء الاصطناعي ينبّه فقط، ما يعتمد ولا يشتري.

## 2. Demonstration script (fresh install, synthetic data)

Prepare: RUNBOOK.md §4 install, `DEMO_ROLE_SWITCH=false`, forecast service running, two browser profiles. Accounts
are the seeded demo accounts (password from your local `.env`, never on a slide).

### 2.1 Reactive loop, A to Z (≈ 8 min)

| Step | Who (account) | Action | What to point at | Requirement |
|---|---|---|---|---|
| 1 | Requester (`unita@`) | New request: part, quantity, priority, reason code + text | Only authorized parts listed; short reason refused | FR-RQ-01..03 |
| 2 | Management (`management@`) | Open review | Quota left, unit history, repeat warning, each rule's result | FR-RQ-04,05,07 |
| 3 | Management | Approve a reduced quantity with a reason | Requested and approved kept apart | FR-RQ-10 |
| 4 | — | Show the request | Reserved = min(approved, available); shortfall → system purchase need | FR-IN-01,03 |
| 5 | Management | Approve the purchase need | Same manager allowed for a system need (DBC-33); a manual need raised by someone else | FR-PR-03 |
| 6 | Procurement (`procurement@`) | Issue the order to SUP-1 | Management cannot issue (403) | FR-PR-02,04 |
| 7 | Supplier (`supplier1@`) | Accept on the order's date or offer another one for Procurement to decide, ship with serials | Another supplier gets 404 | FR-PR-05,06, FR-SC-04 |
| 8 | Warehouse (`dispatcher@`) | Receive: one damaged | FIFO gives stock to the oldest approval; damaged quarantined with a discrepancy | FR-PR-07, FR-IN-05 |
| 9 | Warehouse | Dispatch, assign carrier | Partial dispatch allowed | FR-IN-04, FR-DL-01 |
| 10 | Carrier (`carrier1@`) | Picked up → in transit → delivered | Carrier never sees the request or serials | FR-DL-02,03 |
| 11 | Receiver (`receiver.ds@`) | Confirm receipt | "Delivered" by the carrier is not receipt; only the unit confirms | FR-DL-05..08 |
| 12 | Requester | Request detail | Status at every step, then Closed – Fulfilled | FR-RQ-12, FR-DL-09 |
| 13 | Auditor (`auditor1@`) | Verify & History | Ledger history with committed and rejected operations | FR-BC-01,03, FR-AU-01 |

**بالعربي:** الحلقة كاملة: الطلب ← الاعتماد ← الحجز ← العجز يولّد احتياج شراء ← الإدارة تعتمد الاحتياج ←
المشتريات تصدر أمر الشراء ← المورد يشحن ← المستودع يستلم ويوزع بأقدمية الاعتماد ← الصرف ← الناقل ← الجهة تؤكد
الاستلام بنفسها ← يغلق الطلب. هذا بالضبط "القصة من A إلى Z" اللي طلبتها الدكتورة.

### 2.2 Proactive loop (≈ 3 min)

1. Warehouse: Forecasts → "Run forecast now"; show the run, its data cutoff and SHA-256 check.
2. Show a part with no history and no similar parts: "No forecast" (never a zero) and the manual-estimate panel
   (FR-AI-08). Record a documented estimate with its range; explain it applies from the next run.
3. Alerts → open alert → convert to purchase need (once only; a second conversion is refused).
4. Show that the need is *Raised*: Management decides, Procurement orders. Nothing was approved by the model.

**بالعربي:** التنبؤ يقترح ويطلق تنبيه، والمستودع يحوله لاحتياج، والإدارة والمشتريات يقررون. الصنف الجديد بلا سجل
ولا أصناف مشابهة ما ياخذ صفر؛ ياخذ "لا يوجد تنبؤ" ويُطلب له تقدير يدوي موثق بمداه.

### 2.3 Integrity and security (≈ 3 min)

- Try to approve your own request → refused in the API and in the chaincode (SOD_VIOLATION).
- Call an ops route with the unit token → 403. Another unit's request → 404 (no information leak).
- Show a committed business rejection (e.g. over quota) in the ledger history with its rule.
- Explain the E-08 result: an administrator who edits a request, order, shipment or stock field, or the reason of a request, in the
  projection is detected in both designs when the check is run; an administrator
  who rewrites history consistently is detected only with Fabric, because blocks live on the peers and need two
  organisations' endorsement.

### 2.4 Fallbacks

| If… | Do |
|---|---|
| Fabric is down | Switch to the recorded run (screenshots/video) and say so; the local ledger runs the same chaincode code but is not Fabric evidence |
| A write stays "in flight" | It is waiting for commit; the Resumer finishes it. Show the operation record |
| Forecast run stuck | A dead worker's run is recovered on the next pass (claimed_by set); a run left by an older worker needs the operator SQL in forecast-service/README.md |
| Login rate-limited | Wait one minute (10 attempts/min) |

## 3. Presentation structure (aligned with the implementation)

1. Problem and stakeholders (supervisor's questions S1–S10) · 2. Objectives and scope (what is out: payment, IoT,
classified or current operational military data, production) · 3. Requirements (59 FR, 5 NFR; 3 deferred Could) · 4. Architecture (portals, API,
PostgreSQL projection, Fabric D3, forecast service) · 5. Blockchain design and justification (threat model, E-08) ·
6. Forecasting (method, walk-forward on RAF, cold start, decision support) · 7. Security (roles, SoD, scope) ·
8. Demo · 9. Evaluation (what met, what did not: NFR-03 concurrent) · 10. Limitations and future work.

## 4. Questions examiners are likely to ask

**Q1. Why blockchain and not a database with an audit log?**
EN: Under our threat model the risk is an insider with database control rewriting history. With an audit table, the
same administrator can rewrite the table, the history and the projection consistently; our E-08 test showed that the
centralized baseline does not detect this. On Fabric the history is on the peers of two organisations and a write
needs both endorsements. If the two organisations are really independent, one administrator cannot rewrite history alone. In
our prototype we operate both, so we show the mechanism, not the independence. The cost is latency (sequential p95 ≈ 0.6 s vs
≈ 0.07 s). We do not claim blockchain is the only option: an independently anchored append-only log is an
alternative we did not evaluate (D-01, open).
بالعربي: الخطر اللي نحميه منه: شخص عنده صلاحية القاعدة يعدّل التاريخ. بقاعدة مركزية يقدر يعدّل كل شيء بشكل
متسق وما ينكشف. على Fabric يحتاج موافقة منظمتين، وهذا يفيد فقط إذا كانتا مستقلتين فعلًا؛ في نموذجنا نشغّل الاثنتين، فنعرض الآلية لا الاستقلال. التكلفة: أبطأ. وما نقول إنه الحل الوحيد.

**Q2. Is the system decentralized?**
EN: Partly, and we say exactly how. Endorsement requires Org1 and Org2 peers (D3 policy); Org3/Org4 are client
organisations. But in our deployment one API process holds the role identities and attributes the employee
(`actorId`) — that gateway is a trust boundary — and all nodes run on one host. So we demonstrate multi-organisation
endorsement and tamper evidence, not independent operation by separate organisations.
بالعربي: فيه منظمتين لازم يوقعون، لكن الـ API واحد ويحمل الهويات، والشبكة على جهاز واحد. فما ندّعي لامركزية
تشغيلية كاملة.

**Q3. What exactly is enforced on-chain and what off-chain?**
EN: On-chain: role and organisation per function, allowed state transitions, separation of duties (including the
actor rule for purchase orders), idempotency, quotas, reservations, FIFO allocation, quantity invariants, serial
matching, committed rejections. Off-chain (API): reason text length, the repeat-request warning computation, rate
limits, session handling; their content is hashed on chain where it matters.
بالعربي: القواعد الكمية والصلاحيات وفصل المهام على العقد الذكي؛ طول المبرر وحساب تحذير التكرار في الـ API.

**Q4. Two approvals at the same time for the last 10 units?**
EN: Both read the same stock key; Fabric's MVCC validation makes only one valid, the other retries on the new state.
Tested: no double allocation (FR-IN-02). The price is latency under contention (NFR-03 below).

**Q5. Did you meet NFR-03?**
EN: Sequential writes, yes (p95 ≈ 0.6 s on the team's 500 ms batch timeout). Ten concurrent writes on the same stock
record, not on the team's configuration: each block can validate only one of them (we measured 450 MVCC conflicts for
100 writes, one valid write per block), so the tenth waits ten block intervals, ≈ 5.5 s. We kept the single stock key
because it is what makes reservation atomic. In a controlled experiment that changed only the orderer's batch timeout,
100 ms brought the concurrent p95 to 1.7–1.9 s in four runs, with no double allocation. That is a measured result on a
disposable single-host network. On 26 Dec we repeated it three times on a clone of the recovered team network: 1.8–2.5 s on the contended key; all 21
sequential or independent groups and 8 of 15 contended groups within 2 s, and 8 operations that failed before ordering. Still no double allocation, but not stable, so we kept 500 ms and report NFR-03 as partially met. A re-run on 24 Dec 2026 with 100 committed operations per workload gave the same
picture: sequential p95 578–597 ms, ten concurrent on one stock record 5.2–5.3 s, no operation lost. So did a clone of the
recovered team network on 25 Dec: 593–641 ms and 5.4–5.6 s.
بالعربي: المتتابع ناجح. المتزامن على نفس الصنف ما نجح بإعداد الفريق لأن كل بلوك يقبل عملية وحدة. جربنا تقصير مهلة
البلوك إلى 100ms فنزل p95 تحت ثانيتين في أربع تجارب بدون أي حجز مزدوج. ولما أعدناه ثلاث مرات على نسخة من شبكة الفريق طلع 1.8–2.5 ثانية وفشلت 8 عمليات، فما اعتمدناه وبقينا على 500ms.

**Q6. Why this forecasting method? Is it the best?**
EN: Demand for spare parts is intermittent. We compared naive, SES, Croston, SBA, TSB, a 12-month moving average and a
gradient-boosting model with walk-forward evaluation on the RAF dataset (5,000 series). The deployed method selects
SES or SBA by demand pattern; it is slightly better than naive on RMSSE (0.601 vs 0.626) and worse on MASE and MAE. An
all-zero forecast scores best on error metrics because most months are zero — which is why error metrics alone do not
choose an inventory policy. RAF is proxy data, not Wethaq demand. We claim a transparent, reproducible baseline, not
the best model. In the inventory simulation a fixed reorder point with safety stock does as well as the forecast-based ones. We
use the forecast as an early warning, and we do not claim that it improves service.
بالعربي: ما ندّعي أفضل نموذج. اخترنا طريقة واضحة وقابلة لإعادة الإنتاج، والتقييم على بيانات RAF البديلة. وفي محاكاة المخزون، حد ثابت مع مخزون أمان أعطى نفس نتيجة الحدود المبنية على التنبؤ، فالتنبؤ عندنا إنذار مبكر ولا ندّعي أنه يحسّن الخدمة.

**Q7. What is the "90% range"?**
EN: It is a heuristic range (1.645 × residual or group spread), now labelled "Estimated range". We did not measure its
empirical coverage, so we do not call it a 90% prediction interval.

**Q8. New part with no history?**
EN: If similar parts (same demand class and criticality) have history, the group mean is used (cold start). If not, no
forecast is shown (never a zero) and Warehouse or Procurement records a documented manual estimate with a range; the
next run uses it, labelled as manual. Its accuracy is not evaluated.

**Q9. Can the AI buy something?**
EN: No. No forecast route approves or orders anything, and the service works under a restricted database role that it takes
after connecting; both are tested. Separate logins are future work.

**Q10. Who checks the person behind an action?**
EN: Login and roles in the API; the chaincode checks the Fabric identity's organisation, role attribute and scope and
compares the gateway-supplied `actorId` for conflicting duties. So it guarantees that the two employee identifiers differ, not that two
different people acted. Individual employees do not hold Fabric keys, so we do not claim per-employee non-repudiation.
بالعربي: العقد يضمن أن رقمي الموظفين اللذين يصلانه مختلفان، ولا يضمن أن شخصين مختلفين نفذا العملية.

**Q11. What did you test, and what is not tested?**
EN: Automated: chaincode 186 tests including property tests, API suites per phase, frontend unit tests, browser tests of the
GP1 dashboard at four screen sizes, the portal suite on a prepared environment, accessibility scans, database migration/restore, and Fabric runs on disposable networks (A–Z 111/111,
integration 9/9, F-02 22/22, F-03 9/9, history 82/82). On 25 Dec the team's original network was recovered from its backup and upgraded; on it A–Z
passed 16/16, F-02 6/6 and F-03 8/8, with every original block and database row preserved. Not yet: usability with real volunteers, manual
screen-reader checks and domain-expert validation.

**Q12. What did the supervisor ask and where is it?**
EN: See FINAL_AUDIT_REGISTER §6: request origin and screens, A–Z story, status visibility, approval, stock and
procurement, supplier access, AI alerts with procurement approval, the role of blockchain, and a clear Arabic
explanation.

**Hard follow-ups**
- "Your peers run on one machine — so one person controls everything?" Yes, in this prototype; the design separates
  organisations, the deployment does not. Production would need separate hosts and key custody per organisation.
- "Can someone who approved a request also dispatch it?" Not with one account: the two roles cannot be held together. If an
  administrator moves that person to the warehouse role in between, the contract does not stop it. We found this in our own
  audit; the check needs a chaincode upgrade, so it is listed as a limit (report §8.2).
- "Couldn't the API forge an `actorId`?" Yes, the gateway is trusted for employee attribution (CR-22). The chaincode
  still enforces organisation, role and scope of the identity that signs.
- "Is RAF realistic for military parts?" It is real demand of a military organisation, the UK Royal Air Force, but
  public and historical (1996–2002). We use it as a proxy for intermittent demand: it tests the method, not Wethaq's own demand
  and not current military demand. No classified or operational data was used. Domain validation is pending.

Full answers to the four hardest questions (an administrator who creates a manager account, the value of the forecast, database changes that
are not detected, no real user yet), in Arabic and English with their evidence, are in `AUDIT_CLOSURE_2026-12-27.md`.

Fill rates of 99.87% (fixed reorder point) and 99.89% (with a forecast) are confirmed: the simulation was repeated on the original panel with demand that waits (WA-31), and
both stayed the same. Always say three things with them: the demand is synthetic; the difference of 0.014 points cannot be told from zero, so we do not claim
that the forecast raises the fill rate; and the alert rule of the prototype, ordered exactly, serves only 64%, because it has no safety stock (WA-32).

## 5. Limitations to state before they are asked

Single-host Fabric; shared gateway identities; hashed content that no program compares yet (WA-68); NFR-03 concurrent latency; RAF proxy data; heuristic forecast ranges;
no human usability results yet; synthetic policies; three Could requirements deferred (FR-IN-08, FR-DL-11, FR-AU-02);
the team's original network was deleted from its host on 24 Dec 2026 and recovered from its backup on 25 Dec. The recovered
state is that of 23 Dec, 05:26 Riyadh time (blocks 0–67); a transaction written after it, if there was one, is not in it. The final Fabric results (24 Dec) come from a disposable network.

## 6. Presentation draft (12–15 slides)

| # | Slide | Content (all from the report and RTM) |
|---|---|---|
| 1 | Title | WETHAQ, team, supervisor |
| 2 | Problem | Phone/paper requests; no status for units; no eligibility view; editable records (supervisor S1–S3, S8) |
| 3 | Objectives and scope | Five objectives (report §1.3); out of scope: payment, IoT, classified or current operational data, production |
| 4 | Related work | Comparison table (report §3.2): Farm-to-Fork, TrustDose, WETHAQ |
| 5 | Requirements | 59 FR / 5 NFR; 56 FR implemented (two partly), 3 Could deferred; status from the RTM: 48 of 64 verified (a count, not a completion percentage) |
| 6 | Process | Figure 04 (reactive and proactive loops) |
| 7 | Architecture | Figures 02 and 03 (trust boundary at the gateway) |
| 8 | Blockchain design | D3 policy, rules on chain, committed rejections, history |
| 9 | Forecasting | Regimes incl. manual estimate (Figure 09); decision support only |
| 10 | Demo | §2.1–2.3 live, fallback recordings ready |
| 11 | Evaluation | A–Z 111/0 on Fabric; security sweeps; E-08 vs centralized |
| 12 | Performance | NFR-03 table: 500 ms vs 100 ms; cause; why 100 ms was not adopted |
| 13 | Forecast results | Table of report §7.6; zero-forecast paradox; coverage |
| 14 | Limitations | §5 of this pack; pending human evaluation; audit: 69 findings, 66 of the audit plus WA-67, WA-68 and WA-69 found while closing it; states from `AUDIT_CLOSURE_2026-12-27.md` |
| 15 | Conclusion and future work | Report §9 |
