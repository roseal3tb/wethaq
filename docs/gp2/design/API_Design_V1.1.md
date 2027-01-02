# وثاق — API Design V1.1 (GP2)

**التاريخ:** 15 Dec 2026 · **الإصدار:** V1.1 · **الحالة:** [PLANNED] Proposed Design. القرارات الست في V1 قبلتها سارة مع تعديلات (15 Dec)، وأُدخلت هنا. لم يُنفذ أي مسار ولم يُعدّل المستودع.

**تغييرات V1.1 (Cross-Document Correction Register V1):** (CR-09) Idempotency آمن مع التزامن: `UNIQUE (user_id, idempotency_key)`، قيم مولدة ثابتة، hashان منفصلان، وتسجيل المحاولة قبل الإرسال §2.3؛ (CR-10) `projectionStatus` منفصل عن حالة السلسلة §2.4؛ (CR-11) جدول واحد لموضع كل رفض، وSoD يُرفض في الـ chaincode ويُسجل §2.6؛ (CR-12) إقرار تحذير التكرار بمبرر، ويُعاد تقييمه وقت الاعتماد §4؛ (CR-13) مسارات قراءة ناقصة §3؛ (CR-14) استثناءات `Idempotency-Key` §2.3؛ (CR-01..05) حقول التغطية، الاختلاف الوارد، `final` في الاستلام، `pendingAction`، والسيريال يُحوّل إلى `sid` في الخادم؛ (CR-08) SSE بـ DTO مفلتر؛ (CR-16) تحويل التنبيه مرة واحدة؛ (CR-17) `forecastStatus`؛ (CR-25) اسم الفرع.
**يبني على:** Requirements Baseline V1.3، System Architecture V1.2، Database Design V1.2، Chaincode Design V1.2، والـ API الحالي (`wethaq-api`، Express).

**وسوم الأدلة:** [PROVEN] في main ومثبت في GP1 · [UNMERGED] في فرع `rose/request-warnings` @ `4be503d` (أصله `feat/request-loop` @ `a91245f`) · [ASSUMPTION] افتراض تصميم · [PLANNED] جديد · [OPEN] يحتاج قرارًا أو اختبارًا.
**الحوكمة:** DD منفصل عن SR. تبقى DD-01..06، والبوابات الأربع، والمراحل الخمس، وMoSCoW، واستبعاد IoT. Org3/Org4 مشروطة بالـ spike، وP-04 وD-01 وK03 مفتوحة.

> **الخلاصة:** أربع واجهات بنفس الكود، كل واحدة بمسار `/api/v1/{unit|ops|supplier|delivery}` وعملية مستقلة تحمل مفاتيح منظمتها فقط. كل عملية كتابة (عدا `/auth/*`) تتطلب `Idempotency-Key`، ويربطها الخادم بـ `operationId` وhash للحمولة. **لا نرجع 201 أو 200 إلا بعد تأكيد الـ commit**؛ إن لم تُعرف النتيجة خلال مهلة الانتظار نرجع **202** مع رابط العملية. المورد خارج النطاق يرجع 404 مثل غير الموجود.

---

## 1. ما نعيد استخدامه من الـ API الحالي

| العنصر | الوضع | في GP2 |
|---|---|---|
| `POST /auth/login` (rate limit)، `/auth/logout`، `/auth/me`، `/auth/password`، JWT، `revoked_tokens` | [PROVEN] | تحت `/api/v1/auth`، والتوكن يحمل البوابة |
| ترويسة `Idempotency-Key` (8 إلى 128 حرفًا من `A-Za-z0-9._:-`) | [PROVEN] للشحنات | إلزامية لكل كتابة |
| `x-request-id` في السجل | [PROVEN] | كما هو، ويُعاد في كل رد |
| `/health`، `/health/live`، `/health/ready`، `/openapi.json` | [PROVEN] | لكل بوابة |
| `GET /events` (SSE) | [PROVEN] | لكل بوابة؛ يرسل DTO مفلترًا بالرؤية، **لا** أحداث Fabric كما هي (CR-08) |
| `/shipments`، `/shipments/:id`، `/shipments/:id/verify`، `/ledger/records`، `/alerts`، `/alerts/:id/ack` | [PROVEN] | تنتقل إلى بوابة ops، والشحنات القديمة تبقى قابلة للقراءة |
| `/admin/sync-status`، `/admin/reconcile`، `/admin/consistency`، `/admin/audit` | [PROVEN] | تنتقل إلى `/ops/reconciliation` و`/ops/audit` |
| `/users` (POST، PATCH، reset-password) | [PROVEN] | `/ops/admin/users` |
| `/analytics/*` (methods، metrics، model-comparison، rolling...) | [PROVEN] | قراءة فقط تحت `/ops/analytics` (نتائج التقييم البحثي) |
| `/requests`، `/requests/:id/decision`، `/requests/:id/fulfil`، `/requests/:id/verify` | [UNMERGED] | تُستبدل بمسارات §3 |
| `/demo/invalid`، `/auth/switch`، `/state` | [PROVEN] | تبقى لوضع العرض فقط، خارج هذا التصميم |

---

## 2. العقود المشتركة

### 2.1 المسارات والبوابات

| البوابة | البادئة | العملية | الأدوار |
|---|---|---|---|
| Unit | `/api/v1/unit` | api-unit (مفاتيح Org2) | Requester، Receiver |
| Operations | `/api/v1/ops` | api-ops (مفاتيح Org1) | Management، Warehouse، Procurement، Admin، Auditor |
| Supplier | `/api/v1/supplier` | api-supplier (Org3 [OPEN]) | Supplier |
| Delivery | `/api/v1/delivery` | api-delivery (Org4 [OPEN]) | Delivery |
| مشترك | `/api/v1/auth` | كل البوابات | كل الأدوار |

- التوكن يحمل `portal`، ولا يُقبل في بوابة أخرى ← 403 `WRONG_PORTAL`.
- في كل بوابة: `GET /operations/{operationId}`، `GET /events`، `/health`، `/openapi.json`.

