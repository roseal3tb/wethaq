# وثاق — Chaincode Design V1.2 (GP2)

**التاريخ:** 15 Dec 2026 · **الإصدار:** V1.2 · **الحالة:** [PLANNED] Proposed Design بعد مراجعة الاتساق الشاملة (سارة، 15 Dec). لم يُعدّل المستودع ولم يُكتب كود، ولا تُعد أي دالة منفذة بمجرد توثيقها.

**تغييرات V1.2 (Cross-Document Correction Register V1):** لا دالة جديدة؛ 25 كتابة و5 قراءة. (CR-01) إعادة تقييم احتياج الشراء في CC-15 مقابل `shortfall − onOrder`، وحالة Closed – Covered في CC-16؛ (CR-02) الاختلاف الوارد وإغلاق أمر الشراء في CC-22 وCC-24 (Found، Replace، CloseShort)؛ (CR-03) استكمال الاستلام الجزئي وسياسة استلام واحدة §2.12؛ (CR-04) `deriveRequestStatus` §2.10 و`pendingAction`؛ (CR-05) السيريال بمعرّف مشتق `sid` وتحقق كامل §2.11؛ (CR-06) طبقة TxState لغياب Read-Your-Writes §2.9؛ (CR-07) `LedgerChange` بالحذف، وإعادة البناء من الـ write sets §2.4؛ (CR-08) `canRead` لكل دوال القراءة §4-R؛ (CR-12) إقرار تحذير التكرار في CC-06؛ (CR-15) قيد خصوصية القناة §2.3؛ (CR-16) `pnsrc~alertId` في CC-13؛ (CR-24) السيريال غير المطابق كاختلاف؛ (CR-25) اسم الفرع.

**تغييرات V1.1 (سبعة تصحيحات، DD [PLANNED]):** (1) الرفض التجاري لا يغيّر أي كمية أو حصة أو حجز أو حالة، و`ScopeMismatch` لا يكشف معلومات المورد الآخر §2.3 و§7؛ (2) `op~operationId` مربوط بنوع العملية والفاعل والنطاق وhash الحمولة، مع تمييز الإعادة المشروعة عن إعادة استخدام المعرف، وحماية `GetOperation` §2.1 و§2.3؛ (3) `VoidOperation` والعملية الأصلية يتنافسان على نفس المفتاح، ولا يُبطل ما نُفذ §CC-04؛ (4) فصل اختبارات الأمان عن اكتمال التخصيص، وإضافة CT-X8..10 §8؛ (5) فصل المهام على مستوى المعاملة، وحدود إسناد العملية للموظف §2.2 و§8؛ (6) توثيق وقت الـ Gateway والتحقق الحتمي §2.7؛ (7) حسم FR-PR-02/03 وتوحيد الأوضاع السبعة مع الـ Baseline V1.2 وقاعدة البيانات والـ API §2.8.
**يبني على:** Requirements Baseline V1.3، System Architecture V1.2، Database Design V1.2، والـ chaincode الحالي `chaincode/shipment` (عقد `WethaqShipment` بـ TypeScript و`fabric-contract-api`).

**وسوم الأدلة:** [PROVEN] موجود في main ومثبت في GP1 · [UNMERGED] في فرع `rose/request-warnings` @ `4be503d` (أصله `feat/request-loop` @ `a91245f`) · [ASSUMPTION] افتراض تصميم · [PLANNED] جديد لم يُنفذ · [OPEN] يحتاج قرارًا أو اختبارًا.
**الحوكمة:** كل ما هنا قرار تصميم للفريق (DD)، منفصل عن متطلبات المشرفة (SR). تبقى DD-01..06، والبوابات الأربع، والمراحل الخمس، وMoSCoW، واستبعاد IoT. **شرط مسبق:** P-04 قبل أي تنفيذ.

> **الخلاصة:** عقد واحد جديد `WethaqSupply` بجانب العقد الحالي في نفس الـ chaincode، فيه 25 دالة كتابة و5 دوال قراءة. كل دالة كتابة تمر بنفس المقدمة الثابتة: التحقق من المدخلات، ثم الهوية والدور والنطاق، ثم `OP~operationId` لمنع التكرار، ثم القواعد، ثم الكتابة وفحص الثوابت. مخالفة قاعدة عمل تُسجل كرفض تجاري على السلسلة؛ المدخل المعطوب أو الهوية غير المخولة يُرمى خطأً ولا يصل للسلسلة. FIFO بمفاتيح مركبة وRange Query وتسلسل اعتماد حتمي.

---

## 1. ما نعيد استخدامه من الـ chaincode الحالي

| العنصر | الوضع | في GP2 |
|---|---|---|
| عقد `WethaqShipment` (RegisterRequest، Dispatch، MarkInTransit، Receive، ReceivePartial، Cancel، Return) | [PROVEN] | يبقى كما هو للشحنات القديمة (مفتاحها رقم الشحنة بلا بادئة). لا يُستخدم لعمليات GP2 الجديدة |
| `stableStringify` (مفاتيح مرتبة، بايتات متطابقة على كل peer) | [PROVEN] | يُعاد استخدامه لكل كتابة |
| نمط سجل لكل محاولة (`record~id~txId`) وفهرس `tx~txId` | [PROVEN] | يُعمم لكل الكائنات (`rec~ref~txId`) |
| رفض تجاري مسجل + حدث `OperationRejected` | [PROVEN] للشحنات | نفس الدلالة لكل الدوال |
| `getStateByPartialCompositeKey` في القراءة، والصفحات في `QueryTransactionRecords` للقراءة فقط | [PROVEN] | لا يوجد `getQueryResult` في الكود الحالي، ونبقيه ممنوعًا في الكتابة |
| `SubmitSupplyRequest`، `ApproveSupplyRequest`، `RejectSupplyRequest`، `RaisePurchaseNeed` | [UNMERGED] | تُستبدل بـ CC-05..07 وCC-13، وتبقى كمرجع للاختبارات |
| فحص MSP بـ `getMSPID()` | [PROVEN] | + attribute `wq.role` ونطاق (`wq.unit`، `wq.supplier`، `wq.carrier`) |

---

## 2. الاتفاقيات المشتركة

### 2.1 المفاتيح (World State)

كل المفاتيح بـ `createCompositeKey`؛ الصيغة `X~a~b` للقراءة فقط.

| المفتاح | القيمة | يكتبه |
|---|---|---|
| `op~operationId` | `{opType, actorId, scope: {msp, role, unit?, supplier?, carrier?}, payloadHash, outcome: Committed\|Rejected\|Voided, rule?, txId, txTimestamp, refHash}` | كل دالة كتابة، وVoidOperation |
| `cfg~key` | قيمة إعداد للـ chaincode: `max_clock_skew_s`، `max_allocations_per_tx`، `warehouse_id` | CC-02 |
| `policy~unit~part` | `{authorized, monthlyQuota, validFrom, validTo}` | CC-01 |
| `quota~unit~part~YYYY-MM` | `{approved, released}` | CC-06، CC-10 |
| `req~requestId` | الطلب: الوحدة، الصنف، المستودع، الكميات بالأوضاع السبعة، الحالة، `approvedAt`، `quotaMonth`، `approvalSeq`، الفاعلون، الـ hashes | CC-05..12، CC-22..25 |
| `appseq~part~loc` | `{next}` عدّاد الاعتماد الحتمي | CC-06 |
| `wait~part~loc~seq~requestId` | `{}`؛ موجود ما دام للطلب unallocated > 0 | CC-06، CC-10، CC-12، CC-22، CC-24 |
| `stock~part~loc` | `{onHand, reserved, quarantined, shortfall, onOrder}` لكل موقع؛ `shortfall` = Σ unallocated للطلبات المفتوحة، `onOrder` = أوامر صادرة غير مستلمة وغير مغلقة (CR-01) | CC-03، CC-06، CC-10..12، CC-15، CC-22..25 |
| `pn~needId` | احتياج الشراء: `{partId, loc, qty, orderedQty, closedQty, source, status, raisedBy, ...}` | CC-06، CC-13..16، CC-24 |
| `pnsrc~alertId` | `{needId}`: التنبيه حُوّل مرة واحدة (CR-16) | CC-13 |
| `po~poId` | أمر الشراء (صنف واحد): `{ordered, shipped, accepted, rejected, shortDeclared, shortClosed, status}` (CR-02) | CC-15، CC-17، CC-18، CC-22، CC-24 |
| `shp~shipmentId` | الشحنة (outbound أو inbound): `{shipped, accepted, rejected, shortDeclared, awaiting, deliveryConfirmedByCarrier}` (CR-03) | CC-11، CC-18..24 |
| `rcv~shipmentId~n` | استلام جزئي رقم n | CC-22، CC-23 |
| `dsc~discrepancyId` | الاختلاف: `{direction: inbound\|outbound, type, qty, shipmentId, poId?, requestId?, sids[], status}` | CC-22..24 |
| `ser~part~sid` | `{custodyType, custodyRef, status}`؛ `sid` = HMAC-SHA-256 للرقم بمفتاح سري لدى الـ API، **لا الرقم نفسه** (CR-05) | CC-03، CC-11، CC-18، CC-22..24 |
| `rec~ref~txId` و`tx~txId` | سجل كل محاولة ملتزمة | كل دالة كتابة |
| `rej~operationId` | سجل الرفض التجاري: `{fn, rule, refHash, actorId, scope, txId}`، بلا بيانات المورد | كل دالة كتابة عند الرفض |

### 2.2 الهويات والأدوار

| المنظمة (MSP) | الأدوار (`wq.role`) | النطاق | ملاحظة |
|---|---|---|---|
| Org1MSP | Management، Warehouse، Procurement، Reconciler | — | Admin لا ينفذ أي دالة كتابة (FR-SC-03). Auditor قراءة فقط |
| Org2MSP | Requester، Receiver | `wq.unit` (هوية لكل دور لكل وحدة) [PLANNED] | يجعل ملكية الطلب قابلة للتحقق على السلسلة |
| Org3MSP [OPEN] | Supplier | `wq.supplier` | حسب الـ spike |
| Org4MSP [OPEN] | Delivery | `wq.carrier` | حسب الـ spike |

- **تحسين على المعمارية:** المعمارية V1.1 نصت على هوية لكل دور. هنا نضيف **نطاقًا** في الهوية (وحدة، مورد، ناقل) حتى يُفرض Resource-Level Authorization في الـ chaincode، لا في الـ API فقط. عدد الهويات صغير في الإعداد الأكاديمي.
- **`actorId`** (حساب الموظف في التطبيق) يمرره الـ Gateway في كل معاملة.
- **حدود الإسناد الفردي:** هوية Fabric مشتركة لكل دور ولكل وحدة، فالـ chaincode **لا يتحقق بصورة مستقلة من هوية الموظف الفردية**. ما يثبته تشفيريًا: المنظمة، والدور، والنطاق (الوحدة، المورد، الناقل). **إسناد العملية إلى حساب الموظف يعتمد على الـ Gateway الموثوق** في النموذج الأكاديمي (المعمارية §5.1، Application Identity).
- **فصل المهام على مستوى المعاملة:**

