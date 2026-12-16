# وثاق — Database Design V1.2 (GP2)

**التاريخ:** 15 Dec 2026 · **الإصدار:** V1.2 · **الحالة:** [PLANNED] Proposed Design، مزامنة مع سجل التصحيحات. لم يُعدّل المستودع ولم تُكتب migrations.

**تغييرات V1.2 (Cross-Document Correction Register V1، مزامنة فقط):** (CR-01) `inventory.shortfall` و`on_order` كإسقاط من `stock~`، و`purchase_needs` تضيف `ordered_qty` و`closed_qty` و`Closed – Covered`؛ (CR-02) `purchase_orders` تضيف `accepted_qty` و`rejected_qty` و`short_declared_qty` و`short_closed_qty`، و`discrepancies` تضيف الاتجاه وأمر الشراء والحلول Replace وCloseShort؛ (CR-03) `shipments` تضيف كميات الاستلام و`awaiting_qty`؛ (CR-04) حالة `Closed – Partially Fulfilled` و`pending_action` بدل حالة Cancellation Requested؛ (CR-05) `serials.sid` والرقم الأصلي في PostgreSQL فقط، وحالتا Lost وWrittenOff؛ (CR-07) إعادة البناء من write sets البلوكات §9.2؛ (CR-09) `UNIQUE (user_id, idempotency_key)` و`ledger_args` ثابتة وhashان منفصلان والمحاولة قبل الإرسال؛ (CR-10) `projection_status`؛ (CR-12) حقول إقرار التحذير؛ (CR-16) `source_alert_id UNIQUE`؛ (CR-17) `inventory_position` مصحح؛ (CR-20) INV-4؛ (CR-25) اسم الفرع.

**تغييرات V1.1 (عشرة تصحيحات، كلها DD بحالة [PLANNED]):** (1) ثابت حفظ كميات الطلب بأوضاع غير متداخلة، والإغلاق الإداري لا يتداخل مع المحجوز أو قيد النقل أو الاختلافات المفتوحة §6.1؛ (2) معادلة المخزون عامة لكل موقع، وفصل OnHand وReserved وAvailable والمعزول §6.2؛ (3) Serial Lifecycle: حيازة حالية واحدة للقطعة، ومنع تكرار الاستلام داخل الشحنة نفسها §5.5 و§6.3؛ (4) فصل CHECK داخل الصف عن التحقق عبر الصفوف وUNIQUE وFK والمطابقة §6.4؛ (5) الإغلاق الإداري لا يحرر الحصة، ومصدر الوقت الـ Gateway، وسياسة عبور نهاية الشهر §7؛ (6) لا تتحول Unknown إلى Failed بالعمر أو ارتفاع البلوك، والإغلاق النهائي بإبطال `operationId` على السلسلة §9.1؛ (7) FIFO بمفاتيح مركبة وRange Queries وتسلسل حتمي §8.1؛ (8) فصل المحتوى المفقود عن المحتوى غير المطابق للـ hash §9.2؛ (9) Resource-Level Authorization والفصل الأساسي بين كاتب الإسقاط وغيره Must §10؛ (10) صنف واحد لكل طلب وأمر شراء وشحنة في نواة GP2 §3.
**يبني على:** Requirements Baseline V1.3، System Architecture V1.2، Chaincode Design V1.2، والـ schema الحالي (`wethaq-api/migrations` 001–007).

**وسوم الأدلة:** [PROVEN] موجود في main ومثبت في GP1 · [UNMERGED] في فرع `rose/request-warnings` @ `4be503d` (أصله `feat/request-loop` @ `a91245f`؛ migration 007) · [ASSUMPTION] افتراض تصميم · [PLANNED] جديد لم يُنفذ · [OPEN] يحتاج قرارًا أو اختبارًا.
**الحوكمة:** كل ما هنا قرار تصميم للفريق (DD)، منفصل عن متطلبات المشرفة (SR). تبقى DD-01..06، والبوابات الأربع، والمراحل الخمس، واستبعاد IoT كما هي.

> **الخلاصة:** نعيد استخدام 17 جدولًا موجودًا (عدا جدولي التطوير المحلي) ونضيف 20 جدولًا وview اثنين. كل جدول له **مصدر حقيقة واحد**: إما PostgreSQL (بيانات تشغيلية ومحتوى)، أو Fabric (والجدول **إسقاط** يكتبه المستمع فقط). صنف واحد لكل طلب وأمر شراء وشحنة في نواة GP2، لأن متطلبات Must لا تنص على معاملة متعددة الأصناف (FR-RQ-01، FR-PR-04، FR-DL-01). الثوابت الكمية تُفرض في الـ chaincode، وتتكرر في PostgreSQL **بالآلية المناسبة لكل ثابت** (CHECK، UNIQUE، FK، تحقق داخل المعاملة، أو مطابقة) لكشف أخطاء الإسقاط.

---

## 1. مراجعة الـ schema الحالي

| الجدول | المصدر | الوضع | ما نفعله |
|---|---|---|---|
| organizations | 001 | [PROVEN] | نعيد استخدامه + عمود `kind`؛ نضيف Org3MSP وOrg4MSP |
| roles | 001، 007 | [PROVEN]/[UNMERGED] | نوسّع القائمة للأدوار التسعة، ونحوّل Planner وDispatcher إلى Warehouse، وApprover إلى Management |
| users | 001، 002، 005، 007 | [PROVEN]/[UNMERGED] | نعيد استخدامه + `supplier_id`، `carrier_id`؛ `location_id` (007) يبقى لنطاق الوحدة |
| parts | 001 | [PROVEN] | + `serialized`، `category` |
| locations | 001 | [PROVEN] | + `kind` (warehouse / unit) |
| inventory | 001 | [PROVEN] | يصبح **إسقاطًا**: + `reserved`؛ `on_hand` يكتبه المستمع فقط |
| forecasts | 001 | [PROVEN] | يبقى للقراءة (نتائج GP1 المحسوبة مسبقًا)؛ لا كتابة جديدة |
| shipments | 001، 004، 006 | [PROVEN] (006: [U] اختباراته لم تُشغّل، P-04) | نعيد استخدامه + `direction`، `request_id`، `po_id`، `carrier_id`، حالات النقل الجديدة |
| shipment_events | 001، 003 | [PROVEN] | كما هو |
| ledger_records | 001، 006، 007 | [PROVEN] | نعمّم المرجع: `ref_type` + `ref_id` بدل `shipment_id` فقط |
| alerts | 001، 003 | [PROVEN] | + `forecast_run_id`، `recommended_qty`، `request_id`، `po_id`؛ أنواع جديدة |
| ledger_operations | 003، 006 | [PROVEN] | **يُعاد تسميته `operation_attempts`** (صفّه أصلًا = محاولة بـ txId)، ونضيف فوقه `operations` |
| event_checkpoints | 003 | [PROVEN] | كما هو، لكن يُحدّث في نفس معاملة الإسقاط |
| audit_log | 003، 004 | [PROVEN] (append-only بـ trigger) | كما هو |
| revoked_tokens | 005 | [PROVEN] | كما هو |
| supply_requests | 007 | [UNMERGED] | نعيد استخدامه ونوسّعه (الكميات، الحالات، الشهر، الإلغاء، الإغلاق) |
| supply_request_events | 007 | [UNMERGED] | كما هو |
| local_ledger_state / blocks | 001 | [PROVEN] (وضع التطوير فقط) | كما هو |

**ملاحظات على الحالي:**
- `inventory.on_hand` اليوم يُعدّل من خدمة الشحنات مباشرة [PROVEN]. في GP2 يصبح إسقاطًا لمفتاح `STOCK` على السلسلة.
- `supply_requests.status` فيه `In Fulfilment` [UNMERGED]؛ يُستبدل بحالات V1.1.
- `organizations.msp_id UNIQUE`: صحيح، لأن الموردين المتعددين يشتركون في Org3MSP عبر جدول `suppliers`، لا عبر صفوف organizations.

