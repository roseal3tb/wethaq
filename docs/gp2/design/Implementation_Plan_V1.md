# وثاق — Implementation Plan V1 (GP2)

**التاريخ:** 15 Dec 2026 · **الحالة:** [PLANNED] خطة تنفيذ للفريق (DD). لا كود ولا تعديل على المستودع في هذه الجولة.
**خط التصميم المجمّد:** Baseline V1.3 · Architecture V1.3 · Database V1.2 · Chaincode V1.2 · API V1.1 · UI/UX V1 · Correction Register V1 · **Final Design Consistency Patch V1 (FDP، الحاكم عند التعارض)**.
**الوسوم:** [PROVEN] · [UNMERGED] · [ASSUMPTION] · [PLANNED] · [OPEN]. **DD** قرار فريق · **SR** متطلب مشرفة · **IE** دليل تنفيذ يُنتج بعد البناء فقط. قرارات الفريق لا تُنسب للدكتورة نوره الرصيص، وعدم اعتراضها ليس موافقة رسمية.

> **الخلاصة:** ست مراحل: Phase 00 تحضيرية (التحقق من المستودع، P-04، spike المنظمات، والأساسات المشتركة)، ثم المراحل الخمس المعتمدة، كل واحدة **شريحة تعمل من الطرف إلى الطرف** على Fabric محلي. لا وظائف مؤقتة تُرمى: ما تحتاجه مرحلة مبكرة من مرحلة لاحقة (المخزون الافتتاحي، الحجز، احتياج الشراء الآلي، الاستلام الوارد) يُبنى في المرحلة التي تحتاجه أولًا، ويُعاد ترتيب الـ migrations لذلك. 7 بوابات إصدار (G0..G5 ثم GF)، ولا تبدأ مرحلة قبل اجتياز بوابة سابقتها. التنفيذ يبدأ فقط بعد موافقة سارة على هذه الخطة، وبعد اجتياز G0.

---

## 1. قواعد التنفيذ

| # | القاعدة |
|---|---|
| R1 | **شرائح عمودية:** كل مرحلة تنتهي بسيناريو يعمل من الواجهة إلى Fabric إلى الإسقاط، لا بطبقة واحدة مكتملة |
| R2 | **Must أولًا** في كل مرحلة، ثم Should، ثم Could في نهاية المشروع إن بقي وقت |
| R3 | **وحدة العمل = commit واحد** يضيف سلوكًا واحدًا مع اختباره، ويمر بالـ CI. حجم مستهدف ≤ 400 سطر تغيير [ASSUMPTION]. رسالة الـ commit تذكر رقم المهمة والمتطلب (مثل `P1-07 FR-RQ-04 approve with quota`) |
| R4 | **لا وظيفة مؤقتة:** ممنوع stub في الكود الإنتاجي يُستبدل لاحقًا. الـ stub مسموح في الاختبارات فقط (ويحاكي Fabric) |
| R5 | **الـ migrations إضافية فقط** بعد آخر migration مدموجة، واحدة لكل مرحلة، وكل واحدة تُطبق على قاعدة فيها بيانات GP1 |
| R6 | **لا [PROVEN] بلا IE:** وظيفة GP2 تبقى [PLANNED] حتى اختبار مُشغّل مرتبط بـ commit ومحفوظ في سجل الأدلة (§13) |
| R7 | **الفروع:** فرع لكل مرحلة (`gp2/p0X-…`) من main بعد G0، ودمج عبر PR بعد بوابة المرحلة. لا PR ولا دمج إلا بطلب سارة |
| R8 | **وظائف GP1 تبقى:** اختبارات GP1 (chaincode، API، E2E، Fabric) تعمل في كل commit |
| R9 | **لا تقنية جديدة:** TypeScript (chaincode، Express، React/Vite)، PostgreSQL 16، Fabric 2.5، Python، Vitest، Playwright، Docker Compose، وسكربتات GP1 |
| R10 | **التحقق التقني من المصادر الرسمية** (Fabric، fabric-gateway، PostgreSQL، W3C) عند أي سلوك تقني غير مثبت، ثم بالاختبار |

---

## 2. خريطة المستودع

**مصدر هذه الخريطة:** نسخة محلية من ملفات المشروع (أرشيف `wethaq.zip`، 27 Nov 2026)، **وليست** فحصًا للمستودع على GitHub. الـ commit الذي تمثله غير معروف، وفيها ملفات حلقة الطلب [UNMERGED] (`007_supply_requests.sql`، `requestRules.ts`). **كل مسار هنا [ASSUMPTION] حتى تؤكده المهمة P0-01.**

| المنطقة | الموجود (حسب النسخة المحلية) | ما يتغير |
|---|---|---|
| Chaincode | `chaincode/shipment/src/contract.ts` (`ShipmentContract`، ومعه دوال الطلب في الفرع)، `rules.ts`، `requestRules.ts`، `index.ts`؛ الاختبارات `test/contract.test.ts`، `test/requests.test.ts` | مجلد جديد `src/supply/` لعقد `WethaqSupply`؛ `index.ts` يصدّر العقدين؛ `test/supply/` و`test/support/fabricStub.ts` |
| API | `wethaq-api/src/app.ts`، `auth.ts`، `events.ts`، `config.ts`، `db.ts`، `ledger/{fabric,local,types,index}.ts`، `services/{operations,requests,shipments,inventory,consistency,users,audit,lists,analytics,state}.ts`، `cli/{migrate,seed,nfr,bootstrap}.ts`؛ 7 migrations | `src/portal/` (تقسيم البوابات)، `src/ops/` (دورة العملية، Resumer)، `src/projector/`، `src/domain/` (خدمات كل مرحلة)، `routes/{unit,ops,supplier,delivery}.ts`، `cli/rebuild.ts`؛ migrations 008..015 |
| Frontend | `src/pages/{Overview,Requests,Inventory,Shipments,Forecasts,Users,Login}.tsx`، `src/components/{UI,Charts,RafChart,GuidedDemo,LoginFlow,RoleSelector,NiceSelect,PasswordDialog,LoadGate}.tsx`، `src/api/{index,live}.ts`، `src/domain/requestPolicy.ts`، `src/theme` | `src/portals/{unit,ops,supplier,delivery}/`، `src/components/core/` (مكتبة المكونات)، `src/api/client.ts` و`useOperation`؛ حذف قيد 7 أيام و20/50 من `requestPolicy.ts` |
| Fabric | `fabric/*.sh` (test-network من fabric-samples، BatchTimeout 500 ms، CCaaS، سكربتات الهويات والنسخ والاستعادة) | Org3/Org4 أو البديل (حسب الـ spike)، هويات بـ `wq.role` والنطاق، نشر الحزمة بعقدين، سياسات صريحة |
| التنبؤ | `analysis/scripts/{forecast,rolling_raf,assess,check_manifest,write_manifest,...}.py` | مجلد `forecast-service/` يعيد استخدام الدوال ويقرأ من view الطلبات المعتمدة |
| الاختبارات والـ CI | `tests/`، `e2e/`، `e2e-fabric/`، `e2e-live/`، `.github/workflows/{checks,fabric,browser-qa}.yml` | اختبارات لكل مرحلة، وظيفة CI لـ `WethaqSupply` |
| الوثائق | `docs/gp2/REQUEST_LOOP.md` | `docs/gp2/DESIGN_BASELINE.md` (فهرس الوثائق المجمدة)، `docs/gp2/evidence/phase-0X/` |

---

## 3. Dependency Map

### 3.1 بين المراحل

