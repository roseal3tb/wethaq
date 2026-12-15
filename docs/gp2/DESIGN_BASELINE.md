# وثاق GP2 — خط التصميم المجمّد (DESIGN_BASELINE)

**الحالة:** [PLANNED] قرارات فريق (DD). هذا الملف هو المرجع الوحيد لما يُبنى في GP2. أي وظيفة تبقى [PLANNED] حتى اختبار مُشغّل مرتبط بـ commit (IE).
**قرارات الفريق لا تُنسب للمشرفة**، وعدم اعتراضها ليس موافقة رسمية.

## 1. الوثائق المجمّدة (Claude Docs)

| الوثيقة | الإصدار | الرابط |
|---|---|---|
| Proposed Requirements Baseline | V1.3 | https://claude.ai/artifact/DaNF2y86erBV3sZyHaSUQC |
| System Architecture | V1.3 | https://claude.ai/artifact/EV5WRgvKxzd2zTvixzsysa |
| Database Design | V1.2 | https://claude.ai/artifact/JstNoi1aDdbgLUg8g6ko3b |
| Chaincode Design | V1.2 | https://claude.ai/artifact/VW8WjzV3fDhCAzuQKUyxgk |
| API Design | V1.1 | https://claude.ai/artifact/929oQYrbfxXf1e5mBMXrgL |
| UI/UX Design | V1 | https://claude.ai/artifact/JmNNwPhuM8GuaZNv6XZkUr |
| Cross-Document Correction Register | V1 | https://claude.ai/artifact/2V22p1FACNh8EAANYccTVo |
| Final Design Consistency Patch (FDP-01..13) | V1 | https://claude.ai/artifact/V6tm2XaH4rcDgZGgjaFSh3 |
| Implementation Plan | V1 | https://claude.ai/artifact/MRdJD35bf1et1mEvEqUncG |
| Phase 00A Report | 15 Dec 2026 | https://claude.ai/artifact/EenZhh1fhT41TtssBSFh7d |

**الترتيب عند التعارض:** القسم 2 أدناه (DBC) ← FDP V1 ← Correction Register V1 ← بقية الوثائق.

## 2. قرارات سارة على نتائج Phase 00A (15 Dec 2026)

| # | القرار |
|---|---|
| D1 | Phase 00B يبدأ من main @ `63030cd` (حلقة الطلب مدموجة فيه) |
| D2 | tag `gp1-final-evidence` على `dd02e73` (محتوى `wethaq-gp1-submission.zip`)، يُنشأ بموافقة صريحة |
| D3 | Org3/Org4 client-only مع تعديل سياسات القناة (`LifecycleEndorsement` و`Endorsement` = `AND(Org1.peer, Org2.peer)`) |
| D4 | DBC-33: فصل المهام للاحتياج الآلي |
| D5 | DBC-02: شحنة المورد بلا ناقل في Phase 03 |
| D6 | DBC-53: تصحيح خطوة E2E في `fabric.yml` |

العمل على فرع `gp2/p00b` وPR؛ لا merge ولا tag ولا push إلى main إلا بموافقة سارة.

---

## 3. تصحيحات ملزمة قبل البناء (DBC-01..53)

### 0. حقائق من Phase 00A تغيّر الخطة

