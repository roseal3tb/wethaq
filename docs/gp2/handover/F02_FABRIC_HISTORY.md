# F-02: سجل الطلب من الـ ledger

الحالة: F-02 مدموج في main عبر PR #51 (`bcd3abe`). PR 4 يضبط حدود القراءة ويُظهر النقص بوضوح؛ تعديل PR 4 غير مدموج ولم يُختبر على شبكة الفريق. ترقية الـ chaincode قرار منفصل.

## ما يقرأ ومن أين

كل ما في هذه الشاشة يأتي من الـ chaincode، لا من PostgreSQL. وفيها ثلاثة أشياء منفصلة:

| | المصدر | يجيب عن |
| --- | --- | --- |
| Verify (موجود) | CC-R1 `GetObject`: الحالة الحالية فقط | هل العرض والمبرر يطابقان الـ ledger الآن؟ |
| Object versions (جديد) | CC-R4 `GetHistory`: `getHistoryForKey`، أي قاعدة تاريخ الـ peer | كيف تغيرت قيمة الكائن، معاملة بمعاملة |
| Operations recorded on the ledger (جديد) | CC-R5 `QueryRecords`: `rec~` للعمليات الملتزمة، و`rej~` للرفض التجاري المسجل | من فعل ماذا، وما رُفض ولماذا |

- الرفض قبل الإرسال لا يظهر، لأنه ليس سجلًا على الـ ledger: تسجيل الدخول، والدور، وفحوص المدخل في الـ API، ومنها مثلًا مبرر قصير يأخذ 422. الرد والشاشة يقولان ذلك صراحة.
- "Timeline" الحالي يبقى موسومًا بأنه من قاعدة Wethaq.

## الـ chaincode (قراءة فقط، بلا تغيير في أي دالة كتابة)

**`GetHistory(objectType, attributes, pageSize, bookmark)`**
- الصلاحية: نفس قاعدة CC-R1 على الكائن الحالي، وإلا `NOT_FOUND_OR_OUT_OF_SCOPE`.
- بعدها يُفحص **كل إصدار تاريخي بمفرده**. الإصدار الذي لم يكن المتصل يملك قراءته يُعاد `withheld` بلا قيمة. مثال: ناقل يرى الشحنة من وقت إسنادها إليه فقط.
- كل إصدار يمر بـ `redactFor`.
- `ref` المعاملة يظهر لـ Org1 فقط.
- الترتيب: وقت المعاملة، ثم txId. لا يعتمد على ترتيب الـ iterator، فـ Fabric 2.x يعيد الأحدث أولًا.
- الصفحات: 1 إلى 100. الـ bookmark من الشكل `index:txId`، ويجب أن يطابق حد الصفحة، وإلا `INVALID_INPUT`.
- الحد: 1000 إصدار للمفتاح. بعده `INVALID_INPUT`، لا قطع صامت.