---

## 2. استراتيجية الـ migrations

**شرط مسبق:** P-04 (تشغيل اختبارات 006 و007 ودمج 007) قبل أي migration أو تنفيذ. **القواعد:** migrations إضافية فقط بعد 007 (لا تعديل على المطبقة)، واحدة لكل مرحلة بناء، وكل واحدة قابلة للتطبيق على قاعدة فيها بيانات GP1. **لا تُكتب الآن.**

| Migration | المرحلة | المحتوى | يعتمد على |
|---|---|---|---|
| 008_portals_roles | قبل 01 | الأدوار التسعة، `organizations.kind`، `suppliers`، `carriers`، أعمدة النطاق في users، تحويل الأدوار القديمة | 007 مدموجة (P-04 أولًا) |
| 009_operations_sync | قبل 01 | `operations`، إعادة تسمية `ledger_operations` ← `operation_attempts`، `holds`، `processed_events`، `integrity_findings`، تعميم `ledger_records` | 008 |
| 010_requests_policy | 01 | توسيع `supply_requests`، `reason_codes`، `app_settings`، `policies`، `quota_usage` | 009 |
| 011_inventory_reservations | 02 | `inventory.reserved`، `reservations`، view `inventory_position` | 010 |
| 012_procurement | 03 | `purchase_needs`، `purchase_orders`، `purchase_order_needs` | 011 |
| 013_delivery_receipt | 04 | توسيع `shipments`، `receipts`، `serials`، `serial_movements`، `discrepancies` | 012 |
| 014_forecasting | 05 | `forecast_runs`، `forecast_values`، توسيع `alerts` | 013 |
| 015_db_roles | مع 01 | الحد الأدنى Must: حسابا `wq_app` و`wq_projector`؛ التفصيل لكل بوابة Should (§10) | 009 |

**تحويل البيانات الموجودة:**
- users: Planner وDispatcher ← Warehouse؛ Approver ← Management. لا حذف لأي حساب.
- `ledger_operations` القديمة: كل صف يصبح `operation_attempts` بـ attempt_no = 1، ويُنشأ له صف في `operations` بنفس المعرّف كـ operation_id.
- `supply_requests.status`: `In Fulfilment` ← `In Delivery` إن كانت له شحنة، وإلا `Reserved`.
- `ledger_records.shipment_id` ← `ref_id`، و`ref_type` = 'shipment' أو 'request' حسب `type`.

---

## 3. الـ ERD المنطقي

![Logical ERD](figures/erd.png)

**صنف واحد لكل طلب وأمر شراء وشحنة (DD، [PLANNED]):** الطلب، وأمر الشراء، والشحنة، والاستلام كلها لصنف واحد، كما في الـ schema الحالي. راجعنا Baseline V1.1: لا يوجد متطلب Must يفرض أكثر من صنف في المعاملة نفسها (FR-RQ-01 "الصنف"، FR-PR-04 "الصنف"، FR-DL-01 شحنة مرتبطة بطلب). الطلب متعدد الأصناف يُمثّل بعدة طلبات تشترك في `request_group_id`. **قابل للتوسع:** كل جدول يحمل `part_id` في الرأس، فإضافة `*_items` لاحقًا تنقل `part_id` والكميات إلى جدول التفاصيل دون تغيير المفاتيح. إن أصبح متطلب متعدد الأصناف Must، تصبح جداول التفاصيل Must معه.

---

## 4. مصفوفة مصدر الحقيقة

**الأصناف:** **OFF** = PostgreSQL هو المصدر · **PROJ** = إسقاط لبيانات على Fabric، يكتبه المستمع فقط · **SYNC** = تشغيل المزامنة نفسها.
**الاستعادة:** **R** = إعادة بناء من السلسلة · **B** = النسخة الاحتياطية · **C** = إعادة حساب.

| الجدول | الصنف | المصدر | مفتاح Fabric | الاستعادة |
|---|---|---|---|---|
| organizations، roles، users، locations، parts، suppliers، carriers | OFF | PostgreSQL | — | B |
| reason_codes، app_settings | OFF | PostgreSQL | — | B |
| revoked_tokens، audit_log | OFF | PostgreSQL | — | B |
| policies | PROJ | Fabric | `POLICY~unit~part` | R |
| quota_usage | PROJ | Fabric | `QUOTA~unit~part~YYYY-MM` | R |
| supply_requests (الحالة والكميات) | PROJ | Fabric | `REQ~id` | R |
| supply_requests (`reason_text`، `decision_note`) | OFF | PostgreSQL، hash على Fabric | — | B (الـ hash يثبت السلامة ولا يستعيد) |
| supply_request_events، shipment_events | PROJ | Fabric | سجلات المعاملات | R |
| inventory (`on_hand`، `reserved`) | PROJ | Fabric | `STOCK~part~loc` | R |
| inventory (`reorder_point`، `safety_stock`، `lead_days`) | OFF | PostgreSQL | — | B |
| reservations | PROJ | Fabric | جزء من `REQ~id` و`STOCK`؛ الانتظار `WAIT~part~loc~seq~req` | R |
| purchase_needs، purchase_orders، purchase_order_needs | PROJ | Fabric | `PN~id`، `PO~id` | R |
| shipments، receipts، discrepancies | PROJ | Fabric | `SHP~id`، `RCV~shipment~n`، `DSC~id` | R |
| serials، serial_movements (الحيازة والحالة) | PROJ | Fabric | `ser~part~sid` (الرقم الأصلي `serial_no` OFF في PostgreSQL فقط، CR-05) | R |
| قائمة السيريال كما أرسلها المورد (الملف) | OFF | PostgreSQL، hash على Fabric | — | B |
| integrity_findings | OFF | PostgreSQL | — | B، ويُعاد إنتاجه بـ Verify |
| ledger_records | PROJ | Fabric (الرفض التجاري مسجل)؛ + رفض الـ API (`source='application'`) OFF | سجلات المعاملات | R + B |
| operations، operation_attempts، holds | SYNC | PostgreSQL | — | B (ومحاولات الـ pre-commit لا تُستعاد إلا من النسخة) |
| processed_events، event_checkpoints | SYNC | PostgreSQL | — | يُصفّر ثم يُعاد بناؤه مع R |
| forecast_runs، forecast_values | OFF | PostgreSQL، hash على Fabric عند ربطه بشراء | — | B أو C |
| forecasts (GP1) | OFF | PostgreSQL | — | B |
| alerts | OFF | PostgreSQL | — | B أو C (تُعاد من الحالة) |

**قاعدة الاتجاه الواحد:** جدول PROJ لا يكتبه إلا المستمع (دور `wq_projector`، §10)، من نتيجة معاملة valid، مرة واحدة لكل `tx_id`.

---

## 5. قاموس البيانات

الأعمدة الموجودة لا تُعاد هنا إلا إن تغيّرت. **PK** مفتاح أساسي، **FK** مفتاح أجنبي، **U** unique.

### 5.1 المرجعية والهوية (OFF)

**organizations** [PROVEN] + `kind TEXT NOT NULL CHECK (kind IN ('operations','units','supplier','carrier'))`.
الصفوف: ORG-OPS (Org1MSP)، ORG-UNITS (Org2MSP)، ORG-SUPPLIERS (Org3MSP)، ORG-CARRIERS (Org4MSP). [OPEN] Org3/Org4 حسب الـ spike.

**roles** [PROVEN] — CHECK يصبح: `Requester, Receiver, Management, Warehouse, Procurement, Admin, Auditor, Supplier, Delivery`.

**users** [PROVEN] + :