```
                 ┌───────────────────────── Phase 00 ─────────────────────────┐
                 │ P0-01 تحقق المستودع ─► P0-03 P-04 ─► قرار دمج 007            │
                 │ P0-04 Spike Org3/Org4 ─► قرار client-only أو البديل          │
                 │ الأساسات: TxState · op~ · الهويات · operations/Resumer ·     │
                 │ Projector · البوابات والأدوار · مكتبة الواجهة · CI          │
                 └───────────────┬─────────────────────────────────────────────┘
                                 │ G0
                                 ▼
 Phase 01 Request & Approval  (CC-01..10 + CC-03، FIFO، احتياج آلي، سيريال أساسي)
                                 │ G1
                                 ▼
 Phase 02 Inventory & Fulfilment  (CC-11، CC-12، شحنة Outbound، حيازة السيريال)
                                 │ G2
                                 ▼
 Phase 03 Procurement & Supplier  (CC-13..18، CC-22، CC-24 inbound، نواة الاستلام والاختلاف)
            ▲ يحتاج نتيجة spike لـ Org3                │ G3
                                 ▼
 Phase 04 Delivery & Receipt  (CC-19..21، CC-23، CC-24 outbound، CC-25)
            ▲ يحتاج نتيجة spike لـ Org4                │ G4
                                 ▼
 Phase 05 AI & Forecasting  (خدمة التنبؤ، التنبيهات، تحويل التنبيه بـ CC-13)
                                 │ G5
                                 ▼
 System Evaluation + Final A–Z ── GF
```

### 3.2 التبعيات العابرة (حل ملاحظة سارة رقم 9)

| التبعية | المشكلة | الحل في هذه الخطة (بلا وظائف مؤقتة) |
|---|---|---|
| CC-06 (Phase 01) يحجز ويكتب `stock~` و`wait~` و`pn~` | جداول المخزون والاحتياج كانت في migrations 02 و03 | migration **011** (Phase 01) تضيف أعمدة المخزون (`reserved`، `quarantined`، `shortfall`، `on_order`)، وإسقاط `wait`، وجدول `purchase_needs` بأعمدة FDP-03. واجهات الاحتياج في Phase 03 |
| الاعتماد يحتاج مخزونًا ليحجز | CC-03 كان في Phase 02 | **CC-03 RegisterOpeningStock ينتقل إلى Phase 01**، ومعه خدمة `sid` (HMAC) وجدول `serials` (PK = `sid`) |
| CC-10 (إلغاء) يخصص FIFO | خوارزمية FIFO كانت في Phase 02/03 | **وحدة FIFO** تُبنى في Phase 01 (P1-06) وتستخدمها CC-10 ثم CC-12 وCC-22 وCC-24 |
| FR-PR-07 (استلام شحنة المورد) في Phase 03، وCC-22 كان في Phase 04 | المورد يشحن في 03 والاستلام في 04 | **CC-22 ونواة الاستلام والاختلاف ينتقلان إلى Phase 03** (FR-PR-07 من متطلبات 03)؛ Phase 04 يضيف CC-23 والحلول الصادرة فوق نفس النواة |
| شحنة Inbound من المورد (03) وجدول الشحنات الموسّع (04) | الأعمدة كانت في migration 04 | migration **012** (Phase 02) توسّع `shipments` (direction، request_id، awaiting)، و**013** (Phase 03) تضيف `po_id` والاستلام والاختلافات |
| SSE وOperation Center وبطاقة العملية مطلوبة لكل مرحلة | — | تُبنى في Phase 00 |
| Org3/Org4 | تعمل في 03 و04 | نتيجة الـ spike في G0؛ إن فشل، البديل (ca.org1 + `wq.org`) جاهز ولا يغيّر الشاشات |

### 3.3 ترتيب الـ migrations (يحل محل جدول Database V1.2 §2، بنفس المحتوى مع إعادة الترتيب)

| # | المرحلة | المحتوى | يعتمد على |
|---|---|---|---|
| 008_portals_roles | 00 | الأدوار التسعة، `user_roles` ومصفوفة التوافق (trigger)، `organizations.kind`، `suppliers`، `carriers`، أعمدة النطاق، تحويل أدوار GP1 مع `audit_log` (FDP-08، FDP-13) | 007 (مدموجة بعد P-04) أو 006 إن لم تُدمج |
| 009_operations_sync | 00 | `operations` (+ `ledger_kind`)، `operation_attempts` بحالات FDP-04، `holds`، `processed_events (tx_id, block, tx_index)`، `integrity_findings`، تعميم `ledger_records` | 008 |
| 010_db_roles | 00 | `wq_app` و`wq_projector` (Must)، منع `wq_app` من الكتابة في جداول PROJ | 009 |
| 011_requests_policy_stock | 01 | توسيع `supply_requests` (الأوضاع السبعة، `pending_action`، حقول التحذير، `ledger_block`/`ledger_tx_index`)، `reason_codes`، `app_settings`، `policies`، `quota_usage`، أعمدة `inventory`، `reservations` (إسقاط `wait`)، `purchase_needs` (FDP-03)، `serials` (PK `sid`، FDP-06) | 010 |
| 012_fulfilment_shipments | 02 | توسيع `shipments` (direction، request_id، carrier_id NULL، المجاميع و`awaiting_qty`)، `serial_movements`، view `inventory_position` | 011 |
| 013_procurement_inbound | 03 | `purchase_orders` (FDP-01)، `purchase_order_needs` (FDP-02)، `receipts`، `discrepancies` + `discrepancy_resolutions` (FDP-06)، `shipments.po_id` | 012 |
| 014_delivery_receipt | 04 | أعمدة الإسناد والنقل، `transport_events`، أعمدة الاستلام الصادر | 013 |
| 015_forecasting | 05 | `forecast_runs` (+ `alerts_evaluated_at`)، `forecast_values`، توسيع `alerts` (FDP-10) | 014 |

---

## 4. Phase 00 — Repository Verification, P-04, Fabric Spike & Foundations

**الهدف:** التأكد من الحقيقة قبل البناء (الفرع، الـ commit، الاختبارات)، وحسم قرار المنظمات بتشغيل فعلي، وبناء الأساسات المشتركة التي تستخدمها كل المراحل.

**النطاق:** لا وظيفة تشغيلية جديدة للمستخدم. الأساسات: TxState، المقدمة الثابتة و`op~`، الهويات والنطاق، `VoidOperation` والقراءة، دورة العملية والاستئناف، الـ Projector وإعادة البناء، البوابات والأدوار، مكتبة الواجهة، CI.

**المتطلبات:** FR-SC-01..04 (الأساس)، FR-BC-01..04 (الأساس)، FR-RQ-06/BR-05 (`op~`)، NFR-01، NFR-02 (الأساس). P-04، spike Org3/Org4.

**شروط البدء:** موافقة سارة على هذه الخطة؛ ربط المستودع بالجلسة (`add_repo`) وصلاحية القراءة؛ جهاز بـ Docker لتشغيل Fabric.

### 4.1 المهام