| الحالة | النتيجة | الآلية |
|---|---|---|
| دور غير مخول للدالة | رفض | الهوية الموقعة (throw) |
| نفس الشخص يعتمد طلبه أو احتياجه | رفض | `actorId` المعتمد = `actorId` الرافع (رفض تجاري) |
| معتمد مخول يراجع طلب شخص آخر | **مسموح** وفق القواعد | — |
| مستخدم يصل لمورد خارج نطاقه | رفض | النطاق في الشهادة (رفض تجاري غير كاشف) |
| الناقل يؤكد الاستلام نيابة عن المستلم | رفض | الدور والمنظمة (throw) |
| المرسل (Warehouse) يؤكد استلام الوحدة | رفض | الدور والمنظمة (throw) |

تشابه الدور ليس سببًا للرفض، واختلاف الحساب لا يعني اختلاف الشخص؛ القاعدة هي **نفس الحساب** على عمليتين متعارضتين لنفس الكائن.
- **إن استُخدم البديل** (Supplier وDelivery بهويات من ca.org1 مع `wq.org`): تُعاد مراجعة كل شرط يعتمد على MSP في هذا الجدول وفي سياسات المصادقة، ولا يُدّعى تكافؤ أمني مع الخيار الأول.

### 2.3 المقدمة الثابتة لكل دالة كتابة

1. **التحقق من المدخلات:** المعاملات JSON واحد (`envelope`) مع schema لكل دالة: الأنواع، الأعداد الصحيحة الموجبة، صيغ المعرفات، طول الـ hash (64 hex). خطأ ← **throw** (`INVALID_INPUT`): فشل قبل الـ commit، لا شيء على السلسلة.
2. **الهوية:** MSP + `wq.role` + النطاق من الشهادة. غير مخول للدالة ← **throw** (`UNAUTHORIZED_IDENTITY`): لا شيء على السلسلة، ويُسجل في `operation_attempts` و`audit_log`. السبب: هوية غير مخولة لا يحق لها الكتابة في السجل.
3. **منع التكرار وربط المعرف:** قراءة `op~operationId` **دائمًا أولًا**، وحساب `payloadHash = SHA-256(stableStringify(opType + المدخلات بلا operationId))` داخل الـ chaincode. إن كان المفتاح موجودًا:

| الحالة | النتيجة |
|---|---|
| نفس النوع والحمولة والفاعل والنطاق | **إعادة النتيجة السابقة** (`IDEMPOTENT_REPLAY`)، بلا أي كتابة |
| نفس المعرف وحمولة أو نوع مختلف | throw `OPERATION_CONFLICT` (409) |
| نفس المعرف وهوية أو فاعل مختلف | throw `ACCESS_DENIED` (403)، بلا تفاصيل العملية |
| المفتاح `Voided` | throw `OPERATION_VOIDED` (409) |
| عملية جديدة بعد رفض تجاري نهائي | تحتاج **operationId جديدًا**؛ المعرف القديم يعيد الرفض نفسه |
| إعادة بعد MVCC | نفس operationId وtxId جديد؛ المفتاح غير موجود لأن المعاملة invalid لم تكتب شيئًا، فتُنفذ |

هذه القراءة هي ما يجعل `VoidOperation` والمحاولة الأصلية يتنافسان على نفس المفتاح (CC-04).
4. **الوقت (للدوال المؤرخة):** `|approvedAt − getTxTimestamp()| ≤ max_clock_skew_s`، و`quotaMonth` = شهر `approvedAt` بتوقيت Asia/Riyadh. تجاوز ← رفض تجاري `StaleOperation`.
5. **القواعد:** الحالة، الملكية، فصل المهام، الكميات. مخالفة ← **رفض تجاري مسجل**. الكتابة المسموحة **فقط**: `op~operationId` (Rejected + القاعدة)، وسجل الرفض `rej~operationId`، والحدث. **ممنوع** في الرفض أي كتابة على `req` أو `stock` أو `quota` أو `wait` أو `appseq` أو `pn` أو `po` أو `shp` أو `ser` أو `dsc`؛ ويُفحص ذلك في كل اختبار رفض (مقارنة الـ World State قبل وبعد). الدالة تتحقق من كل القواعد **قبل** أي `putState` تشغيلي.
   - **`ScopeMismatch` غير كاشف:** الرمز المعاد والمسجل `NOT_FOUND_OR_OUT_OF_SCOPE`، **نفسه** للمورد غير الموجود والمورد خارج النطاق، فلا يصبح الرفض وسيلة لمعرفة وجود طلب أو أمر شراء لجهة أخرى. السجل يحفظ `refHash` (hash للمعرف) لا المعرف، ولا حالة المورد ولا كمياته ولا جهته. الحدث يحمل `{operationId, txId, fn, outcome, rule}` فقط.
   - **حد هذه الحماية (CR-15):** هي حماية لما يصل للمستخدمين عبر الـ API والأحداث. كل من يشغّل peer على القناة يرى **الـ World State والمدخلات والـ read/write sets** في البلوكات، لا الـ read set فقط. بيانات القناة العامة **ليست سرية عن مشغلي الـ peers**، واستقلال المنظمات الفعلي غير مثبت (D-01). لا نضيف Private Data Collections في GP2؛ نقلل ما على السلسلة إلى hash ومعرفات مشتقة، وكل البيانات تجريبية.
6. **الكتابة:** كل القراءات والتحديثات عبر **TxState** (§2.9)، ثم `deriveRequestStatus` لكل طلب تغيّر (§2.10)، ثم `assertInvariants` على القيم النهائية (INV-1..10)، ثم كتابة التغييرات مرة واحدة بترتيب المفاتيح. فشل الثوابت خطأ برمجي ← **throw**، فلا يُلتزم بشيء.
7. **الإغلاق:** `op~operationId` (Committed)، `rec~ref~txId`، `tx~txId`، وحدث واحد.

### 2.4 الأحداث

- Fabric يحتفظ بحدث chaincode **واحد** لكل معاملة (آخر `setEvent` يُلغي ما قبله). لذلك كل معاملة تُصدر حدثًا واحدًا.
- الاسم: اسم الدالة عند النجاح (`RequestApproved`...)، أو `OperationRejected` عند الرفض التجاري [PROVEN كاسم].
- نوع موحد للتغييرات (CR-07):
```ts
type LedgerChange =
  | { action: "PUT"; key: string; value: unknown }
  | { action: "DELETE"; key: string };
```
- الحمولة عند النجاح: `{operationId, txId, fn, actorId, outcome, changes: LedgerChange[]}` تُبنى من TxState نفسها، فتشمل **كل** `PUT` و`DELETE` (مثل حذف `wait` عند انتهاء العجز).
- الحمولة عند الرفض: `{operationId, txId, fn, outcome: Rejected, rule, changes}` حيث `changes` تحمل `op~` و`rej~` فقط، بلا بيانات المورد.
- **الأحداث للإشعار والمزامنة التشغيلية فقط.** **إعادة البناء** (أداة CLI) تقرأ البلوكات من البلوك 0 وتطبق **write sets المعاملات الصالحة** (PUT وDELETE)، لأنها المصدر الأشمل؛ المعاملات invalid تُتجاهل. لا نعيد بناء الحالة التشغيلية من أحداث ناقصة.
- الـ SSE للمتصفح **لا يمرر هذه الأحداث كما هي** (CR-08): المستمع يحوّلها إلى DTO لكل بوابة بعد تطبيق الرؤية.
- لا نصوص حساسة في الحمولة ولا في الحالة: المبررات وقوائم السيريال كملفات تبقى في PostgreSQL، وعلى السلسلة الـ hash فقط.

### 2.5 الحتمية والتزامن

- لا `Date.now()`، ولا أرقام عشوائية، ولا ترتيب يعتمد على JavaScript objects: الوقت من المعاملات أو `getTxTimestamp()`، والمعرفات من الـ Gateway، والكتابة بـ `stableStringify`.
- **ممنوع** `getQueryResult` و`getQueryResultWithPagination` و`*WithPagination` في أي دالة كتابة. القراءات المتعددة بـ `getStateByPartialCompositeKey` فقط (يكشف Fabric الـ Phantom Reads عند التحقق).
- كل دالة تذكر **المفاتيح المتنازع عليها**؛ تعارض MVCC يُعامل حسب المعمارية §8.1 (محاولة جديدة بـ txId جديد ونفس `operationId` و`approvedAt`).

### 2.6 سياسة المصادقة

`AND('Org1MSP.peer','Org2MSP.peer')` لكل الدوال [PROVEN في GP1 لمنظمتين]. مع Org3/Org4 يجب ضبط سياسات القناة (المعمارية §6.1 البند 5) [OPEN]. لا نستخدم State-Based Endorsement في V1.

### 2.7 الوقت (افتراض ثقة موثق)

| البند | القرار |
|---|---|
| مصدر الوقت | **الـ Gateway الموثوق** (ساعة خادم api-ops، متزامنة بـ NTP [ASSUMPTION]). يثبّت `approvedAt` و`quotaMonth` في `operations` عند TX1 |
| `getTxTimestamp()` | وقت وضعه مقدم المعاملة في رأس المقترح، **وليس ساعة مستقلة تصادق عليها المنظمات**. هو نفسه لكل الـ endorsers لأنه جزء من المقترح |
| `Date.now()` | **ممنوع** في الـ chaincode: قد يختلف بين الـ endorsers فتفشل المصادقة |
| التحقق الحتمي | يستخدم فقط المدخلات و`getTxTimestamp()`: `quotaMonth = month(approvedAt, Asia/Riyadh)` و`|approvedAt − txTimestamp| ≤ max_clock_skew_s` |
| عبور نهاية الشهر | الإعادة تحمل نفس `approvedAt` و`quotaMonth`، فتُحتسب في الشهر الأصلي ولو عبرت منتصف الليل، ما دامت داخل الحد. خارج الحد ← `StaleOperation` وعملية جديدة بشهر جديد |
| افتراضات حد الانحراف (300 ث) | ساعة الـ Gateway صحيحة تقريبًا؛ المحاولة الأولى والإعادة تحدثان خلال دقائق؛ الحد يمنع التأريخ الرجعي الواسع ولا يمنع التلاعب داخله. مشغّل Org1 قادر على تزييف الوقت داخل الحد، والسجل يحفظ `approvedAt` و`txTimestamp` معًا للتدقيق |
| Asia/Riyadh | مناسب للحصة الشهرية؛ الحساب بجدول إزاحة ثابت (+03:00، بلا توقيت صيفي) لا بمكتبة مناطق زمنية، ليبقى حتميًا |

### 2.8 توحيد الأوضاع السبعة