### 2.2 الصلاحيات (ثلاث طبقات، كلها Must)

| الطبقة | الفحص | الرد عند الفشل |
|---|---|---|
| Authentication | JWT صالح وغير ملغى | 401 `UNAUTHENTICATED` |
| RBAC | الدور مخول للمسار (الجدول في §3) | 403 `FORBIDDEN_ROLE` (معرفة الصلاحيات ليست سرًا) |
| Resource-Level | المورد ضمن نطاق المستخدم: الوحدة، المورد، الناقل، أو مسؤولية الدور | **404 `NOT_FOUND`**، نفس رد غير الموجود، لا 403 |
| فصل المهام | نفس الحساب على عمليتين متعارضتين لنفس الكائن | **يُرسل** ويرفضه الـ chaincode ويُسجل: 403 `SOD_VIOLATION` مع `recordedOnLedger: true` (CR-11). الـ API يعرض التنبيه مسبقًا في الواجهة ولا يمنع |

النطاق يُطبق في **كل استعلام** (شرط WHERE من التوكن)، لا بعد القراءة. والـ chaincode يعيد الفحص (Chaincode V1.1 §2.3). إسناد العملية لحساب الموظف يعتمد على الـ Gateway الموثوق (Chaincode V1.1 §2.2).

### 2.3 عقد الكتابة: Operation ID وربط الحمولة (مصحح، CR-09، CR-14)

1. كل `POST`/`PUT`/`PATCH` يتطلب `Idempotency-Key`، **عدا** `POST /auth/login` و`/auth/logout` و`/auth/password`. غيابه ← 400 `IDEMPOTENCY_KEY_REQUIRED`. مسارات Admin والإعدادات وتشغيل التنبؤ تتطلبه أيضًا.
2. الخادم يحسب **`requestPayloadHash`** = SHA-256(canonical JSON {method, routeTemplate, pathParams, body}) بعد التطبيع (مفاتيح مرتبة، أرقام صحيحة، مسافات مقصوصة). هذا hash عقد HTTP فقط.
3. **TX1 ذرية واحدة:** `INSERT INTO operations (...) ON CONFLICT (user_id, idempotency_key) DO NOTHING RETURNING ...` مع المحتوى (النصوص، أرقام السيريال) والـ hold في نفس المعاملة. القيد الفريد `UNIQUE (user_id, idempotency_key)` يجعل طلبين متزامنين بنفس المفتاح ينشئان عملية واحدة:

| الحالة | الرد |
|---|---|
| أُدرج صف جديد | `operationId` (ULID) جديد، والتنفيذ |
| موجود بنفس `requestPayloadHash` | **يعيد حالة العملية نفسها** (نفس رمز HTTP الأصلي، أو 202 إن ما زالت معلقة) + `Idempotent-Replayed: true`. لا إرسال جديد |
| موجود بحمولة مختلفة | 409 `IDEMPOTENCY_KEY_REUSED` |
| مفتاح مستخدم آخر | لا تصادم: المفتاح محصور بالمستخدم |
| عملية جديدة بعد رفض تجاري نهائي | يلزم مفتاح جديد؛ المفتاح القديم يعيد الرفض نفسه |

4. **قيم ثابتة يولدها الخادم:** عند TX1 يُثبت في `operations.ledger_args` (غير قابل للتعديل) كل ما يولده الخادم: `operationId`، `requestId`، `needId`، `poId`، `shipmentId`، `receiptNo`، `approvedAt`، `quotaMonth`، `sid` لكل سيريال، وكل hash. كل إعادة ترسل `ledger_args` حرفيًا، فلا تتغير الحمولة بين المحاولات.
5. **`ledgerPayloadHash`** = hash مدخلات الـ chaincode، منفصل عن `requestPayloadHash` لأنهما لا يمثلان نفس المحتوى (الأول يشمل القيم المولدة والـ hashes، والثاني جسم HTTP).
6. **تتبع المحاولة قبل الإرسال:** الـ Gateway ينشئ المقترح ويأخذ `txId` منه، ثم يكتب صف `operation_attempts (submitted = FALSE)`، ثم يرسل، ثم `submitted = TRUE`. إن توقف الـ API بينهما، المطابقة تسأل Fabric عن الـ `txId` المسجل.
7. الخادم **لا يقبل من العميل**: `operationId`، `approvedAt`، `quotaMonth`، أي hash، `sid`، `actorId`. المبررات وأرقام السيريال تُرسل كما هي، والخادم يحسب الـ hash والـ `sid`.
8. خط الدفاع الثاني: الـ chaincode يربط `operationId` بالنوع والفاعل والنطاق و`ledgerPayloadHash` (Chaincode V1.2 §2.3).

### 2.4 دورة حياة العملية وانتظار النتيجة

| الحالة (`operations.state`) | المعنى | رد الكتابة الأصلية | رد `GET /operations/{id}` |
|---|---|---|---|
| pending | TX1 تمت، لم تُرسل بعد | 202 | 200 + الحالة |
| submitted | أُرسلت، ننتظر الـ commit | 202 بعد `commit_wait_ms` | 200 |
| committed | valid وناجحة على السلسلة | **201** (إنشاء) أو **200** (إجراء)، مع `projectionStatus` | 200 + النتيجة؛ المورد فقط إن `projectionStatus = applied` |
| rejected | رفض تجاري ملتزم على السلسلة | 409 / 422 / 403 / 404 حسب القاعدة (§2.5) | 200 + القاعدة |
| failed | لم تُرسل قطعًا، أو invalid بعد استنفاد الإعادة، أو فشل endorsement | 503 / 409 / 500 (§2.5) | 200 |
| unknown | أُرسلت بلا نتيجة مؤكدة | **202** | 200 |
| needs_reconciliation | تجاوزت مهلة المتابعة | 202 | 200 + تنبيه |
| voided | أُبطلت على السلسلة | — | 200 |

