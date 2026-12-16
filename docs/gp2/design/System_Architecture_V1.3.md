# وثاق — System Architecture V1.3 (GP2)

**التاريخ:** 15 Dec 2026 · **الإصدار:** V1.3 · **الحالة:** [PLANNED] Proposed Design، مشروطة بالـ spike والتحقق

**تغييرات V1.3 (Final Design Consistency Patch V1، 15 Dec 2026، مزامنة فقط، FDP-11):** (1) حذف أي حسم للمعاملة المجهولة بالعمر أو ارتفاع البلوك، ونموذج المحاولة "ربما أُرسلت" والاستئناف §8.1 و§12 (FDP-04)؛ (2) كاتب إسقاط واحد من البلوكات بترتيب (block، txIndex)، والبوابات تسجل نتيجة الالتزام فقط §8.6 (FDP-05)؛ (3) FIFO بتسلسل الاعتماد الملتزم §8.3، والشهر من `approvedAt` §8.4 (FDP-12)؛ (4) hash التنبؤ عند تحويل التنبيه، والتنبيه يُقيّم أيضًا عند اكتمال تنبؤ جديد AD-09 و§7 و§10 (FDP-10)؛ (5) أسماء الدوال حسب Chaincode V1.2 §9.2؛ (6) فصل المهام بـ actorId §11.2 (FDP-08)؛ (7) المسارات `/api/v1/...` §3؛ (8) الاعتماد يحجز المتاح والباقي عجز §8.2. **عند التعارض مع Database V1.2 أو Chaincode V1.2 أو API V1.1، تحكم Final Design Consistency Patch V1.**

**تغييرات V1.2 (Cross-Document Correction Register V1، مزامنة فقط):** (1) النطاق في الهوية (`wq.unit`، `wq.supplier`، `wq.carrier`) يُفرض في الـ chaincode على مستوى المورد §5.1 و§6.2؛ (2) قيد خصوصية القناة بصياغته الكاملة، وتصنيف أنواع الخصوصية §11.3 (CR-15)؛ (3) الـ SSE يرسل DTO مفلترًا لا أحداث Fabric، وكل دوال القراءة في الـ chaincode بمصفوفة رؤية واحدة §11.3 (CR-08)؛ (4) إعادة البناء من write sets المعاملات الصالحة بأداة CLI، والأحداث للإشعار والمزامنة §8.6 و§12.1 (CR-07)؛ (5) فصل حالة الالتزام عن حالة الإسقاط §8.6 (CR-10)؛ (6) السيريال على السلسلة بمعرّف مشتق `sid` §7 (CR-05)؛ (7) اسم الفرع (CR-25).

**تغييرات V1.1 (مراجعة سارة، 14 Dec 2026):** ثمانية تصحيحات: (1) ثلاث نتائج مختلفة للمعاملة المرفوضة §8.5؛ (2) الـ hold في PostgreSQL مؤقت وليس حجزًا، ولا يُحرر بانتهاء المهلة والنتيجة مجهولة §8.1؛ (3) Operation ID ثابت وTransaction ID جديد لكل محاولة، والـ chaincode يمنع التنفيذ المكرر §8.2؛ (4) Org3/Org4 بلا peers مشروطة بالـ spike [OPEN] §6.1؛ (5) أربعة مستويات للهوية، ولا ندّعي استقلالًا إنتاجيًا §5.1؛ (6) تحديث الإسقاط وتسجيل الحدث والـ checkpoint في معاملة واحدة §8.6؛ (7) فصل إعادة البناء من السلسلة عن النسخ الاحتياطي §12.1؛ (8) الثانيتان هدف تقييم لا نتيجة §3.

**وسوم الأدلة:** [PROVEN] مثبت في GP1 على main · [UNMERGED] في فرع غير مدموج · [ASSUMPTION] افتراض تصميم · [PLANNED] مخطط لم يُنفذ · [OPEN] يحتاج اختبارًا أو قرارًا.
**يبني على:** Proposed Requirements Baseline V1.3، والكود الحالي (main `ce9ba15` + فرع `rose/request-warnings` @ `4be503d` غير مدموج، وأصله `feat/request-loop` @ `a91245f`؛ تحقق محلي من الحزمة وTQ-01، لا من GitHub مباشرة).

> **الخلاصة:** وثاق تطبيق ويب واحد بأربع بوابات، فوق PostgreSQL وشبكة Hyperledger Fabric محلية بأربع منظمات: منظمتان تشغّلان peers وتصادقان (Operations وUnits)، ومنظمتان بلا بنية تحتية (Supplier وDelivery) لكل منهما CA وهوية خاصة. كل بوابة تعمل كعملية API مستقلة **لا تملك إلا مفاتيح منظمتها**. الـ chaincode هو مصدر الحقيقة لحالات الطلب والحصص والحجز، وPostgreSQL نسخة تشغيلية تُطابَق مع السلسلة ولا تُصحّح بصمت. الـ AI خدمة Python منفصلة تقرأ ولا تكتب على السلسلة.
>
> كل ما هنا قرار تصميم للفريق (**AD-xx**)، يُعرض على المشرفة في التقرير والعروض الدورية، وعدم اعتراضها لا يُسجل كموافقة.

---

## 0. قرارات المعمارية (ملخص)

| ID | القرار | البديل المرفوض ولماذا |
|---|---|---|
| AD-01 | 9 أدوار ← 4 بوابات ← 4 منظمات Fabric، والأعداد الثلاثة **غير متساوية عمدًا** | منظمة لكل دور: 9 peers على جهاز واحد بلا فائدة ثقة إضافية |
| AD-02 | Org1 (Operations) وOrg2 (Units) تشغّلان peer وتصادقان؛ Org3 (Supplier) وOrg4 (Delivery) client-only **[OPEN] مشروط بنجاح الـ spike** (§6.1) | peer لكل منظمة: ضعف الموارد، والمورد والناقل لا يحتاجان نسخة كاملة من السجل لدورهما |
| AD-03 | أربع عمليات API (portal gateways) من نفس الكود، كل واحدة تحمل مفاتيح منظمتها فقط | API واحد بكل المفاتيح (الوضع الحالي): يجعل ادعاء استقلال الجهات غير صادق |
| AD-04 | هوية Fabric **لكل دور ولكل جهة** (role identity) بـ attribute `wq.role`؛ المستخدم الفرد يُنسب بمعرّفه داخل المعاملة | هوية لكل مستخدم: Won't في GP2 (إدارة شهادات لكل حساب) |
| AD-05 | الـ chaincode مصدر الحقيقة للحالات والثوابت: الأحقية، الحصة، الحجز، الكميات، فصل المهام، منع التكرار | فرضها في الـ API فقط: لا يحمي من استدعاء مباشر (T4) ولا يبرر وجود السلسلة |
| AD-06 | المخزون والحصص **مفاتيح على السلسلة** (`STOCK~item~loc`، `QUOTA~unit~item~month`)، وتعارض MVCC يمنع التخصيص المزدوج | حجز في PostgreSQL فقط: السلسلة لا تعرف إن تجاوز مجموع الحجز الرصيد |
| AD-07 | المحتوى (المبررات، قوائم السيريال، سجل التنبؤ) في PostgreSQL، وhash له على السلسلة | المحتوى على السلسلة: حساس ولا يُحذف، ويكبر السجل |
| AD-08 | Outbox + event listener + reconciliation ([PROVEN] للشحنات في GP1) يُعمم على كل العمليات الجديدة، مع Operation ID ثابت لكل عملية تجارية | معاملة موزعة (2PC) بين PostgreSQL وFabric: غير ممكنة عمليًا |
| AD-09 | خدمة تنبؤ Python منفصلة تكتب في `forecast_runs` فقط، والتنبيه يُحسب في api-ops بعد كل معاملة مخزون ملتزمة **وعند اكتمال كل تشغيل تنبؤ** (V1.3، FDP-10) | AI داخل الـ chaincode: غير حتمي، ويكسر المصادقة |
| AD-10 | شبكة محلية على جهاز واحد (Docker Compose)، والقيد مصرّح به | شبكة على عدة خوادم: Won't في GP2 |