| العمود | النوع | القيد |
|---|---|---|
| supplier_id | TEXT | FK suppliers، NULL إلا لـ Supplier |
| carrier_id | TEXT | FK carriers، NULL إلا لـ Delivery |
| CHECK | | الدور يطابق النطاق: Requester/Receiver ← `location_id` NOT NULL؛ Supplier ← `supplier_id`؛ Delivery ← `carrier_id` (trigger يقرأ اسم الدور) |

**locations** [PROVEN] + `kind TEXT NOT NULL CHECK (kind IN ('warehouse','unit'))`. مستودع مركزي واحد [ASSUMPTION].

**parts** [PROVEN] + `serialized BOOLEAN NOT NULL DEFAULT FALSE`، `category TEXT NOT NULL` (لمجموعات Cold Start مع `criticality`).

**suppliers** [PLANNED]: `supplier_id PK`، `name U`، `org_id FK organizations` (kind='supplier')، `fabric_identity TEXT U` (اسم الهوية في ca.org3)، `active`.

**carriers** [PLANNED]: نفس البنية مع ca.org4.

**reason_codes** [PLANNED]: `code PK`، `label_ar`، `label_en`، `active`، `updated_by FK users`، `updated_at`. تعدّلها Management (FR-RQ-13).

**app_settings** [PLANNED]: `key PK`، `value JSONB`، `updated_by`، `updated_at`. القيم: `repeat_warning_days=30`، `min_reason_chars=15`، `mvcc_retries=1`، `hold_alert_minutes=10`، `quota_timezone='Asia/Riyadh'`. كلها Synthetic Policies.

### 5.2 الطلب والأحقية والحصة (المرحلة 01)

**policies** [PLANNED] PROJ:

| العمود | النوع | القيد |
|---|---|---|
| unit_location_id | TEXT | PK جزء، FK locations (kind='unit') |
| part_id | TEXT | PK جزء، FK parts |
| authorized | BOOLEAN | NOT NULL |
| monthly_quota | INTEGER | NOT NULL، ≥ 0 |
| valid_from، valid_to | DATE | valid_to NULL أو ≥ valid_from |
| last_tx_id | TEXT | معاملة `SetPolicy` الأخيرة |

**quota_usage** [PLANNED] PROJ: PK (`unit_location_id`، `part_id`، `month CHAR(7)` بصيغة YYYY-MM)، `approved_qty INTEGER ≥ 0`، `released_qty INTEGER ≥ 0`، `last_tx_id`. المستهلك = approved_qty − released_qty.

**supply_requests** [UNMERGED] + توسيع:

| العمود | النوع | القيد / الملاحظة |
|---|---|---|
| request_id | TEXT | PK (موجود) |
| request_group_id | TEXT | NULL؛ يجمع طلبات أصناف متعددة |
| reason_code | TEXT | FK reason_codes، NOT NULL |
| reason_text | TEXT | NOT NULL (موجود كـ `reason`)، OFF |
| reason_hash | CHAR(64) | NOT NULL، على السلسلة |
| status | TEXT | CHECK: Submitted، Rejected، Cancelled، Reserved، Partially Reserved، Awaiting Procurement، In Delivery، Partially Received، Closed – Fulfilled، Closed – Partially Fulfilled، Closed – Settled. بعد الاعتماد **مشتقة** من الكميات بنفس `deriveRequestStatus` في الـ chaincode، وتُفحص في TX2 (CR-04) |
| pending_action | TEXT | NULL أو `CancellationRequested` + `pending_cancel_qty` (بجانب الحالة، لا بديل عنها) |
| requested_qty | INTEGER | > 0 (موجود) |
| approved_qty | INTEGER | NULL أو 1..requested_qty (موجود) |
| reserved_qty، in_transit_qty، disputed_qty، received_qty، settled_qty، cancelled_qty | INTEGER | NOT NULL DEFAULT 0، ≥ 0. ستة أوضاع غير متداخلة (§6.1) |
| unallocated_qty | INTEGER | **عمود محسوب** (GENERATED): approved − مجموع الأوضاع الستة؛ CHECK ≥ 0 |
| issued_qty | INTEGER | **عمود محسوب**: in_transit + disputed + received (ما خرج في شحنات) |
| approved_at | TIMESTAMPTZ | وقت الاعتماد كما ثبّته الـ Gateway في `operations` ومرّره للمعاملة (§7.1) |
| approval_seq | BIGINT | التسلسل الحتمي للاعتماد لكل صنف ومستودع، من الـ chaincode (§8.1) |
| approval_month | CHAR(7) | شهر الحصة الأصلي، ثابت للعملية (§7) |
| repeat_warning_required، repeat_warning_acknowledged | BOOLEAN | التحذير مطلوب وقت الاعتماد؛ المعتمد أقر به (CR-12). CHECK: required ⇒ acknowledged |
| repeat_warning_reason_text، repeat_warning_reason_hash | | مبرر الاستمرار، إلزامي إن required |
| cancel_requested_by، cancel_requested_at، cancel_reason | | للإلغاء بعد الاعتماد |
| closed_at، close_reason | | للإغلاق |
| last_tx_id | TEXT | (موجود) |
| `shipment_id` | | **يُزال** (طلب واحد قد يُصرف في عدة شحنات)؛ العلاقة تنتقل إلى `shipments.request_id` |

**الفهارس:** (`location_id`، `part_id`، `requested_at DESC`) موجود، ويخدم تحذير 30 يومًا · (`status`) موجود · (`part_id`، `approval_seq`) WHERE unallocated_qty > 0، لعرض ترتيب FIFO فقط؛ الترتيب المعتمد على السلسلة (§8.1).

### 5.3 المخزون والحجز (المرحلة 02)

**inventory** [PROVEN] + `reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0)`، `quarantined INTEGER NOT NULL DEFAULT 0 CHECK (quarantined >= 0)`، `shortfall INTEGER NOT NULL DEFAULT 0 CHECK (shortfall >= 0)`، `on_order INTEGER NOT NULL DEFAULT 0 CHECK (on_order >= 0)` (إسقاط حقلي `stock~` الجديدين، CR-01)، و`CHECK (reserved <= on_hand)`. في TX2: `shortfall` = Σ `unallocated_qty` للطلبات المفتوحة لنفس الصنف والموقع. **صف لكل صنف وموقع، للمستودع والوحدات** (§6.2). `on_hand` و`reserved` و`quarantined` PROJ؛ `reorder_point`، `safety_stock`، `lead_days` OFF. `available` لا يُخزن: يُحسب `on_hand − reserved`. `quarantined` = المرفوض أو المعلّق عند الاستلام، خارج `on_hand` ولا يُصرف إلا بتسوية معتمدة (FR-IN-08، Could). `monthly_demand` (GP1) يبقى للقراءة.

**reservations** [PLANNED] PROJ:

| العمود | النوع | القيد |
|---|---|---|
| reservation_id | BIGSERIAL | PK |
| request_id | TEXT | FK supply_requests |
| part_id، location_id | TEXT | FK inventory (مركب) |
| qty | INTEGER | > 0 |
| status | TEXT | Active، Issued، Released |
| created_tx_id، closed_tx_id | TEXT | |
| source | TEXT | approval أو fifo_allocation |

فهرس: (`part_id`، `location_id`) WHERE status='Active'. مجموع Active لكل صنف = `inventory.reserved` (يُفحص في Verify).

**view inventory_position** [PLANNED] (مصحح، CR-17): لكل صنف × مستودع: `on_hand` (المقبول فقط، بلا `quarantined`)، `reserved`، `available = on_hand − reserved`، `in_transit` (شحنات Outbound في الطريق، للعرض فقط)، `on_order` (أوامر صادرة غير مستلمة وغير مغلقة، **يشمل** المشحون من المورد في الطريق، فلا يُضاف Inbound InTransit)، `shortfall`، `ip = on_hand + on_order − reserved − shortfall`. المرفوض والمعزول خارج IP.