| ID | المهمة | الطبقة | الاختبار / الدليل | يعتمد على |
|---|---|---|---|---|
| P0-01 | التحقق من المستودع: الفروع، رأس main، وجود `ce9ba15` و`a91245f` و`4be503d` ونسبها، وتطابق خريطة §2 مع المستودع الفعلي | — | `repo-verification.md` بالأوامر ونتائجها | — |
| P0-02 | tag `gp1-final-evidence` على main، والتحقق من sha256 لأرشيف GP1 | Git | MIG-5 | P0-01 |
| P0-03 | **P-04:** تشغيل اختبارات chaincode وAPI وE2E على `rose/request-warnings` @ `4be503d` (006، 007)، وتسجيل النتائج. قرار الدمج لسارة | Test | `p04-run.md` + سجلات | P0-01 |
| P0-04 | **Spike Org3/Org4** على فرع منفصل: البنود الستة (Architecture §6.1) + S7 قراءة البلوكات الكاملة وwrite sets من peer0.org1 + S8 `qscc GetTransactionByID` + S9 سلوك txId المكرر (للتوثيق فقط). النتيجة: GO أو البديل | Fabric | `spike-org34.md` + سجلات لكل بند | P0-01 |
| P0-05 | تسجيل الهويات بـ `wq.role` والنطاق (`wq.unit`، `wq.supplier`، `wq.carrier`) حسب نتيجة P0-04 | Fabric | قراءة الـ attributes من chaincode اختبار | P0-04 |
| P0-06 | TxState + stub يحاكي Fabric (لا Read-Your-Writes، الحذف لا يخرج من الـ range) | CC | CT-X15 | P0-01 |
| P0-07 | المقدمة الثابتة: schema لكل دالة، الهوية والنطاق، ربط `op~` بالنوع والفاعل والنطاق والـ payloadHash، الرفض التجاري المقيد بـ `op~`/`rej~` | CC | CT-X9، CT-X11 (إطار)، CT-X12 | P0-06 |
| P0-08 | الأحداث `LedgerChange`، `flush` بترتيب المفاتيح، `rec~`/`tx~` | CC | CT-X16 (إطار) | P0-07 |
| P0-09 | CC-04 VoidOperation، CC-R2 GetOperation، إطار `canRead` | CC | CT-04-1..3، CT-R-1 (إطار) | P0-07 |
| P0-10 | تسجيل `WethaqSupply` بجانب `WethaqShipment` في نفس الحزمة والنشر | CC + Fabric | اختبارات GP1 تمر؛ smoke على Fabric | P0-05، P0-09 |
| P0-11 | migration 008: الأدوار، `user_roles`، trigger التوافق، تحويل أدوار GP1 | DB | SEC-1..3، MIG-2 | P0-03 |
| P0-12 | migration 009: `operations`، `operation_attempts` (FDP-04)، `holds`، `processed_events`، `integrity_findings` | DB | MIG-1 | P0-11 |
| P0-13 | migration 010: `wq_app`، `wq_projector` | DB | PRJ-3 | P0-12 |
| P0-14 | تقسيم البوابات: `PORTAL`، البادئة `/api/v1/{portal}`، JWT `{portal, roles[], scope, sv}`، `WRONG_PORTAL`؛ مسارات GP1 تبقى | API | API-AC-01، 07، 08، SEC-6، SEC-7 | P0-11 |
| P0-15 | دورة العملية: TX1 بـ `ON CONFLICT`، تجميد `ledger_args`، الـ hashان، المحاولة `prepared` قبل المصادقة، انتظار الالتزام، 202؛ سياسة المفتاح (FDP-09) | API | API-AC-21، 28، 29، 30 | P0-12، P0-10 |
| P0-16 | الـ Resumer مع نقاط حقن أعطال (تعمل في بيئة الاختبار فقط) | API | API-RC-1..6 | P0-15 |
| P0-17 | الـ Projector: البلوكات الكاملة، `applyWriteSet`، حماية الترتيب، الـ checkpoint؛ أداة `cli/rebuild.ts` بنفس الدالة | API | PRJ-1، 2، 4 | P0-13، P0-04 (S7) |
| P0-18 | SSE: DTO لكل بوابة، `Last-Event-ID`؛ `GET /operations?mine=true` | API | API-AC-20، 31، 32 | P0-17 |
| P0-19 | الواجهة: توجيه البوابات، تسجيل الدخول بـ `roles[]`، `useOperation` (المفتاح)، OperationStatusCard، Operation Center، ErrorBanner، رموز الألوان بتباين ≥ 4.5:1 | FE | UI-AC-01..03، 05، 16..18؛ axe | P0-14، P0-18 |
| P0-20 | CI: وظيفة لاختبارات `WethaqSupply`، اختبارات API مع PostgreSQL، smoke Fabric، وسكربت جمع الأدلة | CI | تشغيل أخضر محفوظ | P0-10 |
| P0-21 | `docs/gp2/DESIGN_BASELINE.md`: فهرس الوثائق المجمدة وقاعدة FDP | Docs | — | — |

### 4.2 الشاشات والمكونات
مكتبة `src/components/core/`: AppShell بالبوابة، OperationStatusCard، OperationCenter، ErrorBanner، DataTable (ترقيم بالمؤشر، فلاتر في الرابط، CSV آمن من GP1)، FormShell (يولد المفتاح)، StatusBadge، VerifyBadge. صفحات Overview لكل بوابة بهيكل فارغ من البيانات التشغيلية.

### 4.3 الاختبارات
- **Unit:** CT-X15، CT-X9، CT-04-1..3، إطار CT-X11/X12؛ وحدات دورة العملية (المفتاح، الـ hash، التجميد).
- **Integration:** API-AC-21، 28..32 مع PostgreSQL؛ API-RC-1..6 مع Fabric؛ PRJ-1..4.
- **E2E:** تسجيل الدخول لكل بوابة، وعملية OFF (إنشاء مستخدم) تظهر "Saved".
- **Security:** SEC-1..3، 6، 7؛ `WRONG_PORTAL`؛ PRJ-3.

### 4.4 Definition of Done (G0)
1. P0-01 موثق: اسم الفرع والـ commit لكل دليل كود (CR-25)، وخريطة §2 مصححة إن اختلفت.
2. P-04 منفذ ونتيجته موثقة بالسجلات. **إن فشلت اختبارات 006/007:** يبقى P-04 مفتوحًا، ولا يُبنى على الفرع، وPhase 01 يبدأ من main مع تنفيذ حلقة الطلب ضمن مهامه.
3. قرار المنظمات مسجل: البنود الستة نجحت ← client-only، أو البديل مع إعادة مراجعة شروط MSP (Chaincode §2.2). لا يُكتب "نجح" دون سجل تشغيل.
4. كل اختبارات §4.3 تمر في الـ CI، واختبارات GP1 تمر.
5. API-RC-1..6 تمر على Fabric محلي (لا على الـ stub فقط).
6. الواجهة: axe بلا أخطاء حرجة على الشاشات المبنية، وتباين النص ≥ 4.5:1 في الثيمين.

### 4.5 الأدلة
`docs/gp2/evidence/phase-00/`: `repo-verification.md`، `p04-run.md` + السجلات، `spike-org34.md` + سجل لكل بند، سجل CI بالـ commit، سجل API-RC بالـ commit، لقطة الواجهة.

### 4.6 المخاطر

| الخطر | الأثر | التعامل |
|---|---|---|
| اختبارات 007 تفشل (P-04) | تأخير حلقة الطلب | Phase 01 لا يعتمد على 007؛ يبني الطلب على `WethaqSupply` مباشرة، و007 تُدمج أو تُترك حسب قرار سارة |
| الـ spike يفشل | Org3/Org4 غير ممكنة | البديل ca.org1 + `wq.org`، مع التصريح بأن الفصل منطقي (AD-02) |
| قراءة البلوكات الكاملة غير متاحة لهوية الـ Projector | FDP-05 | منح هوية Org1 قراءة القناة؛ إن تعذر، الإسقاط من أحداث الـ chaincode **بنفس دالة التطبيق** مع إعادة البناء من البلوكات بأداة الـ CLI |
| حجم الأساسات يؤخر الوظائف | لا شيء ظاهر للمستخدم مبكرًا | الأساسات تُختبر بعملية OFF ووظيفة GP1 حقيقية قبل Phase 01 |

---

## 5. Phase 01 — Request & Approval

**الهدف:** دورة الطلب كاملة: الرفع، الأحقية، الحصة، التحذير، الاعتماد مع الحجز الذري والعجز، الرفض، الإلغاء قبل الاعتماد وبعده مع تحرير الحصة والتخصيص FIFO.

**المتطلبات:** FR-RQ-01..13 (FR-RQ-10 Should)، FR-IN-01، FR-IN-02، FR-IN-03، FR-IN-05 (للإلغاء)، FR-SC-01..04، FR-BC-01..04. BR-01..07، BR-12، BR-15، BR-16. NFR-01، NFR-02، NFR-04 (U-01، M-02).

**شروط البدء:** G0.

### 5.1 المهام