---

## 1. System Context Diagram

![System context](figures/01-context.png)

- **تسعة أدوار** في خمس جهات: الوحدة (Requester، Receiver)، العمليات المركزية (Management، Warehouse، Procurement، Admin، Auditor)، المورد، الناقل.
- **خارج الحدود:** IoT، الدفع والفواتير، العقود، الأنظمة العسكرية الحقيقية. لا تكامل خارجي في GP2؛ البيانات تجريبية.
- الـ AI داخل النظام لكنه **يوصي فقط**؛ القرار للمشتريات (SR-9، DD-06).

---

## 2. Logical Architecture

![Logical architecture](figures/02-logical.png)

| الطبقة | المكوّن | المسؤولية | الحالة الحالية |
|---|---|---|---|
| Presentation | React SPA بأربع قشرات بوابة | تختار البوابة حسب دور المستخدم؛ كل شاشة تظهر فقط إن كان الدور مخولًا | SPA موجودة؛ صفحة `Requests.tsx` في الفرع |
| Application | Auth + RBAC + SoD guard | JWT، صلاحية لكل مسار، فحص تعارض الأدوار على مستوى الطلب | RBAC موجود؛ SoD جديد |
| | Request service | الرفع، التحذير، الاعتماد، الإلغاء، الإغلاق | في الفرع |
| | Inventory & allocation | الحجز، الصرف الجزئي، FIFO، لوحة المخزون | OH + IT فقط |
| | Procurement service | احتياج الشراء، الاعتماد، PO، المورد | جديد |
| | Delivery & receipt | الشحنات، الناقل، الاستلام، السيريال، الاستثناءات | جزئي |
| | Alert evaluator | تنبيه العجز بعد كل عملية مخزون | قاعدة ثابتة موجودة |
| | Ledger gateway client | Outbox، الإرسال، الاستماع للأحداث، التطبيق مرة واحدة | موجود (`ledger_operations`، `event_checkpoints`) |
| | Verify & reconciliation | مطابقة PostgreSQL مع السلسلة | موجود للشحنات |
| Data | PostgreSQL 16 | البيانات التشغيلية والإسقاط (projection) | موجود |
| | Fabric channel `wethaq` | chaincode واحد بعقدين منطقيين: `RequestContract` و`ShipmentContract` | موجود (shipment + requests v3 في الفرع) |
| AI | forecast-service (Python) | التنبؤ الشهري واليدوي، والتقييم offline | سكربتات `analysis/scripts` offline |

**قاعدة:** كل خدمة تطبيق تكتب في PostgreSQL **فقط** عبر نتيجة معاملة ملتزمة على السلسلة (للبيانات التي مصدرها السلسلة)، أو مباشرة (للبيانات التشغيلية). الجدول في §7 يحدد أيهما.

---

## 3. Physical Deployment Architecture

![Physical deployment](figures/03-physical.png)

| الحاوية | الصورة | ما تحمله من أسرار | يصل إلى |
|---|---|---|---|
| caddy | caddy:2 | شهادة TLS | البوابات الأربع |
| api-ops | wethaq-api (`PORTAL=ops`) | مفاتيح هويات Org1 فقط | postgres، peer0.org1 |
| api-unit | wethaq-api (`PORTAL=unit`) | مفاتيح هويات Org2 فقط | postgres، peer0.org2 |
| api-supplier | wethaq-api (`PORTAL=supplier`) | مفتاح Org3 فقط | postgres، peer0.org1 (gateway) |
| api-delivery | wethaq-api (`PORTAL=delivery`) | مفتاح Org4 فقط | postgres، peer0.org1 (gateway) |
| postgres | postgres:16-alpine | — | داخلي فقط |
| forecast-service | python:3.12-slim | اتصال قراءة + كتابة `forecast_runs` فقط | postgres |
| Fabric | orderer، peer0.org1، peer0.org2، 4 CAs، chaincode as a service | مفاتيح الـ peers | — |

- **مسار البوابة يحدد العملية:** `/api/v1/unit/*` يذهب لـ api-unit، وهكذا (API V1.1 §2.1). مستخدم Supplier يحاول `/api/v1/ops` ← 403 `WRONG_PORTAL` لأن JWT لا يطابق البوابة.
- **الـ Projector** (V1.3): عملية واحدة داخل api-ops بدور قاعدة البيانات `wq_projector`، وهي الكاتب الوحيد لجداول الإسقاط (§8.6).
- **الحد الأدنى للعرض:** نفس التوزيع على جهاز مطور واحد. Fabric 2.5 مع `BatchTimeout` 500 ms كما في GP1.
- **الأداء [PLANNED]:** `BatchTimeout` 500 ms يقلل زمن الالتزام لكنه **لا يضمن** أن المعاملة كاملة أقل من ثانيتين. هدف NFR-03 هدف تقييم يُقاس، لا نتيجة. نقيس: زمن القراءة، زمن الكتابة من الإرسال حتى تأكيد الـ commit، Projection Lag (من الـ commit حتى تحديث PostgreSQL)، نسبة تعارض MVCC، زمن حسم الحالات المعلقة، وP95 لكل منها، بظروف اختبار موثقة (الجهاز، عدد الطلبات المتزامنة، commit الكود). نتيجة GP1 (أبطأ كتابة 536 ms) [PROVEN] لعمليات الشحن فقط على شبكة منظمتين.
- **قيد مصرّح:** كل الحاويات على جهاز واحد، و"الاستقلال" هنا **فصل مفاتيح وعمليات**، لا فصل بنية تحتية (نفس صياغة TrustDose ص 128). نستخدم "الإعداد المحلي" بدل "جهاز واحد" حيث لا يُعرف الجهاز الفعلي (K03).