نفس الأسماء والتعريفات في Baseline V1.2 (4.1)، وDatabase V1.1 (§6.1، أعمدة `supply_requests`)، وهذه الوثيقة (`req~`)، وAPI Design V1 (حقل `quantities`):

| الوضع | التعريف |
|---|---|
| unallocated | معتمد ولم يُخصص له مخزون (Shortfall) |
| reserved | محجوز في المستودع ولم يُصرف |
| in_transit | في شحنة لم يؤكد استلامها |
| disputed | في اختلاف استلام مفتوح (نقص أو تلف) |
| received | مستلم ومقبول |
| settled | مغلق إداريًا، لا يُعد مستلمًا، لا يحرر الحصة |
| cancelled | ملغى رسميًا بعد الاعتماد، يحرر الحصة في شهر الاعتماد |

**approved = مجموع السبعة.** المشتقات للعرض فقط: issued = in_transit + disputed + received؛ outstanding = approved − received − settled − cancelled.

**مسار المشتريات (حسم FR-PR-02/03):** Management تعتمد **الاحتياج** (CC-14)، ثم Procurement تعتمد **الشراء** بإصدار أمر الشراء (CC-15) أو ترفضه (CC-16). الـ Baseline V1.2 صحح صياغة FR-PR-02.

**الإلغاء والتسوية (CR-20):** cancelled من unallocated أو reserved؛ settled من unallocated فقط (أو disputed بعد حسمه).

### 2.9 TxState: غياب Read-Your-Writes في Fabric (CR-06)

في Fabric، `getState` بعد `putState` لنفس المفتاح داخل المعاملة يعيد **القيمة الملتزمة سابقًا**، و`deleteState` لا يُخرج المفتاح من نتيجة `getStateByPartialCompositeKey` في نفس المعاملة. لذلك كل دالة تعمل عبر طبقة واحدة:

| العملية | السلوك |
|---|---|
| `get(key)` | من الكتابات المؤقتة إن وُجدت، وإلا `getState` |
| `put(key, v)` و`delete(key)` | في الذاكرة فقط |
| `range(prefix)` | نتيجة الـ range من Fabric **مدموجة** مع الذاكرة: يُحذف ما حُذف محليًا، ويُضاف ما أُنشئ محليًا، بنفس ترتيب المفتاح |
| `flush()` | `assertInvariants` ثم `putState`/`deleteState` مرة واحدة لكل مفتاح بترتيب المفاتيح، وبناء `changes` |

- لا تستدعي أي دالة `getState` مباشرة.
- **الـ stub في اختبارات الوحدة يحاكي Fabric:** الكتابة لا تظهر لأي قراءة حتى نهاية المعاملة (CT-X15)، حتى لا يخفي الخطأ.
- أمثلة الخطر بلا TxState: CC-10 يحرر حجز الطلب A ثم FIFO يقرأ A بقيمته القديمة فيعيد التخصيص له؛ CC-24 Reissue يضيف `wait` ثم لا يراه التخصيص.

### 2.10 اشتقاق حالة الطلب (CR-04)

`deriveRequestStatus(req)` دالة واحدة تستدعيها كل دالة تغيّر كميات طلب معتمد، ولا تحدد أي دالة الحالة بنفسها. open = unallocated + reserved + in_transit + disputed:

| الشرط | الحالة |
|---|---|
| open = 0 و received = approved | Closed – Fulfilled |
| open = 0 و cancelled = approved | Cancelled |
| open = 0 و settled > 0 | Closed – Settled |
| open = 0 و cancelled > 0 و received > 0 | Closed – Partially Fulfilled |
| open > 0 و received > 0 | Partially Received |
| open > 0 و in_transit + disputed > 0 | In Delivery |
| open > 0 و reserved > 0 و unallocated > 0 | Partially Reserved (+ `awaitingProcurement`) |
| open > 0 و reserved = open | Reserved |
| open > 0 و unallocated = open | Awaiting Procurement |

- `pendingAction = CancellationRequested` حقل منفصل بجانب الحالة (CC-09)، يُمسح في CC-10.
- `assertInvariants` يتحقق أن الحالة المخزنة = المشتقة (CT-X13).

### 2.11 التحقق من السيريال (CR-05)

- **على السلسلة `sid` فقط**: `sid = HMAC-SHA-256(serial_pepper, partId ‖ serialNo)` يحسبه الـ API [ASSUMPTION: المفتاح لدى عمليات الـ API فقط]. الرقم الأصلي في PostgreSQL. HMAC يمنع التخمين من مشغلي الـ peers، ولا يحمي من مشغل الـ API.
- الـ chaincode يتحقق بنفسه في كل دالة تستقبل قوائم: (1) لا تكرار داخل القائمة؛ (2) العدد = الكمية للأصناف المسلسلة، والقائمة ممنوعة لغيرها؛ (3) لا `sid` في المقبول والمرفوض معًا؛ (4) حيازة كل `sid` = **هذه الشحنة** (استلام) أو الموقع بحالة In Stock (إرسال). (1)–(3) ← throw `INVALID_INPUT`؛ (4) ← رفض تجاري.
- الحالات: In Stock، In Transit، Received (في الوحدة)، Rejected (عزل)، Held، Lost، WrittenOff. حل الاختلاف يحدّث الحيازة (CC-24).

### 2.12 سياسة الاستلام الموحدة (CR-03)

| البند | القرار |
|---|---|
| الحالات المسموحة | Delivered، Partially Received، و In Transit كمسار مختصر (`deliveryConfirmedByCarrier = false`). ممنوع من Created وAssigned وPicked Up |
| كميات الشحنة | `awaiting = shipped − accepted − rejected − shortDeclared` |
| كل استلام | `accepted + rejected + shortage ≤ awaiting` |
| لم يصل بعد | الكمية غير المذكورة تبقى `awaiting` (والطلب in_transit بها) |
| نقص نهائي | `shortage > 0` أو `final = true` (الباقي كله نقص) ← اختلاف Shortage |
| حالة الشحنة | Received عند `awaiting = 0`، وإلا Partially Received |

---

## 3. فهرس الدوال

| ID | الدالة | المرحلة | MoSCoW | الدور | يغيّر |
|---|---|---|---|---|---|
| CC-01 | SetPolicy | 01 | M | Management | policy |
| CC-02 | SetConfig | 01 | M | Management | cfg |
| CC-03 | RegisterOpeningStock | 02 | M | Warehouse | stock |
| CC-04 | VoidOperation | 01 | M | Reconciler | op |
| CC-05 | SubmitRequest | 01 | M | Requester | req |
| CC-06 | ApproveRequest | 01 | M | Management | req، quota، stock، appseq، wait، pn |
| CC-07 | RejectRequest | 01 | M | Management | req |
| CC-08 | CancelRequest | 01 | M | Requester | req |
| CC-09 | RequestCancellation | 01 | M | Requester | req |
| CC-10 | DecideCancellation | 01 | M | Management | req، quota، stock، wait |
| CC-11 | DispatchShipment | 02 | M | Warehouse | req، stock، shp، ser |
| CC-12 | ContinueAllocation | 02 | M | Warehouse | req، stock، wait |
| CC-13 | RaisePurchaseNeed | 03 | M | Warehouse | pn |
| CC-14 | DecidePurchaseNeed | 03 | M | Management | pn |
| CC-15 | IssuePurchaseOrder | 03 | M | Procurement | po، pn |
| CC-16 | RejectPurchase | 03 | M | Procurement | pn |
| CC-17 | RespondToPurchaseOrder | 03 | M | Supplier | po |
| CC-18 | ShipPurchaseOrder | 03 | M | Supplier | po، shp، ser |
| CC-19 | AssignCarrier | 04 | M | Warehouse | shp |
| CC-20 | RespondToAssignment | 04 | M | Delivery | shp |
| CC-21 | RecordTransport | 04 | M | Delivery | shp |
| CC-22 | ReceiveSupply | 04 | M | Warehouse | shp، rcv، po، stock، ser، dsc، req، wait |
| CC-23 | ConfirmReceipt | 04 | M | Receiver | shp، rcv، req، stock، ser، dsc |
| CC-24 | ResolveDiscrepancy | 04 | M | Management | dsc، req، wait |
| CC-25 | SettleQuantity | 04 | S | Management | req |
| CC-R1..R5 | GetObject، GetOperation، VerifyObject، GetHistory، QueryRecords | — | M | حسب الرؤية | — |
| — | AdjustStock / ApproveAdjustment (FR-IN-08) | — | C | Warehouse / Management | stock |

المرحلة 05 (AI) **بلا دالة chaincode**: خدمة التنبؤ لا تكتب على السلسلة (BR-14). hash سجل التنبؤ يُكتب ضمن `RaisePurchaseNeed` عندما يحوّل Warehouse التنبيه إلى احتياج (FR-AI-05).

---

## 4. مواصفات الدوال

الحقول لكل دالة: **الدور** · **المدخلات** · **الشروط** · **المفاتيح** (R قراءة، W كتابة) · **الثوابت** · **منع التكرار** · **الانتقال** · **الحدث والرفض** · **التزامن** · **اختبارات القبول** · **التتبع**. منع التكرار في كل الدوال هو `op~operationId` (§2.3)، ويُذكر فقط ما يزيد عليه.

### المرحلة 01 — Request & Approval

#### CC-01 SetPolicy
- **الدور:** Org1 / Management.
- **المدخلات:** `unitId`، `partId`، `authorized` (bool)، `monthlyQuota` (عدد صحيح ≥ 0)، `validFrom`، `validTo?` (تاريخ؛ validTo ≥ validFrom).
- **الشروط:** الوحدة والصنف بصيغة صحيحة. لا يوجد شرط حالة.
- **المفاتيح:** R `op`، `policy~unit~part` · W `policy~unit~part`.
- **الثوابت:** monthlyQuota ≥ 0. لا يغيّر الاعتمادات السابقة (يسري على اللاحق).
- **الانتقال:** إنشاء أو استبدال السياسة.
- **الحدث والرفض:** `PolicySet`. لا رفض تجاري متوقع.
- **التزامن:** يتعارض مع `ApproveRequest` لنفس الوحدة والصنف (يقرأ `policy`)؛ الاعتماد يُعاد على السياسة الجديدة.
- **اختبارات:** CT-01-1 Warehouse يحاول ← throw بلا سجل · CT-01-2 خفض الحصة بعد اعتماد لا يغيّر `quota.approved` · CT-01-3 quota سالب ← throw.
- **التتبع:** FR-RQ-03، FR-RQ-13، BR-01، BR-02.

#### CC-02 SetConfig
- **الدور:** Org1 / Management.
- **المدخلات:** `key` من قائمة مغلقة (`max_clock_skew_s`، `max_allocations_per_tx`، `warehouse_id`)، `value` بنوعه ونطاقه.
- **المفاتيح:** W `cfg~key`.
- **الحدث:** `ConfigSet`. مفتاح خارج القائمة ← throw.
- **التزامن:** كل دالة تقرأ الإعداد تتعارض معه؛ نادر.
- **اختبارات:** CT-02-1 مفتاح غير معروف ← throw · CT-02-2 `max_allocations_per_tx = 0` ← throw.
- **التتبع:** FR-RQ-13 (Synthetic Policies).