**`QueryRecords(ref, committed|rejected, pageSize, bookmark)`**
- **committed:** من `rec~ref~txId`، و**rejected:** من `rej~` بمطابقة `refHash = sha256(ref)`.
- PR 4 يستخدم `getStateByPartialCompositeKeyWithPagination` (قراءة فقط). لا يعيد المسح من البداية عند كل صفحة؛ يمرر مؤشر الـ peer (مفتاح مركب داخل النطاق، مشفر Base64URL، يشير لأول مفتاح في الصفحة التالية في استعلام النطاق LevelDB). يتحقق من حدود النطاق وتقدم المؤشر.
- كل استدعاء يفحص حتى 100 مفتاح خام، لا 100 نتيجة مطابقة بعد التصفية. قد تكون الصفحة خالية ومعها مؤشر للمتابعة. مؤشر نطاق آخر مرفوض. انظري [Fabric Chaincode SDK — ChaincodeStub](https://hyperledger.github.io/fabric-chaincode-node/release-2.2/api/fabric-shim.ChaincodeStub.html)؛ هذا الوصف ليس اختبارًا فعليًا للـ peer.
- كل سجل يمر بـ `canReadOperation`: الوحدة ترى عمليات نطاقها فقط.

## الـ API

`GET /api/v1/ops/audit/objects/req/{id}/history`

- **الصلاحية:** Management وAuditor فقط (غيرهما 403). القراءة بهوية `wq-auditor`، وهي للقراءة فقط (DBC-34).
- **المعاملات:**
  - `limit` من 1 إلى 100 (الافتراضي 50)؛
  - `versionsCursor` و`operationsCursor` كما يعيدهما الرد.
- **الرد:**
  - `source`: `fabric` أو `local`، من الكائن الذي قرأ؛
  - `linked`: الشحنات الصادرة والاحتياجات، من الـ ledger نفسه؛
  - `keyVersions` و`operations`، كل منهما مرتب وله صفحاته؛
  - `complete`؛
  - `notes`.
- **السجلات المرتبطة:**
  - الشحنات: معاملات `DispatchShipment` و`ConfirmReceipt` التي غيّرت الطلب، ومرجعها رقم الشحنة. تُضاف فقط إذا قالت الشحنة إنها `outbound` لهذا الطلب.
  - الاحتياجات: `shortfallNeedIds` في إصدارات الطلب.
  - أوامر الشراء خارج هذه الشاشة.
- **المؤشر:** موضع في القائمة المرتبة فقط. كل صفحة تُقرأ من جديد بصلاحية المتصل، فتغيير المؤشر يحرك الموضع ولا يوسّع ما يُعاد. والمؤشر المشوَّه يعطي 400 `INVALID_CURSOR`.
- **الحدود لكل قراءة API:** 2000 عنصر مجمّع للطلب و80 استدعاء ledger كحد مستقل يشمل الصفحات الفارغة والكائنات المرتبطة. عند نفاد أي حد مع عمل باقٍ: `complete: false` وملاحظة السبب. إذا تعذّر إثبات شحنة مرتبطة يظهر نقص؛ خطأ قراءة غير متوقع لا يُخفى. القوائم ليست لقطة ذرية؛ كل صفحة تعيد القراءة ضمن حدودها.
- **الأخطاء:** 404 لطلب غير موجود أو خارج النطاق، 502 لفشل القراءة، 503 إذا لم يكن الـ ledger متاحًا.

## الواجهة

قسم "Ledger history" في صفحة الطلب في بوابة العمليات، لـ Management وAuditor فقط:
- زر "Read ledger history"، ثم سطر المصدر: "Read from: Hyperledger Fabric." أو "…the local development ledger (not Hyperledger Fabric)".
- جدولان منفصلان، وزر "More" لكل منهما.
- PR 4 يظهر تحذيرًا صريحًا عند `complete: false` ويبيّن أن الأعداد تخص المسترجع فقط، ويحافظ على التحذير عند More. القراءة الجديدة تبدأ من جديد. بلا تغيير في تصميم الشعار أو الـ sidebar أو الثيمات. فحص axe السابق يخص PR #51 وليس PR 4.

## اختلاف عن المقترح المعتمد

1. لا مفتاح `rejr~` جديد. كان سيغير مسار كتابة الرفض وكل اختبارات "op~ وrej~ فقط". مسح `rej~` المحدود يحقق المطلوب بلا أي تغيير في الكتابة.
2. لا دمج زمني بين النوعين: قائمتان منفصلتان، كل منهما مرتبة زمنيًا. هذا يطبق شرط الفصل بين تاريخ المفاتيح والعمليات.
3. مسار الوحدة `/unit/requests/{id}/history` لم يُنفذ، فهو اختياري في المقترح.

## الأدلة والتحقق

| البيئة | ما تحقق |
| --- | --- |
| السلسلة المحلية (CI) | اختبارات الـ chaincode والـ API والمتصفح؛ المصدر `local` دائمًا |
| **شبكة Fabric 2.5.12 مؤقتة** (peer وorderer أصليان، history DB، الـ chaincode كخدمة خارجية، هويات بالسمات نفسها) | الـ API بـ `LEDGER_MODE=fabric`: 22 فحصًا ناجحًا، ومواصفتا المتصفح F-02 وF-03؛ واستعلامات مباشرة على الـ peer بهويات Org1 وOrg2 وOrg3 |

الشبكة المؤقتة ليست شبكة الفريق. سياسات القناة فيها `ANY`، لأن لـ Org1 وحدها peer، بينما شبكة الفريق تعمل بموافقة Org1 وOrg2 (D3).

**لم يُتحقق منه على Fabric (مغطى باختبارات الـ chaincode فقط):**
- حجب الإصدار عن ناقل بعد إعادة الإسناد؛
- التنقيح لهوية Org4؛
- حد 1000 إصدار؛ pagination الأصلية الجديدة في PR 4 (100 مفتاح خام لكل استدعاء؛ بما فيه صفحات خالية، والوصول لآخر مفتاح، والمؤشرات خارج النطاق) وحد 80 استدعاء؛
- `complete: false`.

## الأوامر على شبكة الفريق (بعد الموافقة على الترقية فقط)

1. الترقية المشتركة من SHA الدمج النهائي المعتمد، بإجراء الصيانة في `F03_UPGRADE_PROCEDURE.md`: إيقاف الكتابة، ونسختان متزامنتان، وmigration 018 إن لم يطبّق بعد، ثم `./fabric/upgrade-chaincode.sh`. لا migration إضافية لـ F-02 أو PR 4. تحققي من LevelDB وhistory DB المفعّلة وquery limit يكفي لاختبار الحد 1000، ثم اختبري المؤشر الفعلي على peer قبل اعتماد النتائج.
2. استعلام مباشر على الـ peer بهوية المدقق:

```bash
source fabric/lib.sh && require_samples && peer_env 1
export CORE_PEER_MSPCONFIGPATH=$PWD/fabric/identities/org1/wq-auditor/msp   # مع cacerts وconfig.yaml لـ Org1
peer chaincode query -C wethaq -n wethaq -c '{"Args":["WethaqSupply:GetHistory","req","[\"<RQ>\"]","50",""]}'
peer chaincode query -C wethaq -n wethaq -c '{"Args":["WethaqSupply:QueryRecords","<RQ>","rejected","50",""]}'
```

3. الـ API بـ `LEDGER_MODE=fabric`، ثم: `GP2_API=… GP2_PASSWORD=… node evaluation/f02/probe-history.mjs`. يكتب سجلات اختبار دائمة، فيُشغّل فقط بموافقة الفريق.
4. `npx tsx src/cli/blockcheck.ts` و`npx tsx src/cli/rebuild.ts` بعد ذلك.

FR-BC-01 وFR-AU-01 تبقيان جزئيتين في تقرير الإغلاق حتى تنجح هذه الخطوات على شبكة الفريق.