---

## 4. Four Portals & Role Mapping

| البوابة | الأدوار | الشاشات الرئيسية | عملية API | منظمة Fabric |
|---|---|---|---|---|
| Unit Portal | Requester، Receiver | طلب جديد، طلباتي وحالتها والموعد المتوقع، استلام الشحنات | api-unit | Org2 |
| Operations Portal | Management | الاعتمادات، الأحقية والحصص، طلبات الإلغاء، الإغلاق الإداري | api-ops | Org1 |
| | Warehouse | المخزون، الحجز والصرف، الشحنات الصادرة، استلام التوريد، التنبيهات | api-ops | Org1 |
| | Procurement | احتياجات الشراء، أوامر الشراء، التنبؤ والتوصيات | api-ops | Org1 |
| | Admin | المستخدمون والأدوار فقط | api-ops | **بلا هوية Fabric** |
| | Auditor (Should) | السجل، Verify، المخالفات، تغييرات الصلاحيات | api-ops (قراءة فقط) | **بلا هوية Fabric** |
| Supplier Portal | Supplier | أوامري، القبول والرفض، الإرسال بالسيريال | api-supplier | Org3 |
| Delivery Portal | Delivery | المهام المسندة، الاستلام من المستودع، النقل، التسليم، ملاحظات النقل | api-delivery | Org4 |

- **الدمج:** Planner وDispatcher في الكود الحالي يصبحان Warehouse، وكل وظائف GP1 تبقى. الدمج **لا يدمج الصلاحيات المتعارضة** (§11.2).
- **الاستثناء الوحيد للتطابق:** ثلاثة أدوار تشغيلية في Org1، لكن الـ chaincode يميزها بـ attribute الدور، لا بالمنظمة.

---

## 5. Trust Model & Trust Boundaries

| الحد | من يثق بمن | ما يحميه | ما **لا** يحميه (يُصرّح به) |
|---|---|---|---|
| TB-1 المتصفح ↔ البوابة | البوابة لا تثق بأي حقل من المتصفح | JWT، RBAC والدور المنفذ، النطاق، التحقق من المدخلات؛ SoD على الكائن في الـ chaincode | — |
| TB-2 البوابة ↔ Fabric | الـ chaincode لا يثق بالبوابة في الدور: يقرأه من شهادة الموقّع | الدور والمنظمة والانتقالات والثوابت تُفرض في الـ chaincode | معرّف المستخدم الفرد يرسله الـ API (L2)، فبوابة مخترقة تستطيع انتحال مستخدم **داخل منظمتها فقط** |
| TB-3 منظمة ↔ منظمة | كل معاملة تحتاج مصادقة peer Org1 **و** peer Org2 | لا تستطيع Operations وحدها تغيير حالة طلب الوحدة، ولا العكس | Org3 وOrg4 لا تصادقان؛ تعتمدان على صدق Org1 وOrg2 معًا |
| TB-4 البوابة ↔ PostgreSQL | قاعدة البيانات مشتركة، ومصدرها لحالات الطلب هو السلسلة | Verify يكشف أي اختلاف، والتنبيه يمنع التصحيح الصامت | من يملك صلاحية DB يستطيع تعديل الإسقاط؛ يُكشف ولا يُمنع |
| TB-5 forecast-service ↔ النظام | التنبؤ توصية؛ لا مسار كتابة على السلسلة ولا على الطلبات | BR-14: لا اعتماد ولا PO تلقائي | جودة التنبؤ نفسها (تُقيّم بـ walk-forward) |

### 5.1 مستويات الهوية

| المستوى | ما يثبته | وضع وثاق |
|---|---|---|
| Application Identity | أي حساب في التطبيق نفّذ العملية | [PLANNED] `actorId` في كل معاملة + `audit_log` |
| Fabric Identity | أي هوية Fabric وقّعت المعاملة | [PLANNED] هوية لكل دور، ولكل وحدة أو مورد أو ناقل حيث ينطبق؛ تثبت **الدور والنطاق** (`wq.role` + `wq.unit`/`wq.supplier`/`wq.carrier`)، لا الموظف. إسناد العملية للموظف يعتمد على `actorId` من الـ Gateway الموثوق |
| Organizational Identity | أي منظمة تنتمي لها الهوية الموقعة | [PROVEN] لـ Org1/Org2 في GP1؛ [OPEN] لـ Org3/Org4 |
| Independent Control | أن كل جهة تتحكم فعليًا بمفاتيحها وبنيتها | **لا ندّعيه.** مشغل واحد يصل لكل العمليات والمفاتيح على نفس الجهاز |

وثاق يستهدف المستويات الثلاثة الأولى ضمن محاكاة أكاديمية. فصل المفاتيح في أربع عمليات (AD-03) **يقلل** أثر اختراق بوابة واحدة، لكنه لا يحقق استقلالًا تنظيميًا إنتاجيًا.

**ما ندّعيه وما لا ندّعيه (D-01):** ندّعي أن السجل يمنع جهة واحدة من تغيير التاريخ أو تجاوز القواعد منفردة، ضمن شبكة محلية محاكاة. **لا** ندّعي أن ضرورة البلوك تشين أو استقلال التحكم الفعلي قد ثبتا؛ نقارن مع البديل المركزي (Baseline C) في التقييم (Wüst & Gervais 2018).

---

## 6. Fabric Organizations & Identity Mapping

![Identity mapping](figures/04-identity.png)

### 6.1 المنظمات

| المنظمة | MSP | peer | CA | تصادق؟ | من يملك المفاتيح |
|---|---|---|---|---|---|
| Operations | Org1MSP | peer0.org1 | ca.org1 | نعم | api-ops فقط |
| Units | Org2MSP | peer0.org2 | ca.org2 | نعم | api-unit فقط |
| Supplier | Org3MSP | — | ca.org3 | لا | api-supplier فقط |
| Delivery | Org4MSP | — | ca.org4 | لا | api-delivery فقط |
| Orderer | OrdererMSP | orderer | ca.orderer | — | — |