#### CC-03 RegisterOpeningStock
- **الدور:** Org1 / Warehouse.
- **المدخلات:** `partId`، `locationId`، `onHand` ≥ 0، `sids[]?` للأصناف المسلسلة (طولها = onHand، §2.11)، `sourceHash`.
- **الشروط:** `stock~part~loc` غير موجود (مرة واحدة فقط لكل صنف وموقع). السيريال غير موجود مسبقًا.
- **المفاتيح:** R `stock`، `ser` · W `stock` (shortfall = 0، onOrder = 0)، `ser~part~sid` (custody = الموقع، In Stock).
- **الثوابت:** INV-5، INV-9a.
- **الانتقال:** إنشاء الرصيد الافتتاحي.
- **الحدث والرفض:** `OpeningStockRegistered` · `OperationRejected` (`StockAlreadyInitialized`، `SerialExists`).
- **اختبارات:** CT-03-1 مرة ثانية لنفس الصنف ← رفض مسجل · CT-03-2 عدد السيريال ≠ onHand ← throw.
- **التتبع:** FR-IN-06، البيانات الاصطناعية للعرض.

#### CC-04 VoidOperation
- **الدور:** Org1 / Reconciler (هوية نظام؛ تُطلق من بوابة العمليات بقرار Management بعد `needs_reconciliation`). Admin لا يطلقها.
- **المدخلات:** `targetOperationId`، `targetOpType`، `targetScope`، `targetPayloadHash` (من سجل `operations` للعملية الأصلية)، `reasonHash`، و`operationId` خاص بعملية الإبطال نفسها.
- **الشروط:** `op~targetOperationId` **غير موجود**. لا تُبطل عملية لها نتيجة (Committed أو Rejected) أبدًا.
- **المفاتيح:** R `op~voidOperationId`، **`op~targetOperationId`** · W `op~targetOperationId = {outcome: Voided, opType, scope, payloadHash, txId}`، و`op~voidOperationId`.
- **لماذا تنتج نتيجة معتمدة واحدة:** المحاولة الأصلية والإبطال **كلاهما يقرأ ويكتب نفس المفتاح `op~targetOperationId`** (§2.3 البند 3 والبند 7). Fabric يتحقق عند الـ commit أن نسخة المفتاح المقروءة لم تتغير (MVCC):

| الترتيب | النتيجة |
|---|---|
| الأصلية تلتزم أولًا | تُنفذ العملية. الإبطال يصبح invalid (MVCC)، أو إن أُعيد يُرفض `OperationAlreadyResolved` ويحمل النتيجة، فيطبقها الـ Gateway |
| الإبطال يلتزم أولًا | تُغلق إمكانية التنفيذ. الأصلية إن وصلت تصبح invalid (MVCC)، وإن أُعيد إرسالها تُرمى `OPERATION_VOIDED` |
| في نفس البلوك | أول معاملة في ترتيب البلوك تلتزم، والثانية invalid |

- **الـ hold:** لا يُحرر إلا بعد **تأكيد commit** إحدى المعاملتين: إبطال ملتزم ← يُحرر؛ أصلية ملتزمة ← يُستبدل بالنتيجة.
- **الحدث والرفض:** `OperationVoided` · `OperationRejected` (`OperationAlreadyResolved`).
- **اختبارات:** CT-04-1 إبطال يلتزم ثم وصول الأصلية ← invalid ولا تغيير · CT-04-2 الأصلية تلتزم ثم الإبطال ← رفض يحمل النتيجة، والعملية تبقى منفذة · CT-04-3 الاثنتان في نفس البلوك ← نتيجة واحدة فقط valid · CT-04-4 إعادة إرسال الأصلية بعد الإبطال ← `OPERATION_VOIDED`.
- **التتبع:** FR-BC-02، NFR-02، Database V1.1 §9.1.

#### CC-05 SubmitRequest
- **الدور:** Org2 / Requester، ونطاق `wq.unit` = الوحدة الطالبة.
- **المدخلات:** `requestId`، `requestGroupId?`، `partId`، `requestedQty` > 0، `priority`، `reasonCode`، `reasonHash`.
- **الشروط:** `req~requestId` غير موجود. `policy~unit~part` موجود و`authorized` وتاريخ اليوم داخل السريان (BR-01). وجود `reasonHash` (BR-03؛ طول النص 15 حرفًا يُفحص في الـ API).
- **المفاتيح:** R `op`، `req`، `policy` · W `req` (Submitted).
- **الثوابت:** requestedQty > 0.
- **منع التكرار:** + `requestId` فريد.
- **الانتقال:** — ← Submitted.
- **الحدث والرفض:** `RequestSubmitted` · `OperationRejected` (`ItemNotAuthorized`، `PolicyExpired`، `RequestExists`).
- **التزامن:** لا مفتاح مشترك ساخن (`policy` يُقرأ فقط).
- **اختبارات:** CT-05-1 صنف غير مصرح ← رفض مسجل والطلب غير موجود · CT-05-2 Requester من وحدة أخرى يرفع باسم وحدة غيره ← رفض مسجل (`ScopeMismatch`) · CT-05-3 نفس `requestId` مرتين بـ operationId مختلف ← رفض `RequestExists`.
- **التتبع:** FR-RQ-01..03، BR-01، BR-03، FR-SC-04.

#### CC-06 ApproveRequest
- **الدور:** Org1 / Management.
- **المدخلات:** `requestId`، `approvedQty` (1..requested)، `reductionReasonHash?` (إلزامي إن approved < requested)، `approvedAt`، `quotaMonth`، `repeatWarningRequired` (bool، يقيّمه الـ API وقت الاعتماد)، `repeatWarningAcknowledged` (bool)، `repeatWarningReasonHash?`، `shortfallNeedId?` (معرّف احتياج الشراء إن وُجد عجز). **الاتساق (CR-12):** `required ⇒ acknowledged ∧ reasonHash`، وإلا throw `INVALID_INPUT`.
- **الشروط:** الحالة Submitted · `approverActor ≠ requesterActor` (BR-06) · السياسة ما زالت مصرحة · **الوقت** (§2.3 البند 4) · **الحصة:** `quota.approved − quota.released + approvedQty ≤ policy.monthlyQuota` (BR-02).
- **المفاتيح:** R `op`، `req`، `policy`، `quota~unit~part~month`، `stock~part~WH`، `appseq~part~WH`، `wait~part~WH` (range، أول مفتاح فقط) · W `req`، `quota`، `stock`، `appseq`، `wait~part~WH~seq~req` (إن بقي unallocated)، `pn~needId` (إن بقي unallocated).
- **المنطق:** `seq = appseq.next++`. إن **لا يوجد منتظرون** لنفس الصنف والمستودع: `reserve = min(approvedQty, onHand − reserved)`؛ وإلا `reserve = 0` (لا يتجاوز الطلب الجديد من ينتظر قبله، FIFO). `unallocated = approvedQty − reserve`. إن unallocated > 0: مفتاح `wait`، و`stock.shortfall += unallocated`، واحتياج شراء `pn` بمصدر shortfall وكمية unallocated (FR-IN-03). الحالة من `deriveRequestStatus`.
- **الثوابت:** INV-1، INV-2، INV-5؛ `quota.approved` يزيد بـ approvedQty ذريًا.
- **الانتقال:** Submitted ← Reserved (reserve = approved) أو Awaiting Procurement (reserve < approved). Requested وApproved محفوظان منفصلين (FR-RQ-10).
- **الحدث والرفض:** `RequestApproved` · `OperationRejected` (`SelfApproval`، `QuotaExceeded` مع المتبقي، `InvalidState`، `StaleOperation`، `ItemNotAuthorized`).
- **التزامن:** المفاتيح الساخنة `stock~part~WH` و`appseq~part~WH` و`quota~unit~part~month`. اعتمادان متزامنان لنفس الصنف: واحد يلتزم، والآخر invalid بـ MVCC، فيعاد بنفس `operationId` و`approvedAt` على الحالة الجديدة.
- **اختبارات:** CT-06-7 تحذير مطلوب بلا إقرار ← throw بلا سجل · CT-06-1 Available = 10 وطلبان بـ 10 متزامنان ← واحد Reserved 10 والآخر بعد الإعادة Awaiting Procurement مع unallocated 10، وΣ reserved = 10 · CT-06-2 الحصة 50 والمعتمد 45 واعتماد 10 ← رفض `QuotaExceeded` بالمتبقي 5 · CT-06-3 الرافع نفسه يعتمد ← رفض `SelfApproval` مسجل · CT-06-4 إعادة محاولة بعد منتصف ليل آخر الشهر داخل حد الانحراف ← تُحتسب في الشهر الأصلي · CT-06-5 `approvedAt` أقدم من حد الانحراف ← `StaleOperation` · CT-06-6 وجود منتظر أقدم ومتاح > 0 ← الطلب الجديد لا يحجز ويُصدر `AllocationPending`.
- **التتبع:** FR-RQ-04، 06، 08، 09، 10، FR-IN-01..03، BR-02، BR-05، BR-06، BR-07، BR-15.

#### CC-07 RejectRequest
- **الدور:** Org1 / Management.
- **المدخلات:** `requestId`، `decisionHash` (السبب إلزامي).
- **الشروط:** الحالة Submitted · `actor ≠ requesterActor`.
- **المفاتيح:** R `op`، `req` · W `req`.
- **الثوابت:** لا يمس الحصة ولا المخزون.
- **الانتقال:** Submitted ← Rejected (نهائية).
- **الحدث والرفض:** `RequestRejected` · `OperationRejected` (`InvalidState`، `SelfApproval`).
- **التزامن:** يتعارض مع Approve/Cancel لنفس الطلب على `req`.
- **اختبارات:** CT-07-1 رفض بلا سبب ← throw · CT-07-2 اعتماد ورفض متزامنان ← واحد فقط يلتزم.
- **التتبع:** FR-RQ-08، BR-06.

#### CC-08 CancelRequest
- **الدور:** Org2 / Requester، ونفس الوحدة.
- **المدخلات:** `requestId`، `reasonHash`.
- **الشروط:** الحالة Submitted.
- **المفاتيح:** R `op`، `req` · W `req`.
- **الانتقال:** Submitted ← Cancelled. لا حصة ولا مخزون.
- **الحدث والرفض:** `RequestCancelled` · `OperationRejected` (`InvalidState`: بعد الاعتماد يلزم CC-09).
- **اختبارات:** CT-08-1 إلغاء بعد الاعتماد ← رفض مسجل · CT-08-2 وحدة أخرى ← رفض `ScopeMismatch`.
- **التتبع:** FR-RQ-11، BR-12.

