# 05. دليل الكود

أين أجد كل شيء، وكيف أقرأه، وماذا أغيّر لو احتجت تعديلًا.

**مصدر الصفحة:** الجداول المولدة تُبنى من الملفات نفسها، والأوصاف كُتبت بعد قراءة كل ملف. **الحالة: مؤكدة.** أداة `docs/knowledge-base/tools/kb.py` ترفض أي ملف كود بلا وصف.

## 1. خريطة المجلدات

| المجلد | ما فيه |
|---|---|
| `src/` | الواجهة. `src/gp2/` هي البوابات الأربع، وما عداه لوحة GP1 |
| `wethaq-api/` | الـAPI والمتابِع والترحيلات واختباراتها |
| `chaincode/shipment/` | العقد. `chaincode/shipment/src/supply/` هو عقد GP2 |
| `forecast-service/` | خدمة التنبؤ |
| `analysis/` | تجارب التنبؤ والمخزون خارج النظام، ونتائجها |
| `fabric/` | تشغيل الشبكة. `fabric/recovered/` للشبكة المستعادة |
| `demo-env/` | بيئة عرض على جهاز واحد |
| `evaluation/` | سكربتات التقييم والقياس |
| `deploy/` | ملفات نشر |
| `e2e-gp2/`، `e2e/`، `e2e-live/`، `e2e-fabric/`، `e2e-deploy/` | اختبارات المتصفح |
| `docs/` | الوثائق. ابدأ من `docs/gp2/INDEX.md` |

## 2. من أين أبدأ القراءة؟

1. `chaincode/shipment/src/supply/model.ts`: كل الكائنات والحالات، وكيف تُحسب.
2. `chaincode/shipment/src/supply/operation.ts`: المقدمة التي تمر بها كل كتابة.
3. `chaincode/shipment/src/supply/phase01.ts`: مثال كامل، من الطلب إلى الإلغاء.
4. `wethaq-api/src/gp2/operations.ts`: رحلة العملية خارج العقد.
5. `wethaq-api/src/gp2/projection.ts`: كيف تتحول الأحداث إلى صفوف.
6. `src/gp2/PortalApp.tsx`: كيف تبني البوابة شاشاتها.

## 3. تتبع ميزة واحدة عبر الطبقات

المثال: اعتماد طلب.

| الطبقة | الملف |
|---|---|
| المسار | `wethaq-api/src/gp2/phase01Routes.ts` |
| حفظ العملية وإرسالها | `wethaq-api/src/gp2/operations.ts` |
| التوقيع والإرسال إلى Fabric | `wethaq-api/src/gp2/fabricSupplyLedger.ts` |
| شكل المدخلات | `chaincode/shipment/src/supply/schema.ts` |
| الهوية والدور | `chaincode/shipment/src/supply/identity.ts` |
| القاعدة | `chaincode/shipment/src/supply/phase01.ts` |
| التوزيع | `chaincode/shipment/src/supply/fifo.ts` |
| الجداول | `wethaq-api/src/gp2/projection.ts` |
| اختبار العقد | `chaincode/shipment/test/supply/phase01.test.ts` |
| اختبار الـAPI | `wethaq-api/test/gp2-phase01.test.ts` |

## 4. لو أردت تغيير شيء

| التغيير | ما يلزم |
|---|---|
| قاعدة عمل في العقد | تعديل ملف المرحلة، واختبار، ونشر نسخة عقد جديدة بموافقة المنظمتين. لا يتغير ما سُجل قبلها |
| حقل جديد في كائن على الدفتر | `model.ts`، ثم `projection.ts`، وترحيل جديد، ومقارنة العمود في `wethaq-api/src/services/consistency.ts` |
| مسار جديد | ملف المرحلة في `wethaq-api/src/gp2/`، واختبار صلاحياته |
| عمود في قاعدة البيانات | ملف ترحيل **جديد** برقم تالٍ. الملفات القديمة لا تُعدّل |
| إعداد عمل | جدول `app_settings` من شاشة Settings، بلا كود |
| نموذج التنبؤ | `forecast-service/wethaq_forecast/model.py` مع رفع `MODEL_VERSION`، وإعادة التقييم. CI يرفض النتائج القديمة |

**نسخة الجلسات مجمّدة** على `c2859b8` منذ 2 يناير 2027، وما بعدها في main مستندات وسكربتات تشغيل فقط. أي تعديل جديد يحتاج طلبًا صريحًا.

## 5. الأوامر

| من | الأمر | ماذا يفعل |
|---|---|---|
| الجذر | `npm run dev` | واجهة GP1 التجريبية بلا خادم |
| الجذر | `npm run dev:live` | الواجهة مع الـAPI |
| الجذر | `npm test` | اختبارات الواجهة |
| `wethaq-api` | `npm run migrate` | تطبيق الترحيلات |
| `wethaq-api` | `npm run seed` | بيانات تجريبية |
| `wethaq-api` | `npm run bootstrap` | تثبيت بلا بيانات تجريبية |
| `wethaq-api` | `npm run gp2:rebuild` | يعيد قراءة الكتل في جدول منفصل ويقارنها بالنسخة. لا يغيّر النسخة ولا يصلحها |
| `wethaq-api` | `npm run gp2:content` | يقارن النصوص والسيريال وسجل التنبؤ ببصماتها على الدفتر، ويطبع ما لم يُفحص. يقرأ فقط |
| `wethaq-api` | `npm test` | اختبارات الـAPI |
| `chaincode/shipment` | `npm test` | اختبارات العقد |
| `forecast-service` | `python3 -m unittest discover -s tests` | اختبارات التنبؤ |

## 6. واجهات البرمجة

### 6.1 مسارات GP2

<!-- gen:api-gp2 -->
العدد: 101 مسارًا تحت `/api/v1`. المسارات بـ`{portal}` تتكرر لكل بوابة.