| ID | المهمة | الطبقة | الاختبار | يعتمد على |
|---|---|---|---|---|
| P1-01 | migration 011 (§3.3) | DB | MIG-1، MIG-3 | G0 |
| P1-02 | CC-01 SetPolicy، CC-02 SetConfig | CC | CT-01-*، CT-02-* | G0 |
| P1-03 | خدمة `sid` (HMAC، `serial_pepper` من الأسرار) + CC-03 RegisterOpeningStock (+ قائمة `sid`) | API + CC | CT-03-*، CT-X14 | P1-02 |
| P1-04 | `deriveRequestStatus` + INV-1..5 + إطار اختبار الخاصية (مولد عشوائي ببذرة ثابتة) | CC | CT-X13 | G0 |
| P1-05 | CC-05 SubmitRequest + `POST /unit/requests` (Reason Code، 15 حرفًا، المحتوى والـ hash) | CC + API | CT-05-1..3، API-AC-02..04 | P1-02 |
| P1-06 | وحدة FIFO (`appseq`، `wait`، التخصيص عبر TxState) | CC | CT-12-1 (بالوحدة)، CT-X10 (بالوحدة) | P1-04 |
| P1-07 | CC-06 ApproveRequest: الحصة، الحجز، العجز، `pn` آلي (FDP-03)، حقول التحذير، SoD بـ `actorId` | CC | CT-06-1..7، CT-X7، CT-X8، SEC-8 (CC-06) | P1-06، P1-03 |
| P1-08 | CC-07 RejectRequest، CC-08 CancelRequest | CC | CT-07-*، CT-08-* | P1-05 |
| P1-09 | CC-09 RequestCancellation، CC-10 DecideCancellation (تحرير الحصة في الشهر الأصلي، FIFO) | CC | CT-09-*، CT-10-1..5 | P1-07 |
| P1-10 | الـ API: `review` (القواعد، التاريخ، الحصة المتبقية، المتاح والمنتظرون)، `approval`/`rejection`، إعادة تقييم التحذير، مسارات الإلغاء | API | API-AC-05، 06، 09، 25، 26 | P1-07..09 |
| P1-11 | Projector: مطبّقات `policy`، `quota`، `req`، `stock`، `wait`، `pn`، `ser` | API | PRJ-4 (لهذه الأنواع)، CT-X16 | P1-07 |
| P1-12 | Verify للطلب (CC-R3) واكتشاف تغيير المبرر | API + CC | RST-2، NFR-T2 (المبرر) | P1-11 |
| P1-13 | الواجهة: U-01، U-02، U-03، U-04، M-01، M-02، M-03، M-06، M-07، ومكونات QuantityBar، Timeline، RepeatWarningPanel | FE | UI-AC-04، 06، 09، 11؛ E2E-P1 | P1-10 |
| P1-14 | استبدال صفحة Requests [UNMERGED] وإزالة قيد 7 أيام و20/50 من `requestPolicy.ts` (حسب نتيجة P-04) | FE | اختبارات `tests/validation.test.ts` المعدلة | P1-13 |
| P1-15 | E2E-P1 على Fabric + أول قياس NFR-03 لـ Submit وApprove | Test | تقرير الأداء الأولي | P1-13 |

### 5.2 الشاشات والمكونات
U-01..04، M-01..03، M-06، M-07. مكونات جديدة قابلة لإعادة الاستخدام: QuantityBar (مع جدول بديل)، Timeline، RepeatWarningPanel، RuleChecklist (نتيجة كل قاعدة)، QuotaMeter. كل نموذج يستخدم FormShell وOperationStatusCard من Phase 00.

### 5.3 الاختبارات
- **Unit:** CT-01..10، CT-X7، X8، X13، X14؛ وحدة FIFO.
- **Integration:** API-AC-02..06، 09، 25، 26؛ تزامن على Fabric: اعتمادان متزامنان على نفس المخزون (CT-06-1) والحصة (CT-X8).
- **E2E (E2E-P1):** Requester يرفع ← Management تراجع (مع تحذير) وتعتمد ← حجز جزئي وعجز واحتياج آلي ظاهر ← طلب إلغاء ← قرار ← تحرير الحصة وتخصيص للمنتظر.
- **Security:** دور غير مخول ← 403؛ وحدة أخرى ← 404؛ `SOD_VIOLATION` مسجل باستدعاء مباشر؛ Admin لا يعتمد.

### 5.4 Definition of Done (G1)
1. كل اختبارات §5.3 تمر في الـ CI، والتزامن على Fabric حقيقي.
2. E2E-P1 يمر على Fabric محلي، وبعد كل خطوة: approved = مجموع الأوضاع السبعة، وΣ reserved ≤ onHand.
3. CT-X11: كل رفض تجاري في CC-01..10 لا يغيّر إلا `op~` و`rej~`.
4. إعادة البناء من البلوك 0 تساوي الإسقاط الحي لأنواع هذه المرحلة.
5. U-01 وM-02 بخمس خطوات أو أقل.
6. FR-RQ-01..13 وFR-IN-01..03 لها اختبار مرتبط في مصفوفة التتبع.

### 5.5 الأدلة
سجل CI، سجل E2E-P1 بلقطات، سجل التزامن (CT-06-1، CT-X8) على Fabric، القياس الأولي لـ NFR-03، تقرير إعادة البناء.

### 5.6 المخاطر

| الخطر | التعامل |
|---|---|
| تعارض MVCC مرتفع على `stock~` تحت الاعتماد المتزامن | `mvcc_retries`، وقياس النسبة مبكرًا (P1-15) |
| انحراف الساعة يرفض الاستئناف بـ `StaleOperation` | `max_clock_skew_s` = 300 قابل للضبط، والرفض مسجل وواضح للمستخدم |
| تعقيد `deriveRequestStatus` | اختبار خاصية على كل انتقال (CT-X13) |

---

## 6. Phase 02 — Inventory & Fulfilment

**الهدف:** المستودع يرى مخزونه وطابور التنفيذ، ويصرف المحجوز جزئيًا أو كليًا في شحنات Outbound بالسيريال، ويكمل التخصيص المؤجل.

**المتطلبات:** FR-IN-04..07، FR-IN-05 (ContinueAllocation)، FR-DL-01 (إنشاء الشحنة؛ الإسناد في 04)، BR-05، BR-07، BR-08، BR-11 (عند الإرسال). NFR-03 (Dispatch).

**شروط البدء:** G1.

### 6.1 المهام

| ID | المهمة | الطبقة | الاختبار | يعتمد على |
|---|---|---|---|---|
| P2-01 | migration 012 (§3.3) | DB | MIG-3 | G1 |
| P2-02 | CC-11 DispatchShipment (صرف جزئي متعدد، حيازة السيريال، منع صرف الكمية المطلوب إلغاؤها) | CC | CT-11-1..4 | P2-01 |
| P2-03 | CC-12 ContinueAllocation + تشغيله الآلي من الـ Gateway عند `AllocationPending` (عملية بمعرّف ثابت لكل حدث) | CC + API | CT-12-1، 2، CT-X10 | P2-02 |
| P2-04 | الـ API: `GET /ops/inventory`، `/fulfilment-queue`، `POST /ops/shipments`، `/allocations/continue`، `GET /ops/shipments` | API | API-AC (الأدوار والنطاق) | P2-02 |
| P2-05 | Projector: `shp` (outbound)، حركات السيريال، view `inventory_position` (OnHand، Reserved، Available، Quarantined، InTransit، Shortfall) | API | PRJ-4 | P2-02 |
| P2-06 | الواجهة: W-01، W-02، W-03، W-08، وقائمة W-04 (بلا إسناد)؛ مكون SerialEntry (وضع الإرسال) | FE | E2E-P2 | P2-04 |
| P2-07 | اختبارات التزامن على Fabric: CT-X2a..d، CT-X10 | Test | تقرير التزامن | P2-03 |
| P2-08 | الشحنات القديمة (GP1) تظهر Legacy قراءة فقط في W-04 | FE + API | MIG-4 | P2-06 |

### 6.2 الشاشات والمكونات
W-01، W-02، W-03، W-08، W-04 (قائمة). إعادة استخدام: DataTable، QuantityBar، SerialEntry (جديد، يستخدم لاحقًا في S-03 وW-05 وU-06)، StockCard (OnHand/Reserved/Available).

### 6.3 الاختبارات
- **Unit:** CT-11، CT-12، INV-8، INV-9a/b.
- **Integration (Fabric):** CT-X2a (Safety بالصيغة المصححة: Σ reserved ≤ onHand في كل بلوك)، X2b، X2c (Liveness)، X2d، X10.
- **E2E (E2E-P2):** طلب محجوز ← صرفان جزئيان بسيريال ← الطلب In Delivery ← المخزون يتحدث.
- **Security:** Receiver لا يصرف؛ Warehouse لا يعتمد؛ سيريال في حيازة أخرى ← رفض.