- **المهلة:** `commit_wait_ms` = 2000 [ASSUMPTION]، متسقة مع هدف التقييم NFR-03، وليست ضمانًا.
- **رد 202:** `Location: /api/v1/{portal}/operations/{operationId}`، `Retry-After: 2`، وجسم `{operationId, state}`.
- **الإشعار:** تغيّر حالة العملية يصل عبر `GET /events` (SSE) [PROVEN كآلية].
- **الـ hold:** يظهر في القراءات كـ `pending` منفصل عن الكميات المؤكدة، ولا يُحرر إلا بعد commit مؤكد (Database V1.2 §9.1).
- **الالتزام مقابل الإسقاط (CR-10):** 201/200 تعني الالتزام على السلسلة. كل رد عملية يحمل `ledgerStatus` (= `state`) و`projectionStatus` (`pending`، `applied`، `failed`). إن كان `pending`: لا تُرجع لقطة المورد من PostgreSQL، بل `Location` للمورد، والواجهة تعرض "مؤكد على السجل، جارٍ التحديث"؛ وقراءة المورد تحمل `pendingOperations[]` للعمليات الملتزمة غير المسقطة. `failed` ← تنبيه مطابقة.

### 2.5 جسم الخطأ وربط رموز HTTP

```json
{ "error": { "code": "QUOTA_EXCEEDED", "message": "...", "operationId": "01J...", "rule": "BR-02",
             "recordedOnLedger": true, "retryable": false, "details": { "remaining": 5 } },
  "requestId": "..." }
```

| HTTP | الاستخدام | الرموز |
|---|---|---|
| 200 | إجراء مؤكد، أو قراءة، أو إعادة نتيجة سابقة | — |
| 201 | إنشاء مورد **مؤكد** على السلسلة | — |
| 202 | العملية معلقة أو نتيجتها غير مؤكدة | — |
| 400 | مدخل غير صالح | `VALIDATION_FAILED`، `IDEMPOTENCY_KEY_REQUIRED`، `INVALID_FILTER`، `INVALID_CURSOR` |
| 401 | غير مصادق | `UNAUTHENTICATED`، `TOKEN_REVOKED` |
| 403 | غير مخول | `FORBIDDEN_ROLE`، `WRONG_PORTAL` (قبل الإرسال)؛ `SOD_VIOLATION` (رفض تجاري ملتزم من الـ chaincode، `recordedOnLedger: true`) |
| 404 | غير موجود **أو** خارج النطاق | `NOT_FOUND` (يشمل `NOT_FOUND_OR_OUT_OF_SCOPE` من الـ chaincode) |
| 409 | تعارض حالة أو معرف أو تزامن | `INVALID_STATE`، `ALREADY_EXISTS`، `PENDING_CANCELLATION`، `ALERT_ALREADY_CONVERTED`، `NEED_NO_LONGER_REQUIRED`، `IDEMPOTENCY_KEY_REUSED`، `OPERATION_CONFLICT`، `OPERATION_VOIDED`، `CONCURRENT_UPDATE` (MVCC بعد استنفاد الإعادة، `retryable: true` بمفتاح جديد)، `FORECAST_RUN_IN_PROGRESS` |
| 422 | مخالفة قاعدة عمل | `QUOTA_EXCEEDED`، `ITEM_NOT_AUTHORIZED`، `POLICY_EXPIRED`، `QTY_EXCEEDS_*`، `EXCESS_QTY`، `SERIAL_*`، `DUPLICATE_SERIAL`، `NEED_NOT_APPROVED`، `STALE_OPERATION`، `REASON_TOO_SHORT`، `REPEAT_WARNING_NOT_ACKNOWLEDGED` (قبل الإرسال)، `RESOLUTION_NOT_ALLOWED` |
| 500 | خطأ داخلي (منه فشل ثابت في الـ chaincode) | `INTERNAL` |
| 503 | الخدمة غير متاحة **قبل الإرسال** (Fabric أو القاعدة) | `LEDGER_UNAVAILABLE`، `DB_UNAVAILABLE` |

- `recordedOnLedger: true` للرفض التجاري الملتزم فقط.
- 503 فقط إن **لم تُرسل** المعاملة (`submitted = FALSE`)، فتصبح `failed` ويُحرر الـ hold. إن أُرسلت ثم انقطع الاتصال ← 202 `unknown`، لا 503.
- `ACCESS_DENIED` من الـ chaincode لا يُتوقع (المفتاح محصور بالمستخدم)؛ إن ظهر ← 403 وتنبيه أمني.

### 2.6 التحقق من المدخلات

- schema لكل مسار في طبقة واحدة قبل أي قراءة؛ الحقول الزائدة مرفوضة.
- الكميات أعداد صحيحة 1..1,000,000؛ المعرفات بصيغها (`REQ-YYYY-NNNN`...)؛ التواريخ ISO-8601.
- المبرر: `reasonCode` من `reason_codes` النشطة، و`reasonText` ≥ `min_reason_chars` (15) وحد أعلى 2,000.
- قوائم السيريال: بلا تكرار داخل القائمة، لا سيريال في قائمتين، وطولها = الكمية للأصناف المسلسلة، وممنوعة لغيرها؛ حد أعلى 1,000. الخادم يحوّل كل رقم إلى `sid` (HMAC) قبل الإرسال، والـ chaincode يعيد نفس الفحوص بنفسه (CR-05).
- الحجم الأقصى للجسم 256 KB [ASSUMPTION].
- التحقق المسبق من القواعد (الحصة، المتوفر) **استشاري** للعرض؛ القرار من الـ chaincode.
- **موضع كل رفض (CR-11، يحسم التعارض بين §2.2 و§2.6 وAPI-AC-09):**

