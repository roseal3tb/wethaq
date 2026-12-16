# وثاق — Final Design Consistency Patch V1 (GP2)

**التاريخ:** 15 Dec 2026 · **الحالة:** [PLANNED] قرارات تصميم للفريق (DD)، آخر جولة تصميمية قبل التنفيذ. لا كود ولا تعديل على المستودع.
**يبني على:** Baseline V1.3، Architecture V1.2، Database V1.2، Chaincode V1.2، API V1.1، UI/UX V1، Correction Register V1 (CR-01..25)، ومراجعة سارة في 15 Dec.
**الوسوم:** [PROVEN] مثبت بتشغيل أو commit في main · [UNMERGED] في `rose/request-warnings` @ `4be503d` · [ASSUMPTION] · [PLANNED] · [OPEN]. **DD** قرار فريق · **SR** متطلب مشرفة · **IE** دليل تنفيذ (Implementation Evidence) يُنتج بعد البناء فقط.

> **الخلاصة:** 13 تصحيحًا ملزمًا (FDP-01..13) تغلق التناقضات المتبقية، وكلها شروط قبل البرمجة. لا متطلب جديد (59 FR، 16 BR، 5 NFR)، ولا دالة chaincode جديدة (25 كتابة + 5 قراءة)، ولا تقنية جديدة. أهم ثلاثة قرارات: (1) **أمر الشراء واحتياج الشراء بأوضاع غير متداخلة** مثل الطلب، فلا يكسر Replace أي CHECK، ولا تختفي كمية عند الرفض أو الإصدار الجزئي؛ (2) **أي محاولة لها txId تُعامل "ربما أُرسلت"** حتى تُحسم من السلسلة، والاستئناف آمن لأن `op~operationId` يمنع التنفيذ المكرر؛ (3) **كاتب إسقاط واحد** يطبق البلوكات بترتيبها.

**قاعدة التجميد:** خط التصميم الأساسي للتنفيذ = Baseline V1.3 + Architecture **V1.3** + Database V1.2 + Chaincode V1.2 + API V1.1 + UI/UX V1 + Correction Register V1 + **هذه الوثيقة**. عند أي تعارض، **هذه الوثيقة تحكم**، ثم Correction Register V1. لا تُصدر نسخ جديدة من DB وCC وAPI وUI؛ يُطبق هذا التصحيح عليها أثناء التنفيذ في نفس الملفات (Implementation Plan V1، Phase 00).

---

## 0. فهرس التصحيحات

| ID | الموضوع | يغيّر | الاختبارات الجديدة |
|---|---|---|---|
| FDP-01 | محاسبة أمر الشراء: Found وReplace وCloseShort | CC-15، 17، 18، 22، 24 · `po~` · `purchase_orders` | CT-PO-1..6 |
| FDP-02 | رفض المورد وروابط الاحتياج التاريخية | CC-15، 17 · `pol~` جديد · `purchase_order_needs` | CT-PN-1..3 |
| FDP-03 | الاحتياج المغطى جزئيًا ودورة حياته | CC-06، 13..17، 22، 24 · `pn~` · `purchase_needs` | CT-PN-4..8 |
| FDP-04 | المعاملات المجهولة ونافذة التعطل | Architecture §8.1 · `operations` · `operation_attempts` | API-RC-1..6 |
| FDP-05 | كاتب إسقاط واحد بترتيب البلوك | Architecture §8.6 · Database §8 | PRJ-1..4 |
| FDP-06 | SerialMismatch والحسم الجزئي واستعادة السيريال | CC-22، 23، 24 · `dsc~` · `serials` | CT-SN-1..7، RST-3 |
| FDP-07 | مصدر القطعة البديلة بعد Reissue | CC-24 · Baseline §10 | CT-24-7، CT-X1 |
| FDP-08 | تعدد الأدوار وفصل المهام بـ actorId | `user_roles` · JWT · كل دوال التعارض | SEC-1..8 |
| FDP-09 | توحيد Idempotency، عمليات OFF، وOperation Center | API §2.3، 2.4 · UI §4.1 | API-AC-28..32، UI-AC-16..19 |
| FDP-10 | التنبيهات بعد التنبؤ وموعد hash التنبؤ | Architecture §7، §10، AD-09 · FR-AI-03 | AI-T4..6 |
| FDP-11 | مزامنة Architecture → V1.3 | Architecture كاملة | مراجعة وثائقية |
| FDP-12 | تعريف FIFO وتصحيح Safety | FR-IN-02، BR-07 · CT-X2a | CT-X2a (معدّل) |
| FDP-13 | ترحيل بيانات GP1 وحفظ أدلتها | Database §2 · الـ migrations | MIG-1..5 |

---

## FDP-01 محاسبة أمر الشراء (Found، Replace، CloseShort)

**المشكلة:** ordered 100، accepted 95، rejected 5. Replace يخفض `shipped` إلى 95 ولا يمس `rejected`، فيصبح accepted + rejected = 100 > shipped = 95، ويكسر CHECK في Database §5.4. السبب: نفس الحقل يُستخدم كتاريخ وككمية تشغيلية.

**القرار (DD):** نفصل **العدادات التاريخية** (تزيد فقط، للتقارير) عن **الأوضاع التشغيلية** (غير متداخلة، مجموعها ثابت)، بنفس فكرة الأوضاع السبعة للطلب.

| النوع | الحقول في `po~poId` | القاعدة |
|---|---|---|
| **أوضاع تشغيلية** | `unshipped`، `inTransit`، `disputed`، `accepted`، `shortClosed`، `declined` | **PO-INV-1:** `ordered = unshipped + inTransit + disputed + accepted + shortClosed + declined`، وكل وضع ≥ 0 |
| **عدادات تاريخية** | `shippedTotal`، `rejectedTotal`، `shortDeclaredTotal`، `foundTotal`، `replacedTotal`، `closedShortTotal` | تزيد فقط؛ بلا CHECK يربطها بالأوضاع |
| علم | `supplierAccepted` (bool) | يضعه CC-17 |

**الانتقالات:**

| العملية | التغيير التشغيلي | التاريخي | `stock~` |
|---|---|---|---|
| CC-15 إصدار | — ← `unshipped = ordered` | — | `onOrder += ordered` |
| CC-17 قبول | `supplierAccepted = true` | — | — |
| CC-17 رفض المورد | `unshipped → declined` (كامل، قبل أي شحن) | — | `onOrder −= declined` (FDP-02) |
| CC-18 شحن q | `unshipped → inTransit` (q ≤ unshipped) | `shippedTotal += q` | — |
| CC-22 استلام: a مقبول، r مرفوض، s نقص | `inTransit → accepted` (a)؛ `inTransit → disputed` (r + s) | `rejectedTotal += r`، `shortDeclaredTotal += s` | `onHand += a`، `quarantined += r`، `onOrder −= a` |
| CC-24 Found q | `disputed → accepted` | `foundTotal += q` | `onHand += q`، `onOrder −= q` (والمعزول إن وُجد: `quarantined −= q`) |
| CC-24 Replace q | `disputed → unshipped` | `replacedTotal += q` | `onOrder` كما هو؛ المعزول يخرج بـ `dispositionHash` (`quarantined −= q` إن كان مرفوضًا) |
| CC-24 CloseShort q | `disputed → shortClosed` | `closedShortTotal += q` | `onOrder −= q`؛ المعزول يخرج بـ `dispositionHash` |