### 5.4 المشتريات والمورد (المرحلة 03)

**purchase_needs** [PLANNED] PROJ: `need_id PK`، `part_id FK`، `qty > 0`، `source CHECK IN ('shortfall','forecast','manual')`، `request_id FK NULL` (إن كان من عجز)، `forecast_run_id FK NULL` (إن كان من تنبيه)، `reason_text`/`reason_hash`، `raised_by FK users`، `status CHECK IN ('Raised','Approved','Rejected','Purchase Rejected','Ordered','Closed – Covered')`، `ordered_qty ≥ 0`، `closed_qty ≥ 0` (CHECK ordered + closed ≤ qty)، `source_alert_id FK alerts NULL UNIQUE` (التنبيه يُحوّل مرة واحدة، CR-16)، `decided_by FK users`، `decision_note`، `last_tx_id`. CHECK: source='shortfall' ← request_id NOT NULL؛ source='forecast' ← forecast_run_id وsource_alert_id NOT NULL؛ `decided_by <> raised_by`. **مسار الاعتماد (FR-PR-03):** Management تعتمد الاحتياج، ثم Procurement تعتمد الشراء بإصدار أمر الشراء (بعد إعادة التحقق من العجز، CR-01) أو ترفضه (`Purchase Rejected`) أو تغلقه لأنه غُطي (`Closed – Covered`). حُسمت صياغة FR-PR-02 في Baseline V1.2.

**purchase_orders** [PLANNED] PROJ: `po_id PK`، `supplier_id FK`، `part_id FK`، `ordered_qty > 0`، `shipped_qty`، `accepted_qty`، `rejected_qty`، `short_declared_qty`، `short_closed_qty` (كلها ≥ 0؛ CHECK accepted + rejected + short_declared ≤ shipped ≤ ordered، وaccepted + short_closed ≤ ordered)، `expected_date DATE`، `status CHECK IN ('Issued','Accepted','Declined','Partially Shipped','Shipped','Closed')`، `issued_by FK users`، `decline_reason`، `last_tx_id`. **الإغلاق (CR-02):** accepted + short_closed = ordered ولا شحنة أو اختلاف مفتوح.

**purchase_order_needs** [PLANNED] PROJ: PK (`po_id`، `need_id`)، `qty > 0`. احتياجات من نفس الصنف تُجمع في أمر واحد، وكل احتياج في أمر واحد فقط (U على need_id).

### 5.5 النقل والاستلام (المرحلة 04)

**shipments** [PROVEN] + :

| العمود | النوع | القيد |
|---|---|---|
| direction | TEXT | NOT NULL، outbound أو inbound؛ الصفوف الحالية = outbound |
| request_id | TEXT | FK supply_requests؛ NOT NULL إن outbound جديدة |
| po_id | TEXT | FK purchase_orders؛ NOT NULL إن inbound |
| carrier_id | TEXT | FK carriers، NULL حتى الإسناد |
| status | | CHECK يضيف: Created، Assigned، Picked Up، Delivered، Partially Received (ويبقي الحالي للتوافق؛ `Cancelled` للشحنات القديمة فقط، CR-21) |
| accepted_qty، rejected_qty، short_declared_qty | INTEGER | ≥ 0 (CR-03) |
| awaiting_qty | INTEGER | **محسوب**: dispatched − accepted − rejected − short_declared؛ CHECK ≥ 0. الشحنة Received عند 0 |
| delivery_confirmed_by_carrier | BOOLEAN | FALSE عند الاستلام بالمسار المختصر |
| serial_list_hash | CHAR(64) | للأصناف المسلسلة |
| CHECK | | `(direction='outbound') = (po_id IS NULL)` |

**receipts** [PLANNED] PROJ: `receipt_id PK`، `shipment_id FK`، `received_by FK users`، `accepted_qty ≥ 0`، `rejected_qty ≥ 0`، `received_at`، `tx_id U`. مجموع accepted لكل شحنة ≤ `shipments.dispatched_qty`. عدة استلامات جزئية للشحنة الواحدة ممكنة.

**serials** [PLANNED] PROJ (Serial Lifecycle): PK (`part_id`، `serial_no`) = **هوية القطعة**، لا سجل استلام. `serial_no` (الرقم الأصلي) **في PostgreSQL فقط** وOFF المصدر؛ `sid CHAR(64) NOT NULL UNIQUE` = HMAC-SHA-256 بمفتاح `serial_pepper` لدى الـ API، وهو ما على السلسلة (`ser~part~sid`، CR-05). الأعمدة: `custody_type CHECK IN ('location','shipment','quarantine')`، `custody_location_id FK NULL`، `custody_shipment_id FK NULL`، `status CHECK IN ('In Stock','In Transit','Received','Rejected','Held','Lost','WrittenOff')`، `last_tx_id`. CHECK داخل الصف: نوع الحيازة يطابق العمود غير الفارغ، وواحد فقط منها غير فارغ. **حيازة حالية واحدة** تأتي من أن للقطعة صفًا واحدًا. للأصناف `parts.serialized = TRUE` فقط (trigger).

**serial_movements** [PLANNED] PROJ: `movement_id PK`، (`part_id`، `serial_no`) FK serials، `shipment_id FK`، `from_location_id`، `to_location_id`، `event CHECK IN ('Listed','Received','Rejected','Held')`، `tx_id`. **U (`shipment_id`، `part_id`، `serial_no`، `event`)** يمنع تأكيد استلام القطعة مرتين ضمن الشحنة نفسها، ويسمح باستلامها مرة من المورد في المستودع ثم مرة أخرى في الوحدة بشحنة أخرى.

**discrepancies** [PLANNED] PROJ: `discrepancy_id PK`، `receipt_id FK`، `direction CHECK IN ('outbound','inbound')`، `request_id FK NULL`، `po_id FK NULL` (CHECK: outbound ← request_id NOT NULL؛ inbound ← po_id NOT NULL، CR-02)، `type CHECK IN ('Shortage','Excess','Serial mismatch','Duplicate serial','Damaged')`، `qty ≥ 0`، `presented_sids` (للسيريال غير المطابق، بلا إنشاء صف في `serials`)، `reason_text`، `status CHECK IN ('Open','Resolved')`، `resolution NULL` مع CHECK حسب الاتجاه: outbound ← Found، Reissue، Settle؛ inbound ← Found، Replace، CloseShort، `disposition_text`/`disposition_hash` (للمعزول)، `resolved_by`، `tx_id`. الأربعة استثناءات فقط (DD-05). النقص المفتوح في طلب يظهر في `supply_requests.disputed_qty`، وفي أمر الشراء في `rejected_qty`/`short_declared_qty` حتى يُحسم.

### 5.6 المزامنة (SYNC)

**operations** [PLANNED]:

| العمود | النوع | القيد |
|---|---|---|
| operation_id | TEXT | PK (ULID)، **ثابت عبر المحاولات**، يُمرر للـ chaincode |
| idempotency_key | TEXT | **`UNIQUE (user_id, idempotency_key)`**؛ TX1 = `INSERT ... ON CONFLICT DO NOTHING RETURNING`، فطلبان متزامنان بنفس المفتاح ينشئان عملية واحدة (CR-09)؛ مستثنى لمسارات `/auth/*` |
| request_payload_hash | CHAR(64) | hash عقد HTTP (طريقة، مسار، جسم مطبّع)، لكشف إعادة استخدام المفتاح |
| ledger_args | JSONB | **ثابتة** (trigger يمنع التعديل): كل القيم التي يولدها الخادم (`requestId`، `needId`، `poId`، `shipmentId`، `receiptNo`، `approvedAt`، `quotaMonth`، `sid`، الـ hashes)؛ كل إعادة ترسلها حرفيًا |
| ledger_payload_hash | CHAR(64) | hash مدخلات الـ chaincode (يطابق ما يحسبه في `op~`) |
| projection_status | TEXT | `pending`، `applied`، `failed`؛ و`projected_at`. منفصل عن `state` (الالتزام على السلسلة، CR-10) |
| kind | TEXT | نوع العملية (ApproveRequest...) |
| ref_type، ref_id | TEXT | الكائن |
| user_id | TEXT | FK users |
| portal | TEXT | ops، unit، supplier، delivery |
| state | TEXT | pending، committed، rejected، failed، unknown، needs_reconciliation، voided (§9.1) |
| outcome | TEXT | valid_ok، business_rejected، invalid، endorsement_failed، not_submitted، voided |
| approved_at، quota_month | | للعمليات المؤرخة: يثبتهما الـ Gateway عند TX1، ولا يتغيران عبر المحاولات (§7.1) |
| submitted | BOOLEAN | هل خرجت أي محاولة إلى الـ gateway؛ FALSE فقط يسمح بـ `failed` دون السلسلة |
| created_at، resolved_at | | |

**operation_attempts** [PROVEN كـ ledger_operations، يُعاد تسميته]: يُكتب **قبل** الإرسال بـ `submitted = FALSE` بعد أخذ `txId` من المقترح، ثم يُحدّث `submitted = TRUE` بعد الإرسال (CR-09). `tx_id PK` (معرّف Fabric، جديد لكل محاولة)، `operation_id FK` جديد، `attempt_no`، U (operation_id، attempt_no)، `state`، `validation_code TEXT` (مثل MVCC_READ_CONFLICT)، `block`، `error`، والأعمدة الحالية.

**holds** [PLANNED]: `hold_id PK`، `operation_id FK`، `kind CHECK IN ('stock','quota')`، `part_id`، `location_id` أو `unit_location_id`، `month`، `qty > 0`، `state CHECK IN ('pending','replaced','released')`، `created_at`، `resolved_at`. **ليس حجزًا:** للعرض فقط، ولا يدخل في أي قرار. يُحرر فقط بعد نتيجة نهائية (§9)؛ تجاوز `hold_alert_minutes` يطلق تنبيهًا ولا يحرره.

**processed_events** [PLANNED]: `tx_id PK`، `block BIGINT`، `event_name`، `processed_at`. يمنع تطبيق المعاملة مرتين.

**event_checkpoints** [PROVEN]: كما هو، ويُحدّث في نفس معاملة الإسقاط.

**ledger_records** [PROVEN] + `ref_type TEXT`، `ref_id TEXT` (بدل الاعتماد على `shipment_id`)، `operation_id TEXT`، و`type` يضيف أنواع المشتريات والنقل والاستلام.

**integrity_findings** [PLANNED] OFF: `finding_id PK`، `ref_type`، `ref_id`، `field` (مثل reason_text، serial_list)، `kind CHECK IN ('Missing Content','Integrity Mismatch')`، `onchain_hash CHAR(64)`، `offchain_hash CHAR(64) NULL` (NULL عند Missing)، `detected_at`، `detected_by` (verify أو restore)، `status CHECK IN ('Open','Acknowledged')`، `note`. لا يُعدّل المحتوى تلقائيًا؛ يُسجل الاكتشاف فقط (§9.2).

### 5.7 التنبؤ (المرحلة 05)

**forecast_runs** [PLANNED]: `run_id PK`، `started_at`، `finished_at`، `trigger CHECK IN ('monthly','manual')`، `triggered_by FK users NULL`، `data_cutoff DATE` (آخر شهر استُخدم)، `code_version`، `params JSONB`، `status`، `sha256 CHAR(64)` لكل المخرجات.

**forecast_values** [PLANNED]: PK (`run_id`، `part_id`، `month`)، `method`، `regime CHECK IN ('cold_start','warm_up','established')`، `value`، `lower`، `upper`، `history_months`.

**alerts** [PROVEN] + `forecast_run_id FK NULL`، `recommended_qty INTEGER NULL`، `request_id FK NULL`، `po_id FK NULL`؛ أنواع جديدة: `Forecast shortage`، `Pending operation`، `Serial rejected`.

**view approved_demand_monthly** [PLANNED]: مجموع `approved_qty` لكل صنف وشهر من `supply_requests` (approved_at)، للقراءة فقط. هو **المدخل الوحيد** لخدمة التنبؤ.

---

## 6. الثوابت الكمية والحجز

كل الثوابت تُفرض في الـ chaincode، وهو الحَكَم. PostgreSQL يكررها بالآلية المناسبة (§6.5) لكشف أخطاء الإسقاط فقط.

### 6.1 حفظ كميات الطلب (INV-1..4، مصحّح)

| ID | الثابت |
|---|---|
| INV-1 | approved ≤ requested |
| INV-2 | **approved = unallocated + reserved + in_transit + disputed + received + settled + cancelled**، وكل حد ≥ 0. سبعة أوضاع **غير متداخلة**: كل قطعة معتمدة في وضع واحد فقط |
| INV-3 | received ≤ issued، حيث issued = in_transit + disputed + received |
| INV-4 | **cancelled** من unallocated أو reserved (يتحرر الحجز ذريًا)؛ **settled** من unallocated فقط (ومن disputed بعد حسمه). لا يُلغى ولا يُسوّى in_transit ولا disputed مفتوح (V1.2، CR-20) |

**الأوضاع:** unallocated = معتمد ولم يُخصص له مخزون (هو Shortfall) · reserved = محجوز في المستودع · in_transit = في شحنة لم يؤكد استلامها · disputed = في اختلاف استلام مفتوح (نقص أو تلف) · received = مستلم ومقبول · settled = مغلق إداريًا، لا يُعد مستلمًا · cancelled = ملغى رسميًا بعد الاعتماد.

**مثال (معتمد 100):** received 40 · in_transit 20 · reserved 15 · settled 10 · unallocated 15 = 100. الـ settled 10 جاءت من unallocated؛ لا يمكن تسوية أي من الـ 20 قيد النقل أو الـ 15 المحجوزة قبل معالجتها.

**الانتقالات المسموحة بين الأوضاع:**

| العملية | من ← إلى | الدور |
|---|---|---|
| ApproveRequest | — ← reserved (min(approved، available)) + unallocated (الباقي) | Management |
| AllocateFIFO (من مخزون موجود ومقبول) | unallocated ← reserved | آلي ضمن ReceiveSupply أو DecideCancellation أو ContinueAllocation |
| DispatchShipment | reserved ← in_transit | Warehouse |
| ConfirmReceipt | in_transit ← received (المقبول) + disputed (النقص أو التالف) | Receiver |
| ResolveDiscrepancy | disputed ← received (وُجد) أو unallocated (يُعاد الصرف) أو settled (يُشطب) | Management |
| ApproveCancellation | unallocated ← cancelled، و reserved ← cancelled (مع تحرير حجز المخزون) | Management |
| SettleQuantity | unallocated ← settled | Management |

**الإغلاق:** `Closed – Fulfilled` عند received = approved. `Closed – Settled` عند unallocated = reserved = in_transit = disputed = 0 وsettled > 0. لا يُغلق طلب فيه أي كمية في وضع نشط.

### 6.2 حفظ المخزون لكل موقع (INV-5، INV-8، مصحّح)

لكل صنف وموقع (المستودع **والوحدات**): `STOCK~part~loc = {onHand, reserved, quarantined}`.

| ID | الثابت |
|---|---|
| INV-5 | 0 ≤ reserved ≤ onHand؛ وفي المستودع: Σ reserved للطلبات النشطة = STOCK.reserved |
| INV-8 | **OH_new = OH_old + Inbound − Outbound ± Adjustment**، لكل موقع |