#### CC-09 RequestCancellation
- **الدور:** Org2 / Requester، ونفس الوحدة.
- **المدخلات:** `requestId`، `qty` > 0، `reasonHash`.
- **الشروط:** الحالة معتمدة وغير مغلقة · `qty ≤ unallocated + reserved` (المصروف لا يُلغى، BR-12) · لا طلب إلغاء مفتوح.
- **المفاتيح:** R `op`، `req` · W `req` (`cancelRequest = {qty, actor, hash}`).
- **الانتقال:** الحالة لا تتغير؛ `pendingAction = CancellationRequested` مع الكمية (CR-04). أثناءه يُمنع صرف الكمية المطلوب إلغاؤها فقط (CC-11).
- **الحدث والرفض:** `CancellationRequested` · `OperationRejected` (`QtyExceedsCancellable`، `PendingCancellation`).
- **اختبارات:** CT-09-1 إلغاء كمية قيد النقل ← رفض · CT-09-2 طلبا إلغاء متتاليان ← الثاني رفض.
- **التتبع:** FR-RQ-11، BR-12.

#### CC-10 DecideCancellation
- **الدور:** Org1 / Management، و`actor ≠ requesterActor`.
- **المدخلات:** `requestId`، `approve` (bool)، `decisionHash`.
- **الشروط:** `pendingAction = CancellationRequested` · عند الموافقة: الكمية ما زالت ≤ unallocated + reserved (قد تكون تغيرت بصرف بعد الطلب).
- **المفاتيح:** R `op`، `req`، `quota~unit~part~quotaMonth`، `stock~part~WH`، `wait~part~WH~seq~req`، `wait~part~WH` (range للتخصيص) · W `req`، `quota`، `stock`، `wait`، وطلبات أخرى منتظرة (`req`، `wait`) عند التخصيص.
- **المنطق:** الإلغاء يأخذ من unallocated أولًا (`stock.shortfall −=`، وحذف `wait` إن صار صفرًا) ثم reserved. ما أُخذ من reserved يُخفض `stock.reserved` ثم **يُخصص FIFO للمنتظرين** عبر TxState (§2.9)، فلا يرى التخصيص الطلب الملغى بقيمته القديمة. `quota[quotaMonth].released += qty` (BR-16، الشهر الأصلي).
- **الثوابت:** INV-2، INV-4 (cancelled من unallocated أو reserved فقط)، INV-5.
- **الانتقال:** يُمسح `pendingAction`؛ الحالة من `deriveRequestStatus` (منها Cancelled أو Closed – Partially Fulfilled).
- **الحدث والرفض:** `CancellationDecided` (أو `AllocationPending` ضمن الحمولة) · `OperationRejected` (`QtyExceedsCancellable`، `SelfApproval`).
- **التزامن:** `stock~part~WH` ساخن، ونطاق `wait` (Phantom). يتعارض مع ApproveRequest وReceiveSupply لنفس الصنف.
- **اختبارات:** CT-10-1 اعتماد 30 في يناير وإلغاء 10 في فبراير ← `quota[2027-01].released = 10` ولا يتغير فبراير · CT-10-2 إلغاء 5 محجوزة مع منتظر أقدم ← المنتظر يحصل على 5 في نفس المعاملة · CT-10-3 صرف بين الطلب والقرار ← رفض `QtyExceedsCancellable` · CT-10-4 اعتماد 100، استلام 80، إلغاء 20 ← Closed – Partially Fulfilled و`released` +20 · CT-10-5 الطلب A (reserved 5، unallocated 5) ومنتظر B أقدم: إلغاء 10 من A ← B يأخذ الخمسة، وA لا شيء.
- **التتبع:** FR-RQ-11، BR-12، BR-16، FR-IN-05.

### المرحلة 02 — Inventory & Fulfilment

#### CC-11 DispatchShipment
- **الدور:** Org1 / Warehouse.
- **المدخلات:** `shipmentId`، `requestId`، `qty` > 0، `sids[]?` (للمسلسل، §2.11)، `serialListHash?`، `carrierId?`.
- **الشروط:** الطلب غير مغلق · `qty ≤ req.reserved − pendingCancelQty` (صرف جزئي متعدد مسموح، FR-IN-04، FR-RQ-06) · كل سيريال: حيازته = المستودع وحالته In Stock (INV-9b) · `shp~shipmentId` غير موجود.
- **المفاتيح:** R `op`، `req`، `stock~part~WH`، `ser~part~sid` لكل سيريال · W `req` (reserved −qty، in_transit +qty)، `stock` (onHand −qty، reserved −qty)، `shp` (outbound، Created أو Assigned)، `ser` (custody = الشحنة، In Transit).
- **الثوابت:** INV-2، INV-3، INV-5، INV-8 (Outbound)، INV-9a/b.
- **منع التكرار:** + `shipmentId` فريد.
- **الانتقال:** الطلب ← In Delivery. الشحنة: — ← Created (أو Assigned إن أُعطي ناقل).
- **الحدث والرفض:** `ShipmentDispatched` · `OperationRejected` (`QtyExceedsReserved`، `SerialNotInStock`، `InvalidState`).
- **التزامن:** `stock~part~WH` ساخن (مع الاعتماد والاستلام)، و`req`.
- **اختبارات:** CT-11-1 صرف 30 من محجوز 25 ← رفض · CT-11-2 صرف 10 من 25 ← reserved 15، in_transit 10، onHand −10 · CT-11-3 سيريال موجود في شحنة أخرى ← رفض `SerialNotInStock` · CT-11-4 صرفان 10 و15 من محجوز 25 ← مقبولان؛ إعادة الأول بنفس المعرف ← replay.
- **التتبع:** FR-IN-04، FR-IN-06، FR-DL-01، BR-11.

#### CC-12 ContinueAllocation
- **الدور:** Org1 / Warehouse (أو آليًا من الـ Gateway بعد حدث `AllocationPending`).
- **المدخلات:** `partId`، `locationId`.
- **الشروط:** Available > 0 ويوجد منتظرون.
- **المفاتيح:** R `op`، `stock`، `wait~part~loc` (range)، `req` لكل منتظر · W `stock`، `req`، `wait`.
- **المنطق:** نفس خوارزمية التخصيص (§5) حتى `max_allocations_per_tx`، و`stock.shortfall` ينقص بما خُصص.
- **الثوابت:** INV-2، INV-5، INV-10.
- **الحدث والرفض:** `AllocationContinued` (+ `pending: true` إن بقي) · `OperationRejected` (`NothingToAllocate`).
- **التزامن:** نطاق `wait` و`stock`؛ ApproveRequest جديد يضيف مفتاح `wait` في النطاق فيُبطل التخصيص المتزامن (Phantom) ويعاد.
- **اختبارات:** CT-12-1 30 منتظرًا و`max = 25` ← دفعتان بنفس ترتيب `seq` · CT-12-2 اعتماد متزامن مع التخصيص ← واحد يلتزم والآخر يعاد، والترتيب محفوظ.
- **التتبع:** FR-IN-05، BR-08.

### المرحلة 03 — Procurement & Supplier

#### CC-13 RaisePurchaseNeed
- **الدور:** Org1 / Warehouse (المصدر الآلي shortfall يُنشأ داخل CC-06).
- **المدخلات:** `needId`، `partId`، `qty` > 0، `source` (forecast أو manual)، `alertId?` + `forecastRunId?` + `forecastHash?` (إلزامية إن forecast)، `reasonHash`.
- **الشروط:** `pn~needId` غير موجود · إن forecast: `pnsrc~alertId` غير موجود (CR-16).
- **المفاتيح:** R `op`، `pn`، `pnsrc` · W `pn` (Raised، raisedBy)، `pnsrc~alertId`.
- **الانتقال:** — ← Raised.
- **الحدث والرفض:** `PurchaseNeedRaised` · `OperationRejected` (`NeedExists`، `ForecastHashMissing`، `AlertAlreadyConverted`).
- **اختبارات:** CT-13-1 مصدر forecast بلا hash ← رفض · CT-13-2 Procurement يرفع ← throw (دور) · CT-13-3 نفس التنبيه بمعرفي عملية مختلفين ← الثاني رفض `AlertAlreadyConverted`، واحتياج واحد.
- **التتبع:** FR-PR-01، FR-AI-04، FR-AI-05، BR-14.

#### CC-14 DecidePurchaseNeed
- **الدور:** Org1 / Management، و`actor ≠ raisedBy` (والدور يمنع Warehouse). **F-03 (DBC-33):** احتياج العجز الآلي المنشأ بعد الترقية يحمل `raisedBy = system` و`triggeredBy` و`sourceOperationId` يكتبها الـ chaincode وحده في CC-06 وCC-24 Reissue؛ ويكتب في نفس المعاملة `pnorig~operationId = {needId, requestId, fn, txId}`. لا مقارنة مع الرافع، بشرط أن تثبت النسبة: `op~sourceOperationId` ملتزمة من نوع المصدر بنفس المنفذ، و`pnorig~` يسمي هذا الاحتياج وطلبه ومعاملتها، و`tx~` المعاملة عن نفس الطلب، و`req~.shortfallNeedIds` يذكره؛ وإلا `INVALID_ATTRIBUTION`. الاحتياج اليدوي والمتنبأ به والعجز القديم: القاعدة كما هي.
- **المدخلات:** `needId`، `approve`، `decisionHash`.
- **الشروط:** الحالة Raised.
- **المفاتيح:** R `op`، `pn` · W `pn`.
- **الانتقال:** Raised ← Approved أو Rejected.
- **الحدث والرفض:** `PurchaseNeedDecided` · `OperationRejected` (`SelfApproval`، `InvalidState`، `INVALID_ATTRIBUTION`).
- **اختبارات:** CT-14-1 نفس الحساب يرفع ويعتمد ← رفض مسجل · CT-14-2 Warehouse يعتمد ← throw.
- **التتبع:** FR-PR-02، FR-PR-03، Baseline 5.1.