| الطريقة | المسار | الأدوار | المكان |
|---|---|---|---|
| POST | `/auth/login` | بلا دخول | `wethaq-api/src/gp2/routes.ts:98` |
| POST | `/auth/logout` | أي حساب داخل | `wethaq-api/src/gp2/routes.ts:159` |
| GET | `/auth/me` | أي حساب داخل | `wethaq-api/src/gp2/routes.ts:158` |
| POST | `/delivery/assignments/:id/response` | Delivery | `wethaq-api/src/gp2/phase04Routes.ts:195` |
| POST | `/delivery/assignments/:id/transport` | Delivery | `wethaq-api/src/gp2/phase04Routes.ts:210` |
| GET | `/delivery/assignments/:id` | Delivery | `wethaq-api/src/gp2/phase04Routes.ts:193` |
| GET | `/delivery/assignments` | Delivery | `wethaq-api/src/gp2/phase04Routes.ts:182` |
| GET | `/delivery/profile` | Delivery | `wethaq-api/src/gp2/phase04Routes.ts:81` |
| GET | `/ops/admin/scopes` | Admin | `wethaq-api/src/gp2/adminRoutes.ts:134` |
| POST | `/ops/admin/users/:id/reset-password` | Admin | `wethaq-api/src/gp2/adminRoutes.ts:200` |
| PATCH | `/ops/admin/users/:id` | Admin | `wethaq-api/src/gp2/adminRoutes.ts:167` |
| GET | `/ops/admin/users` | Admin | `wethaq-api/src/gp2/adminRoutes.ts:129` |
| POST | `/ops/admin/users` | Admin | `wethaq-api/src/gp2/adminRoutes.ts:141` |
| POST | `/ops/alerts/:id/purchase-need` | Warehouse | `wethaq-api/src/gp2/forecasting.ts:301` |
| GET | `/ops/alerts/:id` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/forecasting.ts:294` |
| GET | `/ops/alerts` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/forecasting.ts:285` |
| POST | `/ops/allocations/continue` | Warehouse | `wethaq-api/src/gp2/phase02Routes.ts:109` |
| GET | `/ops/audit/integrity-findings` | Auditor، Management | `wethaq-api/src/gp2/adminRoutes.ts:255` |
| GET | `/ops/audit/ledger-records` | Auditor، Management | `wethaq-api/src/gp2/adminRoutes.ts:242` |
| GET | `/ops/audit/log` | Auditor | `wethaq-api/src/gp2/adminRoutes.ts:232` |
| GET | `/ops/audit/objects/req/:id/history` | Management، Auditor | `wethaq-api/src/gp2/phase01Routes.ts:571` |
| GET | `/ops/audit/permission-changes` | Auditor | `wethaq-api/src/gp2/adminRoutes.ts:223` |
| GET | `/ops/carriers` | Warehouse، Management، Auditor | `wethaq-api/src/gp2/phase04Routes.ts:88` |
| GET | `/ops/catalog` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/phase02Routes.ts:46` |
| POST | `/ops/discrepancies/:id/resolution` | Management | `wethaq-api/src/gp2/phase03Routes.ts:455` |
| GET | `/ops/discrepancies/:id` | Management، Warehouse، Procurement، Auditor | `wethaq-api/src/gp2/phase03Routes.ts:436` |
| GET | `/ops/discrepancies` | Management، Warehouse، Procurement، Auditor | `wethaq-api/src/gp2/phase03Routes.ts:427` |
| GET | `/ops/forecasts/manual-estimates` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/forecasting.ts:277` |
| POST | `/ops/forecasts/manual-estimates` | Warehouse، Procurement | `wethaq-api/src/gp2/forecasting.ts:253` |
| GET | `/ops/forecasts/runs/:id` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/forecasting.ts:208` |
| GET | `/ops/forecasts/runs` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/forecasting.ts:202` |
| POST | `/ops/forecasts/runs` | Warehouse، Procurement | `wethaq-api/src/gp2/forecasting.ts:188` |
| GET | `/ops/forecasts` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/forecasting.ts:222` |
| GET | `/ops/fulfilment-queue` | Warehouse، Management | `wethaq-api/src/gp2/phase02Routes.ts:70` |
| POST | `/ops/inbound-shipments/:id/receipts` | Warehouse | `wethaq-api/src/gp2/phase03Routes.ts:413` |
| GET | `/ops/inbound-shipments/:id` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/phase03Routes.ts:396` |
| GET | `/ops/inbound-shipments` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/phase03Routes.ts:390` |
| POST | `/ops/inventory/opening-stock` | Warehouse | `wethaq-api/src/gp2/phase01Routes.ts:506` |
| GET | `/ops/inventory` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/phase02Routes.ts:56` |
| PUT | `/ops/ledger-config/:key` | Management | `wethaq-api/src/gp2/phase01Routes.ts:443` |
| PUT | `/ops/policies/:unitId/:partId` | Management | `wethaq-api/src/gp2/phase01Routes.ts:425` |
| GET | `/ops/policies` | Management، Auditor | `wethaq-api/src/gp2/phase01Routes.ts:417` |
| GET | `/ops/profile` | Warehouse، Management، Procurement، Auditor، Admin | `wethaq-api/src/gp2/phase02Routes.ts:41` |
| POST | `/ops/purchase-needs/:id/decision` | Management | `wethaq-api/src/gp2/phase03Routes.ts:270` |
| POST | `/ops/purchase-needs/:id/purchase-rejection` | Procurement | `wethaq-api/src/gp2/phase03Routes.ts:285` |
| GET | `/ops/purchase-needs/:id` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/phase03Routes.ts:236` |
| GET | `/ops/purchase-needs` | Warehouse، Management، Procurement، Auditor | `wethaq-api/src/gp2/phase01Routes.ts:540` |
| POST | `/ops/purchase-needs` | Warehouse | `wethaq-api/src/gp2/phase03Routes.ts:211` |
| POST | `/ops/purchase-orders/:id/date-decision` | Procurement | `wethaq-api/src/gp2/phase03Routes.ts:355` |
| POST | `/ops/purchase-orders/:id/withdrawal` | Procurement | `wethaq-api/src/gp2/phase03Routes.ts:374` |
| GET | `/ops/purchase-orders/:id` | Procurement، Management، Warehouse، Auditor | `wethaq-api/src/gp2/phase03Routes.ts:347` |
| GET | `/ops/purchase-orders` | Procurement، Management، Warehouse، Auditor | `wethaq-api/src/gp2/phase03Routes.ts:341` |
| POST | `/ops/purchase-orders` | Procurement | `wethaq-api/src/gp2/phase03Routes.ts:321` |
| PATCH | `/ops/reason-codes/:code` | Management | `wethaq-api/src/gp2/phase01Routes.ts:492` |
| GET | `/ops/reason-codes` | Management، Auditor | `wethaq-api/src/gp2/phase01Routes.ts:479` |
| POST | `/ops/reason-codes` | Management | `wethaq-api/src/gp2/phase01Routes.ts:483` |
| POST | `/ops/reconciliation/operations/:operationId/check` | Management | `wethaq-api/src/gp2/routes.ts:219` |
| POST | `/ops/reconciliation/operations/:operationId/void` | Management | `wethaq-api/src/gp2/routes.ts:233` |
| GET | `/ops/reconciliation/operations` | Management، Auditor، Admin | `wethaq-api/src/gp2/routes.ts:210` |
| POST | `/ops/requests/:id/approval` | Management | `wethaq-api/src/gp2/phase01Routes.ts:358` |
| POST | `/ops/requests/:id/cancellation-decision` | Management | `wethaq-api/src/gp2/phase01Routes.ts:403` |
| POST | `/ops/requests/:id/rejection` | Management | `wethaq-api/src/gp2/phase01Routes.ts:391` |
| GET | `/ops/requests/:id/review` | Management | `wethaq-api/src/gp2/phase01Routes.ts:327` |
| POST | `/ops/requests/:id/settlements` | Management | `wethaq-api/src/gp2/phase04Routes.ts:130` |
| GET | `/ops/requests/:id/verify` | Management، Auditor | `wethaq-api/src/gp2/phase01Routes.ts:566` |
| GET | `/ops/requests/:id` | Management، Warehouse، Procurement، Auditor | `wethaq-api/src/gp2/phase01Routes.ts:316` |
| GET | `/ops/requests` | Management، Warehouse، Procurement، Auditor | `wethaq-api/src/gp2/phase01Routes.ts:300` |
| PUT | `/ops/settings/:key` | Management | `wethaq-api/src/gp2/phase01Routes.ts:468` |
| GET | `/ops/settings` | Management، Auditor | `wethaq-api/src/gp2/phase01Routes.ts:463` |
| POST | `/ops/shipments/:id/carrier-release` | Warehouse | `wethaq-api/src/gp2/phase04Routes.ts:115` |
| POST | `/ops/shipments/:id/carrier` | Warehouse | `wethaq-api/src/gp2/phase04Routes.ts:100` |
| GET | `/ops/shipments/:id` | Warehouse، Management، Auditor | `wethaq-api/src/gp2/phase02Routes.ts:138` |
| GET | `/ops/shipments` | Warehouse، Management، Auditor | `wethaq-api/src/gp2/phase02Routes.ts:119` |
| POST | `/ops/shipments` | Warehouse | `wethaq-api/src/gp2/phase02Routes.ts:76` |
| GET | `/ops/suppliers` | Procurement، Management، Warehouse، Auditor | `wethaq-api/src/gp2/phase03Routes.ts:308` |
| GET | `/supplier/discrepancies` | Supplier | `wethaq-api/src/gp2/phase03Routes.ts:570` |
| GET | `/supplier/profile` | Supplier | `wethaq-api/src/gp2/phase03Routes.ts:301` |
| POST | `/supplier/purchase-orders/:id/date-proposal` | Supplier | `wethaq-api/src/gp2/phase03Routes.ts:520` |
| POST | `/supplier/purchase-orders/:id/response` | Supplier | `wethaq-api/src/gp2/phase03Routes.ts:503` |
| POST | `/supplier/purchase-orders/:id/shipments` | Supplier | `wethaq-api/src/gp2/phase03Routes.ts:535` |
| GET | `/supplier/purchase-orders/:id` | Supplier | `wethaq-api/src/gp2/phase03Routes.ts:496` |
| GET | `/supplier/purchase-orders` | Supplier | `wethaq-api/src/gp2/phase03Routes.ts:491` |
| GET | `/supplier/shipments/:id` | Supplier | `wethaq-api/src/gp2/phase03Routes.ts:564` |
| GET | `/supplier/shipments` | Supplier | `wethaq-api/src/gp2/phase03Routes.ts:559` |
| GET | `/unit/catalog` | Requester | `wethaq-api/src/gp2/phase01Routes.ts:198` |
| GET | `/unit/discrepancies` | Receiver، Requester | `wethaq-api/src/gp2/phase04Routes.ts:176` |
| GET | `/unit/profile` | Requester، Receiver | `wethaq-api/src/gp2/phase01Routes.ts:217` |
| GET | `/unit/reason-codes` | Requester | `wethaq-api/src/gp2/phase01Routes.ts:212` |
| POST | `/unit/requests/:id/cancel` | Requester | `wethaq-api/src/gp2/phase01Routes.ts:273` |
| POST | `/unit/requests/:id/cancellation-requests` | Requester | `wethaq-api/src/gp2/phase01Routes.ts:285` |
| GET | `/unit/requests/:id/verify` | Requester، Receiver | `wethaq-api/src/gp2/phase01Routes.ts:565` |
| GET | `/unit/requests/:id` | Requester، Receiver | `wethaq-api/src/gp2/phase01Routes.ts:235` |
| GET | `/unit/requests` | Requester، Receiver | `wethaq-api/src/gp2/phase01Routes.ts:224` |
| POST | `/unit/requests` | Requester | `wethaq-api/src/gp2/phase01Routes.ts:250` |
| POST | `/unit/shipments/:id/receipts` | Receiver | `wethaq-api/src/gp2/phase04Routes.ts:166` |
| GET | `/unit/shipments/:id` | Receiver، Requester | `wethaq-api/src/gp2/phase04Routes.ts:158` |
| GET | `/unit/shipments` | Receiver، Requester | `wethaq-api/src/gp2/phase04Routes.ts:146` |
| GET | `/{portal}/events` | أي حساب داخل | `wethaq-api/src/gp2/routes.ts:206` |
| GET | `/{portal}/health` | بلا دخول | `wethaq-api/src/gp2/routes.ts:186` |
| GET | `/{portal}/operations/:operationId` | أي حساب داخل | `wethaq-api/src/gp2/routes.ts:200` |
| GET | `/{portal}/operations` | أي حساب داخل | `wethaq-api/src/gp2/routes.ts:189` |
<!-- /gen -->

### 6.2 مسارات GP1

<!-- gen:api-gp1 -->
العدد: 32 مسارًا تحت `/api`.

| الطريقة | المسار | من | المكان |
|---|---|---|---|
| GET | `/health` | بلا دخول | `wethaq-api/src/app.ts:88` |
| GET | `/openapi.json` | بلا دخول | `wethaq-api/src/app.ts:93` |
| GET | `/health/live` | بلا دخول | `wethaq-api/src/app.ts:95` |
| GET | `/health/ready` | بلا دخول | `wethaq-api/src/app.ts:97` |
| POST | `/auth/login` | بلا دخول | `wethaq-api/src/app.ts:105` |
| POST | `/auth/password` | أي حساب داخل | `wethaq-api/src/app.ts:128` |
| POST | `/auth/logout` | أي حساب داخل | `wethaq-api/src/app.ts:136` |
| GET | `/events` | أي حساب داخل | `wethaq-api/src/app.ts:147` |
| GET | `/auth/me` | أي حساب داخل | `wethaq-api/src/app.ts:156` |
| POST | `/auth/switch` | أي حساب داخل | `wethaq-api/src/app.ts:158` |
| GET | `/state` | أي حساب داخل | `wethaq-api/src/app.ts:167` |
| GET | `/inventory` | أي حساب داخل | `wethaq-api/src/app.ts:169` |
| POST | `/shipments` | صلاحية `request` | `wethaq-api/src/app.ts:177` |
| GET | `/requests` | أي حساب داخل | `wethaq-api/src/app.ts:195` |
| POST | `/requests` | صلاحية `submitRequest` | `wethaq-api/src/app.ts:196` |
| POST | `/requests/:id/decision` | صلاحية `decideRequest` | `wethaq-api/src/app.ts:201` |
| POST | `/requests/:id/fulfil` | صلاحية `fulfilRequest` | `wethaq-api/src/app.ts:206` |
| GET | `/requests/:id/verify` | أي حساب داخل | `wethaq-api/src/app.ts:211` |
| GET | `/shipments` | أي حساب داخل | `wethaq-api/src/app.ts:214` |
| GET | `/shipments/:id` | أي حساب داخل | `wethaq-api/src/app.ts:215` |
| GET | `/ledger/records` | أي حساب داخل | `wethaq-api/src/app.ts:216` |
| GET | `/alerts` | أي حساب داخل | `wethaq-api/src/app.ts:217` |
| GET | `/shipments/:id/verify` | أي حساب داخل | `wethaq-api/src/app.ts:219` |
| POST | `/demo/invalid` | صلاحية `demo` | `wethaq-api/src/app.ts:221` |
| GET | `/admin/sync-status` | صلاحية `manageUsers` | `wethaq-api/src/app.ts:229` |
| POST | `/admin/reconcile` | صلاحية `manageUsers` | `wethaq-api/src/app.ts:230` |
| GET | `/admin/audit` | صلاحية `manageUsers` | `wethaq-api/src/app.ts:235` |
| GET | `/admin/consistency` | صلاحية `manageUsers` | `wethaq-api/src/app.ts:237` |
| POST | `/alerts/:id/ack` | صلاحية `ack` | `wethaq-api/src/app.ts:243` |
| POST | `/users` | صلاحية `manageUsers` | `wethaq-api/src/app.ts:251` |
| PATCH | `/users/:id` | صلاحية `manageUsers` | `wethaq-api/src/app.ts:257` |
| POST | `/users/:id/reset-password` | صلاحية `manageUsers` | `wethaq-api/src/app.ts:263` |
<!-- /gen -->

## 7. كل ملفات الكود

ملفات الاختبار في [08](08-testing-evaluation.md).

### 7.1 الواجهة

<!-- gen:files-dashboard -->
| الملف | وظيفته |
|---|---|
| `src/App.tsx` | هيكل لوحة GP1: القائمة والشريط والتنقل |
| `src/api/index.ts` | يختار بين العرض المحاكى والوضع الحي |
| `src/api/live.ts` | عميل الـAPI للوحة GP1 |
| `src/components/Charts.tsx` | رسوم اللوحة |
| `src/components/GuidedDemo.tsx` | جولة العرض المرشدة |
| `src/components/LoadGate.tsx` | شاشة التحميل والخطأ |
| `src/components/LoginFlow.tsx` | زينة صفحة الدخول |
| `src/components/NiceSelect.tsx` | قائمة اختيار متوافقة مع لوحة المفاتيح |
| `src/components/OrbitingCargo.tsx` | حركة ثلاثية الأبعاد في صفحة الدخول |
| `src/components/PasswordDialog.tsx` | تغيير كلمة المرور |
| `src/components/RafChart.tsx` | رسم سلسلة العرض الاصطناعية وتنبؤاتها |
| `src/components/RoleSelector.tsx` | تبديل الدور في العرض فقط |
| `src/components/UI.tsx` | مكونات مشتركة: أزرار وجداول ونوافذ |
| `src/context/Store.tsx` | حالة لوحة GP1 ومحرك العرض المحاكى |
| `src/data/forecast.ts` | تنبؤ اصطناعي توضيحي للعرض، وليس نموذجًا مدربًا |
| `src/data/mock.ts` | بيانات العرض الاصطناعية، ومنها تُبذر القاعدة |
| `src/data/raf.ts` | أنواع نتائج RAF وتسمياتها |
| `src/data/useRafData.ts` | يحمّل نتائج RAF عند الحاجة |
| `src/domain/requestPolicy.ts` | قواعد حلقة الطلب القديمة: المبرر والتكرار والسماح |
| `src/gp2/AdminPages.tsx` | شاشات الأدمن والمدقق |
| `src/gp2/DeliveryPages.tsx` | شاشات الناقل والإسناد واستلام الوحدة والتسوية |
| `src/gp2/ForecastPages.tsx` | شاشات التنبؤ والتنبيهات والتقدير اليدوي |
| `src/gp2/FulfilmentPages.tsx` | قائمة الصرف والصرف وإدخال السيريال والشحنات |
| `src/gp2/OpsPages.tsx` | شاشات الإدارة: الاعتماد والسياسات والإعدادات والمخزون |
| `src/gp2/ParityPages.tsx` | الأدلة والإشعارات وتفاصيل العملية |
| `src/gp2/PortalApp.tsx` | هيكل البوابات الأربع والدخول والتنقل |
| `src/gp2/ProcurementPages.tsx` | شاشات الاحتياج والأوامر والمورد والاستلام والاختلاف |
| `src/gp2/RequestPages.tsx` | شاشات الطلب والخط الزمني والتحقق وتاريخ الدفتر |
| `src/gp2/admin.ts` | نداءات الأدمن والمدقق |
| `src/gp2/api.ts` | عميل الـAPI للبوابات والجلسة |
| `src/gp2/components.tsx` | بطاقة حالة العملية ولوحة الأخطاء ومركز العمليات |
| `src/gp2/context.ts` | جلسة البوابة المشتركة بين الصفحات |
| `src/gp2/delivery.ts` | أنواع وفحوص النقل والاستلام |
| `src/gp2/forecasting.ts` | أنواع وفحوص التنبؤ والتنبيه |
| `src/gp2/gp2.css` | أنماط البوابات |
| `src/gp2/listFilters.ts` | تصنيفات العرض في القوائم، لا تغيّر ترتيب الخادم |
| `src/gp2/notices.ts` | إشعارات العمليات لكل مستخدم |
| `src/gp2/operation.ts` | حالات العملية ونصوصها ومفتاح منع التكرار |
| `src/gp2/procurement.ts` | أنواع وفحوص الشراء والتغطية |
| `src/gp2/reasonRule.ts` | الحد الأدنى للمبرر وتحديثه من الخادم |
| `src/gp2/requests.ts` | أنواع الطلب والأوضاع السبعة وفحوص النموذج |
| `src/gp2/useOperation.ts` | إرسال عملية ومتابعتها حتى تُحسم |
| `src/main.tsx` | نقطة البداية: لوحة GP1 أو البوابات |
| `src/pages/Forecasts.tsx` | صفحة نتائج RAF |
| `src/pages/ForecastsSynthetic.tsx` | صفحة التنبؤ التوضيحي القديمة |
| `src/pages/Inventory.tsx` | مخزون GP1 ونتائج المحاكاة |
| `src/pages/Login.tsx` | دخول لوحة GP1 |
| `src/pages/Overview.tsx` | الصفحة الرئيسية للوحة GP1 |
| `src/pages/Requests.tsx` | طلبات GP1 |
| `src/pages/Shipments.tsx` | شحنات GP1 ودفترها |
| `src/pages/Users.tsx` | حسابات GP1 |
| `src/styles.css` | الأنماط الأساسية |
| `src/theme/ThemeProvider.tsx` | الوضع الفاتح والداكن |
| `src/theme/a11y-contrast.css` | إصلاحات التباين والعرض الضيق |
| `src/theme/appearance.css` | مظهر الأسطح |
| `src/theme/brand.css` | الشعار |
| `src/theme/dark.css` | ألوان الوضعين |
| `src/theme/login-flow.css` | صفحة الدخول |
| `src/theme/motion.css` | الحركة |
| `src/theme/polish.css` | الخطوط |
| `src/theme/qa-fixes.css` | إصلاحات بعد الفحص |
| `src/theme/requests.css` | صفحة طلبات GP1 |
| `src/theme/ui-consistency.css` | توحيد الأبعاد |
| `src/theme/workspace.css` | هيكل مساحة العمل |
| `src/types.ts` | أنواع GP1 المشتركة مع الـAPI |
| `src/utils/core.ts` | قواعد العرض المحاكى والتصدير الآمن |
| `src/vite-env.d.ts` | أنواع أداة البناء |
<!-- /gen -->

### 7.2 العقد

<!-- gen:files-chaincode -->
| الملف | وظيفته |
|---|---|
| `chaincode/shipment/Dockerfile` | صورة العقد الذكي التي تعمل بجانب كل peer |
| `chaincode/shipment/src/contract.ts` | عقد GP1 الأول `WethaqShipment`: الشحنات وحلقة الطلب القديمة |
| `chaincode/shipment/src/index.ts` | يصدّر العقدين معًا، والأول يبقى الافتراضي |
| `chaincode/shipment/src/requestRules.ts` | قواعد حلقة الطلب القديمة (الإصدار 3) |
| `chaincode/shipment/src/rules.ts` | القواعد الخمس لمعاملات الشحن في GP1، يستعملها العقد والـAPI المحلي |
| `chaincode/shipment/src/supply/access.ts` | من يقرأ أي كائن من الدفتر (`canRead`) وما يُحجب عن الناقل |
| `chaincode/shipment/src/supply/canonical.ts` | كتابة JSON بترتيب ثابت وحساب SHA-256، ليتطابق ناتج كل peer |
| `chaincode/shipment/src/supply/contract.ts` | غلاف Fabric للعقد `WethaqSupply`: يصل كل دالة باسمها |
| `chaincode/shipment/src/supply/ctx.ts` | واجهة السياق التي تحتاجها الدوال، ليعمل نفس الكود محليًا |
| `chaincode/shipment/src/supply/errors.ts` | رموز الأخطاء التي توقف المعاملة قبل أي كتابة |
| `chaincode/shipment/src/supply/fifo.ts` | توزيع المخزون على الطلبات المنتظرة بترتيب الاعتماد |
| `chaincode/shipment/src/supply/functions.ts` | سجل كل دوال الكتابة، ودالة `VoidOperation` |
| `chaincode/shipment/src/supply/history.ts` | قراءة تاريخ الكائن وسجل عملياته من الدفتر (F-02) |
| `chaincode/shipment/src/supply/identity.ts` | يقرأ المنظمة والدور والنطاق من الشهادة، ويفحص حق الاستدعاء |
| `chaincode/shipment/src/supply/model.ts` | أشكال السجلات ومفاتيحها، واشتقاق الحالات، وفحص الثوابت |
| `chaincode/shipment/src/supply/operation.ts` | المقدمة المشتركة لكل كتابة: المدخلات، الهوية، منع التكرار، الوقت، الرفض المسجل |
| `chaincode/shipment/src/supply/outbound.ts` | حسم اختلاف استلام الوحدة: Found وReissue وSettle |
| `chaincode/shipment/src/supply/phase01.ts` | دوال الطلب والاعتماد والحصة والإلغاء (CC-01 إلى CC-10 عدا CC-04) |
| `chaincode/shipment/src/supply/phase02.ts` | دوال الصرف ومتابعة التوزيع (CC-11، CC-12) |
| `chaincode/shipment/src/supply/phase03.ts` | دوال الشراء والمورد والاستلام في المستودع والاختلاف (CC-13 إلى CC-18، CC-22، CC-24، CC-26 إلى CC-28) |
| `chaincode/shipment/src/supply/phase04.ts` | دوال الناقل واستلام الوحدة والتسوية (CC-19، CC-20، CC-21، CC-23، CC-25) |
| `chaincode/shipment/src/supply/reads.ts` | دوال القراءة الأربع |
| `chaincode/shipment/src/supply/schema.ts` | فحص شكل المدخلات ورفض أي حقل زائد |
| `chaincode/shipment/src/supply/time.ts` | شهر الحصة بتوقيت الرياض وفحص انحراف الوقت |
| `chaincode/shipment/src/supply/txstate.ts` | ذاكرة المعاملة التي تجعل الكتابة مقروءة داخل نفس المعاملة |
| `chaincode/shipment/vitest.config.mjs` | إعداد اختبارات العقد |
<!-- /gen -->

### 7.3 الـAPI

<!-- gen:files-api -->
| الملف | وظيفته |
|---|---|
| `wethaq-api/.env.example` | كل متغيرات البيئة مع شرحها |
| `wethaq-api/Dockerfile` | صورة الـAPI |
| `wethaq-api/docker-compose.yml` | PostgreSQL للتطوير على المنفذ 5434 |
| `wethaq-api/migrations/001_init.sql` | جداول GP1 الأساسية والسجل المحلي |
| `wethaq-api/migrations/002_password_policy.sql` | كلمات المرور المؤقتة وانتهاؤها |
| `wethaq-api/migrations/003_ledger_sync.sql` | مزامنة الدفتر وسجل التدقيق |
| `wethaq-api/migrations/004_integrity.sql` | قيود الكميات ومنع تعديل سجل التدقيق |
| `wethaq-api/migrations/005_sessions.sql` | إلغاء الجلسات ونسختها |
| `wethaq-api/migrations/006_cancel_partial_return.sql` | إلغاء واستلام جزئي وإرجاع في GP1 |
| `wethaq-api/migrations/007_supply_requests.sql` | طلبات الاحتياج في الحلقة القديمة |
| `wethaq-api/migrations/008_unit_authorizations.sql` | القطع المسموحة لكل وحدة في الحلقة القديمة |
| `wethaq-api/migrations/009_portals_roles.sql` | البوابات والأدوار التسعة والموردون والناقلون |
| `wethaq-api/migrations/010_operations_sync.sql` | محرك العمليات والمتابعة وحالة الدفتر |
| `wethaq-api/migrations/011_db_roles.sql` | دورا قاعدة البيانات `wq_app` و`wq_projector` |
| `wethaq-api/migrations/012_requests_policy_stock.sql` | الطلب الجديد والسياسات والحصة والمخزون |
| `wethaq-api/migrations/013_fulfilment_shipments.sql` | الشحنات وحركة السيريال وموقف المخزون |
| `wethaq-api/migrations/014_procurement_supplier.sql` | أوامر الشراء والاستلام والاختلافات |
| `wethaq-api/migrations/015_delivery_receipt.sql` | أعمدة النقل على الشحنة |
| `wethaq-api/migrations/016_forecasting.sql` | تشغيلات التنبؤ والتنبيهات ودور `wq_forecast` |
| `wethaq-api/migrations/017_admin_users.sql` | سجل تغييرات الصلاحيات ودور GP2 Portal |
| `wethaq-api/migrations/018_need_attribution.sql` | من تسبب في الاحتياج الآلي (F-03) |
| `wethaq-api/migrations/019_forecast_run_owner.sql` | مالك تشغيل التنبؤ |
| `wethaq-api/migrations/020_manual_estimates.sql` | التقدير اليدوي |
| `wethaq-api/migrations/021_projection_integrity.sql` | حسابات بديلة لبلوك يسمي حسابًا مجهولًا، وأنواع فحص جديدة |
| `wethaq-api/migrations/022_delivery_date_proposal.sql` | اقتراحات تاريخ التسليم |
| `wethaq-api/migrations/023_private_text_commitments.sql` | أعمدة الرقم العشوائي السري لبصمات النصوص |
| `wethaq-api/migrations/024_recovery_paths.sql` | سحب الكمية غير المشحونة من الأمر، وسحب المهمة من الناقل |
| `wethaq-api/scripts/fabric-supply-smoke.cjs` | فحص سريع لعقد GP2 على شبكة تعمل |
| `wethaq-api/scripts/openapi.py` | يولّد وصف واجهة الـAPI |
| `wethaq-api/src/app.ts` | تطبيق Express ومسارات GP1 |
| `wethaq-api/src/auth.ts` | كلمات المرور والتوكن وأدوار GP1 |
| `wethaq-api/src/cli/blockcheck.ts` | يعيد كل بلوك ويفحص الثوابت بعده |
| `wethaq-api/src/cli/bootstrap.ts` | أول تشغيل بأدمن واحد بلا بيانات عرض |
| `wethaq-api/src/cli/contentcheck.ts` | يقارن النصوص والسيريال وسجل التنبؤ ببصماتها على الدفتر |
| `wethaq-api/src/cli/isolate-gp2-demo-accounts.ts` | يعزل حسابات GP2 القديمة عن لوحة GP1 مع تراجع |
| `wethaq-api/src/cli/memory-server.ts` | خادم في الذاكرة للعرض والاختبار |
| `wethaq-api/src/cli/migrate.ts` | يطبق الترحيلات الناقصة |
| `wethaq-api/src/cli/nfr.ts` | قياسات الأداء والأمان لـGP1 |
| `wethaq-api/src/cli/portal-server.ts` | يشغّل بوابة GP2 واحدة وحدها على Fabric |
| `wethaq-api/src/cli/rebuild.ts` | يعيد بناء حالة الدفتر من البلوك 0 ويقارن |
| `wethaq-api/src/cli/repair.ts` | إصلاح محدود لنسخة PostgreSQL مستعادة، والافتراضي فحص بلا تعديل |
| `wethaq-api/src/cli/seed.ts` | أمر البذر |
| `wethaq-api/src/config.ts` | قراءة الإعدادات ورفض غير الآمن منها |
| `wethaq-api/src/db.ts` | الاتصال بـPostgreSQL والمعاملات |
| `wethaq-api/src/env.ts` | يحمّل ملف `.env` |
| `wethaq-api/src/events.ts` | إشعارات التغيير للوحة GP1 |
| `wethaq-api/src/gp2/adminRoutes.ts` | مسارات الأدمن والمدقق |
| `wethaq-api/src/gp2/contentCheck.ts` | مقارنة المحتوى المخزن خارج الدفتر ببصماته |
| `wethaq-api/src/gp2/fabricSupplyLedger.ts` | تنفيذ واجهة الدفتر على Fabric |
| `wethaq-api/src/gp2/forecasting.ts` | مسارات التنبؤ ومقيّم التنبيهات |
| `wethaq-api/src/gp2/ids.ts` | الرقم التالي لكل كائن مع تجاوز المستخدم على الدفتر |
| `wethaq-api/src/gp2/ledger.ts` | واجهة الدفتر المشتركة بين التنفيذين |
| `wethaq-api/src/gp2/ledgerHistory.ts` | يجمع تاريخ الطلب من الدفتر فقط |
| `wethaq-api/src/gp2/localSupplyLedger.ts` | سجل التطوير: يشغّل كود العقد نفسه بلا Fabric |
| `wethaq-api/src/gp2/operations.ts` | محرك العمليات: من الطلب إلى النتيجة المؤكدة |
| `wethaq-api/src/gp2/phase01Routes.ts` | مسارات الطلب والاعتماد والسياسات والتحقق |
| `wethaq-api/src/gp2/phase02Routes.ts` | مسارات المخزون والصرف والشحنات |
| `wethaq-api/src/gp2/phase03Routes.ts` | مسارات الشراء والمورد والاستلام والاختلاف |
| `wethaq-api/src/gp2/phase04Routes.ts` | مسارات الناقل واستلام الوحدة والتسوية |
| `wethaq-api/src/gp2/portalApp.ts` | تطبيق بوابة واحدة بلا مسارات GP1 |
| `wethaq-api/src/gp2/projection.ts` | يحول مفاتيح الدفتر إلى جداول ويقارنها عمودًا عمودًا |
| `wethaq-api/src/gp2/projector.ts` | المتابِع: يقرأ البلوكات بالترتيب ويكتب الجداول |
| `wethaq-api/src/gp2/projectorHealth.ts` | هل لحقت قاعدة البيانات بالدفتر |
| `wethaq-api/src/gp2/rebuild.ts` | إعادة البناء والمقارنة |
| `wethaq-api/src/gp2/repair.ts` | يتحقق من الدفتر ثم يصلح الأعمدة المشتقة منه |
| `wethaq-api/src/gp2/resumer.ts` | يكمل العمليات التي لم تُعرف نتيجتها |
| `wethaq-api/src/gp2/routes.ts` | دخول البوابات والعمليات والبث والمطابقة |
| `wethaq-api/src/gp2/runtime.ts` | يشغّل الدفتر والمتابِع والمكمّل مع الخادم |
| `wethaq-api/src/gp2/textCommitment.ts` | بصمة النص برقم عشوائي سري لا يصل إلى الدفتر |
| `wethaq-api/src/ledger/fabric.ts` | اتصال GP1 بـFabric |
| `wethaq-api/src/ledger/index.ts` | يختار الدفتر حسب `LEDGER_MODE` بلا رجوع صامت |
| `wethaq-api/src/ledger/local.ts` | سجل GP1 المحلي للتطوير |
| `wethaq-api/src/ledger/types.ts` | أنواع دفتر GP1 |
| `wethaq-api/src/logger.ts` | سجل JSON يخفي الأسرار |
| `wethaq-api/src/seed.ts` | بيانات العرض، وتُمرر عبر الدفتر |
| `wethaq-api/src/server.ts` | يشغّل الخادم ويوقفه |
| `wethaq-api/src/services/analytics.ts` | يقدم نتائج التحليل مع بصمتها |
| `wethaq-api/src/services/audit.ts` | يكتب سجل التدقيق |
| `wethaq-api/src/services/bootstrap.ts` | تهيئة تركيب حقيقي |
| `wethaq-api/src/services/common.ts` | أخطاء HTTP وأدوات مشتركة |
| `wethaq-api/src/services/consistency.ts` | مطابقة شحنات GP1 مع الدفتر |
| `wethaq-api/src/services/gp2DemoIsolation.ts` | منطق عزل حسابات GP2 |
| `wethaq-api/src/services/inventory.ts` | موقف مخزون GP1 |
| `wethaq-api/src/services/ledgerIds.ts` | أرقام GP1 عند تأخر القاعدة عن الدفتر |
| `wethaq-api/src/services/lists.ts` | قوائم GP1 بصفحات |
| `wethaq-api/src/services/operations.ts` | مزامنة عمليات GP1 |
| `wethaq-api/src/services/requests.ts` | حلقة الطلب القديمة |
| `wethaq-api/src/services/shipments.ts` | شحنات GP1 |
| `wethaq-api/src/services/state.ts` | الحالة الكاملة للوحة GP1 |
| `wethaq-api/src/services/users.ts` | حسابات GP1 |
| `wethaq-api/vitest.config.ts` | إعداد اختبارات الـAPI |
<!-- /gen -->

### 7.4 التنبؤ والتحليل

<!-- gen:files-forecast -->
| الملف | وظيفته |
|---|---|
| `analysis/run_all.sh` | يعيد كل نتائج التحليل من البيانات الأصلية بأمر واحد |
| `analysis/scripts/assess.py` | تقييم مجموعتي البيانات (RAF والاصطناعية) قبل النمذجة |
| `analysis/scripts/check_manifest.py` | يتأكد أن ملفات النتائج والسكربتات لم تتغير عن بصماتها، بلا حاجة للبيانات |
| `analysis/scripts/compare_results.py` | يقارن نتائج إعادة التشغيل بالنتائج المحفوظة رقمًا رقمًا |
| `analysis/scripts/forecast.py` | مقارنة طرق التنبؤ ونموذج التعزيز المتدرج على تقسيم واحد |
| `analysis/scripts/forecast_ablation_no_flight_cycles.py` | نفس المقارنة بلا متغير دورات الطيران، لقياس أثره |
| `analysis/scripts/inventory_backorder.py` | محاكاة المخزون مع بقاء الطلب غير الملبى منتظرًا (WA-31، WA-32) |
| `analysis/scripts/inventory_export.py` | ينقل نتائج المحاكاة إلى ملف تقرؤه الواجهة، بلا إعادة حساب |
| `analysis/scripts/inventory_sim.py` | محاكاة سياسات المخزون الأصلية على البيانات الاصطناعية، والطلب غير الملبى يُفقد |
| `analysis/scripts/leakage_check.py` | يثبت أن التنبؤ لا يتغير عند تغيير المستقبل |
| `analysis/scripts/raf_export.py` | يجمع نتائج RAF المجمّعة ويولد 40 سلسلة اصطناعية للرسم، بلا أي سلسلة RAF |
| `analysis/scripts/report_tables.py` | يكتب جداول القسم 7.6 من ملفات النتائج، ويفحص أنها لم تُعدّل باليد |
| `analysis/scripts/rolling_raf.py` | تقييم متدرج بأربع نقاط بداية على RAF وضبط ثوابت التنعيم |
| `analysis/scripts/segments_raf.py` | يقيّم نموذج الخدمة حسب نوع الطلب، ويحاكي القطع الجديدة، ويقيس تغطية المدى |
| `analysis/scripts/walkforward_service.py` | يقيّم نموذج الخدمة نفسه على RAF بلا تعديل |
| `analysis/scripts/write_manifest.py` | يكتب بصمات النتائج والسكربتات والبيانات والإصدارات |
| `forecast-service/wethaq_forecast/__init__.py` | تعريف الحزمة |
| `forecast-service/wethaq_forecast/model.py` | نموذج التنبؤ: SES وSBA والإحماء وتقدير المجموعة |
| `forecast-service/wethaq_forecast/service.py` | يحجز التشغيل ويحسبه ويكتبه ويستعيد المتوقف |
<!-- /gen -->

### 7.5 التشغيل والشبكة

<!-- gen:files-ops -->
| الملف | وظيفته |
|---|---|
| `.github/scripts/pull-image.sh` | يسحب صورة Docker أساسية من أول سجل صور يخدمها، بمحاولات محدودة |
| `.github/scripts/sample-resources.sh` | يقيس استهلاك المعالج والذاكرة كل ثانيتين أثناء فحص arm64 |
| `.github/scripts/summarize-resources.py` | يلخص قياسات الموارد في جدول |
| `.github/scripts/timed.sh` | يشغّل أمرًا ويسجل مدته ورمز خروجه |
| `.github/workflows/browser-qa.yml` | CI: اختبارات المتصفح للوحة الأصلية بأحجام مختلفة، والوضع الحي على سجل محلي |
| `.github/workflows/checks.yml` | CI: الأنواع، والاختبارات، والبناء، وESLint، والترحيلات على PostgreSQL 16، وصور Docker، وفحص الأسرار، وبصمات نتائج التحليل |
| `.github/workflows/fabric.yml` | تشغيل يدوي: الـAPI على شبكة Fabric حقيقية داخل جهاز GitHub |
| `.github/workflows/gp2-fabric-az.yml` | تشغيل السيناريو الكامل على شبكة Fabric مؤقتة |
| `.github/workflows/gp2-fabric.yml` | تشغيل تجارب GP2 على شبكة Fabric مؤقتة |
| `.github/workflows/gp2-portal-isolation.yml` | تجربة عزل البوابات الأربع على Fabric مؤقت |
| `.github/workflows/oracle-arm64-readiness.yml` | تشغيل يدوي: هل يعمل كل شيء على معالج arm64 |
| `demo-env/apply-fixtures.sh` | يضيف المستودع والسياسات وتاريخ الطلب التجريبي وتنبؤًا واحدًا |
| `demo-env/bringup.sh` | يشغّل بيئة العرض المعزولة كاملة بأمر واحد، بسجل محلي |
| `demo-env/docker-compose.yml` | PostgreSQL خاص ببيئة العرض فقط |
| `demo-env/fabric-iso/down.sh` | يحذف شبكة Fabric المعزولة فقط |
| `demo-env/fabric-iso/iso.env` | أسماء ومنافذ الشبكة المعزولة |
| `demo-env/fabric-iso/isolate.py` | ينسخ شبكة العينات بأسماء ومنافذ مختلفة، ويتوقف إن بقي اسم أصلي |
| `demo-env/fabric-iso/status.sh` | يعرض الشبكتين جنبًا إلى جنب |
| `demo-env/fabric-iso/up.sh` | يشغّل شبكة Fabric معزولة بجانب شبكة الفريق |
| `demo-env/fabric-iso/verify.sh` | يفحص الشبكة المعزولة |
| `demo-env/fixtures/az-local.mjs` | مسار كامل من المخزون إلى الاستلام على السجل المحلي |
| `demo-env/fixtures/historical-demand.sql` | طلب تاريخي اصطناعي ليعمل التنبؤ في العرض (WA-60) |
| `demo-env/health.sh` | يفحص صحة بيئة العرض |
| `demo-env/start.sh` | يشغّل بيئة العرض بعد إيقافها، والبيانات باقية |
| `demo-env/stop.sh` | يوقف بيئة العرض بعد التأكد أن البرامج لها |
| `deploy/Caddyfile` | خادم الويب: الواجهة و`/api` على عنوان واحد مع سياسة CSP |
| `deploy/check-csp-hash.mjs` | يفشل إذا لم تسمح سياسة CSP بسكربت الصفحة |
| `deploy/compose.portal-isolation.yml` | يشغّل البوابات الأربع في حاويات منفصلة للتجربة |
| `deploy/compose.yml` | تشغيل مقترح على خادم Linux واحد |
| `deploy/production.env.example` | مثال إعدادات التشغيل على خادم، بلا أسرار |
| `fabric/backup.sh` | نسخة احتياطية لدفاتر Fabric والشهادات والهويات |
| `fabric/block-per-transaction.sh` | يعرض أو يغيّر عدد المعاملات في الكتلة على قناة تعمل، مع إمكانية الرجوع (NFR-03) |
| `fabric/client-orgs.sh` | يضبط سياسة القناة ويضيف Org3 وOrg4 بلا peers |
| `fabric/deploy-chaincode.sh` | يبني العقد وينشره أول مرة |
| `fabric/down.sh` | حذف الشبكة (نفس `reset.sh`) |
| `fabric/enroll-identities.sh` | يسجل هويات التطبيق والأدوار من خوادم الشهادات |
| `fabric/install.sh` | تنزيل Fabric بإصدارات وبصمات مثبتة |
| `fabric/lib.sh` | إعدادات مشتركة لسكربتات الشبكة |
| `fabric/query.sh` | يقرأ الدفتر مباشرة من peer بلا الـAPI |
| `fabric/recovered/Dockerfile` | صور البيئة المستعادة |
| `fabric/recovered/check-columns.mts` | يعدل كل عمود مشتق من الدفتر ويتأكد أن الفحص يلاحظه (WA-20) |
| `fabric/recovered/check-dates.mjs` | من يغيّر تاريخ التسليم. يكتب سجلات، لشبكة مؤقتة فقط (WA-16) |
| `fabric/recovered/check-fixes.sh` | يثبت إصلاحات 27 ديسمبر قبل وبعد |
| `fabric/recovered/check-messages.mjs` | يفحص الرسائل المصححة في المتصفح |
| `fabric/recovered/compose.yml` | خدمات الشبكة المستعادة كلها في مشروع معزول |
| `fabric/recovered/history.mjs` | كل صف أصلي ما زال موجودًا في القاعدة المحدثة |
| `fabric/recovered/live-checks.mjs` | فحوص عبر الـAPI على الشبكة المستعادة |
| `fabric/recovered/portals.mjs` | دخول كل البوابات وعزل الأدوار ومطابقة الشحنات |
| `fabric/recovered/probe-dates.mts` | يسأل العقد بلا كتابة عن أجوبة تاريخ التسليم |
| `fabric/recovered/recover.sh` | استعادة الشبكة الأصلية وتشغيلها وإيقافها ونسخها |
| `fabric/recovered/trial-contract.sh` | تجربة ترقية العقد على نسخة مؤقتة قبل الترقية الفعلية، مع قياس السرعة |
| `fabric/recovered/ui-check.mjs` | فحص الصفحات في المتصفح، اختياري |
| `fabric/recovered/update-app.sh` | تحديث التطبيق فقط مع نسخة وتراجع |
| `fabric/recovered/upgrade-contract.sh` | ترقية العقد والتطبيق معًا مع نسخة وتراجع |
| `fabric/renew-identities.sh` | تجديد شهادات هوية التطبيق |
| `fabric/reset.sh` | يحذف الشبكة ودفترها بعد تأكيد مكتوب |
| `fabric/restore.sh` | يستعيد الشبكة من نسخة، ويحل محل الحالية |
| `fabric/revocation-drill.sh` | تجربة إلغاء شهادة بهوية مؤقتة |
| `fabric/revoke-identity.sh` | يلغي هوية ويجعل الـpeers تطبق الإلغاء |
| `fabric/role-identities.conf` | قائمة هويات الأدوار ونطاق كل واحدة |
| `fabric/setup.sh` | تنزيل أول مرة (يستدعي نفس خطوات التثبيت) |
| `fabric/start.sh` | يشغّل شبكة موقوفة بنفس دفترها |
| `fabric/stop.sh` | يوقف الشبكة ويحفظ الدفتر |
| `fabric/up.sh` | ينشئ شبكة جديدة بدفتر فارغ. `--recreate` يحذف الموجودة |
| `fabric/upgrade-chaincode.sh` | ينشر عقدًا معدلًا بتسلسل جديد على نفس الدفتر |
| `fabric/verify-network.sh` | يفحص الحاويات والقناة وتعريف العقد والشهادات |
<!-- /gen -->

### 7.6 التقييم

<!-- gen:files-evaluation -->
| الملف | وظيفته |
|---|---|
| `evaluation/closure/admin-concurrency.mjs` | تعديلات أدمن متزامنة على PostgreSQL حقيقي |
| `evaluation/closure/rollback-concurrency.mjs` | التراجع عن عزل الحسابات أثناء تغييرات متزامنة |
| `evaluation/demo/gp2-demo-reference.sql` | موردون وناقلون وحسابات العرض لقاعدة جديدة |
| `evaluation/f02/probe-history.mjs` | يفحص تاريخ الطلب على شبكة Fabric، ويكتب سجلات تجريبية |
| `evaluation/gf/actor-revocation-ci.mts` | تجربة إيقاف حساب أثناء عملية معلقة على Fabric معزول |
| `evaluation/gf/content-tamper.sh` | يجرب تعديل المحتوى على شبكة مؤقتة ويتأكد أن gp2:content يكشفه |
| `evaluation/gf/e04-data-independence.mjs` | يثبت أن بيانات مهام الجلسات مستقلة عن بعضها |
| `evaluation/gf/e04-prep.mjs` | يجهز بيانات مشارك واحد للجلسة |
| `evaluation/gf/gf-az.mjs` | سيناريو القبول الكامل S0 إلى S15 على Fabric |
| `evaluation/gf/gf-demo.sql` | حسابات وبيانات التقييم |
| `evaluation/gf/gf-drill.mjs` | تمرين استعادة قاعدة البيانات من نسخة قديمة |
| `evaluation/gf/gf-nfr03-conc2.mjs` | أداء الصرف والاستلام بعشر عمليات متزامنة |
| `evaluation/gf/gf-nfr03-receive-supply.mjs` | أداء استلام التوريد المتزامن |
| `evaluation/gf/gf-nfr03.mjs` | أداء الكتابة المتتابعة والمتزامنة والقراءة |
| `evaluation/gf/gf-sec-api.mjs` | كل مسار بكل دور غير مخول: يجب أن يُرفض |
| `evaluation/gf/gf-sec-cc.mts` | كل دالة عقد بكل هوية غير مخولة، مباشرة على Fabric |
| `evaluation/gf/nfr03-batch-experiment.mjs` | تجربة أثر BatchTimeout على مفتاح مخزون واحد |
| `evaluation/gf/peer-recovery-ci.mjs` | تجربة توقف نظير وعودته على Fabric معزول |
| `evaluation/gf/portal-isolation-ci.mjs` | فحص عزل البوابات الأربع على Fabric معزول |
| `evaluation/phases/p00a/Dockerfile` | صورة عقد تجربة 00A، تجربة مؤقتة |
| `evaluation/phases/p00a/add-client-org.sh` | تجربة إضافة منظمة بلا peer |
| `evaluation/phases/p00a/alt.cjs` | تجربة قراءة البلوكات بهوية منظمة عميلة |
| `evaluation/phases/p00a/index.js` | عقد تجريبي مؤقت لفحص الهوية والسمات |
| `evaluation/phases/p00a/node22-ca.Dockerfile` | صورة Node 22 بشهادة الوكيل لبيئة التجربة |
| `evaluation/phases/p00a/p00a-pw.config.ts` | إعداد متصفح لإعادة اختبار GP1 في 00A |
| `evaluation/phases/p00a/run1.cjs` | تجربة التوقيع بهوية Org3 وOrg4 |
| `evaluation/phases/p00a/s4.cjs` | تجربة سياسة المصادقة |
| `evaluation/phases/p00a/scan.cjs` | قراءة محتوى البلوكات في التجربة |
| `evaluation/phases/p00a/spike.cjs` | عميل مشترك لتجارب 00A |
| `evaluation/phases/p00b/crash.mts` | يترك عمليات معلقة كأن الـAPI تعطل |
| `evaluation/phases/p00b/crash2.mts` | نفس تجربة التعطل، التشغيل الثاني |
| `evaluation/phases/p00b/http.sh` | فحص مسارات البوابات على Fabric |
| `evaluation/phases/p00b/p0-05-client-smoke.cjs` | كل هوية عميلة تتصل وتقرأ |
| `evaluation/phases/p00b/p0-10-supply-smoke.cjs` | العقد الجديد بجانب القديم، وسباق العملية الواحدة |
| `evaluation/phases/p01/e2e-p1.mjs` | قبول المرحلة 01 على Fabric |
| `evaluation/phases/p02/e2e-p2.mjs` | قبول المرحلة 02 على Fabric |
| `evaluation/phases/p03/e2e-p3.mjs` | قبول المرحلة 03 على Fabric |
| `evaluation/phases/p03/p3-demo-accounts.sql` | حسابات المرحلة 03 |
| `evaluation/phases/p04/e2e-p4.mjs` | قبول المرحلة 04 والمسار الكامل على Fabric |
| `evaluation/phases/p04/p4-demo-accounts.sql` | حسابات وناقلو المرحلة 04 |
| `evaluation/phases/p04/pw-setup.mjs` | يجهز سياسة ومخزونًا لاختبارات المتصفح |
| `evaluation/phases/p05/e2e-p5.mjs` | قبول المرحلة 05 مع خدمة التنبؤ الحقيقية |
| `evaluation/phases/p05/forecasting-spec-fixture.mjs` | بيانات ثابتة لاختبار شاشة التنبؤ |
| `evaluation/phases/p05/p5-demo-parts.sql` | قطع اصطناعية إضافية لإعادة التجربة |
| `evaluation/upgrade/f03-fabric-checks.mjs` | فحوص F-03 على شبكة جديدة |
| `evaluation/upgrade/f03-upgrade-checks.mjs` | فحوص F-03 قبل الترقية وبعدها |
<!-- /gen -->