| الحركة | أثرها |
|---|---|
| الحجز وإلغاؤه | يغيّر reserved فقط؛ **لا يغيّر onHand**، فيخفض Available = onHand − reserved |
| الإرسال (Outbound) | onHand و reserved للموقع المرسل ينقصان بالكمية المرسلة |
| الاستلام المقبول (Inbound) | onHand للموقع المستلم يزيد بالمقبول فقط |
| المرفوض أو المعلّق عند الاستلام | يذهب إلى quarantined للموقع المستلم؛ **لا يدخل onHand ولا يصبح متاحًا للصرف تلقائيًا** |
| النقص في الشحنة | لا يدخل أي موقع؛ يبقى disputed على الطلب حتى يُحسم |
| التسوية (Adjustment، FR-IN-08، Could) | ± على onHand أو quarantined، بسبب، ويعتمدها شخص آخر |

**فحص شامل دوري (مطابقة):** لكل صنف: Σ onHand + Σ quarantined (كل المواقع) + Σ in_transit (الشحنات المفتوحة) = الرصيد الافتتاحي + Σ المستلم من الموردين (مقبول ومرفوض) − Σ المشطوب بتسوية أو حسم اختلاف.
**[ASSUMPTION]** استهلاك الوحدة للقطع غير مسجل في GP2، فـ onHand في الوحدة = ما استلمته وقبلته.

### 6.3 دورة حياة السيريال (INV-9، مصحّح)

| ID | الثابت |
|---|---|
| INV-9a | للقطعة المسلسلة **حيازة حالية واحدة**: موقع، أو شحنة، أو عزل في موقع (`ser~part~sid` واحد على السلسلة، وصف واحد في `serials`) |
| INV-9b | لا يُرسل السيريال إلا من موقع حيازته الحالي وبحالة In Stock |
| INV-9c | لا يُستلم السيريال إلا في الشحنة التي هي حيازته الحالية؛ **تأكيد استلامه مرتين ضمن الشحنة نفسها مرفوض** (U في `serial_movements`) |
| INV-9d | سيريال جديد من المورد لا يجوز أن يكون موجودًا بحيازة أخرى؛ وإلا Duplicate serial ويُعلّق |

القطعة نفسها قد تُستلم من المورد في المستودع، ثم في الوحدة بشحنة أخرى. هذا مسموح لأن كل استلام في شحنة مختلفة والحيازة تنتقل.

| الحدث | الحيازة بعده | الحالة |
|---|---|---|
| المورد يؤكد الإرسال (ShipPurchaseOrder) | الشحنة الواردة | In Transit |
| ReceiveSupply مقبول | المستودع | In Stock |
| ReceiveSupply مرفوض | عزل في المستودع | Rejected |
| DispatchShipment | الشحنة الصادرة | In Transit |
| ConfirmReceipt مقبول | الوحدة | Received |
| ConfirmReceipt مرفوض أو غير مطابق | عزل في الوحدة | Held |

### 6.4 ثوابت أخرى

| ID | الثابت |
|---|---|
| INV-6 | received لكل شحنة ≤ dispatched؛ الزيادة تُرفض [PROVEN منذ 004 للشحنات] |
| INV-7 | أمر الشراء: received ≤ shipped ≤ ordered |
| INV-10 | لا تخصيص FIFO إلا من مخزون موجود فعليًا ومقبول: توريد استُلم وقُبل، أو حجز تحرر بإلغاء. لا تخصيص من أوامر شراء لم تُستلم |

### 6.5 آلية التكرار في PostgreSQL (مصحّح)

CHECK في PostgreSQL يرى الصف الحالي فقط، ولا يصلح للتحقق من صفوف أو جداول أخرى (وثائق PostgreSQL، Check Constraints). لذلك: **تُكرر الثوابت في PostgreSQL باستخدام القيود المناسبة والتحقق داخل المعاملات، بهدف اكتشاف أخطاء الإسقاط.**

| نوع القاعدة | الآلية | أمثلة |
|---|---|---|
| داخل الصف نفسه | CHECK | INV-1، INV-2 (أعمدة الطلب في نفس الصف)، INV-3، INV-7، reserved ≤ on_hand |
| عدم السالبية | CHECK + NOT NULL | كل أعمدة الكمية |
| عدم التكرار | UNIQUE / PK | `operation_id`، `processed_events.tx_id`، (`shipment_id`، `part_id`، `serial_no`، `event`) |
| صحة العلاقات | FOREIGN KEY | الطلب ← الشحنة، الشحنة ← الاستلام، أمر الشراء ← الاحتياج |
| عبر عدة صفوف | **تحقق داخل TX2** في المستمع (استعلام تجميعي قبل الـ COMMIT) | INV-5 (Σ reservations = inventory.reserved)، INV-6 (Σ receipts ≤ dispatched) |
| تطابق الإسقاط مع Fabric | **Reconciliation** (Verify لكل كائن + فحص دوري) | INV-8، الفحص الشامل في 6.2 |
| حيازة السيريال | هوية فريدة (PK) + **تحقق انتقال الحالة** في TX2 | INV-9a..d |

أي فشل في أي منها يُفشل TX2 كاملة، فلا يُحفظ إسقاط خاطئ، ويُطلق تنبيه "Ledger sync".

---

## 7. محاسبة الحصة الشهرية

| الحالة | أثرها على الحصة |
|---|---|
| تقديم الطلب | لا تستهلك |
| الاعتماد | تستهلك الكمية المعتمدة ذريًا في `QUOTA~unit~part~month` |
| الرفض | لا تستهلك |
| الإلغاء المعتمد للكمية غير المصروفة | يحرر الحصة **في شهر الاعتماد الأصلي** (BR-16) |
| الإغلاق الإداري (Settled) | **لا يحرر الحصة تلقائيًا** (قرار الفريق، [ASSUMPTION]): يفصل إنهاء الالتزام التشغيلي عن الإلغاء الرسمي للكمية المعتمدة |
| الانتقال إلى شهر جديد | مفتاح جديد؛ لا يعيد احتساب الاعتمادات القديمة (BR-15) |
| تعديل الحصة | يسري على الاعتمادات اللاحقة فقط |

الفحص: `approved − released + new ≤ policy.monthly_quota`، وإلا رفض تجاري مسجل، أو اعتماد جزئي بالمتبقي (FR-RQ-10).

### 7.1 مصدر الوقت وعبور نهاية الشهر

`getTxTimestamp()` في Fabric هو الوقت الذي وضعه **العميل** في مقترح المعاملة، وليس وقتًا مستقلًا من الشبكة. لذلك:

- **مصدر الوقت هو الـ Gateway المخول (api-ops)، لا المتصفح.** عند TX1 يثبّت الـ Gateway `approved_at` من ساعة الخادم، ويحسب `quota_month` بتوقيت `Asia/Riyadh` [ASSUMPTION]، ويحفظهما في `operations`.
- **يُمرَّران للمعاملة كمعاملات ثابتة**، ويُخزّنان في `REQ` و`QUOTA`. الـ chaincode يحسب الشهر من `approved_at` الممرّر نفسه ويتحقق أنه يطابق `quota_month`.
- **حد الانحراف:** الـ chaincode يرفض المعاملة إن اختلف `approved_at` عن `getTxTimestamp()` بأكثر من `max_clock_skew` (قيمة قابلة للضبط، 5 دقائق [ASSUMPTION]). هذا يمنع تأريخًا رجعيًا واسعًا، لكنه لا يجعل الوقت مستقلًا.
- **إعادة المحاولة تحافظ على الشهر:** المحاولة الجديدة (txId جديد) تحمل نفس `approved_at` و`quota_month`، حتى لو عبرت منتصف الليل في آخر يوم من الشهر، ما دامت داخل حد الانحراف.
- **إن تجاوزت إعادة المحاولة حد الانحراف:** يرفضها الـ chaincode رفضًا تجاريًا مسجلًا (`StaleOperation`)، وتُغلق العملية `rejected`، ويعيد المعتمد الاعتماد كعملية جديدة بوقت وشهر جديدين.
- **نموذج الثقة:** الاعتماد على ساعة خادم Org1 يُوثق صراحة في المعمارية §5. مشغّل الـ Gateway يستطيع التلاعب بالوقت داخل حد الانحراف فقط، والسجل يحفظ الوقتين للتدقيق.