| المخالفة | مكان الرفض | على Fabric؟ | HTTP |
|---|---|---|---|
| JWT غير صالح | API | لا | 401 |
| دور غير مخول | API (والـ chaincode يعيد الفحص) | لا | 403 |
| مورد خارج نطاق المستخدم | API | لا | 404 |
| JSON أو مدخل معطوب؛ تحذير تكرار مطلوب بلا إقرار | API | لا | 400 / 422 |
| تعارض مفتاح التكرار | API | لا | 409 |
| تجاوز الحصة | Chaincode | نعم | 422 |
| اعتماد الحساب لطلبه أو احتياجه | Chaincode | نعم | 403 `SOD_VIOLATION` |
| تجاوز الكمية المحجوزة أو المتاحة للاستلام | Chaincode | نعم | 422 |
| سيريال صالح الصيغة لكنه غير مطابق | Chaincode | نعم | 422 |
| احتياج غُطي عجزه | Chaincode | نعم | 409 |
| MVCC أو Phantom بعد استنفاد الإعادة | Fabric Validation | معاملة invalid بلا أثر | 409 `CONCURRENT_UPDATE` |

  التحقق المسبق من القواعد في الـ API **استشاري للعرض** فقط. الرفض التجاري الملتزم يحمل `recordedOnLedger: true` (FR-BC-03 بصياغة V1.3).

### 2.7 الترقيم والفلترة

- **Cursor (keyset):** `?limit=50&cursor=<opaque>`؛ `limit` الافتراضي 50 والأقصى 200 (نفس `MAX_PAGE` في الـ chaincode [PROVEN]).
- الرد: `{ "items": [...], "nextCursor": "..." | null }`. الترتيب ثابت لكل قائمة (مثلًا `requested_at DESC, request_id DESC`).
- الفلاتر من قائمة بيضاء لكل مسار (`status`، `partId`، `from`، `to`، `unitId` لـ ops فقط...). غير المعروف ← 400 `INVALID_FILTER`.
- الفلترة بالنطاق تُطبق قبل فلاتر المستخدم؛ لا فلتر يوسّع النطاق.

### 2.8 تمثيل الكميات

كل طلب يُعرض بنفس الأوضاع السبعة (Chaincode V1.1 §2.8):

```json
"quantities": { "requested": 120, "approved": 100,
  "unallocated": 15, "reserved": 15, "inTransit": 20, "disputed": 0,
  "received": 40, "settled": 10, "cancelled": 0,
  "derived": { "issued": 60, "outstanding": 50 },
  "pendingHold": 0 }
```

---

## 3. فهرس المسارات حسب البوابة

العمود "الدالة" = دالة الـ chaincode (Chaincode V1.1)، أو OFF إن كانت PostgreSQL فقط. "النجاح" = رمز الـ commit المؤكد (والـ 202 ممكن دائمًا للكتابة).

### 3.1 Unit Portal — `/api/v1/unit`

| Method | Path | الدور | النطاق | الدالة | النجاح | MoSCoW | FR |
|---|---|---|---|---|---|---|---|
| GET | `/catalog` | Requester | وحدته | قراءة `policies` + `quota_usage` | 200 | M | FR-RQ-03، 04 |
| GET | `/reason-codes` | Requester | — | OFF | 200 | M | FR-RQ-02 |
| GET | `/requests` | Requester، Receiver | وحدته | قراءة | 200 | M | FR-RQ-12 |
| POST | `/requests` | Requester | وحدته | CC-05 SubmitRequest | 201 | M | FR-RQ-01..03 |
| GET | `/requests/{id}` (`status`، `pendingAction`، `quantities`، `timeline[]`، `expectedSupplyDate`) | Requester، Receiver | وحدته | قراءة + `ledger_records` | 200 | M | FR-RQ-12، FR-PR-08 |
| POST | `/requests/{id}/cancel` | Requester | وحدته | CC-08 CancelRequest | 200 | M | FR-RQ-11 |
| POST | `/requests/{id}/cancellation-requests` | Requester | وحدته | CC-09 RequestCancellation | 201 | M | FR-RQ-11 |
| GET | `/requests/{id}/verify` | Requester، Receiver | وحدته | CC-R3 VerifyObject | 200 | M | FR-BC-04 |
| GET | `/shipments` | Receiver | الواردة لوحدته | قراءة | 200 | M | FR-DL-05 |
| GET | `/shipments/{id}` (+ `serials[]` بالأرقام الأصلية، `awaiting`) | Receiver | وحدته | قراءة | 200 | M | FR-DL-03، FR-DL-07 |
| GET | `/shipments/{id}/verify` | Receiver | وحدته | CC-R3 VerifyObject | 200 | M | FR-BC-04 |
| GET | `/discrepancies`، `/discrepancies/{id}` | Requester، Receiver | طلبات وحدته | قراءة | 200 | M | FR-DL-08 |
| POST | `/shipments/{id}/receipts` | Receiver | وحدته | CC-23 ConfirmReceipt | 201 | M | FR-DL-05..09 |
| GET | `/operations/{operationId}` | الكل | عملياته ووحدته | قراءة + CC-R2 | 200 | M | FR-BC-01 |

### 3.2 Operations Portal — `/api/v1/ops`

**Management**

| Method | Path | الدالة | النجاح | MoSCoW | FR |
|---|---|---|---|---|---|
| GET | `/requests` (فلاتر: status، unitId، partId، from، to) | قراءة | 200 | M | FR-RQ-07 |
| GET | `/requests/{id}/review` (تاريخ الجهة للصنف، المتبقي من الحصة، تحذير 30 يومًا، نتيجة كل قاعدة) | قراءة | 200 | M | FR-RQ-05، 07 |
| POST | `/requests/{id}/approval` | CC-06 ApproveRequest | 200 | M | FR-RQ-04، 08..10، FR-IN-01..03 |
| POST | `/requests/{id}/rejection` | CC-07 RejectRequest | 200 | M | FR-RQ-08 |
| POST | `/requests/{id}/cancellation-decision` | CC-10 DecideCancellation | 200 | M | FR-RQ-11 |
| POST | `/requests/{id}/settlements` | CC-25 SettleQuantity | 201 | S | FR-DL-10 |
| GET | `/policies` | قراءة | 200 | M | FR-RQ-13 |
| PUT | `/policies/{unitId}/{partId}` | CC-01 SetPolicy | 200 | M | FR-RQ-03، 13 |
| PUT | `/ledger-config/{key}` | CC-02 SetConfig | 200 | M | FR-RQ-13 |
| GET، PUT | `/settings`، `/settings/{key}` (`repeat_warning_days`...) | OFF + audit | 200 | M | FR-RQ-05، 13 |
| GET، POST، PATCH | `/reason-codes`، `/reason-codes/{code}` | OFF + audit | 200 / 201 | M | FR-RQ-02، 13 |
| GET | `/purchase-needs`، `/purchase-needs/{id}` (المصدر، الطلبات المرتبطة، `shortfall` و`onOrder` و`IP` الحالية) | قراءة | 200 | M | FR-PR-03 |
| POST | `/purchase-needs/{id}/decision` | CC-14 DecidePurchaseNeed | 200 | M | FR-PR-03 |
| GET | `/discrepancies`، `/discrepancies/{id}` (فلتر `direction`، `status`؛ الصور والأسباب والسيريال المقدم) | قراءة | 200 | M | FR-DL-08 |
| POST | `/discrepancies/{id}/resolution` (`Found`، `Reissue`، `Settle` للصادر؛ `Found`، `Replace`، `CloseShort` للوارد) | CC-24 ResolveDiscrepancy | 200 | M | FR-DL-08، FR-PR-07 |