`stock.onOrder` لكل صنف = Σ (`unshipped + inTransit + disputed`) لأوامره غير المغلقة. يُفحص في TX2 (`inventory.on_order`).

**حالة الأمر مشتقة** (`derivePOStatus`، نفس فكرة `deriveRequestStatus`). open = unshipped + inTransit + disputed:

| الشرط | الحالة |
|---|---|
| `declined = ordered` | Declined |
| open = 0 | Closed |
| `supplierAccepted = false` | Issued |
| inTransit + disputed + accepted + shortClosed = 0 | Accepted |
| unshipped > 0 | Partially Shipped |
| unshipped = 0 | Shipped |

**أثر Replace على الحالة:** يعيد كمية إلى `unshipped`، فيعود الأمر Shipped ← Partially Shipped، ويستطيع المورد شحن البديل بـ CC-18 (الشرط الجديد: `supplierAccepted ∧ q ≤ unshipped ∧ status ≠ Closed/Declined`). هذا يغلق مشكلة "PO عالق".

**المثال:** 100 → شحن 100 (inTransit 100) → استلام 95 ورفض 5 (accepted 95، disputed 5) → Replace 5 (unshipped 5، Partially Shipped) → شحن 5 → استلام 5 (accepted 100) → open = 0 → **Closed**. التاريخ: shippedTotal 105، rejectedTotal 5، replacedTotal 5.

**العقود:**
- **Chaincode:** `po~` بالحقول أعلاه؛ INV-7 يُستبدل بـ PO-INV-1؛ CC-18 بالشرط الجديد؛ CC-22 وCC-24 بالجدول.
- **Database:** `purchase_orders` يستبدل `shipped_qty`، `rejected_qty`، `short_declared_qty` بأعمدة الأوضاع الستة + العدادات التاريخية. CHECK داخل الصف: `ordered_qty = unshipped_qty + in_transit_qty + disputed_qty + accepted_qty + short_closed_qty + declined_qty` وكل عمود ≥ 0. يُحذف CHECK القديم `accepted + rejected + short_declared ≤ shipped ≤ ordered`.
- **API/UI:** `GET /ops/purchase-orders/{id}` يعيد `quantities` (الأوضاع) و`history` (العدادات) منفصلين. P-03 وS-01 تعرضان الأوضاع، والتاريخ في جدول ثانوي.

**الاختبارات:**
- CT-PO-1 السيناريو أعلاه ← Closed، وPO-INV-1 صحيح بعد كل خطوة.
- CT-PO-2 Replace جزئي 2 من 5 ثم CloseShort 3 ← Closed؛ `onOrder` = 0.
- CT-PO-3 Found 5 ← accepted 100، Closed، `onHand +5`.
- CT-PO-4 CC-18 بعد Closed ← رفض `InvalidState`.
- CT-PO-5 حسم 6 من اختلاف 5 ← رفض `QtyExceedsDispute`.
- CT-PO-6 اختبار خاصية: تسلسل عشوائي من العمليات ← PO-INV-1 و`onOrder` = Σ المفتوح في كل خطوة.

---

## FDP-02 رفض المورد والروابط التاريخية

**المشكلة:** العجز 40، صدر PO بـ 40، ورفضه المورد. الاحتياج يعود Approved، لكن `onOrder` لا ينقص، فيبدو العجز مغطى. و`UNIQUE(need_id)` في `purchase_order_needs` يمنع ربط الاحتياج بأمر جديد.

**القرار (DD):**
1. **رابط لكل (أمر، احتياج):** مفتاح جديد `pol~poId~needId = {qty, delivered, returned}`، ويُخزن ترتيب الروابط في `po.links[]` (ترتيب `needs[]` عند الإصدار). مفتوح الرابط = `qty − delivered − returned`.
2. **الاحتياج يرتبط بعدة أوامر تاريخيًا، ولا يُغطى مرتين:** الإصدار يأخذ من `pn.unordered` فقط (FDP-03)، فمجموع المفتوح في روابطه = `pn.onOrder` ≤ `pn.qty`. يُمنع التكرار بالحساب، لا بـ UNIQUE.
3. **رفض المورد (CC-17، accept = false):** مسموح في Issued فقط (قبل القبول). الأثر في نفس المعاملة:
   - `po.unshipped → declined`؛ `stock.onOrder −= ordered`.
   - لكل رابط: `returned += qty`، و`pn.onOrder −= qty`، `pn.unordered += qty`.
   - حالة كل احتياج من `deriveNeedStatus` (FDP-03)، فيعود Approved أو Partially Ordered، قابلًا لإصدار أمر جديد (لمورد آخر أو نفس المورد).
4. **CloseShort يعيد الكمية بنفس الطريقة:** الكمية المغلقة تُعاد للروابط **بترتيب عكسي** (من آخر رابط)، فتصبح `unordered` في احتياجاتها. Procurement تقرر: أمر جديد (ضمن حد التغطية في FDP-03) أو Close as Covered أو Reject Purchase.
5. **الاستلام يوزّع على الروابط بالترتيب:** كل مقبول (CC-22) أو Found (CC-24) يملأ الروابط من الأول: `link.delivered += give`، `pn.onOrder −= give`، `pn.delivered += give`.

**العقود:**
- **Chaincode:** CC-15 يكتب `pol~` لكل احتياج؛ CC-17 يقرأ ويكتب `pn` و`pol` و`stock` عند الرفض (يُضاف للمفاتيح)؛ CC-22 وCC-24 يحدثان `pol` و`pn`.
- **Database:** `purchase_order_needs`: PK (`po_id`، `need_id`) **فقط**، ويُحذف "U على need_id". أعمدة: `qty > 0`، `delivered_qty ≥ 0`، `returned_qty ≥ 0`، CHECK `delivered + returned ≤ qty`. تحقق TX2: Σ مفتوح الروابط لكل احتياج = `purchase_needs.on_order_qty`.
- **Baseline FR-PR-05:** "الرفض يرجع الاحتياج لـ Procurement" يبقى كما هو، ويُضاف "ويُنقص OnOrder".

**الاختبارات:**
- CT-PN-1 عجز 40، PO 40، رفض المورد ← `onOrder` 0، الاحتياج Approved بـ `unordered` 40، وPO جديد بـ 40 لمورد آخر ← مقبول.
- CT-PN-2 PO بـ 40 لاحتياجين (25 + 15)، CloseShort 10 ← الاحتياج الثاني `unordered` 10، والأول بلا تغيير.
- CT-PN-3 احتياج بـ 40 وروابط مفتوحة بـ 40: إصدار أمر ثالث بـ 1 ← رفض `QtyExceedsUnordered`.

---