### 6.4 Definition of Done (G2)
1. CT-X2a..d وCT-X10 تمر على Fabric بـ 20 عملية متزامنة على الأقل، والتقرير يذكر الجهاز والـ commit.
2. لا قيمة سالبة ولا Σ reserved > onHand في أي بلوك (فحص آلي على كل بلوك).
3. E2E-P2 يمر؛ وظائف شحن GP1 تعمل.
4. قياس NFR-03 لـ Dispatch (≥ 100 عملية) محفوظ.

### 6.5 الأدلة
تقرير التزامن، سجل فحص البلوكات، E2E-P2، قياس Dispatch.

### 6.6 المخاطر

| الخطر | التعامل |
|---|---|
| حجم read/write set في التخصيص الكبير | `max_allocations_per_tx` = 25 مختبر، وContinueAllocation |
| تداخل الشحنات القديمة والجديدة | `direction` و`legacy` في `shipments`، ومسارات GP2 لا تكتب على الشحنات القديمة |

---

## 7. Phase 03 — Procurement & Supplier

**الهدف:** دورة التوريد كاملة: احتياج (آلي أو يدوي) ← اعتماد الاحتياج (Management) ← اعتماد الشراء بإصدار أمر (Procurement) ← المورد يقبل أو يرفض ويشحن بالسيريال ← المستودع يستلم ويطابق ← حسم الاختلاف الوارد ← تخصيص FIFO وإغلاق الأمر.

**المتطلبات:** FR-PR-01..08، FR-IN-05 (بعد الاستلام)، FR-IN-06، FR-DL-07 وFR-DL-08 (للاستلام الوارد)، BR-08، BR-09، BR-10، BR-11. FDP-01، 02، 03، 06 (الوارد).

**شروط البدء:** G2؛ نتيجة الـ spike لـ Org3 (أو البديل) مطبقة.

### 7.1 المهام

| ID | المهمة | الطبقة | الاختبار | يعتمد على |
|---|---|---|---|---|
| P3-01 | migration 013 (§3.3) | DB | MIG-3 | G2 |
| P3-02 | `deriveNeedStatus` وPN-INV-1، `derivePOStatus` وPO-INV-1 | CC | CT-PO-6، CT-PN (الوحدة) | P3-01 |
| P3-03 | CC-13 RaisePurchaseNeed (manual، والتحقق من حقول forecast)، CC-14 DecidePurchaseNeed | CC | CT-13-1..3، CT-14-*، SEC-8 (CC-14) | P3-02 |
| P3-04 | CC-15 IssuePurchaseOrder (`pol~`، `unordered`، `uncovered`، منع تكرار `needId`)، CC-16 RejectPurchase (Covered/Rejected) | CC | CT-15-*، CT-PN-3..8، SEC-4 | P3-03 |
| P3-05 | CC-17 RespondToPurchaseOrder (القبول، الرفض وأثره على `onOrder` والروابط) | CC | CT-17-*، CT-PN-1 | P3-04 |
| P3-06 | CC-18 ShipPurchaseOrder (`unshipped`، السيريال الجديد) | CC | CT-18-*، CT-PO-4 | P3-05 |
| P3-07 | نواة الاستلام والاختلاف (المعادلة الواحدة، قوائم السيريال، الاختلاف الموحد، الحسم الجزئي) | CC | CT-SN-1..6 (بالنواة) | P3-02 |
| P3-08 | CC-22 ReceiveSupply (FDP-01، FDP-06، توزيع على الروابط، FIFO) | CC | CT-22-1..6، CT-PO-1، CT-PN-2 | P3-06، P3-07 |
| P3-09 | CC-24 للاتجاه الوارد: Found، Replace، CloseShort، جزئي | CC | CT-24-3..5، CT-PO-2، 3، 5 | P3-08 |
| P3-10 | api-supplier (هوية Org3 أو البديل) ومسارات المورد؛ مسارات ops للاحتياجات والأوامر والاستلام الوارد والاختلافات | API | API-AC-27، الأدوار والنطاق، SEC | P3-05، P3-09 |
| P3-11 | Projector: `pn`، `po`، `pol`، `rcv`، `dsc`، الشحنات الواردة؛ FR-PR-08 (الموعد المتوقع على الطلبات المرتبطة) | API | PRJ-4، CT-X16 | P3-08 |
| P3-12 | الواجهة: M-04، W-06 (يدوي)، P-01، P-02 (CoveragePanel)، P-03، W-05، W-09، M-05 (وارد)، S-01..04 | FE | E2E-P3، UI-AC-08 | P3-10 |
| P3-13 | E2E-P3 على Fabric | Test | سجل E2E | P3-12 |

### 7.2 الشاشات والمكونات
M-04، W-06، P-01..03، W-05، W-09، M-05، S-01..04. إعادة استخدام: DataTable، SerialEntry (وضع الاستلام: Accepted، Damaged، Missing، Not in shipment)، CoveragePanel (جديد)، QuantityBar بصيغة الأمر (الأوضاع الستة)، DiscrepancyCard (جديد، يُستخدم في 04).

### 7.3 الاختبارات
- **Unit:** CT-13..18، 22، 24 (وارد)، CT-PO-1..6، CT-PN-1..8، CT-SN-1..6.
- **Integration:** استلام متزامن مع اعتماد لنفس الصنف (MVCC)؛ المسارات الجديدة ضمن مصفوفة الأدوار (API-AC-12).
- **E2E (E2E-P3):** عجز 6 ← احتياجان ← اعتمادهما ← أمر واحد بروابط ← المورد يقبل ويشحن 6 ← استلام 5 وتالف 1 ← FIFO ← Replace ← شحن البديل واستلامه ← الأمر Closed والاحتياجان Closed – Fulfilled.
- **Security:** مورد آخر يرى الأمر ← 404؛ المورد يستلم شحنته ← رفض؛ Management تصدر أمرًا ← 403؛ SEC-4.

### 7.4 Definition of Done (G3)
1. كل اختبارات §7.3 تمر؛ PO-INV-1 وPN-INV-1 و`onOrder` صحيحة بعد كل خطوة في E2E-P3.
2. سيناريو Replace ← Closed يعمل (لا PO عالق)، ورفض المورد يعيد الاحتياج قابلًا لأمر جديد.
3. لا كمية احتياج بلا مصير (unordered + onOrder + delivered + closed = qty).
4. CT-X11 لكل رفض تجاري في CC-13..18، 22، 24.
5. القياس NFR-03 لـ Receive محفوظ.

### 7.5 الأدلة
E2E-P3 بلقطات، جداول الأوضاع بعد كل خطوة، سجل CI، نتيجة spike المطبقة لـ Org3.

### 7.6 المخاطر

| الخطر | التعامل |
|---|---|
| Org3 بالبديل يغيّر شروط MSP | مراجعة كل شرط MSP في CC-17، CC-18 قبل P3-05، ونص صريح في التقرير |
| تعقيد توزيع الاستلام على الروابط | ترتيب ثابت (`po.links[]`)، واختبار خاصية |
| حجم المرحلة | أكبر مرحلة؛ تُقسم إلى ثلاث نقاط مراجعة داخلية: بعد P3-06، بعد P3-09، بعد P3-13 |

---

## 8. Phase 04 — Delivery & Receipt

**الهدف:** النقل بالناقل، والاستلام في الوحدة بالكمية والسيريال، والاستثناءات الأربعة، والإغلاق التلقائي، وحسم الاختلاف الصادر (Found، Reissue مع احتياج جديد، Settle).

**المتطلبات:** FR-DL-01..10 (FR-DL-04 وFR-DL-10 Should)، FR-RQ-12 (الحالة الكاملة)، BR-10، BR-11، BR-12. FDP-06 (الصادر)، FDP-07. FR-DL-11 (Could): الإرجاع الداخلي في GP1 يبقى كما هو بلا توسعة.