**Warehouse**

| Method | Path | الدالة | النجاح | MoSCoW | FR |
|---|---|---|---|---|---|
| GET | `/inventory` (view `inventory_position`) | قراءة | 200 | M | FR-IN-07 |
| POST | `/inventory/opening-stock` | CC-03 RegisterOpeningStock | 201 | M | FR-IN-06 |
| GET | `/fulfilment-queue` (الطلبات المحجوزة والمنتظرة بترتيب seq) | قراءة | 200 | M | FR-IN-04، 05 |
| POST | `/shipments` | CC-11 DispatchShipment | 201 | M | FR-IN-04، FR-DL-01 |
| POST | `/shipments/{id}/carrier` | CC-19 AssignCarrier | 200 | M | FR-DL-01، 02 |
| POST | `/allocations/continue` | CC-12 ContinueAllocation | 200 | M | FR-IN-05 |
| GET | `/inbound-shipments`، `/inbound-shipments/{id}` (+ `serials[]`، `awaiting`) | قراءة | 200 | M | FR-PR-07 |
| GET | `/purchase-orders`، `/purchase-orders/{id}` (قراءة للتوريد) | قراءة | 200 | M | FR-PR-07 |
| GET | `/purchase-needs` | قراءة | 200 | M | FR-PR-01 |
| POST | `/inbound-shipments/{id}/receipts` | CC-22 ReceiveSupply | 201 | M | FR-PR-07، FR-IN-05 |
| POST | `/purchase-needs` (manual) | CC-13 RaisePurchaseNeed | 201 | M | FR-PR-01 |
| POST | `/alerts/{id}/purchase-need` (forecast) | CC-13 مع hash التنبؤ | 201 | M | FR-AI-04، 05 |

**Procurement**

| Method | Path | الدالة | النجاح | MoSCoW | FR |
|---|---|---|---|---|---|
| GET | `/purchase-needs` (فلتر status) | قراءة | 200 | M | FR-PR-02 |
| POST | `/purchase-orders` | CC-15 IssuePurchaseOrder | 201 | M | FR-PR-02..04 |
| POST | `/purchase-needs/{id}/purchase-rejection` (`reason`: `Rejected` أو `Covered`) | CC-16 RejectPurchase | 200 | M | FR-PR-02 |
| GET | `/purchase-orders`، `/purchase-orders/{id}` | قراءة | 200 | M | FR-PR-04، 08 |

**مشترك في ops** (حسب الدور): `GET /shipments`، `GET /shipments/{id}` [PROVEN كمسار] (+ `serials[]` لـ Warehouse وManagement)، `GET /shipments/{id}/verify` (CC-R3)، `GET /alerts`، `POST /alerts/{id}/ack` [PROVEN]، `GET /operations/{id}`، `GET /events`.

**Admin** (بلا أي دالة chaincode، FR-SC-03): `GET، POST /admin/users`، `PATCH /admin/users/{id}`، `POST /admin/users/{id}/reset-password` [PROVEN]. Admin لا يغيّر دوره ولا الحصص ولا ينفذ عمليات تشغيلية.

### 3.3 Supplier Portal — `/api/v1/supplier` [OPEN: Org3 حسب الـ spike]

| Method | Path | النطاق | الدالة | النجاح | FR |
|---|---|---|---|---|---|
| GET | `/purchase-orders`، `/purchase-orders/{id}` | `supplier_id` | قراءة | 200 | FR-PR-05 |
| POST | `/purchase-orders/{id}/response` | نفس المورد | CC-17 RespondToPurchaseOrder | 200 | FR-PR-05 |
| POST | `/supplier/purchase-orders/{id}/date-proposal` (العقد 1.3، WA-16) | نفس المورد | CC-26 ProposeDeliveryDate | 200 | FR-PR-05 |
| POST | `/ops/purchase-orders/{id}/date-decision` (العقد 1.3، WA-16) | Procurement | CC-27 DecideDeliveryDate | 200 | FR-PR-05 |
| POST | `/ops/purchase-orders/{id}/withdrawal` (main منذ 2 يناير 2027، WA-13) | Procurement | CC-28 WithdrawPurchaseOrder | 200 | FR-PR-05 |
| POST | `/ops/shipments/{id}/carrier-release` (main منذ 2 يناير 2027، WA-14) | Warehouse | CC-29 ReleaseCarrier | 200 | FR-DL-01 |
| POST | `/purchase-orders/{id}/shipments` | نفس المورد | CC-18 ShipPurchaseOrder | 201 | FR-PR-06 |
| GET | `/shipments`، `/shipments/{id}` (+ `serials[]`) | شحناته | قراءة | 200 | FR-PR-06 |
| GET | `/shipments/{id}/verify` | شحناته | CC-R3 | 200 | FR-BC-04 |
| GET | `/discrepancies`، `/discrepancies/{id}` | الواردة على أوامره | قراءة | 200 | FR-PR-07 |
| GET | `/operations/{id}` | عملياته | قراءة | 200 | FR-BC-01 |