## FDP-03 الاحتياج المغطى جزئيًا

**المشكلة:** احتياج 40 والتغطية المسموحة 15. CC-15 يصدر 15 ويحوّل الاحتياج إلى Ordered، فتختفي الـ 25 تشغيليًا.

**القرار (DD):** الاحتياج له أوضاع غير متداخلة:

**PN-INV-1:** `qty = unordered + onOrder + delivered + closed`، وكل وضع ≥ 0. `closed` معه `closeReason` (`Covered` أو `PurchaseRejected`).

**الحالة مشتقة** (`deriveNeedStatus`). قبل الاعتماد: Raised ← Approved أو Rejected (CC-14). بعده، open = unordered + onOrder:

| الشرط | الحالة |
|---|---|
| open = 0 و closed = 0 | Closed – Fulfilled |
| open = 0 و delivered = 0 | Closed – Covered أو Closed – Purchase Rejected (حسب السبب) |
| open = 0 و delivered > 0 و closed > 0 | Closed – Partially Fulfilled |
| unordered = qty − delivered − closed و onOrder = 0 | Approved |
| unordered > 0 و onOrder > 0 | Partially Ordered |
| unordered = 0 و onOrder > 0 | Ordered |

**الإصدار (CC-15، معدّل):**
- `needs[]` بلا تكرار لنفس `needId` ← وإلا throw `INVALID_INPUT` (CT-PN-4).
- لكل احتياج: Approved أو Partially Ordered، ونفس الصنف، و`qty ≤ pn.unordered` ← وإلا رفض `QtyExceedsUnordered`.
- لاحتياجات مصدرها `shortfall`: `Σ qty ≤ uncovered`، حيث **`uncovered = max(0, stock.shortfall − stock.onOrder)`** (CR-01) ← وإلا رفض `NeedNoLongerRequired` مع `uncovered`.
- `pn.unordered −= qty`، `pn.onOrder += qty`؛ الباقي **يبقى `unordered`** ويُعرض "Remaining to order: 25".
- يُحذف شرط "غير مرتبط بأمر آخر" (BR-09 يبقى: لا PO قبل اعتماد الاحتياج).

**إغلاق الباقي (CC-16، معدّل):** `reason = Covered | Rejected`، ويغلق **كل** `unordered` (لا يمس `onOrder`):
- `Covered` مسموح فقط لاحتياج مصدره `shortfall` **و`uncovered = 0`** وقت المعاملة. وإلا رفض `NotCovered` مع `uncovered`. لاحتياجات `forecast` و`manual` لا يوجد Covered؛ تُغلق بـ `Rejected` وسبب.
- `Rejected` مسموح دائمًا مع `decisionHash`.

**الدورة الكاملة للمثال:** احتياج 40، uncovered 15 → PO بـ 15 (Partially Ordered، unordered 25). لاحقًا: إن زاد العجز، PO ثانٍ ضمن `uncovered`؛ إن أصبح `uncovered = 0`، Close as Covered للـ 25. كل الكمية معروفة المصير في كل لحظة.

**مصدر الاحتياج الآلي:** CC-06 (عند الاعتماد) وCC-24 Reissue (FDP-07) ينشئان احتياجًا بمصدر `shortfall` بكمية العجز الجديد للطلب. التكرار المحتمل بين احتياجات نفس الصنف يُضبط عند الإصدار بـ `uncovered`، والزائد يُغلق Covered. **لا نعتمد على النطاقات (range) في `pn`** حتى لا نضيف مفاتيح ساخنة.

**العقود:**
- **Chaincode:** `pn~` = `{partId, loc, qty, unordered, onOrder, delivered, closed, closeReason, source, requestId?, alertId?, forecastHash?, status, raisedBy, decidedBy}`. يُحذف `orderedQty` و`closedQty` القديمان.
- **Database:** `purchase_needs`: `unordered_qty`، `on_order_qty`، `delivered_qty`، `closed_qty`، `close_reason`. CHECK: `qty = unordered + on_order + delivered + closed`. الحالات: Raised، Approved، Rejected، Partially Ordered، Ordered، Closed – Fulfilled، Closed – Covered، Closed – Purchase Rejected، Closed – Partially Fulfilled.
- **Baseline §4.4:** يُستبدل السطر الأول بالحالات أعلاه.
- **UI:** P-01 يعرض لكل احتياج: Unordered، On order، Delivered، Closed، وزر "Issue PO for remaining" وزر "Close as covered" (معطل مع السبب إن `uncovered > 0`).

**الاختبارات:**
- CT-PN-4 نفس `needId` مرتين في `needs[]` ← throw.
- CT-PN-5 احتياج 40، uncovered 15: PO بـ 15 ← Partially Ordered، unordered 25.
- CT-PN-6 بعده Close as Covered و`uncovered = 0` ← Closed – Covered للـ 25، و`onOrder` بلا تغيير.
- CT-PN-7 Close as Covered و`uncovered > 0` ← رفض `NotCovered`.
- CT-PN-8 احتياج forecast بـ 30 ← PO بـ 30 دون قيد العجز؛ ثم Covered ← رفض (غير مسموح لهذا المصدر).

---

## FDP-04 المعاملات المجهولة ونافذة التعطل

**المشكلة:** (1) Architecture §8.1 ما زالت تسمح بالحسم "بعد ارتفاع block آمن". (2) `submitted = FALSE` لا يثبت عدم الإرسال: قد يتوقف الخادم بعد الإرسال وقبل تحديث الصف.

**القرار (DD):**
1. **يُحذف نهائيًا** أي حسم بالعمر أو ارتفاع البلوك من كل الوثائق (Architecture §8.1 و§12 في V1.3).
2. **المعرفة الإيجابية فقط تُغلق العملية.** حالات المحاولة في `operation_attempts.state`:

| الحالة | متى تُكتب | ماذا نعرف |
|---|---|---|
| `prepared` | بعد إنشاء المقترح وأخذ `txId`، **قبل** المصادقة والإرسال | المحاولة قد تُرسل لاحقًا من هذه العملية |
| `endorse_failed` | الـ Gateway أعاد خطأ مصادقة (أو throw في الـ chaincode) **داخل نفس العملية الحية** | لم تصل للـ orderer قطعًا (لا envelope موقّع خرج) |
| `not_sent` | خطأ قبل استدعاء `submit` **داخل نفس العملية الحية** | لم تُرسل قطعًا |
| `submitted` | `submit` عاد بنجاح من الـ orderer | أُرسلت؛ النتيجة لاحقًا |
| `valid` / `invalid` | حالة الالتزام من الـ peer (`commit status` أو `qscc GetTransactionByID`) | نتيجة نهائية للمحاولة، مع `block` و`tx_index` و`validation_code` |
| `possibly_submitted` | **عند إعادة التشغيل:** كل محاولة بقيت `prepared` أو `submitted` بلا نتيجة | لا نعرف؛ تُعامل كأنها أُرسلت |

   `not_sent` و`endorse_failed` لا تُكتب أبدًا بعد إعادة التشغيل؛ هي معرفة داخل العملية فقط. **غياب الصف لا يُفسّر كعدم إرسال**، ووجوده بحالة `prepared` لا يُفسّر كعدم إرسال.