| # | الحقيقة (مشغّلة أو مقروءة من المستودع) | الأثر |
|---|---|---|
| F-1 | حلقة الطلب **مدموجة في main** منذ 13 Dec (PR #23، merge `63030cd`)، وتشمل `a91245f` و`4be503d` و`c5be023` | وسم [UNMERGED] يُلغى. P-04 صار تحققًا من main، لا قرار دمج |
| F-2 | main يحوي `008_unit_authorizations.sql` | migrations GP2 تبدأ من **009** (الجدول §7 أدناه) |
| F-3 | محتوى `wethaq-gp1-submission.zip` يطابق شجرة `dd02e73` تمامًا، وsha256 مطابق | الـ tag المقترح على `dd02e73`، لا على رأس main |
| F-4 | Gateway Commit Status يعيد `blockNumber`، `code`، `successful`، `transactionId` فقط | `txIndex` من البلوك الكامل أو `qscc GetBlockByTxID` |
| F-5 | نفس المعاملة الموقعة (نفس txId) تُقبل من الـ orderer مرتين؛ الثانية تُسجل `DUPLICATE_TXID` في بلوك لاحق، وCommit Status للنسخة الثانية يعيد نتيجة الأولى `VALID` | الموضع = (block, txIndex)؛ txId وحده ليس مفتاحًا |
| F-6 | مع 4 منظمات، `LifecycleEndorsement = MAJORITY` يمنع commit للـ chaincode؛ تعديلها يحتاج توقيع 3 من 4 Admins | تهيئة القناة تشمل تعديل السياسة، وOrg3 Admin يوقّع محليًا |

---

### 1. تبعيات المراحل

- **DBC-01** G4 يختبر A–Z من **S0 إلى S13** فقط. S14 (التنبؤ) يُختبر في G5. S15 والسيناريو الكامل S0–S15 في **GF**.
- **DBC-02 النقل الوارد في Phase 03 (بلا دالة جديدة):** شحنة المورد تُنشأ بـ CC-18 بحالة **In Transit** مباشرة (المورد ينقل بنفسه)، وCC-22 يستلم من In Transit (مسموح أصلًا). إسناد ناقل للشحنات الواردة **Could** ولا يُبنى. G3 لا يعتمد على CC-19..21.
- **DBC-03 Auditor والقراءة:** مهام صريحة:
  - P1: CC-R1 GetObject وCC-R3 VerifyObject للطلبات، وAU-03 Integrity Findings (M).
  - P4: CC-R4 GetHistory وCC-R5 QueryRecords لكل الأنواع، وAU-01، AU-02، AU-04 (S).
  - GF: اختبار عدم الكتابة لهوية Auditor (DBC-34).
- **DBC-04 ContinueAllocation في Phase 01:** الإلغاء (CC-10) قد يترك `AllocationPending`، فـ **CC-12 بحده الأدنى** (التخصيص FIFO للمنتظرين بحد `max_allocations_per_tx`) يُبنى في P1 مع وحدة FIFO. Phase 02 يضيف تشغيله الآلي من الـ Gateway وواجهته.

### 2. Resumer وIdempotency

- **DBC-05** الاستئناف يتم **في البوابة المالكة لهوية Fabric الأصلية** (api-unit لـ Org2، api-supplier لـ Org3، ...). كل بوابة تشغّل Resumer لعملياتها فقط (`operations.portal`). لا تجميع لمفاتيح المنظمات.
- **DBC-06 Lease لكل عملية:** المرسل الأصلي والـ Resumer يأخذان `lease_owner` و`lease_until` بـ `UPDATE … WHERE lease_until < now()`. لا محاولة جديدة بلا lease.
- **DBC-07 أحادية الاتجاه:** `committed` و`rejected` و`voided` نهائية؛ نتيجة محاولة قديمة تصل لاحقًا تُسجل في `operation_attempts` ولا تغيّر حالة العملية. **`op~` هو مصدر النتيجة التجارية.**
- **DBC-08** لا `failed` ولا تحرير hold ما دامت أي محاولة `submitted` أو `possibly_submitted` أو `prepared` بعد إعادة تشغيل. `failed` فقط إن كانت كل المحاولات `not_sent`/`endorse_failed` داخل نفس العملية الحية، أو `invalid` مؤكدة (غير DUPLICATE_TXID لمحاولة التزمت).
- **DBC-09 ترتيب المقدمة في الـ chaincode:** المدخلات ← الهوية ← **قراءة `op~` وإعادة النتيجة الأصلية** ← ثم فحص `StaleOperation` ← القواعد. الطلب المعاد لعملية ملتزمة لا يُرفض بسبب العمر.
- **DBC-10** أثناء عملية مجهولة، تعديل النموذج **لا** يولد مفتاحًا جديدًا: النموذج مقفل على المدخلات الأصلية حتى الحسم.
- **DBC-11 الهوية الملغاة:** إن أُلغيت شهادة الدور أو صلاحية المستخدم قبل الاستئناف، تتوقف المحاولات الجديدة وتصبح العملية `needs_reconciliation`، وتُستعلم المحاولات السابقة فقط. لا إعادة إرسال بهوية ملغاة.
- **DBC-12** Commit Status للنسخة المكررة يعيد نتيجة النسخة الأولى (F-5)، فالاستئناف يستخدم **txId جديدًا** دائمًا ولا يعيد إرسال نفس البايتات.

### 3. Projector

- **DBC-13 الموضع:** checkpoint = `(block, lastTxIndexApplied, blockComplete)`. الاستئناف من **نفس البلوك** إن لم يكتمل، مع تخطي المعاملات `≤ lastTxIndexApplied`. لا تقديم فوق معاملة غير معالجة.
- **DBC-14 المفتاح:** `processed_events` PK = `(block, tx_index)`، و`tx_id` للتتبع فقط. معاملات `DUPLICATE_TXID` وinvalid وبلوكات الإعداد تُسجل ولا تُطبق.
- **DBC-15** `txIndex` من البلوك الكامل؛ Commit Status لا يحويه (F-4).
- **DBC-16** التطبيق يصفّي namespace `wethaq` ونوع المفتاح، ويعالج PUT وDELETE. صف الإسقاط يحمل `(ledger_block, ledger_tx_index)`؛ الحذف يترك علامة `deleted_at` بنفس الموضع، فلا يُحيي تغيير أقدم صفًا محذوفًا.
- **DBC-17 Projector واحد فعليًا:** `pg_try_advisory_lock` عند الإقلاع؛ نسخة ثانية تنتظر ولا تكتب.
- **DBC-18** لا تحويل تلقائي لأحداث الـ chaincode إن تعذرت البلوكات الكاملة. (S7 نجح: Org1 وOrg3 يقرآن البلوكات الكاملة من peer0.org1.)
- **DBC-19** مقارنة إعادة البناء على الحقول المغطاة والمشتقة من السلسلة فقط؛ النصوص لا تُستعاد من hash.

### 4. المحاسبة الكمية

- **DBC-20** انتقالات PO الواردة (FDP-01) تشمل `mismatchQty` صراحة: `inTransit → disputed` = rejected + shortage + mismatch، و`shortDeclaredTotal += shortage + mismatch`، والسيريال المقدم بالخطأ لا يدخل المخزون.
- **DBC-21 CT-PO-2 مصحح:** Replace 2 ثم CloseShort 3 ← الأمر **Partially Shipped** (unshipped 2)، ولا يُغلق إلا بعد شحن البديلين وقبولهما.
- **DBC-22 CT-PN-6 مصحح:** Close as Covered يغلق `unordered` فقط؛ الاحتياج يبقى **Ordered** ما دام `onOrder > 0`.
- **DBC-23** `pn.closures[] = {qty, reason, operationId}` تراكمي؛ `closeReason` المعروض = آخر سبب، ولا يُستبدل التاريخ.
- **DBC-24 فحص الروابط من الطرفين (TX2 + اختبار خاصية):** لكل أمر Σ مفتوح روابطه = `unshipped + inTransit + disputed`؛ ولكل احتياج Σ مفتوح روابطه = `pn.onOrder`.
- **DBC-25 الجمع بين المصادر في أمر واحد:** قيد `uncovered` يطبق على مجموع احتياجات `shortfall` فقط. احتياجات `manual` و`forecast` تحتاج اعتمادًا صريحًا من Management (CC-14) وتُضاف فوق العجز كقرار شراء موثق. اللوحة تعرض "تغطية تتجاوز العجز الحالي" بلا منع.
- **DBC-26** عجز جديد بعد إغلاق احتياج Covered يولد احتياجًا جديدًا عند الاعتماد التالي أو Reissue (CC-06/CC-24)، ويظهر تنبيه في P-01. لا شراء تلقائي.

### 5. الإلغاء والسيريال

- **DBC-27** طلب الإلغاء يحجز للصرف `blockedReserved = min(pendingCancelQty, reserved)` فقط؛ الباقي من `unallocated`.
- **DBC-28** أثناء إلغاء معلق: التخصيص FIFO للطلب مسموح بحد `approved − pendingCancelQty − (الأوضاع الأخرى)`، وCC-25 Settle ممنوع على نفس الكمية حتى القرار. القرار (CC-10) يعيد التقييم في نفس المعاملة.
- **DBC-29** `final = true` يحسم كل `awaiting` كنقص، ويُطلب للمسلسل `missingSids` بعدد النقص كاملًا.
- **DBC-30** اختلاف `Damaged` يحمل `expectedSids = damagedSids`. الحيازة النهائية: Lost ← `custody = LOST:<dscId>`؛ WrittenOff ← `custody = WRITTEN_OFF:<dispositionHash>`؛ Found ← المستلم.
- **DBC-31 Canonicalization:** `sid = HMAC-SHA256(pepper, partId + "\u001f" + NFC(trim(upper(serialNo))))`؛ hash القوائم = SHA-256 لـ JSON مرتب أبجديًا بلا مسافات. أرقام السيريال لا تصل إلى Fabric.
- **DBC-32** `serialized` من مفتاح سياسة الصنف على السلسلة (`cfg~part~partId`، يكتبه CC-02)؛ لا يُقبل من العميل.

### 6. الأمن وفصل المهام

- **DBC-33 الاحتياج الآلي:** `raisedBy = "system"`، `triggeredBy = actorId` للمعتمد، `sourceOperationId`. قاعدة CC-14 `actor ≠ raisedBy` تطبق على الاحتياج اليدوي فقط؛ للآلي: `actor ≠ triggeredBy` **غير مطلوب** (Management نفسها تعتمد الطلب والاحتياج). يبقى الفصل بين اعتماد الاحتياج (Management) وإصدار الأمر (Procurement) بالدور وبـ actorId.
- **DBC-34 Auditor:** قراءة عبر api-ops بهوية Fabric مخصصة `wq-auditor` (Org1، `wq.role=auditor`) تُسمح لها دوال القراءة فقط؛ كل دالة كتابة ترفضها. اختبار عدم الكتابة إلزامي.
- **DBC-35** فلترة الحقول داخل DTO لكل دور في: القراءة، التاريخ، SSE، والتصدير. `canRead` وحده لا يكفي.
- **DBC-36** لا أسرار حسابات أو جلسات أو hashes كلمات مرور للـ Auditor.
- **DBC-37 نص التقرير:** "Endorsement من Org1 وOrg2 مصادقة تقنية من peers على تنفيذ نفس المنطق، وليست موافقة بشرية من جهتين مستقلتين."
- **DBC-38 نص التقرير:** "`getTxTimestamp` توقيت مصدره العميل (الـ Gateway). فحص `max_clock_skew` يحد الانحراف ولا يثبت صحة الساعة." ينطبق على الحصة الشهرية.
- **DBC-39** صلاحيات PostgreSQL لكل عمود في الجداول المختلطة (OFF/PROJ): `wq_app` يكتب أعمدة OFF فقط، و`wq_projector` أعمدة PROJ فقط، ويُختبر ذلك.

### 7. Migrations وحماية GP1

- **DBC-40** tag `gp1-final-evidence` على **`dd02e73`** (F-3)، بموافقة سارة فقط.
- **DBC-41 ترقيم جديد:** 009_portals_roles، 010_operations_sync، 011_db_roles (P00B)؛ 012_requests_policy_stock (P01)؛ 013_fulfilment_shipments (P02)؛ 014_procurement_inbound (P03)؛ 015_delivery_receipt (P04)؛ 016_forecasting (P05). 007 و008 موجودتان فتُستخدم ALTER عليهما؛ أي جدول آخر يُنشأ بـ CREATE.
- **DBC-42** لا FK إلى `forecast_runs` قبل 016؛ `purchase_needs.forecast_run_id` يُضاف كـ FK في 016.
- **DBC-43** كل migration تتضمن GRANT/REVOKE لجداولها الجديدة لـ `wq_app` و`wq_projector`.
- **DBC-44** مسارات GP1 لا تعدّل `stock` أو `inventory` الخاص بـ GP2؛ مخزون GP2 يُكتب من `WethaqSupply` فقط.
- **DBC-45** وظائف GP1 تبقى قابلة للاختبار بمساراتها وبياناتها (seed GP1)، معزولة عن بيانات GP2؛ Legacy Read-only في واجهات GP2 فقط.
- **DBC-46** لا إعادة تهيئة لأي شبكة أو قاعدة فعلية قبل نسخة احتياطية متحقق منها.

### 8. AI والتنبيهات

- **DBC-47** لا تحويل لتنبيه `basis: stale` أو `none` إلى احتياج.
- **DBC-48** التنبؤ بقيمة 0 نتيجة صالحة، يختلف عن غياب التنبؤ (`none`).
- **DBC-49** تقييم التنبيهات بمهمة محفوظة `alert_evaluation_jobs (run_id | part_id, status)` تُنشأ في نفس معاملة اكتمال التنبؤ أو تطبيق الإسقاط، ويستأنفها المراقب بعد التعطل.
- **DBC-50** `forecastHash` = SHA-256 للمحتوى العلمي (الطريقة، المعاملات، نافذة البيانات، القيم) بصيغة canonical، بلا `runId` ولا وقت التشغيل.
- **DBC-51** سياسة اختيار النموذج وبيانات التدريب والأفق موثقة في `forecast-service/README`؛ تقييم RAF منفصل عن نتائج وثاق.
- **DBC-52** لا ادعاء بـ NFR-05 أو جودة التنبؤ قبل التشغيل الفعلي.

### 9. ملاحظات بيئة من 00A (للـ CI وPhase 00B)

- **DBC-53** خطوة E2E في `fabric.yml` لا تضبط `DEMO_ROLE_SWITCH=true` ولا `JWT_SECRET` ثابت منذ `c5be023`؛ الاختبار يفشل محليًا بدونهما وينجح بهما. التصحيح في P0-20.

## 4. ملاحظات التنفيذ في Phase 00B (للمراجعة في PR #24)

قرارات تنفيذ صغيرة اتُّخذت أثناء البناء لتطبيق DBC-45 (وظائف GP1 تبقى تعمل) دون تغيير التصميم المجمّد. كل بند قابل للتراجع قبل الدمج.

- **IN-01 (P0-05)** سياسات القناة `Endorsement` و`LifecycleEndorsement` تُضبط إلى `AND(Org1.peer, Org2.peer)` **قبل** انضمام Org3 وOrg4، فيكفي توقيع Admin لـ Org1 وOrg2 (أغلبية من اثنين)، وإضافة Org4 تكفيها أغلبية من ثلاثة. لا حاجة لتوقيع Org3 المحلي عند الإنشاء (بخلاف الـ spike). أي تعديل لاحق للقناة يحتاج 3 من 4، ولهذا يُسجَّل Admin لـ Org3 وOrg4.
- **IN-02 (P0-05)** قيم النطاق في `fabric/role-identities.conf` (`LOC-DS`، `LOC-DC`، `SUP-1`، `SUP-2`، `CAR-1`) [ASSUMPTION] من بيانات العرض، وتُعدَّل مع seed المراحل 01–04.
- **IN-03 (P0-10)** مستمع أحداث GP1 يتجاهل أحداث `WethaqSupply`. اكتُشف على الشبكة الفعلية أن أول حدث GP2 كان يوقف إسقاط GP1 ويعيد نفس البلوك بلا نهاية. أحداث GP2 يطبقها الـ Projector (P0-17) من البلوكات الكاملة.
- **IN-04 (P0-10)** `tx~txId` مشترك بين العقدين، وقيمته في GP2 `{ref, fn, contract: "WethaqSupply"}`. دالة GP1 `ReadTransactionRecord` تعيد فراغًا لمؤشر GP2 بدل أن تفشل.
- **IN-05 (P0-11)** `users.role_id` وأسماء أدوار GP1 الستة تبقى لشاشات GP1. أدوار GP2 في `user_roles`، مع trigger يحوّل دور GP1 إلى دوره في GP2: Planner وDispatcher إلى Warehouse، وApprover إلى Management. حساب Receiver في GP1 بلا وحدة لا يأخذ دورًا في GP2 حتى يحدده الـ Admin. تطبيق الـ migration يرفع `session_version` لكل حساب، فيُطلب تسجيل دخول جديد مرة واحدة.
- **IN-06 (P0-12)** `ledger_operations` في GP1 **لا يُعاد تسميته** (Database §2 كانت تقترح إعادة التسمية)، لأن كود GP1 يكتب فيه. عمليات GP2 تستخدم جدولي `operations` و`operation_attempts` جديدين. تعميم `ledger_records` (`ref_type`/`ref_id`) مؤجل إلى أول جدول إسقاط في GP2 (P0-17/P01).
- **IN-07 (P0-13)** `wq_app` و`wq_projector` أدوار بلا LOGIN وبلا كلمة مرور في المستودع، والنشر يمنحها لحسابات الدخول. `wq_app` يحتفظ بصلاحية الكتابة على جداول GP1 لأن كود GP1 يكتبها. اختبار PRJ-3 على جداول إسقاط GP2 يأتي معها في P01، والإطار الحالي يختبر `operations.projection_status` و`processed_events`.