### 3.4 Delivery Portal — `/api/v1/delivery` [OPEN: Org4 حسب الـ spike]

| Method | Path | النطاق | الدالة | النجاح | FR |
|---|---|---|---|---|---|
| GET | `/assignments` | `carrier_id` | قراءة | 200 | FR-DL-02 |
| GET | `/shipments/{id}` | المسندة له | قراءة | 200 | FR-DL-03 |
| POST | `/shipments/{id}/assignment-response` | نفس الناقل | CC-20 RespondToAssignment | 200 | FR-DL-02 |
| POST | `/shipments/{id}/transport-events` | نفس الناقل | CC-21 RecordTransport | 201 | FR-DL-03، 04 |
| GET | `/operations/{id}` | عملياته | قراءة | 200 | FR-BC-01 |

الناقل لا يرى الكميات التفصيلية للطلب ولا مبرراته ولا أرقام السيريال؛ يرى الشحنة ووجهتها وعدد القطع فقط.

---

## 4. أهم مخططات الطلب والرد

**POST `/unit/requests`**
```json
// Request (Idempotency-Key: 7f3c...)
{ "partId": "P-1042", "requestedQty": 120, "priority": "standard",
  "reasonCode": "REPLACEMENT", "reasonText": "استبدال قطع تالفة بعد صيانة دورية للمعدات", "requestGroupId": null }
// 201 Created, Location: /api/v1/unit/requests/REQ-2026-0123
{ "operationId": "01JF...", "state": "committed", "txId": "a9c...",
  "request": { "requestId": "REQ-2026-0123", "status": "Submitted", "quantities": { "requested": 120 } },
  "warnings": [] }
// 202 Accepted (لم تُعرف النتيجة خلال المهلة)
{ "operationId": "01JF...", "state": "unknown" }
```
`requestId` يولده الخادم. الوحدة من التوكن، لا من الجسم.

**POST `/ops/requests/{id}/approval`**
```json
{ "approvedQty": 100, "reductionReason": "تخفيض حسب الحصة المتبقية للشهر",
  "acknowledgeRepeatWarning": true, "repeatWarningReason": "الطلب السابق لوحدة أخرى في نفس الموقع" }
// 200
{ "operationId": "01JF...", "state": "committed", "projectionStatus": "applied",
  "request": { "status": "Partially Reserved", "pendingAction": null, "quotaMonth": "2026-12",
    "quantities": { "approved": 100, "reserved": 85, "unallocated": 15, "...": 0 } },
  "purchaseNeedId": "PN-2026-0040", "allocationPending": false }
// 422
{ "error": { "code": "QUOTA_EXCEEDED", "rule": "BR-02", "recordedOnLedger": true, "details": { "remaining": 5 } } }
```
`approvedAt` و`quotaMonth` يثبتهما الخادم. **التحذير يُعاد تقييمه وقت الاعتماد** (TX1)، لا من شاشة Review. إن كان مطلوبًا: `acknowledgeRepeatWarning = true` و`repeatWarningReason` (≥ `min_reason_chars`) إلزاميان، وإلا 422 `REPEAT_WARNING_NOT_ACKNOWLEDGED` **بلا إرسال**. التكرار لا يمنع الاعتماد. على السلسلة: `repeatWarningRequired` و`repeatWarningAcknowledged` و`repeatWarningReasonHash` (CR-12).

**POST `/unit/shipments/{id}/receipts`**
```json
{ "acceptedQty": 15, "rejectedQty": 0, "shortageQty": 5, "final": false,
  "acceptedSerials": [], "heldSerials": [], "presentedUnknownSerials": [],
  "discrepancies": [ { "type": "Shortage", "qty": 5, "reasonText": "وصلت 15 من أصل 20 حسب العد" } ] }
// 201
{ "operationId": "...", "state": "committed", "receiptId": "RCV-...",
  "request": { "status": "Partially Received", "quantities": { "received": 15, "disputed": 5 } },
  "shipment": { "status": "Received", "awaiting": 0 },
  "deliveryConfirmedByCarrier": false, "projectionStatus": "applied" }
```
- الاستلام مسموح من Delivered وPartially Received وIn Transit (مختصر)؛ ممنوع من Picked Up (CR-03). الكمية غير المذكورة بلا `shortageQty` ولا `final` تبقى "لم تصل بعد" (`awaiting`).
- السيريال غير المنتمي للشحنة يُرسل في `presentedUnknownSerials` مع اختلاف `SerialMismatch`، لا ضمن المقبول؛ إن ورد ضمن المقبول ← 422 مسجل (CR-24).

**GET `/{portal}/operations/{operationId}`**
```json
{ "operationId": "01JF...", "kind": "ApproveRequest", "state": "rejected", "projectionStatus": "applied",
  "outcome": "business_rejected", "rule": "BR-02", "ref": { "type": "request", "id": "REQ-2026-0123" },
  "attempts": [ { "txId": "...", "attemptNo": 1, "submitted": true, "validationCode": "MVCC_READ_CONFLICT" },
                { "txId": "...", "attemptNo": 2, "submitted": true, "validationCode": "VALID" } ],
  "createdAt": "...", "resolvedAt": "..." }
```
مرئي فقط لمن أنشأ العملية، أو لنطاقها، أو لـ Management وAuditor. غير ذلك ← 404.

**POST `/ops/purchase-orders`**
```json
{ "supplierId": "SUP-01", "partId": "P-1042", "needs": [ { "needId": "PN-2026-0040", "qty": 15 } ], "expectedDate": "2027-01-20" }
// 409 إن غُطي العجز قبل الإصدار (CR-01)
{ "error": { "code": "NEED_NO_LONGER_REQUIRED", "recordedOnLedger": true, "details": { "shortfall": 0, "onOrder": 0, "coverable": 0 } } }
```
شاشة الإصدار تعرض التغطية الحالية قبل الإرسال؛ القرار النهائي من الـ chaincode. أمر صادر لا يُلغى تلقائيًا إن زال العجز لاحقًا.