#### CC-15 IssuePurchaseOrder
- **الدور:** Org1 / Procurement (هذا هو **اعتماد الشراء**، FR-PR-03). **F-03 (FDP-08):** `actor ≠ pn.decidedBy` لكل احتياج مرتبط، قديمًا كان أو جديدًا؛ احتياج واحد مخالف يرفض الأمر كله (`SOD_VIOLATION` مع `needId`)، و`decidedBy` غائب أو بغير صيغة المعرّف أو `system` ← `INVALID_ATTRIBUTION`.
- **المدخلات:** `poId`، `supplierId`، `partId`، `needs[] = {needId, qty}`، `expectedDate`.
- **الشروط:** كل احتياج Approved ولنفس الصنف وغير مرتبط بأمر آخر (BR-09) · `qty ≤ pn.qty − pn.orderedQty − pn.closedQty` · `ordered = Σ qty` · **إعادة التقييم (CR-01):** لمجموع الاحتياجات التي مصدرها `shortfall`: `Σ qty ≤ max(0, stock.shortfall − stock.onOrder)`؛ وإلا رفض `NeedNoLongerRequired` بالتغطية المتاحة. احتياجات `forecast` و`manual` غير مقيدة بالعجز.
- **المفاتيح:** R `op`، `po`، `pn` لكل احتياج، `stock~part~WH` · W `po` (Issued)، `pn` (Ordered، `orderedQty`، poId)، `stock.onOrder += ordered`.
- **أمر صادر لا يُلغى تلقائيًا** إن زال العجز لاحقًا: يبقى التزام توريد، وما يُستلم منه يذهب إلى Available.
- **الثوابت:** INV-7 (ordered > 0، shipped = received = 0).
- **منع التكرار:** + `poId` فريد، والاحتياج في أمر واحد فقط.
- **الحدث والرفض:** `PurchaseOrderIssued` · `OperationRejected` (`NeedNotApproved`، `NeedAlreadyOrdered`، `PartMismatch`، `NeedNoLongerRequired`، `SOD_VIOLATION`، `INVALID_ATTRIBUTION`).
- **التزامن:** `pn` لكل احتياج، و`stock~part~WH` (يتعارض مع الاعتماد والاستلام لنفس الصنف؛ الإصدار نادر).
- **اختبارات:** CT-15-1 احتياج Raised غير معتمد ← رفض `NeedNotApproved` · CT-15-2 نفس الاحتياج في أمرين ← الثاني رفض · CT-15-3 عجز 40 واحتياج 40، ثم غُطي العجز بإلغاء، ثم الإصدار ← رفض `NeedNoLongerRequired` بلا تغيير · CT-15-4 احتياجان بـ 40 لنفس عجز 40 ← الأول يمر، الثاني يُرفض · CT-15-5 أمر صادر ثم زال العجز ← الأمر Issued و`onOrder` كما هو.
- **التتبع:** FR-PR-02..04، BR-09.

#### CC-16 RejectPurchase
- **الدور:** Org1 / Procurement.
- **المدخلات:** `needId`، `decisionHash`.
- **المدخلات:** + `reason` (`Rejected` أو `Covered`).
- **الشروط:** الحالة Approved (أو Approved بكمية متبقية بعد CloseShort).
- **المفاتيح:** W `pn` (Purchase Rejected، أو **Closed – Covered** إن لم يعد العجز موجودًا، CR-01).
- **الحدث والرفض:** `PurchaseRejected` · `OperationRejected` (`InvalidState`).
- **ملاحظة:** الطلبات المرتبطة تبقى unallocated وتنتظر FIFO؛ القرار يظهر لـ Management لتقرر التسوية أو احتياجًا جديدًا.
- **اختبارات:** CT-16-1 رفض احتياج مُصدر له أمر ← رفض.
- **التتبع:** FR-PR-02، FR-PR-03.

#### CC-17 RespondToPurchaseOrder
- **الدور:** Org3 / Supplier، و`wq.supplier = po.supplierId`.
- **المدخلات:** `poId`، `accept`، `expectedDate?` (عند القبول)، `declineReasonHash?` (عند الرفض).
- **الشروط:** الحالة Issued.
- **المفاتيح:** R `op`، `po` · W `po`.
- **الانتقال:** Issued ← Accepted أو Declined. عند الرفض: الاحتياجات تعود Approved (`pn` W) لإصدار أمر لمورد آخر.
- **الحدث والرفض:** `PurchaseOrderResponded` · `OperationRejected` (`ScopeMismatch`، `InvalidState`).
- **تغيير في العقد 1.3 (WA-16):** القبول لا يغيّر التاريخ (`DateNotApproved`). تاريخ آخر يمر عبر CC-26 ProposeDeliveryDate (المورد) ثم CC-27 DecideDeliveryDate (Procurement). انظر `handover/WA16_DELIVERY_DATE_CHANGE.md`.
- **إضافة على main، 2 يناير 2027 (WA-13):** أمر لم يرد عليه المورد، أو قبله ومر تاريخه ولم يُشحن، تسحب المشتريات كميته غير المشحونة عبر CC-28 WithdrawPurchaseOrder. والشحنة التي قبلها ناقل ولم يأخذها يسحبها المستودع عبر CC-29 ReleaseCarrier (WA-14). انظر `docs/knowledge-base/02-business-logic.md`.
- **اختبارات:** CT-17-1 مورد آخر يقبل ← رفض `ScopeMismatch` · CT-17-2 رفض ← الاحتياج Approved مجددًا.
- **التتبع:** FR-PR-05، FR-PR-08.

#### CC-18 ShipPurchaseOrder
- **الدور:** Org3 / Supplier، ونفس المورد.
- **المدخلات:** `poId`، `shipmentId`، `qty` > 0، `sids[]?` (§2.11)، `serialListHash?`.
- **الشروط:** الحالة Accepted أو Partially Shipped · `shipped + qty ≤ ordered` (`shipped` ينقص عند Replace في CC-24، فتُفتح كمية للتعويض) · كل سيريال **غير موجود** بحيازة أخرى (INV-9d)؛ الموجود ← يُعلّم Duplicate serial ولا يُنشأ.
- **المفاتيح:** R `op`، `po`، `ser` لكل سيريال · W `po` (shipped +qty)، `shp` (inbound، Created)، `ser` (custody = الشحنة، In Transit).
- **الثوابت:** INV-7، INV-9a/d.
- **الانتقال:** PO ← Partially Shipped أو Shipped.
- **الحدث والرفض:** `SupplierShipped` · `OperationRejected` (`QtyExceedsOrdered`، `DuplicateSerial`، `ScopeMismatch`).
- **اختبارات:** CT-18-1 شحن أكثر من المطلوب ← رفض · CT-18-2 سيريال موجود في المستودع ← رفض `DuplicateSerial`.
- **التتبع:** FR-PR-06، BR-11، DD-05.

### المرحلة 04 — Delivery & Receipt

#### CC-19 AssignCarrier
- **الدور:** Org1 / Warehouse.
- **المدخلات:** `shipmentId`، `carrierId`.
- **الشروط:** الشحنة Created، أو Assigned وقد رفضها الناقل السابق.
- **المفاتيح:** W `shp` (Assigned، carrierId).
- **الحدث والرفض:** `CarrierAssigned` · `OperationRejected` (`InvalidState`).
- **اختبارات:** CT-19-1 إسناد شحنة Picked Up ← رفض.
- **التتبع:** FR-DL-01، FR-DL-02.

#### CC-20 RespondToAssignment
- **الدور:** Org4 / Delivery، و`wq.carrier = shp.carrierId`.
- **المدخلات:** `shipmentId`، `accept`، `reasonHash?`.
- **الشروط:** الحالة Assigned وغير مقبولة بعد.
- **المفاتيح:** W `shp`.
- **الانتقال:** قبول ← Assigned (accepted)؛ رفض ← Created (بلا ناقل).
- **الحدث والرفض:** `AssignmentResponded` · `OperationRejected` (`ScopeMismatch`).
- **اختبارات:** CT-20-1 ناقل آخر يقبل ← رفض.
- **التتبع:** FR-DL-02.

#### CC-21 RecordTransport
- **الدور:** Org4 / Delivery، ونفس الناقل.
- **المدخلات:** `shipmentId`، `event` (PickedUp، InTransit، Delivered، Issue)، `noteHash?`.
- **الشروط:** الانتقال مسموح: Assigned(accepted) ← Picked Up ← In Transit ← Delivered؛ Issue ملاحظة لا تغيّر الحالة.
- **المفاتيح:** W `shp`.
- **الثوابت:** **Delivered لا يغيّر أي كمية** (FR-DL-05): الاستلام يؤكده المستلم فقط.
- **الحدث والرفض:** `TransportRecorded` · `OperationRejected` (`InvalidTransition`، `ScopeMismatch`).
- **اختبارات:** CT-21-1 Delivered قبل Picked Up ← رفض · CT-21-2 Delivered لا يغيّر `received` ولا `stock`.
- **التتبع:** FR-DL-03..05.

#### CC-22 ReceiveSupply (inbound في المستودع)
- **الدور:** Org1 / Warehouse (المورد لا يستلم شحنته بالدور، Baseline 5.1).
- **المدخلات:** `shipmentId`، `receiptNo`، `acceptedQty` ≥ 0، `rejectedQty` ≥ 0، `shortageQty` ≥ 0، `final` (bool)، `acceptedSids[]?`، `rejectedSids[] = {sid, reasonHash}?`، `discrepancies[]?`.
- **الشروط:** الشحنة inbound وحالتها حسب §2.12 (Delivered، Partially Received، أو In Transit مختصر؛ **لا** Picked Up) · `rcv~shipmentId~receiptNo` غير موجود · `accepted + rejected + shortage ≤ awaiting` (INV-6؛ الزيادة Excess ← رفض) · تحقق السيريال §2.11.
- **المفاتيح:** R `op`، `shp`، `rcv`، `po`، `stock~part~WH`، `ser` لكل سيريال، `wait~part~WH` (range)، `req` لكل منتظر يُخصص له · W `rcv`، `shp`، `po` (received +accepted)، `stock` (onHand +accepted، quarantined +rejected)، `ser` (In Stock أو Rejected)، `dsc`، `req` و`wait` للمخصص لهم.
- **المنطق:** onHand +accepted، `onOrder −= accepted`، `po.accepted +=`. المرفوض ← `quarantined` +rejected و`po.rejected +=`، والنقص المعلن (`shortage` أو `final`) ← `po.shortDeclared +=`؛ كلاهما **اختلاف وارد** (`dsc.direction = inbound`، `poId`، بلا `requestId`، CR-02). ثم تخصيص FIFO (§5) عبر TxState حتى `max_allocations_per_tx`، و`shortfall` ينقص بما خُصص.
- **الثوابت:** INV-5، INV-6، INV-7، INV-8 (Inbound)، INV-9a/c، INV-10.
- **منع التكرار:** + `rcv~shipmentId~receiptNo`، والسيريال لا يُستلم مرتين في الشحنة نفسها.
- **الانتقال:** الشحنة ← Received عند `awaiting = 0`، وإلا Partially Received. PO ← **Closed** عند `accepted + shortClosed = ordered` ولا شحنة أو اختلاف مفتوح عليه.
- **الحدث والرفض:** `SupplyReceived` (+ `pending: true` إن بقي تخصيص) · `OperationRejected` (`ExcessQty`، `SerialNotInShipment`، `ReceiptExists`).
- **التزامن:** `stock~part~WH` ساخن، ونطاق `wait`، و`req` لكل منتظر.
- **اختبارات:** CT-22-1 قبول 40 ورفض 5 ← onHand +40، quarantined +5، وAvailable لا يشمل الـ 5 · CT-22-2 ثلاثة منتظرين (seq 1، 2، 3) بعجز 20، 10، 30 واستلام 25 ← 20 للأول، 5 للثاني، 0 للثالث · CT-22-3 نفس السيريال مرتين في نفس الشحنة ← رفض · CT-22-4 تخصيص قبل الاستلام (أمر شراء فقط) ← لا يحدث (INV-10) · CT-22-5 استلام وارد من Picked Up ← رفض `InvalidState` · CT-22-6 ordered 100، accepted 95، rejected 5 ← الأمر مفتوح واختلاف وارد Damaged بـ 5.
- **التتبع:** FR-PR-07، FR-IN-05، FR-IN-06، FR-DL-06..08، BR-08، BR-10، BR-11.