- **سياسة المصادقة:** `AND('Org1MSP.peer','Org2MSP.peer')` لكل المعاملات (كما في GP1). Org3 وOrg4 أعضاء في القناة كـ application orgs بلا peers، وترسل معاملاتها عبر gateway الـ peer0.org1.
- **[OPEN] spike قبل البناء على Org3/Org4.** الهوية التي توقّع ليست بالضرورة peer يصادق، لكن إضافة منظمتين بلا peers قد تكسر سياسات الأغلبية الافتراضية في القناة. الـ spike يختبر:
  1. تسجيل هويات Org3 وOrg4 في CAs منفصلة، وتعرّف القناة على الـ MSP.
  2. إرسال معاملة من عميل Org3 وOrg4 عبر gateway الـ peer0.org1.
  3. فرض الصلاحية في الـ chaincode حسب MSP والـ attributes.
  4. سياسة المصادقة للـ chaincode (`AND(Org1,Org2)`) صريحة، لا تعتمد على `MAJORITY Endorsement` الافتراضية.
  5. `LifecycleEndorsement` و`Endorsement` على مستوى القناة: الافتراضي `MAJORITY` من **كل** المنظمات، فمع 4 منظمات يحتاج 3 موافقات بينما peers اثنان فقط. نعدّلها في `configtx.yaml` إلى `AND(Org1,Org2)` أو `MAJORITY` على Org1/Org2 فقط.
  6. ترقية الـ chaincode (approve + commit) بعد إضافة المنظمتين.
- **لا يُسجل نجاح المعمارية client-only قبل نجاح البنود الستة.** **البديل إن فشل:** تُصدر هويات المورد والناقل من ca.org1 بـ attribute `wq.org=Supplier|Delivery`، ويُصرح بأن فصلهما منطقي لا على مستوى MSP.

### 6.2 الهويات والتوقيع
- كل هوية تُسجل في CA منظمتها بـ attributes: `wq.role`، و`wq.unit` أو `wq.supplier` أو `wq.carrier` حيث ينطبق. الـ chaincode يقرأها بـ `ctx.clientIdentity.getAttributeValue`.
- **النطاق يُفرض في الـ chaincode (V1.2):** هوية لكل دور **لكل وحدة** في Org2 (مثل `wq-requester-unitA`)، ولكل مورد في Org3، ولكل ناقل في Org4. كل دالة تقارن النطاق في الشهادة بالكائن (Resource-Level Authorization على السلسلة، لا في الـ API فقط)، والفشل `NOT_FOUND_OR_OUT_OF_SCOPE`. عدد الهويات صغير في الإعداد الأكاديمي [ASSUMPTION]. في البديل (ca.org1 + `wq.org`) تُعاد مراجعة كل شرط يعتمد على MSP.
- **من يوقّع:** البوابة توقّع بهوية **الدور** المطابق لدور المستخدم المسجل (مثلًا Management ← `wq-management`). المستخدم لا يحمل مفتاحًا؛ معرّفه يُمرر كحقل `actorId` ويُسجل في المعاملة.
- **Admin وAuditor بلا هوية Fabric:** Admin لا يستطيع كتابة أي معاملة، وAuditor يقرأ عبر Verify وأحداث السلسلة المخزنة.
- **التجديد والإلغاء:** سكربتات GP1 (`renew-identities.sh`، `revoke-identity.sh`) تُعمم على المنظمات الأربع.

---

## 7. On-chain vs Off-chain Data (Source of Truth)

| فئة البيانات | أمثلة | مصدر الحقيقة | على السلسلة | في PostgreSQL |
|---|---|---|---|---|
| حالة الطلب وكمياته | الحالة، Requested، Approved، Reserved، Issued، Received، Settled | **Fabric** | المفتاح `REQ~id` + سجل لكل معاملة | إسقاط للقراءة والبحث |
| رصيد المخزون والحجز | OnHand، Reserved لكل صنف وموقع | **Fabric** | `STOCK~item~loc` | إسقاط + InTransit وOnOrder المحسوبة |
| الحصص المستهلكة | المعتمد لكل جهة وصنف وشهر | **Fabric** | `QUOTA~unit~item~YYYY-MM` | إسقاط |
| إعدادات الأحقية والحصص | الأصناف المصرح بها، الحصة الشهرية | **Fabric** (تكتبها Management بمعاملة) | `POLICY~unit~item` | نسخة للعرض |
| احتياج الشراء والـ PO والشحنات | الحالة، الكميات، المورد، الموعد | **Fabric** | `PN~id`، `PO~id`، `SHP~id` | إسقاط |
| المحاولات المرفوضة | القاعدة التي فشلت | **Fabric** | سجل بحالة Rejected | إسقاط + تنبيه |
| المحتوى النصي | نص المبرر، أسباب الرفض، ملاحظات النقل | **PostgreSQL** | SHA-256 فقط | النص |
| قوائم السيريال | السيريال المرسل والمستلم | **PostgreSQL** (الرقم الأصلي) | `sid` = HMAC لكل قطعة + حالتها وحيازتها، وSHA-256 للقائمة | القوائم والرقم الأصلي |
| سجل التنبؤ | المدخلات، الطريقة، النسخة، النتيجة | **PostgreSQL** | SHA-256 **عند تحويل التنبيه إلى احتياج شراء** (CC-13، V1.3) | `forecast_runs` |
| تشغيلية | المستخدمون، الجلسات، الأدوار، Reason Codes، البيانات الرئيسية للأصناف | **PostgreSQL** | — | نعم |
| سجل التدقيق التطبيقي | تسجيل الدخول، الرفض في الـ API، تغييرات الصلاحيات | **PostgreSQL** (append-only) | — | `audit_log` |

**منع التعارض:**
1. **اتجاه واحد:** بيانات مصدرها Fabric تُكتب في PostgreSQL **فقط** بواسطة الـ Projector من write sets المعاملات الصالحة بترتيب (block، txIndex)، مرة واحدة بمفتاح `txId` (V1.3، §8.6). لا يوجد مسار API يعدلها مباشرة.
2. **Hash للمحتوى:** المحتوى في PostgreSQL يُكتب **قبل** المعاملة، والمعاملة تحمل hash له؛ Verify يعيد الحساب ويقارن.
3. **اختلاف ← تنبيه، لا تصحيح صامت** (DR-16). الإصلاح عملية Admin موثقة: إعادة بناء الإسقاط من السلسلة (replay).

---

## 8. Transaction & Data Consistency

![Approval consistency](figures/07-consistency.png)

### 8.1 النمط العام (لكل عملية كتابة) — مصحح V1.3 (FDP-04)
1. **API:** فحص الصلاحية والدور المنفذ والنطاق، والتحقق المسبق للعرض (الحصة، المتوفر) من الإسقاط. فصل المهام لا يُمنع في الـ API؛ يرفضه الـ chaincode ويسجله (§11.2).
2. **PostgreSQL transaction 1:** المحتوى (المبرر، أرقام السيريال) + `operations(operation_id, state=pending, ledger_args)` + **hold** مؤقت إن كانت العملية تحجز أو تستهلك حصة.
3. **قبل الإرسال:** إنشاء المقترح وأخذ `txId`، ثم كتابة `operation_attempts(tx_id, state=prepared)`، ثم المصادقة والإرسال (`submitted`)، ثم انتظار commit status حتى `commit_wait_ms`.
4. **Fabric:** الـ chaincode يعيد فحص كل شيء ويفرض الثوابت. **Fabric هو المصدر المعتمد للكميات.**
5. **تسجيل النتيجة:** البوابة تكتب حالة العملية والمحاولة فقط (§8.6)، والإسقاط يكتبه الـ Projector.