3. **الاستئناف (Resumer في api-ops):** عند الإقلاع وكل `resume_interval_s` [ASSUMPTION: 30]، لكل عملية غير نهائية:
   1. لكل `txId` مسجل: استعلام الحالة (`qscc GetTransactionByID` عبر Gateway). وُجدت ← تُطبق النتيجة (valid: `committed` أو `rejected` حسب `op~`؛ invalid: محاولة فاشلة).
   2. لم يُعثر على أي منها ← **محاولة جديدة بنفس `operationId` ونفس `ledger_args`** و`txId` جديد. هذا آمن: إن كانت محاولة سابقة التزمت، الجديدة تقرأ `op~` فتعيد `IDEMPOTENT_REPLAY`؛ وإن وصلتا معًا، واحدة تصبح invalid بـ MVCC على `op~` (Chaincode §2.3). [ASSUMPTION يُختبر في Phase 00: رفض Fabric لـ txId مكرر لا نعتمد عليه، الحماية من `op~`.]
   3. إن تجاوز `approvedAt` حد الانحراف ← الـ chaincode يرفض `StaleOperation` **ويسجل** `op~ = Rejected`، فتصبح العملية `rejected` نهائيًا، وأي محاولة قديمة تصل لاحقًا تصبح invalid بـ MVCC.
   4. Fabric غير متاح ← العملية `unknown`، والـ hold **يبقى**. بعد `reconcile_alert_minutes` ← `needs_reconciliation` وتنبيه.
4. **الإغلاق اليدوي للعملية المجهولة:** فقط بـ `VoidOperation` الملتزم على السلسلة (CC-04)، أو بنتيجة مؤكدة. لا زر "Mark failed" في الواجهة.
5. **تحرير الـ hold:** فقط عند `committed`، `rejected`، `voided`، أو `failed` المثبت (كل المحاولات `not_sent`/`endorse_failed`/`invalid` واستُنفدت الإعادة). لا تحرير بالمهلة.
6. **حالات العملية النهائية:** `pending` (TX1 فقط)، `in_flight` (محاولة قائمة)، `committed`، `rejected`، `failed`، `unknown`، `needs_reconciliation`، `voided`. يُحذف `submitted` كحالة عملية (يبقى للمحاولة)، و`in_flight` يعيد 202.

**العقود:**
- **Database:** `operation_attempts.state` CHECK بالقيم أعلاه؛ `tx_bytes BYTEA NULL` (للتشخيص فقط)؛ يُحذف `operations.submitted`.
- **Architecture §8.1، §12:** الجدول الجديد (V1.3).
- **API §2.4:** `in_flight` بدل `submitted`.

**الاختبارات (حقن أعطال بنقاط توقف في الكود):**
- API-RC-1 توقف بعد `prepared` وقبل المصادقة ← بعد الإقلاع: لا txId على السلسلة ← محاولة جديدة ← `committed` مرة واحدة.
- API-RC-2 توقف بعد `submit` وقبل تحديث الصف ← بعد الإقلاع: الـ txId موجود valid ← `committed` بلا محاولة جديدة، والإسقاط مرة واحدة.
- API-RC-3 توقف بعد `submit`، والمعاملة لم تُلتزم بعد، ثم محاولة جديدة ← واحدة فقط تلتزم بأثر، والأخرى invalid أو replay.
- API-RC-4 Fabric متوقف 10 دقائق ← `unknown` ثم `needs_reconciliation`، والـ hold باقٍ.
- API-RC-5 VoidOperation ثم وصول المحاولة الأصلية ← الأصلية invalid، والعملية `voided`.
- API-RC-6 خطأ endorsement داخل العملية الحية ← `endorse_failed`، إعادة حتى الحد، ثم `failed` وتحرير الـ hold.

---

## FDP-05 كاتب إسقاط واحد بترتيب البلوك

**المشكلة:** المستمع والبوابة المرسلة كلاهما يطبق الإسقاط. `processed_events(tx_id)` يمنع تكرار نفس المعاملة، لكنه لا يمنع تطبيق معاملتين مختلفتين بترتيب خاطئ فتُكتب قيمة أقدم فوق أحدث.

**القرار (DD):**
1. **Projector واحد** (عملية في api-ops، دور قاعدة البيانات `wq_projector`) هو **الوحيد** الذي يكتب جداول الإسقاط (PROJ).
2. **المصدر: البلوكات الكاملة** (Block Events عبر Fabric Gateway من البلوك التالي للـ checkpoint)، ولكل معاملة valid تُطبق **write set** الخاصة بالعقد (PUT وDELETE) بترتيب `(block, txIndex)`. هذه نفس دالة `applyWriteSet` التي تستخدمها أداة إعادة البناء (CR-07)، فلا يوجد مساران مختلفان للإسقاط. أحداث الـ chaincode تبقى للإشعار فقط.
3. **لكل معاملة، PostgreSQL transaction واحدة:** تطبيق التغييرات + `processed_events(tx_id, block, tx_index)` + تقديم `event_checkpoints` إلى `(block, txIndex)` + `operations.projection_status = applied` للعملية المرتبطة + تحديث الـ hold.
4. **حماية إضافية:** كل صف إسقاط يحمل `ledger_block` و`ledger_tx_index`، والتحديث مشروط `WHERE (ledger_block, ledger_tx_index) < ($block, $txIndex)`. أي محاولة تطبيق أقدم ← تُتجاهل وتُسجل.
5. **البوابات (api-unit، api-ops، api-supplier، api-delivery) تكتب فقط** `operations.state` و`operation_attempts` (النتيجة، `block`، `tx_index`، `validation_code`) من commit status. **لا تطبق إسقاطًا.** الرد 201/200 يعتمد على الالتزام، و`projectionStatus` يعكس تقدم الـ Projector (CR-10).
6. المعاملات invalid تُسجل في `processed_events` كـ invalid (لتقديم الـ checkpoint) بلا تغيير في الإسقاط.

**العقود:** Architecture §8.6 وDatabase §8 (V1.3 للمعمارية؛ Database §8 يُقرأ بهذا التصحيح). صلاحيات: `wq_app` بلا INSERT/UPDATE على جداول PROJ (Must، Database §10).

**الاختبارات:**
- PRJ-1 معاملتان لنفس الطلب في بلوكين، وتسليم الحدثين بترتيب معكوس للمطبّق ← القيمة النهائية من الأحدث؛ المحاولة الأقدم تُتجاهل.
- PRJ-2 توقف الـ Projector في منتصف بلوك ← الاستئناف من `(block, txIndex)` بلا فقد ولا تكرار.
- PRJ-3 `wq_app` يحاول UPDATE على `supply_requests.reserved_qty` ← رفض صلاحية.
- PRJ-4 إعادة البناء من البلوك 0 = الإسقاط الحي (CT-X16 يصبح تلقائيًا لأن الدالة واحدة).