**شروط البدء:** G3؛ نتيجة الـ spike لـ Org4 مطبقة.

### 8.1 المهام

| ID | المهمة | الطبقة | الاختبار | يعتمد على |
|---|---|---|---|---|
| P4-01 | migration 014 (§3.3) | DB | MIG-3 | G3 |
| P4-02 | CC-19 AssignCarrier، CC-20 RespondToAssignment، CC-21 RecordTransport | CC | CT-19..21 | P4-01 |
| P4-03 | CC-23 ConfirmReceipt (FDP-06، المسار المختصر، SoD بـ `actorId`) | CC | CT-23-1..10، CT-SN-1..3، SEC-5 | P4-02 |
| P4-04 | CC-24 للاتجاه الصادر: Found، Reissue (+ `pn`، FDP-07)، Settle؛ الحسم الجزئي | CC | CT-24-1، 2، 6، 7، CT-SN-4..6 | P4-03 |
| P4-05 | CC-25 SettleQuantity (Should) | CC | CT-25-1..3 | P4-04 |
| P4-06 | api-delivery (هوية Org4 أو البديل) ومسارات الناقل؛ مسارات الوحدة للشحنات والاستلام والتحقق والاختلافات | API | UI-AC-10، API-AC-20 | P4-03 |
| P4-07 | Projector: الإسناد والنقل والاستلام الصادر | API | PRJ-4 | P4-03 |
| P4-08 | الواجهة: U-05، U-06، U-07، D-01، D-02، W-04 (الإسناد)، M-05 (صادر)، M-08 (S) | FE | UI-AC-12، E2E-P4 | P4-06 |
| P4-09 | **CT-X1: السيناريو A–Z كاملًا (§12) على Fabric** | Test | سجل A–Z | P4-08 |

### 8.2 الشاشات والمكونات
U-05..07، D-01، D-02، W-04، M-05، M-08. إعادة استخدام: SerialEntry (وضع الوحدة)، DiscrepancyCard، QuantityBar، Timeline، OperationStatusCard.

### 8.3 الاختبارات
- **Unit:** CT-19..25، CT-SN-1..7، CT-X5 (موسّع)، CT-X6.
- **Integration:** استلام من In Transit (مختصر) ثم Delivered متأخر من الناقل ← ملاحظة بلا أثر؛ SSE للناقل بلا كميات.
- **E2E (E2E-P4):** إسناد ← قبول ← نقل ← تسليم ← استلام جزئي ← الباقي ← نقص نهائي ← Found/Settle.
- **Security:** الناقل يؤكد الاستلام ← رفض؛ المرسل يؤكد ← رفض؛ Delivery لا يرى السيريال ولا المبررات.

### 8.4 Definition of Done (G4)
1. كل اختبارات §8.3 تمر.
2. **CT-X1 (A–Z) يمر على Fabric محلي** بلا أي خطوة خارج النظام، والثوابت صحيحة بعد كل خطوة.
3. القطعة غير المطابقة لا تُحسب مرتين، والاختلاف يربط المتوقع بالمقدم.
4. Reissue بلا مخزون ينشئ احتياجًا، والطلب يكتمل بعد التوريد.

### 8.5 الأدلة
تسجيل A–Z (فيديو أو GIF + سجل المعاملات)، جدول الكميات بعد كل خطوة، سجل CI.

### 8.6 المخاطر

| الخطر | التعامل |
|---|---|
| Org4 بالبديل | نفس معالجة Org3 |
| السيناريو A–Z طويل وهش في العرض | سكربت إعداد بيانات تجريبية بمعاملات حقيقية (لا تاريخ مخترع)، وGuidedDemo محدّث |

---

## 9. Phase 05 — AI & Forecasting

**الهدف:** خدمة تنبؤ تقرأ الكميات المعتمدة، وتنبيه عجز يُقيّم بعد حركة المخزون وبعد كل تنبؤ جديد، وتحويل التنبيه إلى احتياج مرة واحدة مع hash التنبؤ، وتقييم علمي walk-forward قابل للإعادة.

**المتطلبات:** FR-AI-01..06 (Must)، FR-AI-07، FR-AI-08 (Should)، FR-AI-09 (Could)، BR-13، BR-14، NFR-05. FDP-10، CR-16، CR-17.

**شروط البدء:** G4. (تحضير بيانات RAF وإعادة تشغيل التقييم الحالي لا يحتاجان بوابة، لأنهما لا يمسان الكود الإنتاجي.)

### 9.1 المهام

| ID | المهمة | الطبقة | الاختبار | يعتمد على |
|---|---|---|---|---|
| P5-01 | migration 015 (§3.3)؛ view قراءة للكميات المعتمدة شهريًا | DB | MIG-3 | G4 |
| P5-02 | `forecast-service` (Python): القراءة من الـ view، الطرق من `analysis/scripts`، اختيار الطريقة حسب طول السجل، كتابة `forecast_runs`/`forecast_values` مع sha256؛ صلاحية قاعدة بيانات على هذين الجدولين فقط | AI | إعادة تشغيل بنفس البيانات = نفس sha256 (NFR-05) | P5-01 |
| P5-03 | الـ API: `POST /ops/forecasts/runs` (OFF، 202)، `GET /runs/{id}`، `GET /forecasts` مع `forecastStatus` | API | API-AC (Forecast)، UI-AC-18 | P5-02 |
| P5-04 | Alert Evaluator: IP (CR-17)، تنبيه مفتوح واحد، المشغلان (Projector، مراقب التشغيلات)، `basis: stale` | API | AI-T1..5 | P5-03 |
| P5-05 | تحويل التنبيه إلى احتياج: CC-13 بمصدر forecast و`alertId` وhash التنبؤ؛ 409 للتحويل الثاني | API + CC | AI-T6، CT-13-3 | P5-04 |
| P5-06 | الواجهة: W-07، P-04، P-05 (إعادة استخدام `Forecasts.tsx` وRafChart)، ForecastStatus | FE | UI-AC-07، 08 | P5-04 |
| P5-07 | Cold Start (S) ثم Warm-Up (C، بشرط N > 0 وγ > 0) | AI | AI-T3 | P5-02 |
| P5-08 | التقييم العلمي walk-forward على RAF (MASE/RMSSE مقابل naive) وإعادة الإنتاج بالـ manifest | AI | `check_manifest.py` يطابق | P5-02 |
| P5-09 | اختبار BR-14 البنيوي: هوية خدمة التنبؤ بلا صلاحية على جداول المشتريات ولا هوية Fabric، ولا مسار API يعتمد أو يصدر أمرًا من التنبؤ | Security | اختبار صلاحيات + مراجعة المسارات | P5-05 |

### 9.2 الشاشات والمكونات
W-07، P-04، P-05. إعادة استخدام: Forecasts.tsx، RafChart (مع البديل الجدولي)، Charts، ForecastStatus (من Phase 00 كمكون)، DataTable.

### 9.3 الاختبارات
- **Unit (Python وTS):** حساب IP، اختيار الطريقة، α ضمن [0، 1].
- **Integration:** AI-T1..6؛ تشغيل تنبؤ ثم تنبيه بلا حركة مخزون (AI-T4).
- **E2E:** تشغيل يدوي ← تنبيه ← تحويل ← احتياج يمر بالاعتماد العادي.
- **Security:** P5-09.

### 9.4 Definition of Done (G5)
1. AI-T1..6 تمر؛ لا قيمة صفرية تُعرض كتوقع.
2. إعادة التشغيل الكاملة تطابق النتائج المحفوظة (NFR-05).
3. تقرير walk-forward محفوظ بالـ manifest والـ commit، ويصرّح أن RAF ليست أصناف وثاق.
4. لا مسار يعتمد أو يشتري آليًا (P5-09).

### 9.5 الأدلة
manifest وsha256، تقرير التقييم، سجل AI-T، لقطات W-07.

### 9.6 المخاطر