---

## 5. Forecasting API (المرحلة 05)

| Method | Path | الدور | المصدر | النجاح | FR |
|---|---|---|---|---|---|
| GET | `/ops/forecasts?partId=&horizon=` | Warehouse، Procurement، Management | آخر `forecast_runs` ناجح + `forecast_values` + **`forecastStatus`** (`valid`، `stale`، `none`؛ لا صفر بديل، CR-17) | 200 | FR-AI-01، FR-AI-03 |
| GET | `/ops/forecasts/runs` | نفسهم | قائمة التشغيلات | 200 | FR-AI-05 |
| GET | `/ops/forecasts/runs/{runId}` | نفسهم | `runId`، `state` (`queued`، `running`، `succeeded`، `failed`)، `error`، `startedAt`، `finishedAt`، المدخلات (`data_cutoff`)، الطريقة، النسخة، المعاملات، `sha256` | 200 | FR-AI-02، FR-AI-05، NFR-05 |
| POST | `/ops/forecasts/runs` | Warehouse، Procurement | يطلب تشغيلًا يدويًا من forecast-service؛ الرد `{runId, state: queued}` و`Location` | **202** (مهمة، ليست على السلسلة) | FR-AI-02 |
| GET | `/ops/alerts?type=Forecast shortage` | Warehouse، Procurement | التنبيهات مع `recommendedQty` وتاريخ التنبؤ | 200 | FR-AI-03، 07 |
| POST | `/ops/alerts/{id}/purchase-need` | Warehouse | يحوّل التنبيه إلى احتياج (CC-13 مع `alertId` وhash التشغيل)؛ **مرة واحدة**: تحويل ثانٍ ← 409 `ALERT_ALREADY_CONVERTED` مع `needId` الموجود (CR-16) | 201 | FR-AI-04، 05 |
| GET | `/ops/analytics/*` | Management، Auditor | نتائج التقييم البحثي offline (walk-forward على RAF) [PROVEN كمسارات] | 200 | FR-AI-06 |

- تشغيل واحد في كل مرة: طلب ثانٍ أثناء التشغيل ← 409 `FORECAST_RUN_IN_PROGRESS`.
- **لا مسار يعتمد أو يشتري من التنبؤ** (BR-14). التنبيه يُحوّل باحتياج يمر بالاعتماد العادي.
- forecast-service لا يعرض مسارات عامة؛ يقرأ `approved_demand_monthly` ويكتب جدولي التنبؤ بحساب `wq_forecast`.

---

## 6. Audit & Reconciliation API

| Method | Path | الدور | الغرض | MoSCoW |
|---|---|---|---|---|
| GET | `/ops/audit/log` | Auditor؛ Management محدود | سجل التدقيق [PROVEN كـ `/admin/audit`] | S (Auditor) |
| GET | `/ops/audit/ledger-records?refType=&refId=&outcome=` | Auditor، Management | المحاولات الملتزمة والمرفوضة [PROVEN كـ `/ledger/records`] | M |
| GET | `/ops/audit/objects/{type}/{id}/verify` | Auditor، Management | CC-R3 VerifyObject | M |
| GET | `/ops/audit/objects/{type}/{id}/history` | Auditor، Management | CC-R4 GetHistory | M |
| GET | `/ops/audit/integrity-findings` | Auditor، Management | Missing Content وIntegrity Mismatch | M |
| GET | `/ops/reconciliation/operations?state=unknown,needs_reconciliation` | Management، Auditor، Admin (قراءة) | العمليات المعلقة | M |
| POST | `/ops/reconciliation/operations/{id}/check` | Management | يسأل Fabric عن كل `txId` للعملية ويطبق النتيجة المؤكدة | M |
| POST | `/ops/reconciliation/operations/{id}/void` | Management (التنفيذ بهوية Reconciler) | CC-04 VoidOperation، بسبب إلزامي؛ غالبًا **202** | M |
| GET | `/ops/reconciliation/sync-status` | Management، Auditor، Admin | حالة المستمع والـ checkpoint [PROVEN كـ `/admin/sync-status`] | M |
| POST | `/ops/reconciliation/consistency-checks` | Management، Auditor | فحص شامل (Verify + الثوابت عبر الصفوف) [PROVEN للشحنات كـ `/admin/consistency`]؛ 202 + نتيجة | M |
| GET | `/ops/reconciliation/consistency-checks/{id}` | Management، Auditor | نتيجة الفحص | M |

- **إعادة بناء الإسقاط من block 0 ليست مسارًا في الـ API**: هي أداة تشغيل (CLI) للمشغل، لأنها تصفّر جداول. تُوثق في دليل التشغيل.
- Void لا يُقبل إلا لعملية حالتها `unknown` أو `needs_reconciliation`؛ غير ذلك ← 409 `INVALID_STATE`.

---

## 7. معايير القبول