| ما نعرفه عن المحاولة | حالة العملية | الـ hold |
|---|---|---|
| Valid + نجاح القاعدة (`op~ = Committed`) | `committed` | يُستبدل بالحجز من الإسقاط بعد تطبيقه |
| Valid + رفض تجاري مسجل (`op~ = Rejected`) | `rejected` | يُحرر |
| Invalid (MVCC) مؤكدة من السلسلة | محاولة جديدة بنفس `operationId` و`ledger_args`، حتى `mvcc_retries`، ثم `failed` | يبقى أثناء الإعادة، ويُحرر عند `failed` |
| `endorse_failed` أو `not_sent` **داخل نفس العملية الحية** (معرفة إيجابية بأنها لم تصل للـ orderer) | إعادة أو `failed` | يُحرر عند `failed` فقط |
| `prepared` أو `submitted` بلا نتيجة، أو بعد إعادة تشغيل الخادم | `unknown`؛ المحاولة `possibly_submitted` | **يبقى** |
| تجاوز `reconcile_alert_minutes` | `needs_reconciliation` + تنبيه | **يبقى** |
| `VoidOperation` ملتزم | `voided` | يُحرر |

- **لا حسم بالعمر ولا بارتفاع البلوك.** عدم العثور على `txId` في السلسلة لا يثبت أنه لن يُلتزم، و`prepared` لا يثبت عدم الإرسال، لأن الخادم قد يتوقف بعد الإرسال وقبل تحديث الصف.
- **الاستئناف (Resumer):** عند الإقلاع ودوريًا: يسأل السلسلة عن كل `txId` مسجل (`qscc GetTransactionByID`). إن وُجد يطبق النتيجة. إن لم يوجد يرسل **محاولة جديدة بنفس `operationId`**؛ هذا آمن لأن كل دالة تقرأ `op~operationId` أولًا: إن التزمت محاولة سابقة فالجديدة `IDEMPOTENT_REPLAY`، وإن وصلتا معًا فواحدة invalid بـ MVCC. إن تجاوز `approvedAt` حد الانحراف، يسجل الـ chaincode `StaleOperation` فتُحسم العملية `rejected`.
- **الإغلاق اليدوي** للعملية المجهولة بـ `VoidOperation` الملتزم فقط (Chaincode CC-04)، لا بتعديل PostgreSQL.
- **الـ hold ليس حجزًا.** أثر مؤقت في الشاشات لعملية لم تُحسم، ولا يُحتسب في أي قرار تجاري. القرار من `stock~` و`quota~` على السلسلة.

### 8.2 الحجز والحصة الذريان (FR-IN-01، FR-RQ-04)
- معاملة `ApproveRequest` تقرأ وتكتب في **نفس المعاملة**: `req~id`، `quota~unit~part~month`، `stock~part~loc`، `appseq~part~loc`، و`wait` و`pn` عند العجز. تفشل كاملة أو تنجح كاملة.
- اعتمادان متزامنان على نفس الصنف يقرآن نفس نسخة `STOCK` و`QUOTA`؛ Fabric يلتزم بالأول ويعلّم الثاني **invalid** بـ `MVCC_READ_CONFLICT` (يُكتب في الـ block ولا تُطبق تغييراته).
- **إعادة المحاولة:** **Operation ID** ثابت للعملية التجارية (مثلًا اعتماد REQ-001)، و**Transaction ID** جديد لكل محاولة إرسال. البوابة تعيد المحاولة مرة واحدة (قيمة قابلة للضبط [ASSUMPTION]) بمعاملة جديدة على الحالة الجديدة. الاعتماد **لا يُرفض لعدم كفاية المخزون**: يحجز المتاح (إن لم يوجد منتظر أقدم) ويبقى الباقي `unallocated` مع احتياج شراء (Chaincode CC-06، V1.3). الرفض يكون للحصة أو القواعد فقط.
- **منع التنفيذ المكرر في الـ chaincode، لا في الـ API فقط:** كل معاملة تحمل `operationId`، والـ chaincode يكتب `OP~operationId` عند النجاح ويرفض أي معاملة لاحقة بنفس `operationId` (BR-05). فلو التزمت المحاولة الأولى رغم أن البوابة لم تعرف، الثانية تُرفض ولا يتكرر الاعتماد أو الصرف.
- **الـ hold في PostgreSQL للعرض فقط:** يجعل الشاشات تعكس الحجز المعلق، لكن **السلسلة هي الحَكَم**.

### 8.3 تخصيص التوريد FIFO (FR-IN-05) — مصحح V1.3 (FDP-12)
- **الترتيب = تسلسل الاعتماد الملتزم:** `seq` من العداد `appseq~part~loc` يُعطى داخل معاملة ApproveRequest الملتزمة، ثم `requestId` لكسر أي تعادل نظري. `approvedAt` للعرض والحصة فقط. هذا تفسير الفريق لـ BR-08 (DD).
- **فهرس على السلسلة:** `wait~part~loc~seq~requestId` (composite key، `seq` بطول ثابت) يُكتب عند وجود عجز، ويُحذف عند انتهائه. القراءة بـ `getStateByPartialCompositeKey` عبر طبقة TxState، وFabric يكشف Phantom Reads عند التحقق.
- **متى يُخصص:** `ReceiveSupply` بعد قبول التوريد، وإلغاء يحرر محجوزًا (`DecideCancellation`)، وReissue، و`ContinueAllocation` عند `AllocationPending`. لا تخصيص قبل الاستلام والقبول؛ شحنة المورد في الطريق لا تُحجز.
- **الاعتماد الجديد** لا يحجز إن وُجد منتظر أقدم لنفس الصنف والمستودع. **Reissue** يعيد الطلب بنفس `seq`.
- **Safety:** في كل بلوك ولكل صنف وموقع: Σ reserved = `stock.reserved` ≤ `stock.onHand`.

### 8.4 الحصة الشهرية
- مفتاح الشهر = شهر `approvedAt` بتوقيت Asia/Riyadh (+03:00 ثابت). `approvedAt` يثبته الـ Gateway في TX1 ولا يتغير عبر المحاولات، والـ chaincode يتحقق أن `|approvedAt − getTxTimestamp()| ≤ max_clock_skew_s` (V1.3، Chaincode §2.7). بداية الشهر = مفتاح جديد = حصة جديدة.
- الإلغاء يُنقص `QUOTA` في **شهر الاعتماد الأصلي** المخزن في الطلب. الطلب المفتوح من شهر سابق لا يُحتسب مرة ثانية.

