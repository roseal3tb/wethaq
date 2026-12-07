# حلقة الطلب إلى الاستلام (GP2)

هذا الدليل يشرح التعديل اللي يغطي ملاحظة الدكتورة: قبل كان النظام يبدأ من نقطة التسليم والاستلام، والجهة اللي تطلب ما لها شاشة. الحين النظام يبدأ من الطلب نفسه.

## القصة من A إلى Z

| # | الخطوة | مين يسويها | الدور في النظام | على البلوك تشين |
|---|--------|------------|------------------|------------------|
| 1 | الجهة (مثلاً موقع الانتشار) ترفع طلب: القطعة، الكمية، الأولوية، والسبب | الجهة الطالبة | `Requester` | `SubmitSupplyRequest` من Org2 |
| 2 | الإدارة تشوف قواعد الموافقة وتوافق (على الكمية كلها أو جزء) أو ترفض مع سبب مكتوب | إدارة المستودع | `Approver` | `ApproveSupplyRequest` / `RejectSupplyRequest` من Org1 |
| 3 | المستودع يشوف المخزون: إذا موجود ينشئ شحنة مربوطة بالطلب، وإذا مو موجود يسجل "يحتاج شراء" | مخطط المستودع | `Planner` | `FulfilSupplyRequest` / `RaisePurchaseNeed` من Org1 |
| 4 | الشحنة تمشي بنفس المسار القديم: إرسال ثم نقل | المرسل | `Dispatcher` | `Dispatch`, `MarkInTransit` |
| 5 | الجهة تستلم، وتشوف حالة طلبها في كل خطوة | المستلم | `Receiver` | `Receive` |

كل خطوة معاملة على الـ ledger، والمعاملة المرفوضة تنكتب بعد (attempt) مع القاعدة اللي فشلت. يعني ما أحد يقدر يغير تاريخ الطلب بعدين، وهذا جواب سؤال الدكتورة "وين البلوك تشين في الموضوع؟".

## قواعد موافقة الإدارة (سؤال: كيف الإدارة تقرر؟)

الملف: `src/domain/requestPolicy.ts`

1. **الكمية المسموحة للطلب الواحد:** القطع الحرجة (Critical) 20 كحد أعلى، والعادية (Standard) 50.
2. **ما فيه طلب لنفس القطعة من نفس الجهة خلال آخر 7 أيام** (إلا إذا الطلب السابق انرفض).
3. **سبب مكتوب واضح:** 15 حرف على الأقل.

إذا أي قاعدة فشلت، زر الموافقة يتعطل والإدارة تقدر بس ترفض. الثوابت في أعلى الملف، فلو الدكتورة قالت "خلوها 10 أيام" تغيرين `REQUEST_INTERVAL_DAYS` بس.

## الملفات، وش يسوي كل واحد

### العقد الذكي (chaincode)
- `chaincode/shipment/src/requestRules.ts` — قلب الموضوع. الحالات (`Submitted`, `Approved`, `Rejected`, `Awaiting Procurement`, `In Fulfilment`)، مين يسمح له بكل عملية (`REQUEST_MSP`)، ومن أي حالة لأي حالة (`REQUEST_ALLOWED_FROM`)، والقواعد الخمس في `checkRequestRules`. نفس فكرة `rules.ts` حق الشحنات بالضبط.
- `chaincode/shipment/src/contract.ts` — في آخر الملف خمس دوال جديدة (`SubmitSupplyRequest` ... `FulfilSupplyRequest`) كلها تنادي `requestOperation` اللي تطبق القواعد وتكتب السجل.
- على الـ ledger ينكتب **الـ SHA-256 للسبب** مو السبب نفسه. السبب في PostgreSQL، والهاش يثبت إن ما أحد عدّله (زر "Verify against ledger" يكشف لو أحد غيّره في قاعدة البيانات).
- `chaincode/shipment/test/requests.test.ts` — اختبارات العقد.

### الباك إند (wethaq-api)
- `migrations/007_supply_requests.sql` — الأدوار الجديدة، جدول `supply_requests`، جدول `supply_request_events` (الخط الزمني).
- `src/services/requests.ts` — الخطوات الأربع: `submitRequest`, `decideRequest`, `fulfilRequest`، و`applyRequestRecord` اللي تكتب نتيجة المعاملة في PostgreSQL. `decideRequest` تتحقق من قواعد الإدارة قبل ما ترسل للـ ledger.
- `src/app.ts` — المسارات: `POST /api/requests`, `POST /api/requests/:id/decision`, `POST /api/requests/:id/fulfil`, `GET /api/requests/:id/verify`.
- `src/auth.ts` — الدورين `Requester` و`Approver` والصلاحيات `submitRequest`, `decideRequest`, `fulfilRequest`.
- `src/ledger/local.ts` و`src/ledger/fabric.ts` — دالة `submitRequest` اللي ترسل للـ ledger.
- `test/requests.test.ts` — يجرب الحلقة كاملة من الطلب للاستلام.

### الواجهة
- `src/pages/Requests.tsx` — صفحة "Supply Requests". صفحة وحدة تتغير حسب الدور: الجهة تشوف زر "New request" وحالة طلباتها، الإدارة تشوف القواعد وأزرار الموافقة/الرفض، المستودع يشوف المخزون وزر "Create shipment".
- `src/context/Store.tsx` — الدوال `submitSupplyRequest`, `decideSupplyRequest`, `fulfilSupplyRequest`.
- `src/utils/core.ts` — صلاحيات الواجهة، و`homePage` (الجهة والإدارة يفتح لهم النظام على صفحة الطلبات).

## الحسابات للتجربة (كلمة السر `demo`)

| الحساب | الدور |
|--------|-------|
| `unit@wethaq.demo` | الجهة الطالبة (موقع الانتشار) |
| `management@wethaq.demo` | إدارة المستودع |
| `planner@wethaq.demo` | المستودع |
| `dispatcher@wethaq.demo` | الإرسال |
| `receiver@wethaq.demo` | الاستلام |

## التشغيل

```bash
npm --prefix wethaq-api run dev:memory   # الـ API مع قاعدة بيانات في الذاكرة و ledger محلي
npm run dev:live                         # الواجهة على http://localhost:5173
```

في البيانات الجاهزة أربع طلبات: واحد ينتظر الإدارة، واحد يكسر قاعدة الكمية (SP-008 حرجة و30 قطعة)، واحد موافق عليه ينتظر المستودع، وواحد مرفوض مع السبب.

## تمارين صغيرة لو الدكتورة طلبت تعديل قدامها

- **غيري الحد الأعلى للقطع الحرجة إلى 10:** `MAX_QTY_PER_REQUEST` في `src/domain/requestPolicy.ts`.
- **خلي الرفض يحتاج سبب أطول:** في `decideRequest` في `wethaq-api/src/services/requests.ts` الشرط `note.length < 5`.
- **أضيفي قاعدة جديدة للإدارة** (مثلاً الطلب العاجل لازم سببه أطول): أضيفي عنصر جديد في مصفوفة `rules` في `checkRequestPolicy`.

## اللي باقي (الخطوة الجاية)

- شاشة المشتريات (Procurement) توافق على الشراء، وشاشة المورد (Supplier) يأكد ويشحن للمستودع المركزي.
- المستلم يتحقق من الرقم التسلسلي (serial) عند الاستلام.
- على Fabric الحقيقي لازم ترقية الـ chaincode للنسخة 3 (نفس خطوات ترقية النسخة 2). الـ ledger المحلي جاهز ومجرب.