#### CC-23 ConfirmReceipt (outbound في الوحدة)
- **الدور:** Org2 / Receiver، و`wq.unit = req.unit`. المرسل (Warehouse) والناقل لا يستلمان بالدور والمنظمة.
- **المدخلات:** `shipmentId`، `receiptNo`، `acceptedQty`، `rejectedQty` (تالف)، `shortageQty`، `final` (bool)، `acceptedSids[]?`، `heldSids[]?`، `presentedUnknownSids[]?` (سيريال قدمه المستلم ولا ينتمي للشحنة)، `discrepancies[]`.
- **الشروط:** الشحنة outbound وحالتها حسب §2.12 (Delivered، **Partially Received**، أو In Transit مختصر [ASSUMPTION]) · `accepted + rejected + shortage ≤ awaiting` · تحقق السيريال §2.11.
- **السيريال غير المطابق (CR-24):** إن وردت `sid` غير منتمية للشحنة **ضمن المقبول** ← رفض تجاري `SerialNotInShipment` بلا تغيير. المسار الصحيح: المقبول يحمل المطابق فقط، والقطعة المقابلة تُعلن اختلاف **SerialMismatch** بكمية 1 مع `presentedUnknownSids`، فلا يُنشأ لها مفتاح `ser`.
- **ضوابط المسار المختصر:** نفس التحقق من هوية المستلم ووحدته والكميات والسيريال بلا استثناء. **لا يُنشئ تأكيد تسليم باسم الناقل:** تُسجل الشحنة `deliveryConfirmedByCarrier = false`، وأي `Delivered` لاحق من الناقل يُسجل كملاحظة بلا أثر على الكميات أو الحالة.
- **المفاتيح:** R `op`، `shp`، `rcv`، `req`، `stock~part~unit`، `ser` · W `rcv`، `shp`، `req` (in_transit ← received + disputed)، `stock~part~unit` (onHand +accepted، quarantined +rejected)، `ser`، `dsc`.
- **الثوابت:** INV-2، INV-3، INV-6، INV-8، INV-9a/c.
- **الانتقال:** الشحنة حسب §2.12. الطلب من `deriveRequestStatus` (§2.10)، ومنها Closed – Fulfilled.
- **الحدث والرفض:** `ReceiptConfirmed` · `OperationRejected` (`ExcessQty`، `SerialNotInShipment`، `ScopeMismatch`).
- **التزامن:** `req` و`shp`؛ لا تعارض مع المستودع.
- **اختبارات:** CT-23-1 Receiver من وحدة أخرى ← رفض `ScopeMismatch` · CT-23-2 هوية Warehouse تؤكد ← throw (دور) · CT-23-3 dispatched 20، accepted 15، shortage 5 ← received 15، disputed 5 · CT-23-4 استلام 25 من 20 ← رفض `ExcessQty` · CT-23-5 dispatched 20، استلام 15 بلا نقص معلن ← Partially Received وin_transit 5، ثم 5 ← Received · CT-23-6 استلام 15 مع `final` ← disputed 5 والشحنة Received · CT-23-7 نفس `sid` مرتين ← throw · CT-23-8 `sid` في المقبول والمحتجز ← throw · CT-23-9 4 سيريالات لكمية 3 ← throw · CT-23-10 4 قطع، واحدة غير مطابقة: محاولة بالقائمة كاملة ← رفض؛ ثم 3 مقبولة + SerialMismatch 1 ← received 3، disputed 1.
- **التتبع:** FR-DL-05..09، BR-10، BR-11، Baseline 5.1.

#### CC-24 ResolveDiscrepancy
- **الدور:** Org1 / Management.
- **المدخلات:** `discrepancyId`، `resolution`، `qty`، `decisionHash`، `dispositionHash?` (للمعزول).
- **الشروط:** الاختلاف Open · `qty ≤ dsc.qty` · الحل مسموح حسب الاتجاه:

| الاتجاه | الحل | الأثر |
|---|---|---|
| outbound (طلب وحدة) | **Found** | disputed ← received؛ `stock~part~unit` onHand +qty؛ السيريال Received |
| outbound | **Reissue** | disputed ← unallocated؛ `wait` بنفس `seq` الأصلي؛ `shortfall` +qty؛ ثم تخصيص FIFO عبر TxState؛ السيريال المفقود Lost |
| outbound | **Settle** | disputed ← settled؛ لا يحرر الحصة؛ السيريال WrittenOff |
| inbound (أمر شراء، CR-02) | **Found** | onHand +qty، `onOrder` −qty، `po.accepted` +qty؛ ثم FIFO؛ السيريال In Stock |
| inbound | **Replace** | `po.shipped` −qty (يفتح كمية للتعويض)؛ `onOrder` كما هو؛ المعزول يخرج من `quarantined` بـ `dispositionHash` |
| inbound | **CloseShort** | `po.shortClosed` +qty، `onOrder` −qty؛ المعزول يخرج بـ `dispositionHash`؛ إن كان مصدر الاحتياج عجزًا و`shortfall − onOrder > 0` ← الاحتياج يعود Approved بالكمية المغلقة |

- **المفاتيح:** R `op`، `dsc`، `req` أو `po`، `pn`، `stock`، `ser`، `wait` (range للتخصيص) · W نفسها حسب الحل.
- **الثوابت:** INV-2، INV-4، INV-5، INV-7، INV-9.
- **الانتقال:** الاختلاف ← Resolved؛ الطلب من `deriveRequestStatus`؛ PO ← Closed إن تحقق شرط الإغلاق.
- **الحدث والرفض:** `DiscrepancyResolved` (+ `pending` إن بقي تخصيص) · `OperationRejected` (`InvalidState`، `QtyExceedsDispute`، `ResolutionNotAllowed`).
- **اختبارات:** CT-24-1 Reissue ← الطلب يعود لموقعه في FIFO بالـ `seq` الأصلي · CT-24-2 Settle لا يحرر الحصة · CT-24-3 inbound: accepted 95، rejected 5، Replace 5 ← المورد يشحن 5، تُستلم، الأمر Closed · CT-24-4 CloseShort 5 ← الأمر Closed، والاحتياج Approved بـ 5 إن بقي عجز · CT-24-5 حل اختلاف وارد لا يغيّر أي طلب · CT-24-6 Reissue يضيف `wait` ويخصص في نفس المعاملة ← تخصيص صحيح (TxState).
- **التتبع:** FR-DL-08، FR-DL-10، FR-PR-07، DD-05.

#### CC-25 SettleQuantity (Should)
- **الدور:** Org1 / Management.
- **المدخلات:** `requestId`، `qty` > 0، `reasonHash`.
- **الشروط:** `qty ≤ unallocated` (INV-4: لا يمس reserved ولا in_transit ولا disputed).
- **المفاتيح:** R `op`، `req`، `wait`، `stock` · W `req`، `wait` (يُحذف إن أصبح unallocated = 0)، `stock.shortfall −= qty`.
- **الثوابت:** INV-2، INV-4. **لا يحرر الحصة** (Database V1.1 §7).
- **الانتقال:** من `deriveRequestStatus` (Closed – Settled عند open = 0).
- **الحدث والرفض:** `QuantitySettled` · `OperationRejected` (`QtyExceedsUnallocated`).
- **اختبارات:** CT-25-1 مثال المئة (received 40، in_transit 20، reserved 15، unallocated 25): تسوية 10 ← مقبولة، settled 10 والطلب مفتوح · CT-25-2 تسوية 30 ← رفض · CT-25-3 `quota` لا يتغير.
- **التتبع:** FR-DL-10، BR-16 (عكسه).

### دوال القراءة (CC-R1..R5) — مصفوفة رؤية واحدة (CR-08)

كل دوال القراءة تمر بـ `canRead(identity, objectType, object)` المبنية على مصفوفة الرؤية في Baseline V1.3 §5.2. الفشل ← `NOT_FOUND_OR_OUT_OF_SCOPE`، نفس رد غير الموجود.

| الدالة | الغرض | القيد |
|---|---|---|
| GetObject(key) | قراءة كائن | `canRead` لكل نوع: Org2 طلبات وحدته وشحناتها واختلافاتها؛ Supplier أوامره وشحناته؛ Delivery الشحنات المسندة له بلا كميات الطلب؛ Org1 حسب الدور |
| GetOperation(operationId) | نتيجة عملية | نطاق العملية (`scope`) يطابق السائل، أو Management أو Auditor أو Reconciler |
| VerifyObject(key, expectedHash) | مقارنة الإسقاط بالسلسلة | نفس `canRead` للكائن؛ يعيد `match` فقط |
| GetHistory(key) | تاريخ المفتاح | نفس `canRead`؛ القيم التاريخية تُفلتر بنفس الحقول المسموحة |
| QueryRecords(ref, pageSize, bookmark) | سجلات المحاولات بصفحات [PROVEN] | `canRead` على `ref`؛ الصفحات ممنوعة في الكتابة |

- **حد الحماية:** تحمي الاستدعاء عبر الـ chaincode؛ مشغل الـ peer يقرأ الـ ledger مباشرة (CR-15).
- **SSE:** لا يمرر أحداث Fabric؛ DTO لكل بوابة بعد `canRead`.

---

## 5. خوارزمية تخصيص FIFO (مشتركة بين CC-10، CC-12، CC-22)

```
// كل القراءة والكتابة عبر TxState (§2.9)، لا getState/putState مباشرة
stock = tx.get('stock~' + part + '~' + loc)
available = stock.onHand − stock.reserved
count = 0
for key in tx.range('wait', [part, loc]):        // مدموج مع الذاكرة، ترتيب seq تصاعدي
    if available == 0 or count == cfg.max_allocations_per_tx: break
    req = tx.get('req~' + requestId(key))         // أحدث قيمة، ولو عُدّلت في نفس المعاملة
    if req.unallocated == 0: continue
    give = min(req.unallocated, available)
    req.unallocated −= give ; req.reserved += give
    stock.reserved += give ; stock.shortfall −= give ; available −= give
    if req.unallocated == 0: tx.delete(key)
    req.status = deriveRequestStatus(req)
    tx.put(req) ; count++
pending = (available > 0 and more keys remain)
tx.put(stock)                                      // flush() في نهاية الدالة
```

- **الترتيب:** `seq` بطول ثابت داخل المفتاح، فترتيب Fabric النصي = ترتيب الاعتماد. `requestId` في المفتاح لكسر أي تعادل نظري.
- **Phantom:** أي اعتماد يضيف مفتاح `wait` داخل النطاق المقروء يُبطل التخصيص عند التحقق، فيُعاد.
- **الحدّ:** `max_allocations_per_tx` يحد حجم read/write set ويُختبر (أداء التخصيص ضمن تقييم NFR-03).
- **تفسير BR-08:** "FIFO by Approval Timestamp" يُنفذ بتسلسل الاعتماد الملتزم، لا بتوقيت العميل.

