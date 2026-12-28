# وثاق — UI / UX Design V1 (GP2)

**التاريخ:** 15 Dec 2026 · **الإصدار:** V1 · **الحالة:** [PLANNED] Proposed Design، تحت المراجعة. لا شاشات منفذة ولا تعديل على المستودع.
**يبني على:** Requirements Baseline V1.3، System Architecture V1.2، Database Design V1.2، Chaincode Design V1.2، API Design V1.1، Cross-Document Correction Register V1، وواجهة GP1 الحالية (React + Vite، `src/pages` و`src/components`).

**وسوم الأدلة:** [PROVEN] في main ومثبت في GP1 · [UNMERGED] في `rose/request-warnings` @ `4be503d` · [ASSUMPTION] افتراض تصميم · [PLANNED] جديد · [OPEN] يحتاج قرارًا أو اختبارًا.
**الحوكمة:** DD منفصل عن SR. أربع بوابات، تسعة أدوار، خمس مراحل، MoSCoW، بلا IoT، بلا باركود أو RFID (Won't). Org3/Org4 مشروطة بالـ spike؛ الشاشات نفسها تعمل في الحالتين.

> **الخلاصة:** واجهة واحدة بأربع بوابات، كل مستخدم يرى قائمة دوره فقط. ثلاثة أنماط مشتركة تحمل أغلب قرارات التصميم: (1) **بطاقة حالة العملية** التي لا تعرض نجاحًا قبل الالتزام على السلسلة، وتفصل "مؤكد على السجل" عن "جارٍ التحديث"؛ (2) **شريط الأوضاع السبعة** لكل طلب، مجموعه = المعتمد دائمًا؛ (3) **رسالة الرفض** التي تذكر القاعدة وهل سُجلت على السلسلة. 41 شاشة، منها 37 Must و4 Should، إضافة إلى Overview وOperation Center لكل بوابة. نعيد استخدام نظام التصميم والمكونات الحالية، ونصلح التباين المنخفض المثبت في GP1.

---

## 1. مبادئ التصميم

| # | المبدأ | ما يعنيه في الشاشة | المصدر |
|---|---|---|---|
| P1 | **لا نجاح قبل الالتزام** | رسالة النجاح تظهر فقط بعد `committed`. 202 يعرض "بانتظار تأكيد السجل" لا "تم" | API §2.4، قرار سارة |
| P2 | **السجل أولًا، ثم الإسقاط** | "مؤكد على السجل، جارٍ التحديث" حين `projectionStatus = pending`؛ لا تُعرض بيانات قديمة كأنها النتيجة | CR-10 |
| P3 | **الكميات السبعة دائمًا معًا** | كل شاشة طلب تعرض الأوضاع السبعة ومجموعها = المعتمد | Baseline §4.1 |
| P4 | **الرفض واضح ومنسوب** | الرسالة تذكر القاعدة (BR-xx)، والسبب، وشارة "مسجل على السجل" إن وُجد | CR-11 |
| P5 | **لا كشف خارج النطاق** | المورد غير المتاح يظهر "غير موجود أو غير متاح لك" بنفس الشكل | API §2.2 |
| P6 | **التحذير لا يمنع** | تحذير التكرار يطلب إقرارًا ومبررًا، ولا يمنع الاعتماد | FR-RQ-05، CR-12 |
| P7 | **الذكاء يوصي ولا يقرر** | لا زر يعتمد أو يشتري من التنبؤ؛ التنبيه يتحول لاحتياج يمر بالاعتماد العادي | BR-14 |
| P8 | **خمس خطوات أو أقل** للمهام الأساسية | رفع طلب، اعتماد، استلام: ≤ 5 خطوات | NFR-04 |
| P9 | **فصل المهام ظاهر** | الأزرار المتعارضة لا تظهر للحساب نفسه، مع تلميح السبب؛ الـ chaincode هو الحكم النهائي | Baseline §5.1 |

---

## 2. ما نعيد استخدامه من واجهة GP1

| العنصر | الوضع | في GP2 |
|---|---|---|
| React + Vite، صفحات Login، Overview، Forecasts (RAF)، Inventory، Shipments، Users | [PROVEN] | تبقى، وتُوزع على البوابات |
| صفحة Requests | [UNMERGED] | تُستبدل بشاشات U-02، U-03، M-01، M-02 |
| نظام التصميم: Navy `#0F2A44`، Olive `#8A9A4B`، Deep Olive `#5F6B32`؛ Plus Jakarta Sans للواجهة، JetBrains Mono للمعرفات والـ hashes | [PROVEN] (DESIGN_SYSTEM.md) | يبقى. تناقض لون Navy (`#102A47` في الـ brief) يُحسم لصالح DESIGN_SYSTEM.md |
| الثيمات: Light، Midnight Navy، System | [PROVEN] | تبقى |
| المكونات: Charts وRafChart (مع بديل جدولي)، NiceSelect، LoginFlow، PasswordDialog، LoadGate، UI | [PROVEN] | تبقى |
| RoleSelector وتبديل الدور | [PROVEN] للعرض | **لوضع العرض فقط**؛ في البوابات الحقيقية الدور من التوكن |
| GuidedDemo (جولة من ست مراحل) | [PROVEN] | يُحدّث لسيناريو A ← Z في Baseline V1.3 §10 |
| تصدير CSV آمن من حقن الصيغ | [PROVEN] | يبقى للقوائم |
| لغة الواجهة: الإنجليزية | [PROVEN] | تبقى. الواجهة العربية وRTL غير مطلوبة في الـ Baseline، ولا نضيفها |
| إمكانية الوصول: axe، لوحة المفاتيح، Reduced Motion، 390–1440 px | [PROVEN] جزئيًا | تبقى، مع إصلاح التباين (§9) |
| تباين أدنى 2.12:1 (B8) | [PROVEN كعيب] | **يُصلح إلى ≥ 4.5:1** للنص |

---

## 3. هيكل المعلومات (البوابات والقوائم)

| البوابة | الدور | عناصر القائمة |
|---|---|---|
| **Unit** | Requester | New Request · My Requests · Discrepancies |
| | Receiver | Incoming Shipments · My Requests (قراءة) · Discrepancies |
| **Operations** | Management | Approvals · Cancellations · Purchase Needs · Discrepancies · Policies & Quotas · Settings · Reconciliation |
| | Warehouse | Inventory · Fulfilment Queue · Outbound Shipments · Inbound Shipments · Purchase Needs · Purchase Orders (قراءة) · Alerts & Forecast |
| | Procurement | Purchase Needs · Purchase Orders · Alerts & Forecast |
| | Admin | Users |
| | Auditor (S) | Ledger Records · Verify · Integrity Findings · Audit Log |
| **Supplier** | Supplier | Purchase Orders · Shipments · Discrepancies |
| **Delivery** | Delivery | Assignments · Shipment Detail |

- كل بوابة لها صفحة **Overview** بأرقام دورها فقط، و**Operation Center** (العمليات المعلقة للمستخدم).
- المستخدم بأكثر من دور (مثل Requester وReceiver) يرى قائمة موحدة بلا تبديل.

---

## 4. الأنماط المشتركة

### 4.1 بطاقة حالة العملية (Operation Status)

كل زر كتابة يمر بنفس دورة الحياة. البطاقة تظهر بجانب النموذج ثم في Operation Center.

| حالة العملية (API) | ما يراه المستخدم | الإجراء المتاح |
|---|---|---|
| إرسال جارٍ (قبل الرد) | الزر معطل + "Submitting…" | لا شيء |
| `pending` / `submitted` (202) | **"Waiting for ledger confirmation"** + رقم العملية | متابعة تلقائية عبر SSE؛ لا إعادة إرسال |
| `committed` + `projectionStatus: applied` | "Confirmed on ledger" + رابط المورد | فتح المورد |
| `committed` + `projectionStatus: pending` | **"Confirmed on ledger — updating view"**؛ البيانات القديمة مخفية أو معلّمة | انتظار |
| `rejected` | رسالة الرفض (§4.5) + شارة "Recorded on ledger" | تعديل وإرسال **كعملية جديدة** |
| `failed` (لم تُرسل) | "Not sent. Nothing changed." | إعادة المحاولة بنفس المفتاح |
| `unknown` / `needs_reconciliation` | **"Outcome not yet known — under reconciliation"**؛ الحجز المؤقت ظاهر | لا إعادة بمفتاح جديد؛ Management ترى زر Check |
| `voided` | "Cancelled by reconciliation. Nothing changed." | إرسال كعملية جديدة |

**قواعد المفتاح في الواجهة:** النموذج يولد `Idempotency-Key` عند فتحه، ويحتفظ به حتى نتيجة نهائية. الضغط المزدوج أو انقطاع الشبكة يعيد نفس المفتاح. مفتاح جديد فقط بعد `rejected` أو `voided` أو تعديل المدخلات.

### 4.2 شريط الأوضاع السبعة (Quantity Bar)

```
Approved 100   ████████████░░░░░░░░▒▒▒▒▒▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓
               Received 40 │ In transit 20 │ Reserved 15 │ Unallocated 15 │ Settled 10
Requested 120 · Unapproved 20 · Issued 60 · Outstanding 50 · Pending hold 0
```

- سبعة مقاطع بألوان وأنماط مختلفة (لا اعتماد على اللون وحده)، والصفر لا يظهر في الشريط ويظهر في الجدول.
- جدول بديل دائمًا تحت الشريط (قارئ الشاشة).
- `pendingHold` مخطط منفصل ومُعلّم "pending" ولا يدخل المجموع.
- اختبار: المجموع المعروض = Approved في كل رد (API-AC-17).

### 4.3 شارات الحالة

- **حالة الطلب:** من `deriveRequestStatus` كما هي، والنهائية بلون محايد: Closed – Fulfilled، Closed – Partially Fulfilled، Closed – Settled، Cancelled، Rejected.
- **الإجراء المعلق:** شارة ثانية بجانب الحالة، مثل `Cancellation requested (10)`؛ لا تحل محلها.
- **علامات إضافية:** `Awaiting procurement`، `Discrepancy open`، `Expected supply: 20 Jan`.

### 4.4 شارة التحقق (Verify)

| النتيجة | الشارة |
|---|---|
| مطابق | Verified on ledger ✓ (مع وقت الفحص) |
| غير مطابق | Integrity mismatch ⚠ (لـ Management وAuditor: رابط الـ finding) |
| محتوى مفقود | Missing content ⚠ |
| لم يُفحص | Not verified |

### 4.5 الأخطاء والرفض

| الرمز | النص في الواجهة | ملاحظة |
|---|---|---|
| 404 | "Not found or not available to you." | نفس النص لغير الموجود وخارج النطاق |
| 403 `FORBIDDEN_ROLE` | "Your role cannot perform this action." | الزر غالبًا مخفي أصلًا |
| 403 `SOD_VIOLATION` | "You cannot approve a request you raised (BR-06). Recorded on ledger." | |
| 409 | "This item changed since you opened it. Refresh and review." | مع زر Refresh |
| 409 `CONCURRENT_UPDATE` | "Another update happened at the same time. Try again." | `retryable` |
| 422 | "Rule BR-02: monthly quota exceeded. Remaining: 5. Recorded on ledger." | القاعدة + التفاصيل + الشارة |
| 503 | "Ledger unavailable. Nothing was sent." | |

### 4.6 الخط الزمني (Timeline)

من `timeline[]`: كل خطوة بتاريخها، والدور (لا اسم الموظف لغير المخول)، ونتيجتها، ورابط `txId` لمن يحق له. المحاولات المرفوضة تجاريًا تظهر بلون مختلف، والمحاولات invalid تظهر لـ Management وAuditor فقط.

### 4.7 إدخال السيريال (بلا باركود)

- مربع نص يقبل الأرقام سطرًا بسطر أو لصقًا، مع عدّاد حي: `3 / 4 entered`.
- فحص فوري: التكرار داخل القائمة، والعدد مقابل الكمية، والرقم في قائمتين.
- عند الاستلام ثلاث قوائم: **Accepted**، **Held** (تالف)، **Not in shipment** (يفتح اختلاف SerialMismatch تلقائيًا).
- قبل الإرسال: الواجهة تقارن بقائمة الشحنة المعروضة وتنبه لما لا ينتمي؛ القرار من الـ chaincode.

### 4.8 لوحة إقرار تحذير التكرار

تظهر في شاشة الاعتماد إن وُجد طلب لنفس الصنف والوحدة خلال 30 يومًا: تاريخ الطلب السابق وكميته وحالته، ومربع "I reviewed the previous request" ومبرر إلزامي. زر الاعتماد يبقى فعالًا؛ إن أُرسل بلا إقرار يظهر 422 بلا إرسال. التحذير يُعاد تقييمه عند الضغط، فقد يظهر أو يختفي.

### 4.9 لوحة التغطية (إصدار أمر الشراء)

```
Part P-1042 @ Central WH
Current shortfall   40   (open approved requests)
On order            25   (issued POs not yet received)
Coverable now       15   ← max for shortfall needs
This PO             15
IP                 −12   Forecast: valid (run 2026-12-01)
```

إن أصبح "Coverable now" صفرًا: زر الإصدار يتحول إلى "Close need as covered".

### 4.10 حالة التنبؤ

`Forecast: valid (date)` · `Forecast: stale (date) — refresh recommended` · `No valid forecast`. في الحالتين الأخيرتين لا تظهر قيمة توقع ولا توصية، ولا يُعرض صفر كتوقع.

---

## 5. الشاشات حسب البوابة

### 5.1 Unit Portal

| ID | الشاشة | الدور | العناصر الأساسية | المسارات | FR | M |
|---|---|---|---|---|---|---|
| U-01 | New Request | Requester | الصنف (المصرح فقط)، الحصة المتبقية للشهر، الكمية، الأولوية، Reason Code، التفاصيل (عداد 15 حرفًا) | `GET /unit/catalog`، `/reason-codes`، `POST /unit/requests` | FR-RQ-01..04 | M |
| U-02 | My Requests | Requester، Receiver | جدول: الرقم، الصنف، الحالة + الإجراء المعلق، Approved، Received، Outstanding، الموعد المتوقع؛ فلاتر | `GET /unit/requests` | FR-RQ-12 | M |
| U-03 | Request Detail | Requester، Receiver | شريط الأوضاع السبعة، الحالة، الخط الزمني، الشحنات، الاختلافات، Verify | `GET /unit/requests/{id}`، `/verify` | FR-RQ-12، FR-BC-04 | M |
| U-04 | Cancel / Request Cancellation | Requester | قبل الاعتماد: إلغاء مباشر. بعده: كمية ≤ unallocated + reserved ومبرر | `POST .../cancel`، `.../cancellation-requests` | FR-RQ-11 | M |
| U-05 | Incoming Shipments | Receiver | الشحنات الواردة لوحدتها: الحالة، العدد، `awaiting`، تأكيد الناقل | `GET /unit/shipments` | FR-DL-05 | M |
| U-06 | Confirm Receipt | Receiver | المقبول، التالف، النقص، "This is the final count"، السيريال (§4.7)، وصف الاختلاف | `GET /unit/shipments/{id}`، `POST .../receipts` | FR-DL-05..09 | M |
| U-07 | Discrepancies | Requester، Receiver | اختلافات طلبات الوحدة وحالة حسمها | `GET /unit/discrepancies` | FR-DL-08 | M |

### 5.2 Operations Portal — Management

| ID | الشاشة | العناصر الأساسية | المسارات | FR | M |
|---|---|---|---|---|---|
| M-01 | Approvals Queue | الطلبات Submitted، بترتيب الوصول، مع علامات: تحذير تكرار، تجاوز الحصة المتوقع | `GET /ops/requests?status=Submitted` | FR-RQ-07 | M |
| M-02 | Review & Decide | (1) الطلب والمبرر؛ (2) الأحقية والحصة المتبقية؛ (3) تاريخ الوحدة للصنف؛ (4) نتيجة كل قاعدة؛ (5) المتوفر والمنتظرون؛ (6) لوحة التحذير؛ ثم Approve (بكمية ومبرر التخفيض) أو Reject (سبب إلزامي) | `GET /ops/requests/{id}/review`، `POST .../approval`، `.../rejection` | FR-RQ-04..10 | M |
| M-03 | Cancellation Decisions | الطلبات ذات الإجراء المعلق: الكمية المطلوبة، ما زال قابلًا للإلغاء، أثره على الحصة | `POST .../cancellation-decision` | FR-RQ-11 | M |
| M-04 | Purchase Needs Review | الاحتياجات Raised: المصدر، الطلبات المرتبطة، العجز الحالي والتغطية، التنبؤ إن وُجد؛ Approve / Reject | `GET /ops/purchase-needs`، `POST .../decision` | FR-PR-03 | M |
| M-05 | Discrepancy Resolution | قائمة بفلتر الاتجاه؛ التفاصيل والسيريال المقدم؛ الحلول المسموحة فقط حسب الاتجاه، مع شرح أثر كل حل على الكميات والحصة قبل التأكيد | `GET /ops/discrepancies`، `POST .../resolution` | FR-DL-08، FR-PR-07 | M |
| M-06 | Policies & Quotas | جدول الوحدة × الصنف: مصرح، الحصة، السريان، المستهلك هذا الشهر؛ تعديل يُرسل SetPolicy | `GET /ops/policies`، `PUT ...` | FR-RQ-03، 13 | M |
| M-07 | Settings & Reason Codes | `repeat_warning_days`، `min_reason_chars`، إعدادات السجل، قائمة الأسباب | `/ops/settings`، `/ledger-config`، `/reason-codes` | FR-RQ-13 | M |
| M-08 | Settle Quantity | من U-03 بصيغة ops: كمية ≤ unallocated ومبرر؛ تنبيه أن التسوية لا تحرر الحصة | `POST .../settlements` | FR-DL-10 | S |
| M-09 | Reconciliation | العمليات `unknown` و`needs_reconciliation`: المحاولات وtxIds، Check، Void بسبب إلزامي؛ حالة المستمع؛ فحص الاتساق | `/ops/reconciliation/*` | FR-BC-02، NFR-02 | M |

### 5.3 Operations Portal — Warehouse

| ID | الشاشة | العناصر الأساسية | المسارات | FR | M |
|---|---|---|---|---|---|
| W-01 | Inventory | لكل صنف × موقع: OnHand، Reserved، Available، Quarantined، InTransit، OnOrder، Shortfall، IP، حالة التنبؤ | `GET /ops/inventory` | FR-IN-07 | M |
| W-02 | Fulfilment Queue | المحجوز والجاهز للصرف، والمنتظرون بترتيب `seq`؛ زر Continue Allocation إن ظهر `AllocationPending` | `GET /ops/fulfilment-queue`، `POST /ops/allocations/continue` | FR-IN-04، 05 | M |
| W-03 | Dispatch | من طلب محجوز: الكمية ≤ المحجوز ناقص المطلوب إلغاؤه، السيريال من المخزون، ناقل اختياري | `POST /ops/shipments` | FR-IN-04، FR-DL-01 | M |
| W-04 | Outbound Shipments & Carrier | الحالة، الناقل، رفض الناقل وإعادة الإسناد | `GET /ops/shipments`، `POST .../carrier` | FR-DL-01، 02 | M |
| W-05 | Inbound Receipt | الشحنات الواردة: `awaiting`، قائمة السيريال؛ المقبول والمرفوض والنقص والنهائي؛ نتيجة التخصيص FIFO بعد الاستلام | `GET /ops/inbound-shipments/{id}`، `POST .../receipts` | FR-PR-07، FR-IN-05 | M |
| W-06 | Purchase Needs | قائمة الاحتياجات؛ رفع يدوي بمبرر؛ تحويل تنبيه (مرة واحدة) | `GET`/`POST /ops/purchase-needs`، `POST /ops/alerts/{id}/purchase-need` | FR-PR-01، FR-AI-04 | M |
| W-07 | Alerts & Forecast | التنبيهات مع التوصية وحالة التنبؤ؛ تشغيل يدوي (202 + حالة التشغيل) | `/ops/alerts`، `/ops/forecasts*` | FR-AI-01..04، 07 | M |
| W-08 | Opening Stock | إعداد أولي مرة لكل صنف وموقع (للعرض التجريبي) | `POST /ops/inventory/opening-stock` | FR-IN-06 | M |
| W-09 | Purchase Orders (قراءة) | الأوامر المرتبطة بالتوريد والمواعيد | `GET /ops/purchase-orders` | FR-PR-07 | M |

### 5.4 Operations Portal — Procurement، Admin، Auditor

| ID | الشاشة | الدور | العناصر الأساسية | المسارات | FR | M |
|---|---|---|---|---|---|---|
| P-01 | Approved Needs | Procurement | الاحتياجات المعتمدة بالتغطية الحالية؛ Reject purchase أو Close as covered | `GET /ops/purchase-needs?status=Approved`، `POST .../purchase-rejection` | FR-PR-02 | M |
| P-02 | Issue Purchase Order | Procurement | المورد، الاحتياجات، الكميات، الموعد؛ لوحة التغطية (§4.9) | `POST /ops/purchase-orders` | FR-PR-02..04 | M |
| P-03 | Purchase Orders | Procurement | الحالة، المشحون، المقبول، المرفوض، المغلق ناقصًا، الاختلافات المفتوحة، "تغطية تتجاوز العجز الحالي" | `GET /ops/purchase-orders/{id}` | FR-PR-04، 08 | M |
| P-04 | Alerts & Forecast | Procurement | مثل W-07 بلا تحويل (التحويل لـ Warehouse) | `/ops/alerts`، `/ops/forecasts*` | FR-AI-03، 07 | M |
| P-05 | Forecast Evaluation | Management، Auditor | نتائج walk-forward على RAF (صفحات GP1) | `/ops/analytics/*` | FR-AI-06 | M |
| A-01 | Users | Admin | الحسابات والأدوار والنطاق؛ لا عمليات تشغيلية | `/ops/admin/users*` | FR-SC-03 | M |
| AU-01 | Ledger Records | Auditor | المحاولات الملتزمة والمرفوضة، فلتر بالنوع والنتيجة | `/ops/audit/ledger-records` | FR-AU-01 | S |
| AU-02 | Verify & History | Auditor | Verify وتاريخ أي كائن | `/ops/audit/objects/*` | FR-AU-01، FR-BC-04 | S |
| AU-03 | Integrity Findings | Auditor، Management | Missing Content وIntegrity Mismatch | `/ops/audit/integrity-findings` | NFR-02 | M |
| AU-04 | Audit Log | Auditor | سجل التطبيق | `/ops/audit/log` | FR-AU-01 | S |

### 5.5 Supplier Portal [OPEN: Org3 حسب الـ spike]

| ID | الشاشة | العناصر الأساسية | المسارات | FR | M |
|---|---|---|---|---|---|
| S-01 | Purchase Orders | أوامره فقط: الحالة، الكمية، القابل للشحن (يشمل ما فُتح بـ Replace) | `GET /supplier/purchase-orders` | FR-PR-05 | M |
| S-02 | Respond to PO | قبول بتاريخ الأمر، أو اقتراح تاريخ آخر تبتّ فيه Procurement (العقد 1.3، WA-16)، أو رفض بسبب | `POST .../response`، `POST .../date-proposal` | FR-PR-05 | M |
| S-03 | Ship | الكمية ≤ القابل للشحن، قائمة السيريال (§4.7) | `POST .../shipments` | FR-PR-06 | M |
| S-04 | Shipments & Discrepancies | شحناته وحالة استلامها، والاختلافات الواردة على أوامره (بلا بيانات الوحدات) | `GET /supplier/shipments`، `/discrepancies` | FR-PR-06، 07 | M |

### 5.6 Delivery Portal [OPEN: Org4 حسب الـ spike]

| ID | الشاشة | العناصر الأساسية | المسارات | FR | M |
|---|---|---|---|---|---|
| D-01 | Assignments | المسند له: الوجهة، عدد القطع، الحالة؛ قبول أو رفض بسبب | `GET /delivery/assignments`، `POST .../assignment-response` | FR-DL-02 | M |
| D-02 | Shipment Transport | Picked Up ← In Transit ← Delivered، وملاحظة مشكلة (S)؛ تنبيه أن Delivered **ليس استلامًا** | `POST .../transport-events` | FR-DL-03..05 | M |

**العدد:** 7 + 9 + 9 + 10 + 4 + 2 = 41 شاشة: 37 Must و4 Should (M-08، AU-01، AU-02، AU-04)؛ وOverview وOperation Center مشتركة لكل بوابة.

---

## 6. نماذج تخطيطية للشاشات الحرجة

### 6.1 M-02 Review & Decide

```
┌ REQ-2026-0123 · P-1042 Hydraulic pump seal · Unit A ─────────── Submitted ┐
│ Requested 12 · Priority Critical · Reason REPLACEMENT                     │
│ "Replacing damaged seals found during scheduled maintenance"              │
├─ Rules ───────────────────────────┬─ History (Unit A, this part) ─────────┤
│ ✓ BR-01 Authorized                │ REQ-2026-0101  8  Closed – Fulfilled  │
│ ✓ BR-02 Quota: 40 − 28 = 12 left  │   (10 days ago)                       │
│ ⚠ BR-04 Repeat within 30 days     │                                       │
│ ✓ BR-06 Not your own request      │                                       │
├─ Stock @ Central WH ──────────────┴───────────────────────────────────────┤
│ Available 6 · Waiting before this: 0 → will reserve 6, shortfall 6        │
├─ Repeat warning ──────────────────────────────────────────────────────────┤
│ [ ] I reviewed the previous request   Reason: [__________________] (15+)  │
├───────────────────────────────────────────────────────────────────────────┤
│ Approve qty [12]  Reduction reason [_____]    [Reject…]   [Approve]       │
└───────────────────────────────────────────────────────────────────────────┘
```
الخطوات: فتح من M-01 ← مراجعة ← (إقرار) ← Approve = 3–4 خطوات.

### 6.2 U-06 Confirm Receipt

```
┌ SHP-2026-0311 → Unit A · 4 pcs · Delivered by carrier ✓ ─ Awaiting 4 ┐
│ Accepted [3]  Damaged [0]  Short [0]   [ ] This is the final count    │
│ Serials accepted (3/3):  SN-88121  SN-88122  SN-88124                 │
│ Not in shipment (1):     SN-99007  → opens Serial mismatch            │
│ Note: [Serial on label does not match the list________________]       │
│                                                    [Confirm receipt]   │
└───────────────────────────────────────────────────────────────────────┘
After commit: Received 3 · Disputed 1 · Request: Partially Received
```

### 6.3 U-03 Request Detail

```
REQ-2026-0123 · Partially Received · [Discrepancy open]  Verified on ledger ✓
Approved 10 ███████████████████████████▒▒▒  Received 9 │ Disputed 1
Timeline
 ✓ 14 Dec 09:02  Submitted (Requester)
 ✗ 14 Dec 09:40  Approval attempt rejected — BR-06 (recorded on ledger)
 ✓ 14 Dec 09:45  Approved 10 · reserved 6 · shortfall 4 (Management)
 ✓ 15 Dec 11:10  Received 6 (Receiver)
 ✓ 20 Dec 14:30  Received 3 · Serial mismatch 1 (Receiver)
 … Expected resolution by Management
```

### 6.4 بطاقة العملية بعد 202

```
┌ Approve REQ-2026-0123 ──────────────────────────┐
│ ⏳ Waiting for ledger confirmation               │
│ Operation 01JF…K2 · started 09:45:12            │
│ You can leave this page; we'll notify you.      │
└─────────────────────────────────────────────────┘
```

---

## 7. التدفقات الأساسية وعدد الخطوات (NFR-04)

| المهمة | المسار | الخطوات |
|---|---|---|
| رفع طلب | U-01: الصنف ← الكمية ← السبب والتفاصيل ← Submit | 4 |
| اعتماد طلب | M-01 ← M-02 ← (إقرار) ← Approve | 3–4 |
| استلام شحنة | U-05 ← U-06 ← الكمية والسيريال ← Confirm | 4 |
| صرف طلب | W-02 ← W-03 ← الكمية والسيريال ← Dispatch | 4 |
| إصدار أمر شراء | P-01 ← P-02 ← المورد والموعد ← Issue | 4 |
| حسم اختلاف | M-05 ← الحل والكمية ← تأكيد | 3 |

**سيناريو A ← Z (Baseline V1.3 §10) على الشاشات:** U-01 ← M-02 (رفض SoD ثم اعتماد) ← W-03 ← D-01/D-02 ← U-06 ← M-04 ← P-02 ← S-02 ← S-03 ← W-05 ← W-03 ← U-06 (رفض المطابقة ثم 3 + اختلاف) ← M-05 (Reissue) ← W-03 ← U-06 ← U-03 (Closed – Fulfilled، Verify). يُستخدم في GuidedDemo.

---

## 8. الرؤية في الواجهة

تطبق الواجهة مصفوفة Baseline V1.3 §5.2 كما يعيدها الـ API، ولا تخفي في المتصفح بيانات أُرسلت إليه: ما لا يحق للدور رؤيته **لا يُرسل** أصلًا.

| الدور | يرى | لا يرى |
|---|---|---|
| Requester / Receiver | طلبات وحدته وشحناتها وسيريالها واختلافاتها؛ حالة احتياج الشراء وموعده | الوحدات الأخرى، أوامر الشراء، المورد |
| Supplier | أوامره وشحناته وسيريالها، والاختلافات الواردة على أوامره | الطلبات والوحدات |
| Delivery | الشحنات المسندة: الوجهة والعدد والحالة | الكميات التفصيلية للطلب، المبررات، السيريال |
| Warehouse | المخزون، الطلبات المعتمدة، الشحنات، الاحتياجات، أوامر الشراء (قراءة) | — |
| Procurement | الاحتياجات والأوامر، الشحنات الواردة، التنبؤ | تفاصيل طلبات الوحدات غير المرتبطة بشراء |
| Management | كل التشغيل، وسجل التدقيق المحدود | — |
| Auditor | قراءة كل شيء، بلا أي زر كتابة | — |

- SSE يحدّث الشاشة المفتوحة من DTO مفلتر (CR-08)؛ الحدث لا يحمل بيانات لا تظهر للدور.
- **تنبيه في صفحة About وفي التقرير:** بيانات القناة غير سرية عن مشغلي الـ peers، وكل البيانات تجريبية (CR-15).

---

## 9. إمكانية الوصول والجودة

| البند | الهدف | الحالي |
|---|---|---|
| التباين | نص ≥ 4.5:1، عناصر واجهة ≥ 3:1، في الثيمين | 2.12:1 أدنى قيمة [PROVEN كعيب] |
| لوحة المفاتيح | كل الإجراءات بلا فأرة، تركيز ظاهر | [PROVEN] |
| الألوان | لا معنى يعتمد على اللون وحده (الأوضاع السبعة والحالات بنمط ونص) | [PLANNED] |
| الحركة | Reduced Motion مُحترم | [PROVEN] |
| الأحجام | 390–1440 px؛ شاشات الاستلام قابلة للاستخدام على الهاتف | [PROVEN] للصفحات الحالية |
| الجداول | ترقيم بالمؤشر، فلاتر محفوظة في الرابط، CSV آمن | [PROVEN] للتصدير |
| الأداء المدرك | تحميل أولي للقوائم ≤ 1 ث على الإعداد المحلي [ASSUMPTION]؛ الكتابة تعرض حالة فورًا | — |
| الفحص الآلي | axe بلا أخطاء حرجة في كل شاشة Must | [PROVEN] كأداة |

المعيار المرجعي: WCAG 2.2 مستوى AA [ASSUMPTION كهدف]. Lighthouse لم يُتحقق منه في GP1، ولا نذكره كنتيجة.

---

## 10. اختبار سهولة الاستخدام (NFR-04)

- **المشاركون:** 5–8 متطوعين غير عسكريين [ASSUMPTION]، بيانات تجريبية.
- **المهام:** رفع طلب، اعتماد مع تحذير تكرار، استلام شحنة بسيريال غير مطابق، إصدار أمر شراء بعد تغطية جزئية.
- **القياس:** نسبة إكمال المهمة (الهدف ≥ 80%)، عدد الخطوات (≤ 5)، الأخطاء، ملاحظات مكتوبة.
- **ما نتحقق منه تحديدًا:** هل يفهم المستخدم الفرق بين "Waiting for ledger confirmation" و"Confirmed"، وبين "لم يصل بعد" و"نقص نهائي".
- لم يُنفذ في GP1 (PR8)، فلا نستند إلى نتيجة سابقة.

---

## 11. معايير القبول للواجهة

| ID | المعيار |
|---|---|
| UI-AC-01 | لا رسالة نجاح قبل `committed`؛ رد 202 يعرض "Waiting for ledger confirmation" |
| UI-AC-02 | `projectionStatus: pending` يعرض "Confirmed on ledger — updating view"، ولا قيمًا قديمة كنتيجة |
| UI-AC-03 | الضغط المزدوج أو انقطاع الشبكة لا ينشئ عمليتين (نفس المفتاح) |
| UI-AC-04 | كل شاشة طلب تعرض الأوضاع السبعة ومجموعها = Approved، مع جدول بديل |
| UI-AC-05 | 404 لغير الموجود وخارج النطاق بنفس النص والشكل |
| UI-AC-06 | الرفض التجاري يعرض القاعدة وشارة "Recorded on ledger"؛ رفض ما قبل الإرسال بلا الشارة |
| UI-AC-07 | لا زر يعتمد أو يصدر أمر شراء من التنبؤ؛ "No valid forecast" بلا قيمة صفرية |
| UI-AC-08 | زر التحويل من التنبيه يختفي بعد التحويل ويعرض رقم الاحتياج |
| UI-AC-09 | لوحة إقرار التحذير تظهر حين يلزم؛ الاعتماد بلا إقرار يعرض 422 بلا إرسال |
| UI-AC-10 | Delivery لا يتلقى في أي رد أو حدث كميات الطلب أو المبررات أو السيريال |
| UI-AC-11 | الإجراء المعلق للإلغاء يظهر بجانب الحالة، لا بدلها |
| UI-AC-12 | الاستلام بلا "final" يبقي الباقي "Awaiting"، ومع "final" يفتح اختلاف نقص |
| UI-AC-13 | Admin وAuditor لا يرون أي زر كتابة تشغيلي |
| UI-AC-14 | كل شاشة Must تمر بـ axe بلا أخطاء حرجة، والتباين ≥ 4.5:1 للنص |
| UI-AC-15 | المهام الأساسية الست في §7 بخمس خطوات أو أقل |

---

## 12. التتبع

| المتطلب | الشاشات |
|---|---|
| FR-RQ-01..04 | U-01 |
| FR-RQ-05، 07..10 | M-01، M-02 |
| FR-RQ-11 | U-04، M-03 |
| FR-RQ-12، FR-PR-08 | U-02، U-03 |
| FR-RQ-13 | M-06، M-07 |
| FR-IN-01..07 | W-01، W-02، W-03، W-08 |
| FR-PR-01..08 | W-06، M-04، P-01..03، S-01..04، W-05، W-09 |
| FR-DL-01..10 | W-03، W-04، D-01، D-02، U-05..07، M-05، M-08 |
| FR-AI-01..07 | W-07، P-04، P-05، W-06 |
| FR-SC-01..04 | §3، §8، A-01 |
| FR-BC-01..04، NFR-02 | §4.1، §4.4، §4.6، M-09، AU-01..03 |
| FR-AU-01 | AU-01..04 |
| NFR-04 | §7، §10، UI-AC-15 |

---

## 13. البنود المفتوحة

- [OPEN] spike Org3/Org4: شاشات Supplier وDelivery لا تتغير، يتغير فقط من يوقّع.
- [OPEN] P-04 قبل البناء على `rose/request-warnings`؛ D-01 وK03 كما هما.
- [ASSUMPTION] 5–8 مشاركين لاختبار الاستخدام؛ WCAG 2.2 AA كهدف؛ تحميل القوائم ≤ 1 ث.
- تناقض لون Navy بين الـ brief وDESIGN_SYSTEM.md يُحسم لصالح DESIGN_SYSTEM.md (`#0F2A44`).
- النماذج التخطيطية نصية؛ نماذج بصرية عالية الدقة تُنتج مع التنفيذ إن طُلبت، ولا تُعد دليلًا على التنفيذ.

## 14. الخطوة التالية

Implementation Plan: ترتيب المراحل الخمس كشرائح من الطرف إلى الطرف، ومعها P-04 والـ spike أولًا، ثم المهام والاختبارات ومعايير الإنجاز لكل مرحلة.