---

## FDP-06 السيريال غير المطابق، والحسم الجزئي، واستعادة السيريال

**المشكلة:** U-06 يعرض قطعة رابعة بسيريال غير معروف، لكن معادلة CC-23 بلا كمية مستقلة لها، ولا رابط بين السيريال المتوقع المفقود والمقدم بالخطأ، ولا تعريف للمتبقي عند الحسم الجزئي. والسيريال يجب أن يُستعاد من `sid` دون اختراع الرقم.

**القرار (DD):**
1. **مدخلات الاستلام (CC-22 وCC-23):** `acceptedQty`، `damagedQty`، `shortageQty`، `mismatchQty`، `final`، وللأصناف المسلسلة: `acceptedSids[]`، `damagedSids[]`، `missingSids[]` (متوقعة في الشحنة ولم تُجد)، `presentedUnknownSids[]` (قُدمت ولا تنتمي للشحنة).
2. **معادلة واحدة:** `accepted + damaged + shortage + mismatch ≤ awaiting`. `awaiting = shipped − accepted − damaged − shortage − mismatch` (مجاميع الشحنة). الشحنة Received عند `awaiting = 0`.
3. **قواعد العد للمسلسل (throw `INVALID_INPUT` إن خولفت):** `|acceptedSids| = accepted`، `|damagedSids| = damaged`، `|missingSids| = shortage + mismatch`، `|presentedUnknownSids| = mismatch`؛ كل `missingSids` حيازتها = هذه الشحنة وحالتها In Transit؛ لا تداخل بين القوائم. لغير المسلسل: `mismatch = 0` والقوائم فارغة.
4. **الكميات بلا ازدواج:** في الطلب (outbound): `in_transit → received` (accepted) و`in_transit → disputed` (damaged + shortage + mismatch). في أمر الشراء (inbound): FDP-01. القطعة غير المطابقة **لا تُحسب مستلمة** ولا تُنشأ لها `ser~`.
5. **الاختلافات:** لكل استلام: `Damaged` (qty، `damagedSids` في العزل بحالة Rejected)، و`Shortage` لغير المسلسل. للمسلسل، النقص والتعارض في نفس الاستلام يُسجلان **اختلافًا واحدًا** `SerialMismatch` بكمية `shortage + mismatch`، و`expectedSids = missingSids` (حالتها **Held**، والحيازة باقية على الشحنة)، و`presentedSids = presentedUnknownSids`. هكذا يرتبط المتوقع بالمقدم دون ادعاء أي متوقع يقابل أي مقدم.
6. **الحسم الجزئي (CC-24، بلا دالة جديدة):** الاختلاف يحمل `qty`، `resolvedQty`، و`resolutions[]`. كل استدعاء يحسم `q ≤ qty − resolvedQty`، ولمسلسل يحدد `sids ⊆ expectedSids` المفتوحة و`|sids| = q`. الحالة: Open ← Partially Resolved ← Resolved. أثر كل حل على الـ `sid`:

| الحل | الـ `sid` | الكمية |
|---|---|---|
| Found (outbound) | Received، حيازة الوحدة | disputed → received |
| Reissue | Lost | disputed → unallocated (FDP-07) |
| Settle | WrittenOff | disputed → settled |
| Found (inbound) | In Stock، المستودع | FDP-01 |
| Replace / CloseShort | Lost (للمفقود)؛ المعزول WrittenOff بـ `dispositionHash` | FDP-01 |

7. **استعادة بيانات السيريال:** `serials` يصبح **PK = `sid`**، و`serial_no` NULL مسموح، مع `UNIQUE (part_id, serial_no)` حين لا يكون NULL. إعادة البناء من السلسلة تنشئ الصفوف بـ `sid` والحالة والحيازة فقط. ثم: إن وُجد الرقم في النسخة الاحتياطية، يُعاد حساب HMAC بـ `serial_pepper`؛ مطابق ← يُربط؛ غير مطابق ← `Integrity Mismatch`؛ غير موجود ← `Missing Content` (`field = serial_no`). **لا يُخترع رقم.** فقد `serial_pepper` يمنع الربط والتحقق، فيُحفظ في نسخة أسرار منفصلة [ASSUMPTION].

**الاختبارات:**
- CT-SN-1 شحنة 4: 3 مقبولة + mismatch 1 (missing 1، presented 1) ← received 3، disputed 1، اختلاف واحد، والـ sid المتوقع Held.
- CT-SN-2 نفس الحالة مع `|missingSids| = 0` ← throw.
- CT-SN-3 presented sid موجود فعلًا في شحنة أخرى ← يبقى مقدمًا في الاختلاف ولا تتغير حيازته.
- CT-SN-4 اختلاف 3 (shortage 2 + mismatch 1)، حسم Found لـ sid واحد ← Partially Resolved، المتبقي 2.
- CT-SN-5 حسم بـ sid غير موجود في `expectedSids` ← رفض `ResolutionSerialMismatch`.
- CT-SN-6 حسم 3 بعد حسم 1 من 3 ← رفض `QtyExceedsDispute`.
- CT-SN-7 مجموع الكميات في الطلب = approved في كل خطوة (يدخل CT-X13).
- RST-3 حذف `serial_no` من النسخة وإعادة البناء ← صفوف بـ `sid` و`Missing Content` لكل رقم مفقود، ولا رقم مخترع.

---

## FDP-07 مصدر القطعة البديلة بعد Reissue

**المشكلة:** في السيناريو بدأنا بـ 6 واشترينا 4، وبعد Reissue يفترض النص بديلًا متاحًا بلا مصدر. وReissue بلا مخزون يترك الطلب منتظرًا بلا مسار توريد.

**القرار (DD):**
1. **CC-24 Reissue (outbound):** `disputed → unallocated` للطلب، `wait` بالـ `seq` الأصلي، `stock.shortfall += q`، ثم تخصيص FIFO عبر TxState. **إن بقي للطلب `unallocated` من هذه الكمية بعد التخصيص:** ينشئ في نفس المعاملة احتياج شراء `pn` بمصدر `shortfall` و`requestId` وكمية الباقي (نفس سلوك CC-06). المدخل `needId` يولده الـ API ويثبته في `ledger_args`.
2. **السيناريو A–Z يحدد المصدر صراحة:** لا مخزون بعد الاستلام (6 + 4 كلها مصروفة)، فـ Reissue ينشئ احتياجًا بـ 1، ثم دورة توريد كاملة صغيرة: اعتماد الاحتياج ← PO بـ 1 ← المورد يشحن ← المستودع يستلم فيُحجز FIFO ← صرف ← استلام. (التفصيل في Implementation Plan V1 §8.)
3. **اختبار بديل منفصل:** CT-24-1 (موجود) يغطي حالة وجود مخزون متاح، فيُحجز البديل في نفس المعاملة.

**الاختبارات:**
- CT-24-7 Reissue 1 بلا مخزون ← `wait` بالـ seq الأصلي، `pn` جديد بـ 1 مصدره shortfall، والطلب In Delivery/Awaiting Procurement حسب `deriveRequestStatus`.
- CT-X1 (معدّل) السيناريو الجديد كاملًا.