| ID | المعيار |
|---|---|
| API-AC-01 | كل مسار كتابة بلا `Idempotency-Key` ← 400؛ `/auth/login` و`/logout` و`/password` بلا مفتاح ← تعمل |
| API-AC-02 | نفس المفتاح ونفس الحمولة مرتين ← نفس الرد، `Idempotent-Replayed: true`، ومعاملة Fabric واحدة فقط |
| API-AC-03 | نفس المفتاح بكمية مختلفة ← 409 `IDEMPOTENCY_KEY_REUSED` بلا إرسال |
| API-AC-04 | Fabric بطيء (محاكاة تأخير > `commit_wait_ms`) ← 202 مع `Location`؛ لا 201 قبل الـ commit |
| API-AC-05 | انقطاع بعد الإرسال ← 202 `unknown`، والـ hold باقٍ؛ لا 503 |
| API-AC-06 | Fabric متوقف قبل الإرسال ← 503، والعملية `failed`، والـ hold محرر |
| API-AC-07 | Requester من وحدة A يطلب طلب وحدة B، أو طلبًا غير موجود ← نفس 404 بنفس الجسم |
| API-AC-08 | Supplier يطلب أمر شراء مورد آخر، أو Delivery شحنة غير مسندة له ← 404 |
| API-AC-09 | Management تعتمد طلبًا رفعته بنفس الحساب ← يُرسل، والـ chaincode يرفض: 403 `SOD_VIOLATION`، و`recordedOnLedger: true` |
| API-AC-10 | اعتماد يتجاوز الحصة ← 422 `QUOTA_EXCEEDED` مع `remaining`، ولا تغيّر الكميات |
| API-AC-11 | تعارض MVCC بعد استنفاد الإعادة ← 409 `CONCURRENT_UPDATE`، `retryable: true` |
| API-AC-12 | كل دور على كل مسار غير مخول له ← 403 (اختبار مصفوفة كامل) |
| API-AC-13 | الترقيم: `limit` > 200 ← 400؛ cursor معطوب ← 400؛ النطاق لا يتوسع بأي فلتر |
| API-AC-14 | العميل يرسل `approvedAt` أو `operationId` أو hash ← 400 (حقل غير مسموح) |
| API-AC-15 | Void لعملية `committed` ← 409؛ ولعملية `unknown` ← 202 ثم `voided` أو `committed` حسب أول commit |
| API-AC-16 | `POST /ops/forecasts/runs` أثناء تشغيل ← 409؛ لا مسار يعتمد أو يصدر أمر شراء من التنبؤ |
| API-AC-17 | `quantities` في كل ردود الطلب = الأوضاع السبعة ومجموعها = approved |
| API-AC-18 | Admin يحاول أي مسار تشغيلي ← 403 |
| API-AC-19 | إصدار PO لاحتياج غُطي عجزه ← 409 `NEED_NO_LONGER_REQUIRED` مسجل؛ احتياجان لنفس العجز ← الثاني 409 |
| API-AC-20 | مستخدم Delivery متصل بـ SSE لا يستقبل أي حدث لطلب أو أمر شراء؛ Requester لا يستقبل أحداث وحدة أخرى |
| API-AC-21 | طلبان **متزامنان** بنفس المفتاح والحمولة ← عملية واحدة ومعاملة Fabric واحدة، والثاني replay |
| API-AC-22 | إيقاف الـ API بعد تسجيل المحاولة وقبل الإرسال ← المطابقة تحسم العملية بلا تكرار |
| API-AC-23 | تأخير المستمع اصطناعيًا ← 201 مع `projectionStatus: pending` بلا بيانات قديمة، ثم `applied` |
| API-AC-24 | كل صف في جدول موضع الرفض (§2.6) له اختبار يتحقق من HTTP و`recordedOnLedger` |
| API-AC-25 | طلب سابق قبل 10 أيام، اعتماد بلا إقرار ← 422 بلا معاملة؛ مع إقرار ومبرر ← 200 والحقول الثلاثة على السلسلة |
| API-AC-26 | تحذير ظهر في Review ثم أُلغي الطلب السابق قبل الاعتماد ← لا يُطلب إقرار |
| API-AC-27 | كل مسار قراءة مضاف (§3) ضمن اختبار مصفوفة الأدوار والنطاق (API-AC-07، 08، 12) |
| API-AC-28 | استلام 15 من 20 بلا نقص معلن ← `awaiting: 5`، ثم استلام 5 ← Received |
| API-AC-29 | تحويل نفس التنبيه مرتين بمفتاحين ← الثاني 409 واحتياج واحد |

---

## 8. التتبع للمتطلبات

| المتطلب | المسارات |
|---|---|
| FR-RQ-01..03، 12 | `/unit/catalog`، `/unit/requests` |
| FR-RQ-04، 05، 07..10 | `/ops/requests/{id}/review`، `/approval`، `/rejection` |
| FR-RQ-06، BR-05 | §2.3 (Idempotency-Key + operationId) |
| FR-RQ-11، BR-12، 16 | `/unit/requests/{id}/cancel`، `/cancellation-requests`، `/ops/.../cancellation-decision` |
| FR-RQ-13 | `/ops/policies`، `/ledger-config`، `/settings`، `/reason-codes` |
| FR-IN-01..07 | `/ops/inventory`، `/fulfilment-queue`، `/shipments`، `/allocations/continue` |
| FR-PR-01..08 | `/ops/purchase-needs`، `/purchase-orders`، `/supplier/purchase-orders/*` |
| FR-DL-01..10 | `/ops/shipments/*`، `/delivery/*`، `/unit/shipments/{id}/receipts`، `/ops/discrepancies`، `/settlements` |
| FR-AI-01..07 | §5 |
| FR-SC-01..04، NFR-01 | §2.1، §2.2، API-AC-07..09، 12، 18 |
| FR-BC-01..04، NFR-02 | §2.4، §6، `/operations/{id}`، `/verify` |
| FR-AU-01 | `/ops/audit/*` |
| NFR-03 | `commit_wait_ms` وقياس زمن الكتابة حتى الـ commit (هدف تقييم) |

---

## 9. البنود المفتوحة

- [OPEN] spike Org3/Org4: بوابتا Supplier وDelivery تعملان بنفس المسارات في الحالتين؛ يتغير فقط من يوقّع وتقييم الصلاحية المعتمدة على MSP.
- [OPEN] P-04 قبل أي تنفيذ؛ D-01 وK03 كما هما.
- [ASSUMPTION] `commit_wait_ms = 2000`؛ حد الجسم 256 KB؛ `serial_pepper` لدى عمليات الـ API فقط؛ `forecast_max_age_days` في الإعدادات.
- قبل نسبة أي دليل كود: التحقق من اسم الفرع والـ commit على المستودع الفعلي (CR-25).
- لا تُنقل أي وظيفة إلى [PROVEN] دون اختبار مُشغّل أو commit.

## 10. الخطوة التالية

UI / UX Design V1: شاشات البوابات الأربع، وعرض الحالات المعلقة (202) والأوضاع السبعة، ثم Implementation Plan.