---

## 8. حدود المعاملات والتزامن

| المرحلة | الحد | المحتوى |
|---|---|---|
| TX1 | PostgreSQL، عملية API | `operations` (pending، مع `approved_at` و`quota_month` إن وُجدا) + `operation_attempts` (attempt 1) + المحتوى (المبرر، قائمة السيريال) + `holds` |
| Fabric | معاملة واحدة | الـ chaincode يقرأ ويكتب `OP~opId`، `REQ`، `QUOTA`، `STOCK`، `APPSEQ`، `WAIT`، `SER`، ويفرض الثوابت |
| TX2 | PostgreSQL، المستمع | الإسقاط + التحقق عبر الصفوف (6.5) + `processed_events` + `event_checkpoints` + حالة العملية + حالة الـ hold، **كلها أو لا شيء** |

- **كاتب واحد للإسقاط:** المستمع فقط (`wq_projector`). البوابة قد تطبق النتيجة من commit status عبر نفس الدالة ونفس TX2، والـ PK في `processed_events` يجعل الأول فقط ينجح.
- **التحقق المسبق في الـ API استشاري**؛ القرار النهائي من الـ chaincode.
- **MVCC:** محاولة جديدة (`tx_id` جديد، نفس `operation_id`، نفس `approved_at`)، حتى `mvcc_retries`، ثم `failed`.
- **التكرار:** `idempotency_key` يمنع تكرار الطلب من المتصفح [PROVEN]؛ `OP~operationId` في الـ chaincode يمنع تنفيذ العملية التجارية مرتين [PLANNED].

### 8.1 FIFO على السلسلة (مصحّح)

| العنصر | القرار |
|---|---|
| فهرس FIFO | Composite Key: `WAIT~part~loc~seq~requestId`، و`seq` رقم بطول ثابت (20 خانة، أصفار في البداية) ليطابق الترتيب النصي الترتيب الرقمي |
| ترتيب الطلبات | **تسلسل اعتماد حتمي:** `APPSEQ~part~loc` عدّاد يزيده `ApproveRequest` في نفس المعاملة. الترتيب يطابق ترتيب الاعتمادات الملتزمة على السلسلة، لا توقيت العميل. `approved_at` يبقى للعرض والتدقيق |
| قراءة المنتظرين | **Range Query** عبر `GetStateByPartialCompositeKey('WAIT', [part, loc])`. Fabric يعيد تنفيذ الـ range عند التحقق ويكشف Phantom Reads |
| ممنوع | `GetQueryResult` (CouchDB rich query) في أي معاملة تعدّل الحالة، لأنه لا يحمي من Phantom Reads. والاستعلامات المقسمة لصفحات (pagination) للقراءة فقط |
| تعديل المخزون والحجز | معاملة Fabric واحدة (`ReceiveSupply`) |
| منع الحجز المزدوج | MVCC على `STOCK` و`REQ` + ثوابت INV-2 وINV-5 |
| حجم دفعة التخصيص | `max_allocations_per_tx` (قابل للضبط، 25 [ASSUMPTION]) ومختبر. إن بقي متاح ومنتظرون، يُصدر حدث `AllocationPending` وتُكمل معاملة `ContinueAllocation` |

**ملاحظة على BR-08:** "FIFO by Approval Timestamp" يُنفذ بتسلسل الاعتماد على السلسلة، وهو يطابق ترتيب الاعتماد الفعلي. معرّف الطلب في المفتاح يبقى لكسر أي تعادل نظري.
**لا تعارض إضافي:** `APPSEQ~part~loc` يتعارض فقط بين اعتمادين لنفس الصنف والمستودع، وهما يتعارضان أصلًا على `STOCK~part~loc`.

---

## 9. الاستعادة والمطابقة

### 9.1 المعاملات المجهولة (مصحّح)

عدم العثور على المعاملة بعد عدد من البلوكات **لا يثبت** أنها لن تصل لاحقًا. لذلك لا تتحول Unknown إلى Failed بالعمر أو ارتفاع البلوك.

| نتيجة التحقق | حالة العملية | الـ hold |
|---|---|---|
| المعاملة valid ومؤكدة | `committed` (أو `rejected` إن كانت رفضًا تجاريًا مسجلًا) | يُستبدل أو يُحرر |
| المعاملة invalid ومؤكدة | المحاولة `failed`؛ إعادة محاولة أو العملية `failed` | يبقى أثناء الإعادة |
| لم تُرسل قطعًا (`submitted = FALSE`، خطأ قبل الإرسال) | `failed` (`not_submitted`) | يُحرر |
| أُرسلت ولا نتيجة مؤكدة | `unknown` | **يبقى** |
| تجاوزت مهلة المتابعة | `needs_reconciliation` + تنبيه | **يبقى** |

**الإغلاق النهائي لعملية مجهولة:** لا يكفي تغيير حالتها في PostgreSQL. تُرسل معاملة **`VoidOperation(operationId)`** تكتب `OP~operationId = Voided` إن لم يكن موجودًا:
- إن التزمت: كل معاملة سابقة بنفس `operationId` قرأت `OP~operationId` غير موجود، فإن وصلت لاحقًا تصبح **invalid بـ MVCC**، وإن أُعيد إرسالها يرفضها الـ chaincode. عندها فقط تصبح العملية `voided` ويُحرر الـ hold.
- إن رُفضت لأن `OP~operationId` موجود بنتيجة: نعرف أن العملية التزمت، ونطبق نتيجتها.
- هذا يعمل لأن **كل** دالة في الـ chaincode تقرأ `OP~operationId` أولًا (Chaincode Design §2).

### 9.2 الاستعادة بعد فقد قاعدة البيانات (مصحّح)

| البيانات | آلية الاستعادة |
|---|---|
| PROJ | Replay من السلسلة (block 0) **من write sets المعاملات الصالحة** (PUT وDELETE)، لا من أحداث الـ chaincode (CR-07) |
| OFF | Backup / Restore |
| SYNC | Backup + Reconciliation (العمليات المعلقة تُحسم من السلسلة كما في 9.1) |
| محتوى نصي أُضيف بعد آخر نسخة (السلسلة تحمل الـ hash ولا يوجد نص) | **Missing Content** في `integrity_findings` |
| محتوى موجود لكن الـ hash لا يطابق السلسلة | **Integrity Mismatch** في `integrity_findings` |

**مثال:** نسخة احتياطية يوم الأحد، وفقدت القاعدة يوم الاثنين. الـ replay يعيد حالات الطلبات المعتمدة يوم الاثنين، لكن مبرراتها لا تُستخرج من الـ hash، فتُسجل Missing Content. أما مبرر من يوم السبت تغيّر نصه فهو Integrity Mismatch. **لا نخلط بينهما:** الأول فقد، والثاني دليل تغيير.

**الخطوات:** (1) استعادة النسخة (OFF + SYNC)؛ (2) تصفير PROJ و`processed_events` و`event_checkpoints`؛ (3) replay من block 0 بأداة CLI تقرأ البلوكات وتطبق write sets المعاملات الصالحة وتتجاهل invalid؛ (4) Verify شامل: لكل hash على السلسلة، محتوى غائب ← Missing Content، ومحتوى مختلف ← Integrity Mismatch؛ (5) حسم العمليات `unknown` و`needs_reconciliation`. **[PLANNED] اختبار فعلي** للحالتين، موثق بالتاريخ والـ commit.