---

## FDP-08 تعدد الأدوار وفصل المهام بـ actorId

**المشكلة:** الواجهة تسمح بأكثر من دور، والقاعدة لا تحدد الربط، والـ JWT مرتبط ببوابة واحدة. وبعض قواعد SoD تُفرض بالدور فقط.

**القرار (DD):**
1. **هوية حساب ثابتة:** `users.user_id` هو `actorId` في كل معاملة، لا يتغير ولا يُعاد استخدامه.
2. **ربط الأدوار:** جدول `user_roles (user_id, role_id)` PK مركب، و`users.portal` ثابت للحساب. **الحساب ينتمي لبوابة واحدة.**
3. **مصفوفة التوافق (ثابتة في الكود وtrigger في القاعدة):**

| الجمع | الحكم |
|---|---|
| Requester + Receiver (نفس الوحدة) | **مسموح** (الوحيد) |
| أي جمع آخر داخل Operations (Management، Warehouse، Procurement) | ممنوع |
| Admin أو Auditor مع أي دور | ممنوع |
| أدوار من بوابتين | ممنوع |

   هذا يحقق جدول Baseline §5.1 بالتصميم، ويبقى فحص `actorId` على السلسلة كخط دفاع ثانٍ.
4. **الـ JWT:** `{sub: userId, portal, roles[], scope: {unit?|supplier?|carrier?}, sv: session_version}`. كل مسار كتابة يعلن **الدور المنفذ** (مثل `approval` ← Management)، والـ API يتحقق أن الدور ضمن `roles`، ثم يوقّع بهوية Fabric لـ (الدور، النطاق). تغيير الأدوار يزيد `session_version` فتسقط التوكنات القديمة [PROVEN كآلية في GP1].
5. **SoD على مستوى `actorId` والكائن في الـ chaincode (رفض تجاري مسجل `SOD_VIOLATION`):**

| الدالة | الشرط |
|---|---|
| CC-06، CC-07 | `actor ≠ req.submittedBy` |
| CC-10 | `actor ≠ req.submittedBy` و`actor ≠ cancelRequest.actor` |
| CC-14 | `actor ≠ pn.raisedBy` |
| CC-15 | `actor ≠ pn.decidedBy` لكل احتياج |
| CC-23 | `actor ≠ shp.dispatchedBy` و`actor ≠ shp.carrierActor` |
| CC-24 | `actor ≠ receipt.receivedBy` للاستلام الذي فتح الاختلاف |
| CC-25 | `actor ≠ req.submittedBy` |
| AdjustStock (C) | المعتمد ≠ المسجل |

   يُخزن الفاعل في كل كائن (`submittedBy`، `decidedBy`، `dispatchedBy`، `receivedBy`، `carrierActor`).
6. **Admin:** لا يعدّل أدوار نفسه (API + trigger `user_id <> current_admin`)، ولا يملك هوية Fabric.

**العقود:** Database `user_roles` (migration 008)؛ API §2.2 (الدور المنفذ)؛ UI: قائمة موحدة لـ Requester + Receiver فقط.

**الاختبارات:**
- SEC-1 Admin يضيف لنفسه دورًا ← رفض (API + DB).
- SEC-2 إنشاء حساب بـ Management + Warehouse ← رفض.
- SEC-3 حساب Requester + Receiver يرفع طلبًا ويستلمه ← مسموح.
- SEC-4 نفس `actorId` يعتمد احتياجًا ثم يصدر PO له (بحقن مباشر للـ chaincode) ← `SOD_VIOLATION` مسجل.
- SEC-5 `actorId` المرسل يؤكد الاستلام (حقن مباشر بهوية Org2) ← `SOD_VIOLATION`.
- SEC-6 تغيير أدوار مستخدم ← توكنه القديم 401.
- SEC-7 مسار كتابة بدور غير موجود في `roles` ← 403.
- SEC-8 كل صف في جدول البند 5 له اختبار chaincode (CT-X5 موسّع).

---

## FDP-09 توحيد Idempotency، عمليات OFF، وOperation Center

**المشكلة:** الواجهة تعيد `failed` بنفس المفتاح، والـ API يعيد النتيجة القديمة لنفس المفتاح. وعمليات OFF تعرض "Confirmed on ledger". ولا قائمة لعمليات المستخدم بعد التحديث.

**القرار (DD): سياسة واحدة للـ API والواجهة**

| الموقف | المفتاح | سلوك الـ API | سلوك الواجهة |
|---|---|---|---|
| ضغط مزدوج أو انقطاع الشبكة أثناء الإرسال | **نفس المفتاح** | نفس العملية (replay) | الزر معطل؛ إعادة الطلب تلقائيًا بنفس المفتاح |
| `pending`، `in_flight`، `unknown`، `needs_reconciliation` | **نفس المفتاح** | 202 بنفس العملية | "Waiting…" أو "Outcome not yet known"؛ **لا** زر إعادة |
| `committed` | — | replay بالنتيجة | النموذج يُغلق |
| `rejected` | **مفتاح جديد** لأي محاولة جديدة | المفتاح القديم يعيد الرفض نفسه | "Edit and submit again" ← مفتاح جديد |
| `failed` (نهائي مثبت) | **مفتاح جديد** | المفتاح القديم يعيد `failed` نفسه دائمًا | "Try again" ← **مفتاح جديد = عملية جديدة**، بنفس المدخلات |
| `voided` | مفتاح جديد | يعيد `voided` | "Submit as new" |
| تعديل أي مدخل | مفتاح جديد | — | المفتاح يُعاد توليده عند أول تعديل |

`failed` نهائي دائمًا لمفتاحه، ولا "إعادة بنفس المفتاح" بعد نتيجة نهائية. يُصحح UI/UX §4.1 (السطر `failed`).

**عمليات OFF (بلا Fabric):** إنشاء مستخدم، الأدوار، Reason Codes، `app_settings` غير الملزمة على السلسلة، تشغيل التنبؤ.
- تمر بنفس جدول `operations` (للـ Idempotency والتدقيق) مع `ledger_kind = 'off'` و`ledgerStatus = 'not_applicable'`.
- الرد 201/200 مباشرة بعد commit في PostgreSQL. الواجهة تعرض **"Saved"**، لا "Confirmed on ledger".
- تشغيل التنبؤ: 202 + `runId`، والحالة `queued | running | succeeded | failed` في بطاقة "Forecast run"، لا بطاقة السجل.
- **الإعدادات الملزمة على السلسلة** (SetPolicy، SetConfig) عمليات ledger عادية.

**Operation Center:**
- مسار جديد للقراءة (ليس وظيفة جديدة): `GET /{portal}/operations?mine=true&state=open|final|all&cursor=…` يعيد عمليات المستخدم مرتبة بالأحدث، مع `kind`، `ref`، `state`، `projectionStatus`، `createdAt`.
- عند تحميل أي صفحة أو تسجيل الدخول: الواجهة تجلب العمليات `open` وتعرضها في Operation Center، ثم تشترك في SSE.
- SSE يدعم `Last-Event-ID` (معرّف متزايد لكل DTO)، فيستأنف بعد التحديث دون فقد إشعار [ASSUMPTION: يحفظ الخادم آخر N دقائق].