---

## 6. التزامن وMVCC (ملخص)

| المفتاح الساخن | يتنازع عليه | السلوك |
|---|---|---|
| `stock~part~WH` | CC-06، CC-10، CC-11، CC-12، CC-15، CC-22، CC-24، CC-25 | معاملة واحدة تلتزم، الأخرى invalid ← إعادة بنفس `operationId`. `shortfall` و`onOrder` في نفس المفتاح، فلا نقطة ساخنة جديدة |
| `appseq~part~WH` | CC-06 فقط | نفس تعارض `stock`، بلا نقطة ساخنة جديدة |
| `quota~unit~part~month` | CC-06، CC-10 | يحمي الحصة من التجاوز المتزامن |
| نطاق `wait~part~WH` | CC-06 (إضافة) مقابل CC-10/12/22 (قراءة) | Phantom ← invalid ← إعادة |
| `req~id` | كل دوال الطلب | قرار واحد فقط يلتزم (اعتماد ورفض، صرف وإلغاء) |
| `op~operationId` | المحاولات المتكررة وVoidOperation | منع التنفيذ المكرر وإبطال المعلق |

`mvcc_retries` = 1 [ASSUMPTION]، ثم `failed` بلا تغيير. معدل تعارض MVCC يُقاس ضمن تقييم الأداء (المعمارية §3).

---

## 7. دلالة الرفض (ملخص)

| الحالة | الآلية | على السلسلة؟ | ما يتغير |
|---|---|---|---|
| مدخل معطوب (`INVALID_INPUT`) | throw | لا (pre-commit) | لا شيء |
| هوية أو دور غير مخول (`UNAUTHORIZED_IDENTITY`) | throw | لا؛ `operation_attempts` و`audit_log` | لا شيء |
| نفس المعرف والحمولة والفاعل | إعادة النتيجة (`IDEMPOTENT_REPLAY`) | معاملة بلا كتابة | لا شيء |
| نفس المعرف وحمولة مختلفة (`OPERATION_CONFLICT`) | throw | لا | لا شيء |
| نفس المعرف وهوية أخرى (`ACCESS_DENIED`) | throw | لا | لا شيء |
| معرف مُبطل (`OPERATION_VOIDED`) | throw | لا | لا شيء |
| مخالفة قاعدة عمل | رفض تجاري + `OperationRejected` | **نعم**، معاملة valid | **فقط** `op~` و`rej~` والحدث؛ لا كمية ولا حصة ولا حجز ولا حالة |
| مورد خارج النطاق أو غير موجود | رفض تجاري `NOT_FOUND_OR_OUT_OF_SCOPE` | نعم | مثل السابق، بلا كشف بيانات المورد للمستخدمين (لا لمشغلي الـ peers، CR-15) |
| MVCC أو Phantom | invalid عند الـ commit | في الـ block | لا شيء (Fabric لا يطبق تغييرات المعاملة invalid) |
| فشل ثابت بعد الكتابة (خطأ برمجي) | throw | لا | لا شيء |

## 8. اختبارات القبول الشاملة (عبر الدوال)

| ID | السيناريو | النتيجة المتوقعة |
|---|---|---|
| CT-X1 | الدورة A ← Z كاملة حسب Baseline V1.3 §10 (اعتماد الاحتياج ثم الشراء، والسيريال غير المطابق بعمليتين وReissue) | كل انتقال معاملة valid؛ مجموع الأوضاع السبعة = approved في كل خطوة؛ Closed – Fulfilled |
| CT-X2a **Safety** | 20 اعتمادًا متزامنًا على Available = 50 | في **كل** block: Σ reserved ≤ 50، ولا قيمة سالبة |
| CT-X2b **Allocation Correctness** | نفس السيناريو | لا طلب يحصل على أكثر من approvedQty؛ مجموع الأوضاع = approved لكل طلب |
| CT-X2c **Liveness** | نفس السيناريو بعد حسم التعارضات (الإعادة، ثم `ContinueAllocation` عند `AllocationPending`) | في النهاية: Σ reserved = min(50، Σ approved للطلبات المعتمدة فعلًا). الطلب الذي فشل اعتماده بعد استنفاد الإعادة ليس مؤهلًا، ويظهر `failed` لا معتمدًا |
| CT-X2d **Idempotency** | إعادة إرسال كل عمليات CT-X2 بنفس المعرفات | لا حجز مضاعف؛ كل إعادة `IDEMPOTENT_REPLAY` |
| CT-X3 | انقطاع بعد الإرسال ثم VoidOperation | نتيجة معتمدة واحدة (CT-04-1..3) |
| CT-X4 | إعادة بناء الإسقاط من block 0 من **write sets** المعاملات الصالحة | Verify بلا اختلاف، ومنه حذف مفاتيح `wait` وصفوف الرفض |
| CT-X5 | **فصل المهام على مستوى المعاملة** | دور غير مخول ← رفض؛ نفس الحساب يعتمد طلبه أو احتياجه ← رفض؛ معتمد مخول لطلب شخص آخر ← **مسموح**؛ مورد خارج النطاق ← `NOT_FOUND_OR_OUT_OF_SCOPE`؛ الناقل أو المرسل يؤكد الاستلام ← رفض |
| CT-X6 | قطعة مسلسلة: مورد ← مستودع ← وحدة | استلامان في شحنتين مقبولان؛ حيازة واحدة دائمًا |
| CT-X7 | عبور نهاية الشهر أثناء الإعادة | الحصة في الشهر الأصلي |
| CT-X8 | اعتمادان متزامنان لنفس الوحدة والصنف يتجاوز مجموعهما الحصة (حصة 50، معتمد 40، طلبان بـ 10 و10) | واحد يلتزم، والآخر بعد الإعادة `QuotaExceeded`؛ `quota.approved` = 50 لا 60 |
| CT-X9 | إعادة نفس operationId مع تغيير الكمية، ثم مع هوية أو فاعل آخر | الأولى ← `OPERATION_CONFLICT`، والثانية ← `ACCESS_DENIED`؛ بلا تغيير في الحالة ولا كشف للعملية الأصلية |
| CT-X10 | توريد يكفي 40 طلبًا منتظرًا، والحد 25 | `ReceiveSupply` يخصص لأول 25 بترتيب seq ويصدر `AllocationPending`؛ `ContinueAllocation` يكمل الـ 15 بنفس الترتيب؛ اعتماد جديد أثناء ذلك يأتي بعد الأربعين ولا يتخطاهم |
| CT-X11 | كل رفض تجاري في CT-01..25 | مقارنة World State قبل وبعد: لم يتغير إلا `op~` و`rej~` |
| CT-X12 | `ScopeMismatch` على مورد موجود مقابل مورد غير موجود | نفس الرمز ونفس شكل الحدث والرد؛ لا معرف ولا حالة ولا كمية في الحدث |
| CT-X13 | اختبار خاصية: بعد كل دالة | الحالة المخزنة = `deriveRequestStatus(الكميات)` |
| CT-X14 | فحص الـ World State وكل مدخلات المعاملات بعد CT-X1 | لا رقم سيريال أصلي، فقط `sid` |
| CT-X15 | الـ stub نفسه | `put` ثم `getState` يعيد القيمة القديمة؛ `delete` لا يُخرج المفتاح من الـ range (يحاكي Fabric) |
| CT-X16 | بعد CT-X1 | الإسقاط من الأحداث = الإسقاط من الـ write sets |
| CT-R-1 | Org2 لوحدة A تستدعي GetHistory وVerifyObject وQueryRecords لطلب وحدة B | `NOT_FOUND_OR_OUT_OF_SCOPE` |

الإطار: اختبارات وحدة بأسلوب `test/contract.test.ts` [PROVEN كأسلوب] (stub في الذاكرة **يحاكي غياب Read-Your-Writes**، CT-X15)، ثم تكامل على الشبكة المحلية لـ CT-X2، X3، X8، X10 (التزامن وMVCC لا يكشفها الـ stub).

## 9. التتبع للمتطلبات (ملخص)

| المتطلب | الدوال |
|---|---|
| FR-RQ-01..03، BR-01، BR-03 | CC-01، CC-05 |
| FR-RQ-04، BR-02، BR-15، BR-16 | CC-06، CC-10 |
| FR-RQ-06، BR-05 | المقدمة §2.3 (`op`)، CC-04 |
| FR-RQ-08..11، BR-06، BR-12 | CC-06..10 |
| FR-IN-01..06، BR-07، BR-08 | CC-06، CC-10..12، CC-22، §5 |
| FR-PR-01..08، BR-09 | CC-13..18 |
| FR-DL-01..10، BR-10، BR-11 | CC-11، CC-19..25 |
| FR-AI-04، FR-AI-05، BR-14 | CC-13 (hash التنبؤ)؛ لا دالة للـ AI |
| FR-SC-01..04، NFR-01 | §2.2، §2.3، الأدوار والنطاق في كل دالة |
| FR-BC-01..04، NFR-02 | §2.3، §2.4، §7، CC-R3 |

---

## 10. البنود المفتوحة

- [OPEN] spike Org3/Org4 (المعمارية §6.1): يحدد إن كانت CC-17، 18، 20، 21 تعمل بـ Org3MSP وOrg4MSP أو بالبديل؛ في البديل يُعاد تقييم شروط MSP وسياسات المصادقة.
- [OPEN] P-04 قبل أي تنفيذ. D-01 وK03 كما هما.
- [ASSUMPTION] هوية لكل دور لكل وحدة في Org2 (`wq.unit`)؛ `mvcc_retries = 1`؛ `max_clock_skew_s = 300`؛ `max_allocations_per_tx = 25`؛ استلام الوحدة مسموح من In Transit.
- النطاق في الهوية (§2.2) أُضيف في System Architecture V1.2.
- [ASSUMPTION] `serial_pepper` لدى عمليات الـ API فقط؛ `forecast_max_age_days` في الإعدادات.
- **حُسم في Baseline V1.2:** BR-01/02 تُفرض في الـ chaincode؛ FR-PR-02 صُححت لتطابق FR-PR-03؛ نموذج الكميات بالأوضاع السبعة.
- لا تُضاف أي وظيفة إلى [PROVEN] دون دليل التنفيذ (اختبار مُشغّل أو commit).
- قيد: بيانات القناة العامة (الحالة والمدخلات والـ read/write sets) غير سرية عن مشغلي الـ peers (§2.3 البند 5، CR-15).
- قبل نسبة أي دليل كود: التحقق من اسم الفرع والـ commit على المستودع الفعلي (CR-25).

## 11. الخطوة التالية

API Design V1.1، ثم UI / UX Design V1، ثم Implementation Plan.