**باقي حالات الفشل:** اختلاف الإسقاط ← Verify + فحص دوري (`/admin/consistency` [PROVEN] للشحنات) ← إعادة بناء لا تعديل يدوي · فشل تحقق في TX2 ← تفشل كاملة وتنبيه `Ledger sync`.

---

## 10. الصلاحيات والرؤية على مستوى البيانات (مصحّح)

### 10.1 الأولويات

| آلية الحماية | الأولوية | أين تُفرض |
|---|---|---|
| Authentication | Must | الـ API (JWT، [PROVEN] في GP1) |
| RBAC | Must | الـ API + الـ chaincode (`wq.role` + MSP) |
| **Resource-Level Authorization** (ملكية الطلب أو الشحنة أو أمر الشراء) | **Must** | الـ API (فلترة كل استعلام بالنطاق) + الـ chaincode (`unit` في الطلب، `supplierId` في الـ PO، `carrierId` في الشحنة) |
| Separation of Duties | Must | الـ API + الـ chaincode (Baseline 5.1) |
| منع الـ API من تعديل جداول PROJ مباشرة | **Must** | صلاحيات PostgreSQL |
| الفصل الأساسي بين حساب الكاتب والقارئ في DB | **Must** | حسابان: `wq_app` و`wq_projector` |
| أدوار DB تفصيلية لكل بوابة | Should | 015 |
| PostgreSQL RLS | Could | — |
| Auditor Portal | Should | FR-AU-01 |

### 10.2 أدوار PostgreSQL

| دور DB | الأولوية | يكتب | يقرأ |
|---|---|---|---|
| wq_projector | Must | جداول PROJ، `processed_events`، `event_checkpoints`، حالات `operations`/`holds` | الكل |
| wq_app | Must | OFF وSYNC (TX1)؛ **لا INSERT/UPDATE/DELETE على PROJ** | الكل |
| wq_forecast | Must | `forecast_runs`، `forecast_values` | `approved_demand_monthly`، parts، inventory |
| wq_gateway_ops / unit / supplier / delivery | Should | تقسيم `wq_app` حسب البوابة | حسب البوابة |
| wq_auditor | Should | — | الكل (SELECT) |

`audit_log` بلا UPDATE/DELETE لأي دور [PROVEN بـ trigger].

### 10.3 الفلترة حسب الدور (طبقة الخدمة، Must)

| الدور | النطاق في الاستعلام |
|---|---|
| Requester، Receiver | `location_id = user.location_id` |
| Supplier | `supplier_id = user.supplier_id` |
| Delivery | `carrier_id = user.carrier_id` |
| Warehouse | الطلبات المعتمدة فما بعد، المخزون، الشحنات |
| Procurement | الاحتياجات والأوامر والطلبات المرتبطة |
| Management | كل الطلبات والسياسات؛ سجل التدقيق محدود |
| Auditor | قراءة الكل |
| Admin | users وroles فقط |

كل مسار له اختبار وصول لكل دور، واختبار محاولة الوصول لمورد جهة أخرى (FR-SC-04).
**حدود الثقة:** العمليات الأربع للـ API **ليست حدود ثقة مستقلة فعليًا** ما دامت على نفس الجهاز وبنية يديرها مشغل واحد (المعمارية §5.1).

---

## 11. التتبع للمتطلبات

| الجدول / العنصر | المتطلبات |
|---|---|
| supply_requests، reason_codes، app_settings | FR-RQ-01..13، BR-03، BR-04 |
| policies، quota_usage | FR-RQ-03، FR-RQ-04، FR-RQ-13، BR-01، BR-02، BR-15، BR-16 |
| inventory، reservations، inventory_position | FR-IN-01..07، BR-07، BR-08 |
| purchase_needs، purchase_orders، purchase_order_needs | FR-PR-01..08، BR-09 |
| suppliers، carriers، users (النطاق) | FR-PR-05..07، FR-DL-02..03، FR-SC-04 |
| shipments، shipment_events | FR-DL-01..05 |
| receipts، serials، serial_movements، discrepancies | FR-DL-06..09، FR-PR-07، BR-10، BR-11 |
| integrity_findings | FR-BC-04، NFR-02 |
| supply_requests (settled، close) | FR-DL-09، FR-DL-10 |
| operations، operation_attempts، holds، processed_events، event_checkpoints | FR-BC-01..04، NFR-02 |
| ledger_records | FR-BC-01، FR-BC-03 |
| forecast_runs، forecast_values، approved_demand_monthly، alerts | FR-AI-01..08، BR-13، BR-14، NFR-05 |
| audit_log، أدوار DB | FR-SC-01..03، FR-AU-01، NFR-01 |

---

## 12. MoSCoW والتبعيات

| الأولوية | الجداول / العناصر | التبعية |
|---|---|---|
| Must | 008، 009 كاملتان (مع `integrity_findings`)؛ supply_requests الموسّع بالأوضاع السبعة؛ reason_codes؛ app_settings؛ policies؛ quota_usage؛ حسابا `wq_app` و`wq_projector` | **P-04 شرط مسبق** (اختبارات 006 و007 ودمج 007) |
| Must | inventory (كل المواقع، reserved، quarantined)؛ reservations؛ inventory_position | المرحلة 01 |
| Must | purchase_needs؛ purchase_orders؛ purchase_order_needs؛ suppliers | المرحلة 02؛ spike Org3 [OPEN] |
| Must | shipments الموسّع؛ carriers؛ receipts؛ serials؛ serial_movements؛ discrepancies | المرحلة 03؛ spike Org4 [OPEN] |
| Must | forecast_runs؛ forecast_values؛ approved_demand_monthly؛ alerts الموسّع | المرحلة 04 |
| Should | أدوار DB لكل بوابة وwq_auditor؛ `regime='cold_start'`؛ settled (FR-DL-10) | — |
| Could | RLS؛ جداول `*_items`؛ تسوية الجرد (`stock_adjustments`)؛ الإرجاع الداخلي الموسع | — |
| Won't | الأسعار والفواتير والعقود والدفع؛ IoT | — |

---

## 13. البنود المفتوحة

- [OPEN] spike Org3/Org4 (المعمارية §6.1). **إن استُخدم البديل (هويات من ca.org1):** يُعاد تقييم الصلاحية المعتمدة على MSP وسياسات المصادقة، ولا يُدّعى أن المعماريتين متكافئتان أمنيًا: في البديل يفصل بين المورد والعمليات attribute يصدره CA تملكه Org1، لا MSP مستقل.
- P-04: شرط مسبق قبل أي migration أو تنفيذ.
- D-01، K03: كما في المعمارية.
- تصحيحات للـ Baseline التالي: (أ) BR-01/02 "أين يُفرض" ← chaincode؛ (ب) صياغة FR-PR-02 تتعارض مع FR-PR-03 (من يعتمد الاحتياج)؛ (ج) نموذج الكميات 4.1 يُحدّث بالأوضاع السبعة.
- [ASSUMPTION] مستودع مركزي واحد؛ توقيت الحصة Asia/Riyadh؛ `max_clock_skew` 5 دقائق؛ `max_allocations_per_tx` 25؛ استهلاك الوحدة غير مسجل.

## 14. الخطوة التالية

Chaincode Design V1 (وثيقة منفصلة): لكل دالة الأدوار، المدخلات، الشروط، المفاتيح، الثوابت، منع التكرار، الانتقالات، الأحداث والرفض، التزامن، اختبارات القبول، والتتبع.