### 8.5 ثلاث نتائج مختلفة لـ "الرفض"

| النوع | أين يحدث | هل يصل للـ block؟ | هل يغيّر World State؟ | هل يوجد سجل/حدث على السلسلة؟ |
|---|---|---|---|---|
| **Business Rejection** | الـ chaincode يجد مخالفة قاعدة، و**مصمم** ليُرجع نجاحًا ويكتب سجل `Rejected` | نعم، معاملة **valid** | نعم: يكتب سجل الرفض فقط (لا يغير الطلب) | نعم: سجل + حدث `...Rejected` [PROVEN] للشحنات في GP1 |
| **Invalid Transaction** | التحقق عند الـ commit: MVCC_READ_CONFLICT، أو ENDORSEMENT_POLICY_FAILURE | نعم، معلّمة invalid | **لا** | لا حدث chaincode؛ رمز الحالة فقط عبر الـ txId |
| **Endorsement / pre-commit failure** | الـ chaincode رمى خطأ (throw)، أو peer لم يرد، أو الـ gateway رفض | **لا** | لا | **لا شيء على السلسلة**؛ يُسجل في `operation_attempts` و`audit_log` فقط |

**القاعدة:** لا نكتب في التقرير أن "كل رفض يُسجل على السلسلة". فقط الـ Business Rejection مسجل عليها، وهو قرار تصميم: قواعد العمل تُرجع رفضًا مسجلًا، بينما أخطاء المدخلات الشكلية (معامل ناقص) تُرمى كخطأ ولا تُسجل.

### 8.6 الـ Projector والـ Checkpoint — مصحح V1.3 (FDP-05)
- **كاتب إسقاط واحد:** الـ Projector في api-ops (دور `wq_projector`) هو الوحيد الذي يكتب جداول الإسقاط. **البوابات الأربع لا تطبق إسقاطًا**؛ تكتب فقط `operations.state` و`operation_attempts` (النتيجة، `block`، `tx_index`، `validation_code`) من commit status.
- **المصدر:** البلوكات الكاملة من Fabric Gateway (Block Events) بدءًا من البلوك التالي للـ checkpoint. لكل معاملة valid تُطبق **write set** العقد (PUT وDELETE) بترتيب (block، txIndex)، بنفس دالة `applyWriteSet` التي تستخدمها أداة إعادة البناء (§12.1). المعاملات invalid تُسجل وتُتجاوز بلا أثر.
- **لكل معاملة، PostgreSQL transaction واحدة:** (1) تطبيق التغييرات، (2) `processed_events(tx_id, block, tx_index)`، (3) تقديم `event_checkpoints` إلى (block، txIndex)، (4) `projection_status = applied` للعملية المرتبطة وتحديث الـ hold، (5) استدعاء Alert Evaluator للأصناف المتأثرة بعد الالتزام.
- **حماية الترتيب:** كل صف إسقاط يحمل `ledger_block` و`ledger_tx_index`، والتحديث مشروط بأن يكون الجديد أحدث. التطبيق الأقدم يُتجاهل ويُسجل.
- **الأحداث (CR-07):** أحداث الـ chaincode (`changes: LedgerChange[]`) للإشعار فقط، ولا يعتمد عليها الإسقاط.
- **الالتزام مقابل الإسقاط (CR-10):** `operations.state` = نتيجة السلسلة، و`projection_status` = تقدم الـ Projector. الـ API لا يعرض بيانات الإسقاط القديمة كنتيجة عملية ملتزمة لم تُسقط بعد.
- **SSE (CR-08):** DTO لكل بوابة بعد مصفوفة الرؤية، بمعرّف متزايد يدعم `Last-Event-ID`، ولا تمر أحداث Fabric كما هي.

---

## 9. Request & Shipment State Machines

### 9.1 طلب الاحتياج
![Request state machine](figures/05-request-sm.png)

### 9.2 احتياج الشراء، أمر الشراء، والشحنة
![PO and shipment state machines](figures/06-po-shipment-sm.png)

**الفرض:** جدول `ALLOWED_FROM` لكل كائن في الـ chaincode (نفس نمط `rules.ts` و`requestRules.ts` الحاليين)، وكل انتقال يحدد: الدور المسموح (attribute)، الحالات المصدر، الثوابت الكمية، وفحص SoD. انتقال غير مسموح ← سجل Rejected على السلسلة.

| الكائن | دوال الـ chaincode (Chaincode Design V1.2، عقد `WethaqSupply` بجانب `WethaqShipment`) |
|---|---|
| الإعداد والسياسات | CC-01 `SetPolicy`، CC-02 `SetConfig`، CC-03 `RegisterOpeningStock`، CC-04 `VoidOperation` |
| Request | CC-05 `SubmitRequest`، CC-06 `ApproveRequest`، CC-07 `RejectRequest`، CC-08 `CancelRequest`، CC-09 `RequestCancellation`، CC-10 `DecideCancellation` |
| Stock والتخصيص | CC-11 `DispatchShipment`، CC-12 `ContinueAllocation`، `AdjustStock` (Could) |
| Purchase need / PO | CC-13 `RaisePurchaseNeed`، CC-14 `DecidePurchaseNeed`، CC-15 `IssuePurchaseOrder`، CC-16 `RejectPurchase`، CC-17 `RespondToPurchaseOrder`، CC-18 `ShipPurchaseOrder` |
| Shipment والاستلام | CC-19 `AssignCarrier`، CC-20 `RespondToAssignment`، CC-21 `RecordTransport`، CC-22 `ReceiveSupply`، CC-23 `ConfirmReceipt`، CC-24 `ResolveDiscrepancy`، CC-25 `SettleQuantity` (Should). إلغاء شحنات GP2 مؤجل (Could، CR-21) |
| Read | CC-R1 `GetObject`، R2 `GetOperation`، R3 `VerifyObject`، R4 `GetHistory`، R5 `QueryRecords` (كلها عبر `canRead`) |

حالات أمر الشراء واحتياج الشراء **مشتقة** من أوضاع كمية غير متداخلة (Final Design Consistency Patch V1، FDP-01 وFDP-03)، مثل حالة الطلب.

---

## 10. AI Integration Architecture

![AI integration](figures/08-ai.png)