**العقود:** API §2.3 (الجدول)، §2.4 (`in_flight`)، §2.1 (المسار الجديد)؛ Database `operations.ledger_kind`؛ UI §4.1.

**الاختبارات:**
- API-AC-28 `failed` ثم نفس المفتاح ← نفس `failed`، بلا إرسال.
- API-AC-29 `failed` ثم مفتاح جديد بنفس الجسم ← عملية جديدة.
- API-AC-30 إنشاء مستخدم ← 201 `ledgerStatus: not_applicable`.
- API-AC-31 `GET /operations?mine=true&state=open` لا يعيد عمليات مستخدم آخر.
- API-AC-32 SSE مع `Last-Event-ID` ← يستلم ما فاته.
- UI-AC-16 تحديث الصفحة أثناء `in_flight` ← البطاقة تعود وتكمل المتابعة.
- UI-AC-17 "Try again" بعد `failed` يرسل مفتاحًا جديدًا.
- UI-AC-18 عمليات OFF تعرض "Saved".
- UI-AC-19 **Reflow:** كل شاشة Must تعمل عند عرض 320 CSS px بلا تمرير أفقي، عدا الجداول ذات البعدين (WCAG 2.2، 1.4.10)، مع فحص يدوي لـ 1.4.11 و2.4.7 و2.5.8؛ نجاح axe وحده **لا يُعد** دليل امتثال كامل.

---

## FDP-10 التنبيهات بعد التنبؤ وموعد hash التنبؤ

**المشكلة:** Architecture ما زالت تقول إن hash التنبؤ يُكتب عند اعتماد الشراء، والتنبيهات تُقيّم بعد حركة المخزون فقط.

**القرار (DD):**
1. **hash سجل التنبؤ** يُكتب في CC-13 **عند تحويل التنبيه إلى احتياج** فقط (FR-AI-05، CR-16). يُصحح في Architecture §7 و§10 وAD-09.
2. **مشغلات تقييم التنبيه (Alert Evaluator في api-ops):**
   - (أ) بعد كل معاملة ملتزمة تغيّر `stock~` لصنف (يستدعيه الـ Projector بعد TX2، للصنف المتأثر).
   - (ب) **عند اكتمال تشغيل تنبؤ** (`forecast_runs.status = succeeded`): مراقب في api-ops يلتقط التشغيلات المكتملة التي `alerts_evaluated_at IS NULL`، ويقيّم كل الأصناف في التشغيل، ثم يضع `alerts_evaluated_at`. يعمل للتشغيل الشهري واليدوي.
   - (ج) عند انتقال التنبؤ إلى `stale`: التنبيهات المفتوحة المبنية عليه تُعلّم `basis: stale`، ولا يُنشأ تنبيه جديد بلا تنبؤ صالح.
3. **منع التكرار:** تنبيه مفتوح واحد لكل (صنف، مستودع)؛ التقييم الجديد يحدّثه أو يغلقه، ولا ينشئ تنبيهًا ثانيًا.
4. **نص FR-AI-03** يصبح: "يعيد حساب التنبيه بعد كل عملية مؤثرة على المخزون **وعند اكتمال تنبؤ جديد**…" (تصحيح نصي، لا متطلب جديد).

**العقود:** Database `forecast_runs.alerts_evaluated_at`، `alerts.basis_run_id`، `alerts.basis_status`، UNIQUE جزئي (`part_id`، `location_id`) WHERE status = 'Open'.

**الاختبارات:**
- AI-T4 تنبؤ جديد يتوقع عجزًا بلا أي حركة مخزون ← تنبيه خلال دورة مراقبة واحدة.
- AI-T5 تقييمان متتاليان لنفس الصنف ← تنبيه مفتوح واحد.
- AI-T6 تحويل التنبيه ← `forecastHash` في `pn~` يطابق `forecast_runs.sha256`.

---

## FDP-11 مزامنة Architecture إلى V1.3

صدرت **System Architecture V1.3** (وثيقة منفصلة) بالتصحيحات التالية فقط:

| القسم | الصياغة القديمة | V1.3 |
|---|---|---|
| AD-09، §10 | التنبيه بعد كل عملية مخزون؛ hash عند اعتماد الشراء | FDP-10 |
| §3 | `/api/unit/*` | `/api/v1/{unit\|ops\|supplier\|delivery}` (API V1.1) |
| §7 | سجل التنبؤ: hash "عند ربطه باعتماد شراء" | عند تحويل التنبيه إلى احتياج |
| §8.1 | "غيابه بعد تجاوز ارتفاع block آمن" | FDP-04 بالكامل |
| §8.2 | "فإن لم يكفِ المتبقي ← رفض أو اعتماد جزئي" | الاعتماد يحجز المتاح والباقي unallocated مع احتياج شراء (CC-06) |
| §8.3 | FIFO بـ `approvedAt` ثم `requestId`؛ المفتاح `WAIT~item~loc~approvedAt~requestId` | FDP-12: `wait~part~loc~seq~requestId` بتسلسل الاعتماد الملتزم |
| §8.4 | الشهر من timestamp المعاملة | `approvedAt` من الـ Gateway، مثبت عبر المحاولات، مع `max_clock_skew_s` |
| §8.6 | البوابة قد تطبق الإسقاط | FDP-05 |
| §9.2 | أسماء دوال قديمة (`IssuePO`، `DecidePO`، `CreateShipment`، `CloseSettled`، `CancelShipment`...) | فهرس Chaincode V1.2 (CC-01..25، R1..R5) |
| §11.2 | `submittedBy ≠ approvedBy` فقط | جدول FDP-08 |
| §12 | "تحرير الـ hold" عند فشل قبل الـ commit دون تمييز | FDP-04؛ "فشل خدمة التنبؤ: آخر تنبؤ صالح" ← حالة `stale`/`none` (CR-17) |
| §13 | FR-DL-01..11 | FR-DL-01..10 |
| §14 | "الإلغاء والتسوية" القديم | CR-20: cancelled من unallocated أو reserved؛ settled من unallocated فقط |

**الاختبار:** `grep` على V1.3: لا "ارتفاع block"، ولا `approvedAt~requestId` كمفتاح، ولا `IssuePO`/`DecidePO`/`CloseSettled`، ولا "اعتماد الشراء" مرتبطًا بـ hash التنبؤ.

---

## FDP-12 تعريف FIFO وتصحيح Safety

**المشكلة:** معيار Safety "Σ Reserved ≤ Available" خاطئ، لأن Available نفسه = OnHand − Reserved ويتناقص مع الحجز. وتعريف FIFO يختلف بين الوثائق (`approvedAt` مقابل تسلسل الاعتماد).