| الخطر | التعامل |
|---|---|
| بيانات الطلبات المعتمدة قليلة للتنبؤ | Cold Start بمجموعات الأصناف، والتصريح بأن الطلبات تجريبية |
| الخلط بين تقييم RAF وأداء وثاق | فصل التقرير: التقييم العلمي offline على RAF، والتشغيل في وثاق توضيحي |

---

## 10. Testing Strategy

### 10.1 المستويات والأدوات (كلها مستخدمة في GP1)

| المستوى | الأداة | ما يغطيه | أين يعمل |
|---|---|---|---|
| Chaincode unit | Vitest + `fabricStub` (يحاكي غياب Read-Your-Writes والحذف في الـ range) | كل دالة: القبول، كل رفض، الثوابت، CT-X11 (World State قبل وبعد) | CI لكل commit |
| Property | مولد عشوائي ببذرة ثابتة (بلا مكتبة جديدة) | INV-1..10، PO-INV-1، PN-INV-1، `derive*` بعد تسلسلات عشوائية | CI |
| API integration | Vitest + PostgreSQL + تنفيذ العقد الحقيقي داخل العملية (نمط `ledger/local.ts`) | المسارات، الأدوار، النطاق، Idempotency، Projector | CI |
| Fabric integration | Vitest/سكربتات على test-network محلي (نمط `fabric.integration.test.ts`) | MVCC، Phantom، التزامن، API-RC، PRJ، الهويات | CI (وظيفة fabric) + محليًا |
| E2E | Playwright (`e2e-fabric`) | شريحة كل مرحلة، وA–Z | CI ليلي + قبل كل بوابة |
| Security | Vitest + استدعاء chaincode مباشر بهويات مختلفة (peer CLI) | مصفوفة الأدوار، النطاق، SoD بـ `actorId`، تسرب SSE، Admin | قبل كل بوابة |
| Recovery | سكربتات حقن أعطال + `backup.sh`/`restore.sh` + `cli/rebuild.ts` | API-RC، PRJ، RST، الاستعادة الكاملة | قبل G0 (جزئيًا)، GF |
| Performance | `cli/nfr.ts` موسّع | NFR-03: ≥ 100 عملية لكل نوع، ثم 10 متزامنة؛ المتوسط وp95 والأقصى ونسبة MVCC | نهاية كل مرحلة، وGF |
| Accessibility | axe + فحص يدوي (Reflow 320 px، 1.4.11، 2.4.7، 2.5.8) | كل شاشة Must | قبل كل بوابة؛ GF كامل |
| Usability | جلسات مع 5–8 متطوعين [ASSUMPTION] | NFR-04 | GF |

### 10.2 قواعد
- كل متطلب Must له اختبار واحد على الأقل في مصفوفة التتبع، ولا يُغلق بلا تشغيل محفوظ.
- كل اختبار رفض تجاري يقارن World State قبل وبعد.
- اختبارات التزامن لا تُقبل من الـ stub؛ Fabric فقط.
- اختبار فاشل لا يُتخطى ولا يُعطّل لتمرير البوابة.
- أي فشل يُعاد تشغيله وحده بعد الإصلاح، والحزمة كاملة قبل البوابة.

### 10.3 مصفوفة الاختبارات حسب FDP

| FDP | الاختبارات | المرحلة |
|---|---|---|
| 01 | CT-PO-1..6 | 03 |
| 02 | CT-PN-1..3 | 03 |
| 03 | CT-PN-4..8 | 01 (إنشاء)، 03 |
| 04 | API-RC-1..6 | 00 |
| 05 | PRJ-1..4 | 00 + كل مرحلة |
| 06 | CT-SN-1..7، RST-3 | 03، 04، GF |
| 07 | CT-24-7، CT-X1 | 04 |
| 08 | SEC-1..8 | 00 + كل مرحلة |
| 09 | API-AC-28..32، UI-AC-16..19 | 00 |
| 10 | AI-T4..6 | 05 |
| 12 | CT-X2a | 02 |
| 13 | MIG-1..5 | 00 + كل migration |

---

## 11. Release Gates

| البوابة | متى | الشروط القابلة للقياس | من يقرر |
|---|---|---|---|
| **G0** | نهاية Phase 00 | §4.4 كاملة؛ P-04 وspike موثقان بسجلات تشغيل؛ API-RC-1..6 وPRJ-1..4 تمر على Fabric | سارة |
| **G1** | نهاية Phase 01 | §5.4؛ E2E-P1 على Fabric؛ CT-X11 للمرحلة | سارة |
| **G2** | نهاية Phase 02 | §6.4؛ CT-X2a..d على Fabric بـ ≥ 20 عملية متزامنة | سارة |
| **G3** | نهاية Phase 03 | §7.4؛ PO/PN بلا كمية مجهولة المصير | سارة |
| **G4** | نهاية Phase 04 | §8.4؛ CT-X1 (A–Z) على Fabric | سارة |
| **G5** | نهاية Phase 05 | §9.4؛ NFR-05 مطابق | سارة |
| **GF** | بعد التقييم | (1) A–Z على Fabric مسجل؛ (2) NFR-01: 100% من حالات الرفض المتوقعة مرفوضة في الـ API والـ chaincode؛ (3) NFR-02: كل تعديل مصطنع على حقل مغطى مكتشف، وصفر تصحيح صامت، واختبار الاستعادة الكامل (RST-1..3) ناجح؛ (4) NFR-03: كتابة p95 ≤ 2,000 ms وقراءة p95 ≤ 500 ms على الإعداد المحلي الموثق، أو تقرير صريح بالنتيجة إن لم يتحقق؛ (5) NFR-04: ≥ 80% إكمال مع ≤ 5 خطوات؛ (6) NFR-05 مطابق؛ (7) axe + فحص يدوي على كل شاشة Must؛ (8) سجل الأدلة مكتمل وكل [PROVEN] له IE | سارة والفريق؛ يُعرض على المشرفة في التقرير والعرض |

**قاعدة البوابة:** بوابة غير مجتازة لا تُعلن مجتازة جزئيًا. إن تعذر شرط، يُوثق السبب والأثر، وقرار المتابعة لسارة.

**التقييم النهائي (System Evaluation، بعد G5):**

| ID | المهمة |
|---|---|
| E-01 | NFR-03 كامل بالمقاييس الأربعة، مع وصف الجهاز (K03: "الإعداد المحلي" إن لم يُعرف الجهاز) |
| E-02 | حزمة الأمن الكاملة: الأدوار، النطاق، SoD، الاستدعاء المباشر، SSE |
| E-03 | تمرين الاستعادة: نسخة ← حذف القاعدة ← استعادة ← إعادة بناء ← Verify ← `Missing Content` و`Integrity Mismatch` |
| E-04 | اختبار سهولة الاستخدام (UI/UX §10) |
| E-05 | تسجيل A–Z النهائي |
| E-06 | تدقيق إمكانية الوصول اليدوي |
| E-07 | إعادة إنتاج التقييم العلمي |
| E-08 | مقارنة مع البديل المركزي (Baseline C) كما في Architecture §5.1؛ D-01 يبقى مفتوحًا إن لم تثبت المقارنة الضرورة |

---

## 12. Final A–Z Acceptance Scenario

**البيانات:** كلها تجريبية. الصنف P-1042 مسلسل وحرج؛ الوحدة A مصرح لها بحصة 20 شهريًا؛ المورد SUP-1؛ الناقل CAR-1. الحسابات: `unitA.requester` + `unitA.receiver` (حساب واحد بالدورين، مسموح)، `mgmt1`، `wh1`، `proc1`، `sup1`، `del1`، `auditor1`، `admin1`. كل الإعداد بمعاملات حقيقية، لا تاريخ مخترع.