| البند | القرار |
|---|---|
| المدخل التشغيلي | الكميات **المعتمدة** شهريًا لكل صنف، من الإسقاط في PostgreSQL (view للقراءة فقط) |
| التحديث | شهري + يدوي من Warehouse أو Procurement عبر `POST /api/v1/ops/forecasts/runs` (202 + حالة التشغيل؛ عملية OFF بلا Fabric) |
| اختيار الطريقة | حسب طول السجل: Cold Start (S) ← Warm-Up (C) ← أفضل طريقة من walk-forward |
| المخرج | `forecast_runs` (المدخلات، الطريقة، النسخة، النتيجة، sha256)؛ لا كتابة على الطلبات ولا على السلسلة |
| التنبيه | `Alert evaluator` في api-ops يُستدعى (أ) من الـ Projector بعد كل معاملة ملتزمة تغيّر المخزون، و(ب) **عند اكتمال كل تشغيل تنبؤ** (`forecast_runs.alerts_evaluated_at`). IP < الطلب المتوقع خلال مهلة التوريد ← تنبيه مفتوح واحد لكل صنف ومستودع + كمية مقترحة. بلا تنبؤ صالح (`stale`/`none`) لا تنبيه آلي (V1.3، FDP-10) |
| القرار | Warehouse يحوّل التنبيه لاحتياج شراء مرة واحدة (CC-13 يحمل `alertId` و`forecastRunId` و**hash سجل التنبؤ**)، ثم Management تعتمد الاحتياج وProcurement تعتمد الشراء بإصدار الأمر |
| التقييم العلمي | offline على RAF، walk-forward بلا تسرب، MASE/RMSSE مقابل naive؛ يعيد استخدام `rolling_raf.py` و`forecast.py` |
| الفصل | خدمة التنبؤ لا تملك هوية Fabric ولا صلاحية كتابة إلا على `forecast_runs` (BR-14) |

---

## 11. Security Architecture

### 11.1 الطبقات
| الطبقة | الآلية | المرجع |
|---|---|---|
| المصادقة | bcrypt + JWT HS256 + `jti` revocation + `session_version` (GP1) | FR-SC-01 |
| تقييد البوابة | JWT يحمل `portal`؛ كل عملية API ترفض توكن بوابة أخرى | AD-03 |
| RBAC | صلاحية لكل مسار في الـ API (`allowed(roles[], action)`) والدور المنفذ ضمن أدوار الحساب | NIST RBAC |
| SoD | مصفوفة توافق الأدوار في الـ API والقاعدة؛ تعارض الكائن يرفضه الـ chaincode بـ `actorId` ويسجله (§11.2) | NIST AC-5 |
| الرؤية | فلترة في الاستعلامات حسب الدور والجهة (§11.3)؛ لا PDC في GP2 | FR-SC-04 |
| الأسرار | مفاتيح كل منظمة في volume خاص بعمليتها فقط، read-only | AD-03 |
| النقل | TLS في Caddy وبين مكونات Fabric | GP1 |
| التدقيق | `audit_log` append-only، وAdmin لا يملك DELETE عليه (صلاحيات DB) | FR-SC-03 |

### 11.2 فصل المهام: أين يُفرض — مصحح V1.3 (FDP-08)
- **الأدوار:** جدول `user_roles`، والحساب في بوابة واحدة. الجمع الوحيد المسموح: Requester + Receiver لنفس الوحدة. Admin وAuditor لا يُجمعان مع أي دور.
- **الـ API** يتحقق من الدور المنفذ والنطاق، ولا يمنع تعارض SoD على الكائن؛ يرسله فيرفضه الـ chaincode ويسجله (403 `SOD_VIOLATION`، `recordedOnLedger: true`).
- **الـ chaincode** يفرض الدور والمنظمة والنطاق من الشهادة، ويقارن `actorId` على الكائن:

| التعارض | الشرط على السلسلة |
|---|---|
| الرافع ≠ المعتمد أو الرافض | `actor ≠ req.submittedBy` (CC-06، 07، 25) |
| قرار الإلغاء | `actor ≠ req.submittedBy` و`≠ cancelRequest.actor` (CC-10) |
| رافع احتياج الشراء ≠ معتمده | `actor ≠ pn.raisedBy` (CC-14) |
| معتمد الاحتياج ≠ مصدر الأمر | `actor ≠ pn.decidedBy` (CC-15) |
| المرسل أو الناقل ≠ المستلم | `actor ≠ shp.dispatchedBy`، `≠ shp.carrierActor` + المنظمة والدور (CC-23) |
| المورد لا يؤكد استلام شحنته | Org3 غير مسموح في CC-22 وCC-23 |
| من سجل الاستلام ≠ من يحسم اختلافه | `actor ≠ receipt.receivedBy` (CC-24) |
| Admin بلا عمليات تشغيلية | لا هوية Fabric |
| Admin لا يمنح نفسه دورًا | API + trigger (خارج السلسلة) |

- **حد الإسناد:** `actorId` يمرره الـ Gateway الموثوق؛ الشهادة تثبت الدور والنطاق لا الموظف (§5.1).

### 11.3 الرؤية
الفلترة في طبقة الخدمة: كل استعلام يأخذ `scope` من التوكن (الجهة، المورد، الناقل). وفي الـ chaincode كل دوال القراءة الخمس تمر بـ `canRead` من نفس المصفوفة (V1.2، CR-08).

**حدود الخصوصية (V1.2، CR-15):**

| نوع الخصوصية | في وثاق GP2 |
|---|---|
| خصوصية المستخدم داخل التطبيق (الـ API والـ SSE) | مطلوبة ومطبقة |
| منع الاستدعاء غير المخول للـ chaincode | مطلوب ومطبق (الهوية والنطاق) |
| سرية بيانات القناة عن مشغلي الـ peers | **غير مضمونة**: الـ World State والمدخلات والـ read/write sets في البلوكات مرئية لكل من يشغّل peer |
| استقلال المنظمات الفعلي | **غير مثبت** (D-01، §5.1) |

لذلك **لا يوضع على السلسلة إلا الحالات والكميات والـ hashes والمعرفات المشتقة** (السيريال بـ `sid` = HMAC بمفتاح لدى الـ API، CR-05)، وأي نص حساس يبقى في PostgreSQL، وكل البيانات تجريبية. Private Data Collections خارج GP2.

---

## 12. Failure Handling & Reconciliation — مصحح V1.3