**القرار (DD):**
1. **FIFO** = ترتيب **تسلسل الاعتماد الملتزم** `seq` من `appseq~part~loc`، يُعطى داخل معاملة ApproveRequest الملتزمة، ثم `requestId` لكسر أي تعادل نظري. `approvedAt` للعرض والحصة فقط. هذا تفسير الفريق لـ BR-08 "FIFO by Approval Timestamp" (DD، يُعرض هكذا في التقرير، لا يُنسب للمشرفة).
2. **Reissue** يعيد الطلب بنفس `seq` الأصلي. **الإلغاء** يحرر المحجوز ويخصصه FIFO في نفس المعاملة. **الاعتماد الجديد** لا يحجز إن وُجد منتظر أقدم لنفس الصنف والمستودع.
3. **Safety (يُصحح FR-IN-02 وCT-X2a):** في كل بلوك ولكل (صنف، موقع): **Σ reserved للطلبات = `stock.reserved` ≤ `stock.onHand`**، وكل قيمة ≥ 0. (يكافئ Available ≥ 0.)
4. **Liveness:** بعد حسم التعارضات (الإعادة وContinueAllocation)، Σ reserved = min(OnHand غير المحجوز قبل السيناريو، Σ approved للطلبات المعتمدة فعلًا).
5. **BR-07** نصًا: "الحجز ذري ولا يتجاوز Available **وقت المعاملة**".

**الاختبارات:** CT-X2a (معدّل) 20 اعتمادًا متزامنًا على OnHand = 50 وReserved = 0 ← في كل بلوك Σ reserved ≤ 50. CT-X2c كما هو.

---

## FDP-13 ترحيل بيانات GP1 وحفظ أدلتها

**القرار (DD):**
1. **لا تاريخ مخترع:** لا تُنشأ حجوزات أو اعتمادات أو معاملات تاريخية لبيانات GP1. شحنات GP1 تبقى في عقد `WethaqShipment` بمفاتيحه، وتُعرض في GP2 بعلامة **Legacy (GP1)**، قراءة فقط.
2. **طلبات حلقة الطلب في `007`** [UNMERGED]: إن دُمجت بعد P-04، تبقى صفوفها بعلامة `legacy_request_loop` بلا تحويل إلى الأوضاع السبعة؛ لا تُكتب على `WethaqSupply`.
3. **المخزون الافتتاحي لـ GP2:** يُسجل بمعاملات CC-03 جديدة، بتاريخ تسجيلها، وموسوم **Opening balance (synthetic)**. قيم GP1 تُستخدم كاقتراح للقيم فقط، ولا تُقدم كتاريخ.
4. **المستخدمون:** Planner وDispatcher ← Warehouse، Approver ← Management عبر `user_roles`، مع صف `audit_log` لكل تحويل. لا حذف لأي حساب.
5. **`ledger_operations` ← `operation_attempts`** كما في Database §2، مع `ledger_kind = 'gp1_shipment'`.
6. **حفظ أدلة GP1:** قبل أي migration: tag `gp1-final-evidence` على main [يُتحقق منه في Phase 00]، ونسخ أرشيفات الأدلة (حزم الـ bundles، سجلات الاختبار، `wethaq-gp1-submission.zip` مع sha256) دون تعديل. ادعاءات GP1 تبقى مرتبطة بـ commits أدلتها.
7. **شبكة Fabric لـ GP2:** `WethaqSupply` يُنشر **بجانب** `WethaqShipment` في نفس الحزمة. إعادة تهيئة شبكة الديمو مسموحة، لأن أدلة GP1 محفوظة كسجلات وbundles، لا كحالة شبكة حية.
8. **لا [PROVEN] بلا دليل:** أي وظيفة GP2 تبقى [PLANNED] حتى اختبار مُشغّل مرتبط بـ commit (IE).

**الاختبارات:**
- MIG-1 migration على نسخة من قاعدة GP1 ← لا صف في `reservations` أو `quota_usage` أو `operations` بحالة committed لم يُنشأ بمعاملة GP2.
- MIG-2 كل مستخدم GP1 له دور مكافئ وصف تدقيق.
- MIG-3 اختبارات GP1 الحالية (API وchaincode وE2E) تمر بعد migrations 008..015.
- MIG-4 شحنة GP1 تظهر Legacy قراءة فقط، وأي كتابة عليها من مسارات GP2 ← 404.
- MIG-5 sha256 لأرشيف GP1 قبل وبعد مطابق.

---

## 14. اختبارات جديدة مجمعة (البند 13 في طلب سارة)

| المجال | الاختبارات |
|---|---|
| استعادة المحتوى المفقود | RST-1 فقد القاعدة بعد آخر نسخة ← `Missing Content` لكل مبرر جديد · RST-2 تعديل مبرر قديم ← `Integrity Mismatch` · RST-3 السيريال (FDP-06) |
| ترتيب إعادة البناء والإسقاط | PRJ-1..4 (FDP-05)، CT-X16 |
| تعارض الصلاحيات | SEC-1..8 (FDP-08)، CT-R-1، API-AC-07/08/12/20 |
| الحسم الجزئي للاختلاف | CT-SN-4..6، CT-PO-2 |
| تعطل الخادم أثناء الإرسال | API-RC-1..6 (FDP-04) |
| محاسبة المشتريات | CT-PO-1..6، CT-PN-1..8 |
| التنبيهات | AI-T4..6 |
| الترحيل | MIG-1..5 |
| الواجهة | UI-AC-16..19 |

## 15. ما لم يتغير

- 59 FR، 16 BR، 5 NFR. التصحيحات نصية فقط: FR-IN-02 (Safety)، FR-PR-05 (OnOrder)، FR-AI-03 (مشغل التنبؤ)، BR-07 (وقت المعاملة)، Baseline §4.4 (حالات الاحتياج والأمر)، §10 (مصدر البديل).
- 25 دالة كتابة + 5 قراءة؛ مفتاح جديد واحد `pol~`، وحقول جديدة في `po~` و`pn~` و`dsc~`.
- أربع بوابات، تسعة أدوار، خمس مراحل، MoSCoW، لا IoT ولا باركود ولا RFID، ولا تقنية جديدة.
- P-04، D-01، K03، وspike Org3/Org4 مفتوحة حتى التشغيل الفعلي.

## 16. المصادر الرسمية المستخدمة للتحقق

- Hyperledger Fabric 2.5 — Read-Write Set Semantics (MVCC، Range Query وPhantom، غياب Read-Your-Writes).
- Hyperledger Fabric — Fabric Gateway (Endorse ← Submit ← Commit Status).
- fabric-gateway Node API — `Transaction.getBytes()` و`getTransactionId()` و`SubmitError`/`CommitStatusError` (hyperledger.github.io/fabric-gateway).
- PostgreSQL 16 — Constraints (CHECK على الصف الحالي فقط).
- W3C — WCAG 2.2 (1.4.10 Reflow، 1.4.11، 2.4.7، 2.5.8).

هذه المصادر تثبت سلوك التقنيات، لا سلوك وثاق؛ سلوك وثاق يثبته الاختبار المُشغّل فقط.