| # | الخطوة | المنفذ | النتيجة المتوقعة (أهم الكميات) |
|---|---|---|---|
| S0 | الإعداد: SetPolicy (A × P-1042 = 20)، SetConfig، RegisterOpeningStock 6 (S1–S6) | mgmt1، wh1 | stock: onHand 6، reserved 0 |
| S1 | R1: طلب 10، Critical، مبرر صالح | requester | R1 Submitted |
| S2 | فصل المهام: (أ) Requester لا يرى زر الاعتماد، وفرض المسار ← 403؛ (ب) أداة الاختبار: استدعاء مباشر لـ ApproveRequest بهوية Management و`actorId` = رافع R1 | — | (أ) لا شيء على السلسلة؛ (ب) `SOD_VIOLATION` مسجل (`op~` Rejected + `rej~`) |
| S3 | اعتماد R1 بـ 10 | mgmt1 | R1: reserved 6، unallocated 4، seq 1؛ PN-1 (4، shortfall)؛ Partially Reserved؛ quota 10 |
| S4 | R2: طلب 2 لنفس الصنف. عند الاعتماد يظهر تحذير التكرار؛ اعتماد بلا إقرار ← 422 بلا إرسال؛ ثم بإقرار ومبرر | requester، mgmt1 | R2: unallocated 2، seq 2؛ PN-2 (2)؛ shortfall 6؛ quota 12؛ حقول التحذير الثلاثة على السلسلة |
| S5 | صرف 6 لـ R1 (S1–S6) ← إسناد CAR-1 ← قبول ← Picked Up ← In Transit ← Delivered ← استلام 6 بالسيريال | wh1، del1، receiver | R1: received 6، unallocated 4؛ Partially Received |
| S6 | اعتماد PN-1 وPN-2 ← إصدار PO-1 لـ SUP-1 بروابط PN-1 (4) وPN-2 (2) بعد التحقق: uncovered = 6 − 0 | mgmt1، proc1 | PO-1 ordered 6، unshipped 6؛ onOrder 6؛ PN-1 وPN-2 Ordered؛ الموعد ظاهر على R1 وR2 |
| S7 | المورد يقبل بموعد ويشحن 6 (T1–T6) | sup1 | PO-1 inTransit 6؛ Shipped |
| S8 | استلام وارد: 5 مقبولة (T1–T5)، 1 تالفة (T6) | wh1 | PO-1 accepted 5، disputed 1؛ onHand 5، quarantined 1، onOrder 1؛ FIFO: R1 +4 (reserved 4)، R2 +1؛ shortfall 1؛ PN-1 Closed – Fulfilled؛ PN-2 delivered 1، onOrder 1؛ DSC-1 (Damaged 1) |
| S9 | حسم DSC-1 بـ Replace 1 ← المورد يشحن T7 ← استلام 1 | mgmt1، sup1، wh1 | PO-1: disputed → unshipped → inTransit → accepted 6 ← **Closed**؛ T6 WrittenOff؛ FIFO: R2 +1 (reserved 2)؛ PN-2 Closed – Fulfilled؛ shortfall 0، onOrder 0 |
| S10 | صرف R2 بـ 2 (T5، T7) ← نقل ← استلام 2 | wh1، del1، receiver | R2 **Closed – Fulfilled** |
| S11 | صرف R1 بـ 4 (T1–T4) ← نقل ← تسليم. المستلم يجد قطعة بسيريال X9: (أ) محاولة بقبول T1، T2، T3، X9 ← رفض `SerialNotInShipment` مسجل بلا تغيير؛ (ب) قبول 3 (T1–T3) + mismatch 1 (missing T4، presented X9) | wh1، del1، receiver | (أ) لا تغيير؛ (ب) R1: received 9، disputed 1؛ DSC-2 SerialMismatch {expected T4، presented X9}؛ T4 Held |
| S12 | حسم DSC-2 بـ Reissue لـ T4 (بحساب غير المستلم) | mgmt1 | T4 Lost؛ R1: unallocated 1 بـ seq 1؛ لا مخزون (onHand 0) ← **PN-3 (1، shortfall)**؛ R1 Partially Received + awaitingProcurement |
| S13 | اعتماد PN-3 ← PO-2 بـ 1 ← المورد يقبل ويشحن T8 ← استلام ← FIFO لـ R1 ← صرف ← نقل ← استلام | mgmt1، proc1، sup1، wh1، del1، receiver | PO-2 Closed؛ PN-3 Closed – Fulfilled؛ R1 received 10 ← **Closed – Fulfilled** |
| S14 | تشغيل تنبؤ يدوي ← اكتمال ← تنبيه لـ P-1042 (IP أقل من الطلب المتوقع) مع توصية ← تحويل التنبيه إلى PN-4 (hash التنبؤ على السلسلة) ← تحويل ثانٍ ← 409 ← Management ترفض PN-4 بسبب | wh1، mgmt1 | التنبيه ظهر **دون حركة مخزون جديدة**؛ PN-4 Rejected؛ لا أمر شراء آلي |
| S15 | التحقق: Verify لـ R1 ← Verified؛ تعديل يدوي لمبرر R1 في PostgreSQL ← Integrity Mismatch؛ إعادة بناء الإسقاط من البلوك 0 = الإسقاط الحي؛ Auditor يرى المحاولات الملتزمة والمرفوضة | auditor1، wh1 | finding مسجل وصفر تصحيح صامت؛ تطابق إعادة البناء |

**الثوابت بعد كل خطوة (تُفحص آليًا):** لكل طلب approved = مجموع الأوضاع السبعة؛ PO-INV-1 لكل أمر؛ PN-INV-1 لكل احتياج؛ Σ reserved ≤ onHand؛ `onOrder` = Σ المفتوح في الأوامر؛ الحصة 12 ≤ 20؛ الحالة المخزنة = المشتقة.

**معيار النجاح:** S0..S15 على Fabric محلي، بلا خطوة خارج النظام، والثوابت صحيحة بعد كل خطوة، والتسجيل محفوظ كـ IE.

**تصحيح Baseline §10 (نصي، FDP-07 وFDP-08):** الخطوة 2 تصبح S2 أعلاه (لأن مصفوفة الأدوار تمنع الرافع من حمل دور Management، فاختبار SoD بـ `actorId` يتم باستدعاء مباشر)؛ والخطوة 8 تصبح S12–S13 (مصدر البديل صريح).

---

## 13. سجل الأدلة (قالب)

| الحقل | مثال |
|---|---|
| المعرّف | IE-P1-03 |
| المتطلب أو الاختبار | FR-RQ-04 / CT-06-2، CT-X8 |
| الفرع والـ commit | `gp2/p01-request-approval` @ `<sha>` (يُتحقق منه على GitHub) |
| البيئة | Fabric 2.5.x محلي، 2 peers، BatchTimeout 500 ms، الإعداد المحلي |
| الأمر | `npm test -- supply/approve` |
| النتيجة | ناجح، 12/12 |
| الملف | `docs/gp2/evidence/phase-01/ct-06.log` |
| التصنيف بعده | [PROVEN] لهذا السلوك فقط |

---

## 14. البنود المفتوحة

- **[OPEN] P-04:** يُنفذ في P0-03؛ لا يُدّعى نجاحه قبل السجل.
- **[OPEN] Spike Org3/Org4:** يُنفذ في P0-04؛ البديل جاهز.
- **[OPEN] D-01:** ضرورة البلوك تشين واستقلال المنظمات غير مثبتين؛ E-08 مقارنة فقط.
- **[OPEN] K03:** "الإعداد المحلي" حيث لا يُعرف الجهاز.
- **[ASSUMPTION]** حجم الـ commit ≤ 400 سطر؛ `resume_interval_s` = 30؛ `reconcile_alert_minutes` = 10؛ 5–8 مشاركين؛ `serial_pepper` في نسخة أسرار منفصلة.
- **حد معروف (Could):** إغلاق الكمية غير المشحونة بعد قبول المورد للأمر غير متاح في V1 بلا دالة جديدة؛ المسار الحالي: المورد يشحن، ثم CloseShort للنقص المعلن.
- خريطة المستودع (§2) من نسخة محلية؛ تُصحح بعد P0-01.

## 15. الخطوة التالية

مراجعة سارة لهذه الخطة وللـ Final Design Consistency Patch V1. بعد الموافقة: ربط المستودع بالجلسة، ثم Phase 00 بدءًا من P0-01 (التحقق من المستودع) وP0-03 (P-04) وP0-04 (الـ spike).