| الفشل | الكشف | المعالجة |
|---|---|---|
| انتهاء المهلة قبل معرفة النتيجة | `operations.state = unknown` | الـ Resumer يسأل عن كل `txId`؛ إن لم يوجد يرسل محاولة بنفس `operationId` (§8.1). **الـ hold يبقى** |
| توقف الخادم بين الإرسال وتحديث الصف | محاولة `prepared` أو `submitted` بلا نتيجة بعد الإقلاع | تُعامل `possibly_submitted`، ثم نفس مسار الاستئناف؛ لا تُفسَّر كعدم إرسال |
| تعارض MVCC | رمز التحقق للـ txId | محاولة جديدة بنفس `operationId` حتى `mvcc_retries`، ثم `failed` |
| رفض تجاري | `op~ = Rejected` + حدث | `rejected`، تحرير الـ hold |
| فشل endorsement داخل العملية الحية | خطأ من الـ Gateway قبل الإرسال | `endorse_failed`؛ إعادة أو `failed` وتحرير الـ hold |
| Fabric متوقف | فشل الاتصال | الكتابة ← 503 إن لم تبدأ محاولة، أو 202 `unknown` إن بدأت؛ القراءة من الإسقاط مع شارة "غير متحقق" |
| إعادة تشغيل الـ API | `event_checkpoints` و`operation_attempts` | الـ Projector يستأنف من (block، txIndex)، والـ Resumer يكمل العمليات غير النهائية |
| اختلاف PostgreSQL مع السلسلة | Verify + فحص شامل دوري | `integrity_findings` وتنبيه؛ الإصلاح بإعادة البناء، لا تعديل يدوي |
| عملية معلقة طويلًا | عمر > `reconcile_alert_minutes` | `needs_reconciliation` وتنبيه؛ الحسم من السلسلة أو بـ `VoidOperation`. **لا حسم بالعمر أو بارتفاع البلوك** |
| فشل خدمة التنبؤ | آخر تشغيل `failed` أو التنبؤ أقدم من `forecast_max_age_days` | `forecastStatus = stale` أو `none`؛ لا تنبيه آلي ولا قيمة صفرية (CR-17) |
| فقد قاعدة البيانات | — | §12.1 |

### 12.1 إعادة البناء من السلسلة مقابل النسخ الاحتياطي

| البيانات | المصدر عند الاستعادة |
|---|---|
| حالات الطلبات، الاعتمادات، الحجز، الحصص المستهلكة، الشحنات، الاستلام، أوامر الشراء، المحاولات المرفوضة تجاريًا | **إعادة بناء من السلسلة** بأداة CLI تقرأ البلوكات من البلوك 0 وتطبق **write sets المعاملات الصالحة** (PUT وDELETE)، وتتجاهل invalid (V1.2، CR-07). ليست مسارًا في الـ API |
| نصوص المبررات، أرقام السيريال الأصلية وقوائمها، ملاحظات النقل | **النسخة الاحتياطية** لـ PostgreSQL؛ الـ hash على السلسلة يثبت سلامتها لكن **لا يستعيدها** |
| المستخدمون، الجلسات، الأدوار، Reason Codes، إعدادات التطبيق | النسخة الاحتياطية |
| نتائج التنبؤ وملفات النماذج | النسخة الاحتياطية، أو إعادة الحساب من الطلبات المعتمدة بنفس النسخة |
| `audit_log`، محاولات pre-commit الفاشلة | النسخة الاحتياطية فقط (ليست على السلسلة) |

**[PLANNED] اختبار استعادة فعلي:** نسخ احتياطي ← حذف قاعدة البيانات ← استعادة ← replay ← Verify شامل بلا اختلاف. وجود `backup.sh`/`restore.sh` [PROVEN كسكربتات] لا يكفي كدليل.

---

## 13. Architecture-to-Requirements Traceability

| المتطلبات | القسم / القرار |
|---|---|
| FR-RQ-01..13 | §8.2، §8.4، §9.1، AD-05، AD-06 |
| FR-IN-01..07 | §8.2، §8.3، AD-06 |
| FR-IN-08 (C) | `AdjustStock` §9 |
| FR-PR-01..08 | §9.2، §6.1 (Org3)، §4 |
| FR-DL-01..10 | §9.2، §6.1 (Org4)، §7 (السيريال) |
| FR-AI-01..09 | §10، AD-09 |
| FR-SC-01..04 | §11، AD-03، AD-04 |
| FR-BC-01..04 | §7، §8، §12، AD-05، AD-07، AD-08 |
| FR-AU-01..02 | §4، §11، Verify §12 |
| NFR-01 الأمن وSoD | §5، §11.2 |
| NFR-02 السلامة والتتبع | §7، §12 |
| NFR-03 الأداء < 2 s (هدف تقييم) | §3 (المقاييس الستة)، §8.2 |
| NFR-04 سهولة الاستخدام | §4 (بوابة واحدة لكل جهة، الشاشات حسب الدور) |
| NFR-05 قابلية الإعادة | §10 (`forecast_runs` بالنسخة والـ hash) |
| SR-10 (A → Z) | §9 كاملًا |
| D-01، K03 | §3، §5 |

---

## 14. ما يتغير عن الكود الحالي

| المنطقة | الآن | بعد المعمارية |
|---|---|---|
| المنظمات | Org1، Org2 | + Org3 (Supplier)، Org4 (Delivery) client-only |
| الهويات | `wethaq-app` واحدة لكل منظمة، كلها في API واحد | هوية لكل دور بـ attributes، ومفاتيح كل منظمة في عمليتها فقط |
| عمليات الـ API | واحدة | أربع من نفس الصورة (`PORTAL=`) |
| الـ chaincode | `WethaqShipment` + requests (v3 في الفرع [UNMERGED]) | + عقد `WethaqSupply` في نفس الحزمة: Stock، Quota، Policy، PN، PO، شحنات Inbound، السيريال، FIFO، TxState |
| `requestPolicy.ts` | 7 أيام منع، 20/50 ثابت | يُحذف المنع؛ تحذير 30 يومًا في الـ API، والحصة في الـ chaincode |
| `ledger_operations.kind` | request، dispatch، transit، receive، demo | `operations` + `operation_attempts` (بحالات FDP-04)، `holds`، والـ Projector كاتب الإسقاط الوحيد |
| الأدوار | دور واحد لكل مستخدم | `user_roles` بمصفوفة توافق (FDP-08) |
| التنبؤ | offline ونتائج محسوبة مسبقًا | خدمة تقرأ الطلبات المعتمدة، و`forecast_runs` |

**مخاطر مفتوحة:** (1) [OPEN] spike المنظمات بلا peers وسياسات القناة (§6.1، والبديل جاهز). (2) MVCC على مفاتيح المخزون الساخنة تحت ضغط الديمو: مقبول بحجم الأكاديمي، ويُقاس في NFR-03. (3) P-04: تشغيل اختبارات الفرع قبل البناء عليه.

---

## 15. الخطوة التالية

Implementation Plan V1. خط التصميم المجمّد: Baseline V1.3 + Architecture V1.3 + Database V1.2 + Chaincode V1.2 + API V1.1 + UI/UX V1 + Correction Register V1 + Final Design Consistency Patch V1 (الحاكم عند التعارض).
