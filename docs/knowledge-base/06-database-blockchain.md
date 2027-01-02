# 06. قاعدة البيانات والبلوكتشين

ماذا يُكتب على الدفتر، وماذا في PostgreSQL، ومن يحق له الكتابة، وكيف يُكتشف التعديل.

**مصدر الصفحة:** كود العقد في `chaincode/shipment/src/supply/`، والترحيلات في `wethaq-api/migrations/`. **الحالة: مؤكدة** ما لم يُكتب غير ذلك.

## 1. النشر الحالي على جهاز rose

| البند | القيمة | الحالة |
|---|---|---|
| Fabric | 2.5.12، وCA 1.5.15 | مؤكدة |
| القناة | `wethaq` | مؤكدة |
| الحزمة | العقدان معًا: `ShipmentContract` (GP1) و`WethaqSupply` (GP2) | مؤكدة |
| نسخة العقد على جهاز rose | 1.3، sequence 3، من `b53bf87`. كود العقد على main تغيّر بعدها (PR 85 و87) ولم يُنقل إلى الجهاز | مؤكدة: `docs/gp2/evidence/wa16-delivery-date-20261227/10-mac.txt` |
| الارتفاع | 348 في 29 ديسمبر 2026 | مؤكدة وقت القياس |
| التأييد | `AND('Org1MSP.peer','Org2MSP.peer')` | مؤكدة |
| وقت الكتلة | 500 مللي ثانية | مؤكدة |
| الحالة | LevelDB، وتاريخ مفعّل | مؤكدة |

أرقام نسخ مختلفة في الأدلة القديمة: 1.6 sequence 6 لبيئة تجريبية مرت بترقيات المراحل، و1.0 لأي شبكة جديدة من `fabric/up.sh`، و1.2 ثم 1.3 للشبكة المستعادة. الرقم يخص كل شبكة وحدها، والكود هو المرجع.

## 2. ما على الدفتر

| المفتاح | الكائن |
|---|---|
| `req` | الطلب وكمياته السبع |
| `policy` | السماح والحصة لوحدة وقطعة |
| `quota` | المعتمد والمحرر لكل شهر |
| `stock` | أرصدة قطعة في موقع |
| `appseq` | عداد ترتيب الاعتماد |
| `wait` | طابور المنتظرين |
| `pn` | احتياج الشراء |
| `pnsrc`، `pnorig` | مصدر الاحتياج، وأصله لإثبات من أنشأه |
| `po`، `pol` | أمر الشراء، وربطه بكل احتياج |
| `shp` | الشحنة |
| `rcv` | الاستلام |
| `dsc` | الاختلاف |
| `ser` | قطعة مسلسلة وعهدتها |
| `cfg` | الإعدادات الثلاثة |
| `op` | كل عملية ونتيجتها |
| `rej` | العمليات المرفوضة وقاعدتها |
| `rec`، `tx` | ربط العمليات بالسجلات والمعاملات للبحث في التاريخ |

**ما لا يُكتب على الدفتر أبدًا:** أسماء الموظفين وبريدهم، ونصوص الأسباب، وأرقام السيريال المقروءة. يُكتب بدلها رقم الموظف، وبصمة النص، وبصمة السيريال مع مفتاح سري (`SERIAL_PEPPER`). رقم الموظف مستعار وليس مجهولًا: من يملك قاعدة البيانات يعرف صاحبه.

## 3. دوال الكتابة

كل دالة تمر بنفس المقدمة: شكل المدخلات، ثم الهوية والدور، ثم تكرار العملية، ثم فرق الساعة، ثم قواعد العمل، ثم الثوابت، ثم الكتابة. لا يُكتب شيء قبل أن تنجح كلها.

<!-- gen:contract-write -->
العدد: 29 دالة كتابة.

| الرقم | الدالة | من يستدعيها (المنظمة: الدور) | الحدث | الرفض التجاري في نص الدالة | المكان |
|---|---|---|---|---|---|
| CC-01 | `SetPolicy` | Org1: management | `PolicySet` | لا شيء مباشر | `chaincode/shipment/src/supply/phase01.ts:38` |
| CC-02 | `SetConfig` | Org1: management | `ConfigSet` | لا شيء مباشر | `chaincode/shipment/src/supply/phase01.ts:61` |
| CC-03 | `RegisterOpeningStock` | Org1: warehouse | `OpeningStockRegistered` | `SerialExists`، `StockAlreadyInitialized` | `chaincode/shipment/src/supply/phase01.ts:78` |
| CC-04 | `VoidOperation` | Org1: reconciler | `OperationVoided` | `OperationAlreadyResolved` | `chaincode/shipment/src/supply/functions.ts:30` |
| CC-05 | `SubmitRequest` | Org2: requester | `RequestSubmitted` | `RequestExists`، `WarehouseNotConfigured` | `chaincode/shipment/src/supply/phase01.ts:112` |
| CC-06 | `ApproveRequest` | Org1: management | `RequestApproved` | `InvalidState`، `QuotaExceeded`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase01.ts:147` |
| CC-07 | `RejectRequest` | Org1: management | `RequestRejected` | `InvalidState`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase01.ts:228` |
| CC-08 | `CancelRequest` | Org2: requester | `RequestCancelled` | `InvalidState` | `chaincode/shipment/src/supply/phase01.ts:255` |
| CC-09 | `RequestCancellation` | Org2: requester | `CancellationRequested` | `InvalidState`، `PendingCancellation`، `QtyExceedsCancellable` | `chaincode/shipment/src/supply/phase01.ts:274` |
| CC-10 | `DecideCancellation` | Org1: management | `CancellationDecided` | `InvalidState`، `QtyExceedsCancellable`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase01.ts:296` |
| CC-11 | `DispatchShipment` | Org1: warehouse | `ShipmentDispatched` | `InvalidState`، `QtyExceedsReserved`، `SOD_VIOLATION`، `SerialNotInStock`، `SerialsRequired`، `ShipmentExists` | `chaincode/shipment/src/supply/phase02.ts:32` |
| CC-12 | `ContinueAllocation` | Org1: warehouse | `AllocationContinued` | `NothingToAllocate` | `chaincode/shipment/src/supply/phase02.ts:98` |
| CC-13 | `RaisePurchaseNeed` | Org1: warehouse | `PurchaseNeedRaised` | `AlertAlreadyConverted`، `ForecastHashMissing`، `NeedExists`، `WarehouseNotConfigured` | `chaincode/shipment/src/supply/phase03.ts:106` |
| CC-14 | `DecidePurchaseNeed` | Org1: management | `PurchaseNeedDecided` | `INVALID_ATTRIBUTION`، `InvalidState`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase03.ts:138` |
| CC-15 | `IssuePurchaseOrder` | Org1: procurement | `PurchaseOrderIssued` | `INVALID_ATTRIBUTION`، `NeedNoLongerRequired`، `NeedNotApproved`، `PartMismatch`، `PurchaseOrderExists`، `QtyExceedsUnordered`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase03.ts:168` |
| CC-16 | `RejectPurchase` | Org1: procurement | `PurchaseRejected` | `CoveredNotAllowed`، `InvalidState`، `NotCovered` | `chaincode/shipment/src/supply/phase03.ts:227` |
| CC-17 | `RespondToPurchaseOrder` | Org3: supplier | `PurchaseOrderResponded` | `DateNotApproved`، `InvalidState` | `chaincode/shipment/src/supply/phase03.ts:255` |
| CC-18 | `ShipPurchaseOrder` | Org3: supplier | `SupplierShipped` | `DuplicateSerial`، `InvalidState`، `QtyExceedsOrdered`، `SerialsRequired`، `ShipmentExists` | `chaincode/shipment/src/supply/phase03.ts:345` |
| CC-19 | `AssignCarrier` | Org1: warehouse | `CarrierAssigned` | `InvalidState` | `chaincode/shipment/src/supply/phase04.ts:39` |
| CC-20 | `RespondToAssignment` | Org4: delivery | `AssignmentResponded` | `InvalidState` | `chaincode/shipment/src/supply/phase04.ts:60` |
| CC-21 | `RecordTransport` | Org4: delivery | `TransportRecorded` | `InvalidState`، `InvalidTransition` | `chaincode/shipment/src/supply/phase04.ts:117` |
| CC-22 | `ReceiveSupply` | Org1: warehouse | `SupplyReceived` | `DiscrepancyExists`، `InvalidState`، `ReceiptExists`، `SOD_VIOLATION`، `SerialNotInShipment` | `chaincode/shipment/src/supply/phase03.ts:411` |
| CC-23 | `ConfirmReceipt` | Org2: receiver | `ReceiptConfirmed` | `DiscrepancyExists`، `InvalidState`، `ReceiptExists`، `SOD_VIOLATION`، `SerialNotInShipment` | `chaincode/shipment/src/supply/phase04.ts:147` |
| CC-24 | `ResolveDiscrepancy` | Org1: management | `DiscrepancyResolved` | `InvalidState`، `QtyExceedsDispute`، `ResolutionNotAllowed`، `ResolutionSerialMismatch`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase03.ts:491` |
| CC-25 | `SettleQuantity` | Org1: management | `QuantitySettled` | `InvalidState`، `PendingCancellation`، `QtyExceedsUnallocated`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase04.ts:220` |
| CC-26 | `ProposeDeliveryDate` | Org3: supplier | `DeliveryDateProposed` | `DateProposalPending`، `InvalidState`، `SameDate` | `chaincode/shipment/src/supply/phase03.ts:298` |
| CC-27 | `DecideDeliveryDate` | Org1: procurement | `DeliveryDateDecided` | `NoSuchDateProposal`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase03.ts:318` |
| CC-28 | `WithdrawPurchaseOrder` | Org1: procurement | `PurchaseOrderWithdrawn` | `DeliveryDateNotPassed`، `InvalidState`، `QuantityChanged`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase03.ts:571` |
| CC-29 | `ReleaseCarrier` | Org1: warehouse | `CarrierReleased` | `CarrierChanged`، `InvalidState`، `SOD_VIOLATION` | `chaincode/shipment/src/supply/phase04.ts:87` |
<!-- /gen -->

بعض الرفض يأتي من أدوات مشتركة فلا يظهر في كل سطر: `NOT_FOUND_OR_OUT_OF_SCOPE` لكل ما هو خارج النطاق، و`ItemNotAuthorized` و`PolicyExpired` من فحص السماح، و`ExcessQty` من الاستلام، و`StaleOperation` من المقدمة إذا ابتعد وقت العملية أكثر من 300 ثانية.

## 4. دوال القراءة

`GetObject` و`GetOperation` و`GetHistory` و`QueryRecords`. لا تكتب شيئًا. **من يقرأ ماذا** (`chaincode/shipment/src/supply/access.ts`):

| المنظمة | تقرأ |
|---|---|
| Org1 | كل الكائنات |
| Org2 | طلبات وحدتها وسياساتها وحصصها ومخزونها وشحناتها واختلافاتها |
| Org3 | أوامرها وشحناتها الواردة |
| Org4 | شحناتها، بلا قائمة السيريال وبلا اعتذارات الناقلين |

التصميم ذكر 25 دالة كتابة و5 قراءة. الموجود 29 و4: زادت `ProposeDeliveryDate` و`DecideDeliveryDate` و`WithdrawPurchaseOrder` و`ReleaseCarrier`، ولم تُبنَ `VerifyObject`.

**حد مهم:** النطاق مفروض على قراءات العقد. منظمة عندها peer تملك نسخة كاملة من الدفتر، والقناة واحدة بلا بيانات خاصة.

## 5. رموز الرفض التجاري

<!-- gen:contract-codes -->
العدد: 46 رمز رفض تجاري.

| الرمز | الملفات |
|---|---|
| `AlertAlreadyConverted` | `phase03.ts` |
| `CarrierChanged` | `phase04.ts` |
| `CoveredNotAllowed` | `phase03.ts` |
| `DateNotApproved` | `phase03.ts` |
| `DateProposalPending` | `phase03.ts` |
| `DeliveryDateNotPassed` | `phase03.ts` |
| `DiscrepancyExists` | `phase03.ts`، `phase04.ts` |
| `DuplicateSerial` | `phase03.ts` |
| `ExcessQty` | `phase03.ts` |
| `ForecastHashMissing` | `phase03.ts` |
| `INVALID_ATTRIBUTION` | `phase03.ts` |
| `InvalidState` | `phase01.ts`، `phase02.ts`، `phase03.ts`، `phase04.ts` |
| `InvalidTransition` | `phase04.ts` |
| `NOT_FOUND_OR_OUT_OF_SCOPE` | `phase01.ts`، `phase02.ts`، `phase03.ts`، `phase04.ts` |
| `NeedExists` | `phase03.ts` |
| `NeedNoLongerRequired` | `phase03.ts` |
| `NeedNotApproved` | `phase03.ts` |
| `NoSuchDateProposal` | `phase03.ts` |
| `NotCovered` | `phase03.ts` |
| `NothingToAllocate` | `phase02.ts` |
| `OperationAlreadyResolved` | `functions.ts` |
| `PartMismatch` | `phase03.ts` |
| `PendingCancellation` | `phase01.ts`، `phase04.ts` |
| `PurchaseOrderExists` | `phase03.ts` |
| `QtyExceedsCancellable` | `phase01.ts` |
| `QtyExceedsDispute` | `phase03.ts` |
| `QtyExceedsOrdered` | `phase03.ts` |
| `QtyExceedsReserved` | `phase02.ts` |
| `QtyExceedsUnallocated` | `phase04.ts` |
| `QtyExceedsUnordered` | `phase03.ts` |
| `QuantityChanged` | `phase03.ts` |
| `QuotaExceeded` | `phase01.ts` |
| `ReceiptExists` | `phase03.ts`، `phase04.ts` |
| `RequestExists` | `phase01.ts` |
| `ResolutionNotAllowed` | `outbound.ts`، `phase03.ts` |
| `ResolutionSerialMismatch` | `phase03.ts` |
| `SOD_VIOLATION` | `outbound.ts`، `phase01.ts`، `phase02.ts`، `phase03.ts`، `phase04.ts` |
| `SameDate` | `phase03.ts` |
| `SerialExists` | `phase01.ts` |
| `SerialNotInShipment` | `phase03.ts`، `phase04.ts` |
| `SerialNotInStock` | `phase02.ts` |
| `SerialsRequired` | `phase02.ts`، `phase03.ts` |
| `ShipmentExists` | `phase02.ts`، `phase03.ts` |
| `StaleOperation` | `operation.ts` |
| `StockAlreadyInitialized` | `phase01.ts` |
| `WarehouseNotConfigured` | `phase01.ts`، `phase03.ts` |
<!-- /gen -->

الأخطاء التي **تُرمى** ولا تُسجل: `INVALID_INPUT`، و`UNAUTHORIZED_IDENTITY`، و`ACCESS_DENIED`، و`OPERATION_CONFLICT`، و`OPERATION_VOIDED`، و`INVARIANT_VIOLATION`.

## 6. الثوابت

تُفحص قبل كل كتابة (`chaincode/shipment/src/supply/model.ts`). فشلها يعني خطأ برمجيًا، فتتوقف العملية كلها:

| الثابت | معناه |
|---|---|
| INV-1، INV-2 | المعتمد لا يتجاوز المطلوب، ومجموع الأوضاع السبعة يساويه |
| CT-X13 | الحالة المكتوبة تساوي المحسوبة |
| INV-10 | الطلب في طابور الانتظار فقط إذا كان عليه ناقص |
| INV-5 | لا رصيد سالب، والمحجوز لا يتجاوز الموجود |
| PN-INV-1 | أوضاع الاحتياج تساوي كميته |
| PO-INV-1 | أوضاع الأمر تساوي المطلوب فيه |
| INV-8 | مقبول + مرفوض + ناقص + منتظر = المشحون |
| INV-9a | القطعة المسلسلة في عهدة واحدة |

## 7. دوال GP1

<!-- gen:contract-gp1 -->
العدد: 19.

| الدالة | النوع | المكان |
|---|---|---|
| `RegisterRequest` | كتابة | `chaincode/shipment/src/contract.ts:59` |
| `Dispatch` | كتابة | `chaincode/shipment/src/contract.ts:77` |
| `MarkInTransit` | كتابة | `chaincode/shipment/src/contract.ts:81` |
| `Receive` | كتابة | `chaincode/shipment/src/contract.ts:85` |
| `ReceivePartial` | كتابة | `chaincode/shipment/src/contract.ts:90` |
| `Cancel` | كتابة | `chaincode/shipment/src/contract.ts:95` |
| `Return` | كتابة | `chaincode/shipment/src/contract.ts:100` |
| `ReadShipment` | قراءة | `chaincode/shipment/src/contract.ts:126` |
| `ReadTransactionRecord` | قراءة | `chaincode/shipment/src/contract.ts:134` |
| `QueryTransactionRecords` | قراءة | `chaincode/shipment/src/contract.ts:154` |
| `VerifyShipment` | قراءة | `chaincode/shipment/src/contract.ts:178` |
| `GetHistory` | قراءة | `chaincode/shipment/src/contract.ts:190` |
| `SubmitSupplyRequest` | كتابة | `chaincode/shipment/src/contract.ts:227` |
| `ApproveSupplyRequest` | كتابة | `chaincode/shipment/src/contract.ts:234` |
| `RejectSupplyRequest` | كتابة | `chaincode/shipment/src/contract.ts:241` |
| `RaisePurchaseNeed` | كتابة | `chaincode/shipment/src/contract.ts:248` |
| `FulfilSupplyRequest` | كتابة | `chaincode/shipment/src/contract.ts:255` |
| `ReadSupplyRequest` | قراءة | `chaincode/shipment/src/contract.ts:261` |
| `GetSupplyRequestHistory` | قراءة | `chaincode/shipment/src/contract.ts:269` |
<!-- /gen -->

## 8. PostgreSQL

### 8.1 أربعة أنواع من الجداول

| النوع | من يكتبها | يمكن إعادة بنائها؟ |
|---|---|---|
| نسخة الدفتر | المتابِع فقط | نعم |
| العمليات ومحاولاتها | الـAPI | لا، والدفتر عنده النتائج |
| المحتوى خارج الدفتر | الـAPI | لا |
| التنبؤ | خدمة التنبؤ والـAPI | لا |

### 8.2 كل الجداول

الأعمدة كما في الترحيلات. "عدّلها" هو رقم الترحيل اللاحق.

<!-- gen:db-tables -->
العدد: 53 جدولًا و3 views في 24 ملف ترحيل.

| الاسم | النوع | أنشأه | عدّله | الأعمدة (وما أُضيف لاحقًا بعد +) |
|---|---|---|---|---|
| `alerts` | جدول | 001 | 003، 016 | `alert_id`، `type`، `severity`، `title`، `detail`، `part_id`، `shipment_id`، `at`، `acknowledged`، `acknowledged_by`، `resolution_note` + `dedupe_key`، `acknowledged_at`، `location_id`، `status`، `forecast_run_id`، `basis_status`، `ip`، `expected_demand`، `lead_days`، `recommended_qty`، `evaluated_at`، `closed_at`، `request_id`، `po_id` |
| `forecasts` | جدول | 001 |  | `part_id`، `month`، `method`، `value` |
| `inventory` | جدول | 001 |  | `part_id`، `location_id`، `on_hand`، `reorder_point`، `safety_stock`، `lead_days`، `monthly_demand`، `updated_at` |
| `ledger_records` | جدول | 001 | 006، 007 | `record_id`، `tx_id`، `shipment_id`، `part_id`، `type`، `quantity`، `org`، `user_id`، `user_name`، `block`، `status`، `source`، `failed_rule`، `reason`، `from_status`، `to_status`، `timestamp` |
| `local_ledger_blocks` | جدول | 001 |  | `block`، `tx_id`، `payload`، `timestamp` |
| `local_ledger_state` | جدول | 001 |  | `key`، `value` |
| `locations` | جدول | 001 | 009 | `location_id`، `name` + `kind` |
| `organizations` | جدول | 001 | 009 | `org_id`، `name`، `msp_id` + `kind` |
| `parts` | جدول | 001 | 012 | `part_id`، `name`، `demand_class`، `criticality`، `unit` + `serialized` |
| `roles` | جدول | 001 | 007، 017 | `role_id`، `name` |
| `shipment_events` | جدول | 001 | 003، 006 | `event_id`، `shipment_id`، `status`، `time`، `actor_id`، `tx_id`، `note` |
| `shipments` | جدول | 001 | 003، 004، 006 | `shipment_id`، `part_id`، `requested_qty`، `dispatched_qty`، `received_qty`، `from_location`، `to_location`، `status`، `requested_by`، `requested_at`، `expected_at`، `forecast_month`، `review_note`، `recommendation_id`، `created_live` + `ledger_state`، `last_tx_id`، `returned_qty` |
| `users` | جدول | 001 | 002، 005، 007، 009 | `user_id`، `name`، `email`، `password_hash`، `role_id`، `org_id`، `active`، `last_seen`، `created_at` + `must_change_password`، `password_expires_at`، `password_changed_at`، `session_version`، `location_id`، `portal`، `supplier_id`، `carrier_id` |
| `audit_log` | جدول | 003 |  | `audit_id`، `at`، `request_id`، `user_id`، `org`، `action`، `target`، `outcome`، `detail` |
| `event_checkpoints` | جدول | 003 | 010 | `name`، `block`، `tx_id`، `updated_at` + `last_tx_index`، `block_complete` |
| `ledger_operations` | جدول | 003 | 006 | `operation_id`، `idempotency_key`، `kind`، `shipment_id`، `user_id`، `user_name`، `org`، `quantity`، `note`، `options`، `state`، `failure`، `error`، `block`، `response`، `attempts`، `created_at`، `updated_at`، `applied_at` |
| `revoked_tokens` | جدول | 005 |  | `jti`، `user_id`، `expires_at`، `revoked_at` |
| `supply_request_events` | جدول | 007 |  | `event_id`، `request_id`، `status`، `time`، `actor_id`، `tx_id`، `note` |
| `supply_requests` | جدول | 007 | 012 | `request_id`، `part_id`، `requested_qty`، `approved_qty`، `location_id`، `priority`، `reason`، `status`، `requested_by`، `requested_at`، `decided_by`، `decided_at`، `decision_note`، `shipment_id`، `last_tx_id` + `ledger_kind`، `request_group_id`، `warehouse_id`، `reason_code`، `reason_hash`، `pending_action`، `pending_cancel_qty`، `cancel_requested_by`، `cancel_requested_at`، `unallocated_qty`، `reserved_qty`، `in_transit_qty`، `disputed_qty`، `received_qty`، `settled_qty`، `cancelled_qty`، `issued_qty`، `approved_at`، `approval_seq`، `approval_month`، `repeat_warning_required`، `repeat_warning_acknowledged`، `repeat_warning_reason_hash`، `reduction_reason_hash`، `decision_hash`، `ledger_block`، `ledger_tx_index` |
| `unit_authorizations` | جدول | 008 |  | `location_id`، `part_id`، `max_quantity` |
| `carriers` | جدول | 009 |  | `carrier_id`، `name`، `fabric_identity`، `active` |
| `suppliers` | جدول | 009 |  | `supplier_id`، `name`، `fabric_identity`، `active` |
| `user_roles` | جدول | 009 |  | `user_id`، `role`، `granted_by`، `granted_at` |
| `gp2_events` | جدول | 010 |  | `seq`، `portal`، `user_id`، `operation_id`، `kind`، `payload`، `at` |
| `holds` | جدول | 010 |  | `hold_id`، `operation_id`، `kind`، `part_id`، `location_id`، `month`، `qty`، `state`، `created_at`، `resolved_at` |
| `integrity_findings` | جدول | 010 | 021 | `finding_id`، `ref_type`، `ref_id`، `field`، `kind`، `onchain_hash`، `offchain_hash`، `detected_at`، `detected_by`، `status`، `note` |
| `ledger_state` | جدول | 010 |  | `key`، `object_type`، `attributes`، `value`، `ledger_block`، `ledger_tx_index`، `deleted_at` |
| `ledger_state_rebuild` | جدول | 010 |  | نفس `ledger_state` |
| `local_supply_blocks` | جدول | 010 |  | `block`، `tx_index`، `tx_id`، `code`، `writes`، `event`، `created_at` |
| `operation_attempts` | جدول | 010 |  | `tx_id`، `operation_id`، `attempt_no`، `state`، `validation_code`، `block`، `tx_index`، `error`، `tx_bytes`، `created_at`، `updated_at` |
| `operations` | جدول | 010 |  | `operation_id`، `user_id`، `idempotency_key`، `request_payload_hash`، `portal`، `kind`، `ref_type`، `ref_id`، `fabric_identity`، `ledger_args`، `ledger_payload_hash`، `approved_at`، `quota_month`، `state`، `rule`، `result`، `projection_status`، `projected_at`، `lease_owner`، `lease_until`، `created_at`، `resolved_at` |
| `processed_events` | جدول | 010 |  | `block`، `tx_index`، `tx_id`، `validation_code`، `applied`، `operation_id`، `processed_at` |
| `app_settings` | جدول | 012 |  | `key`، `value`، `updated_by`، `updated_at` |
| `fifo_waits` | جدول | 012 |  | `part_id`، `location_id`، `approval_seq`، `request_id`، `ledger_block`، `ledger_tx_index` |
| `gp2_content` | جدول | 012 | 023 | `ref_type`، `ref_id`، `field`، `operation_id`، `text`، `text_hash`، `created_by`، `created_at` + `commitment_nonce` |
| `gp2_stock` | جدول | 012 |  | `part_id`، `location_id`، `on_hand`، `reserved`، `quarantined`، `shortfall`، `on_order`، `opening_qty`، `opening_tx_id`، `ledger_block`، `ledger_tx_index` |
| `policies` | جدول | 012 |  | `unit_location_id`، `part_id`، `authorized`، `monthly_quota`، `valid_from`، `valid_to`، `set_by`، `ledger_block`، `ledger_tx_index` |
| `purchase_needs` | جدول | 012 | 018 | `need_id`، `part_id`، `location_id`، `qty`، `unordered_qty`، `on_order_qty`، `delivered_qty`، `closed_qty`، `close_reason`، `source`، `request_id`، `source_alert_id`، `forecast_hash`، `status`، `raised_by`، `decided_by`، `ledger_block`، `ledger_tx_index` + `triggered_by`، `source_operation_id` |
| `quota_usage` | جدول | 012 |  | `unit_location_id`، `part_id`، `month`، `approved_qty`، `released_qty`، `ledger_block`، `ledger_tx_index` |
| `reason_codes` | جدول | 012 | 021 | `code`، `label_en`، `label_ar`، `active`، `updated_by`، `updated_at` |
| `serial_numbers` | جدول | 012 |  | `sid`، `part_id`، `serial_no`، `operation_id` |
| `serials` | جدول | 012 |  | `sid`، `part_id`، `custody_type`، `custody_ref`، `status`، `ledger_block`، `ledger_tx_index` |
| `gp2_shipments` | جدول | 013 | 015، 024 | `shipment_id`، `direction`، `request_id`، `po_id`، `part_id`، `from_ref`، `to_ref`، `shipped_qty`، `accepted_qty`، `rejected_qty`، `short_declared_qty`، `awaiting_qty`، `status`، `carrier_id`، `serialized`، `serial_list_hash`، `delivery_confirmed_by_carrier`، `dispatched_by`، `dispatched_at`، `ledger_block`، `ledger_tx_index` + `carrier_accepted`، `carrier_actor`، `carrier_declines`، `transport_events`، `carrier_releases` |
| `inventory_position` | view | 013 |  |  |
| `serial_movements` | جدول | 013 | 014 | `movement_id`، `sid`، `part_id`، `shipment_id`، `from_ref`، `to_ref`، `event`، `ledger_block`، `ledger_tx_index` |
| `discrepancies` | جدول | 014 |  | `discrepancy_id`، `direction`، `type`، `qty`، `resolved_qty`، `shipment_id`، `po_id`، `request_id`، `part_id`، `location_id`، `expected_serials`، `presented_serials`، `status`، `last_resolution`، `raised_by`، `raised_at`، `ledger_block`، `ledger_tx_index` |
| `purchase_order_needs` | جدول | 014 |  | `po_id`، `need_id`، `qty`، `delivered_qty`، `returned_qty`، `ledger_block`، `ledger_tx_index` |
| `purchase_orders` | جدول | 014 | 022، 024 | `po_id`، `supplier_id`، `part_id`، `location_id`، `ordered_qty`، `unshipped_qty`، `in_transit_qty`، `disputed_qty`، `accepted_qty`، `short_closed_qty`، `declined_qty`، `shipped_total`، `rejected_total`، `short_declared_total`، `found_total`، `replaced_total`، `closed_short_total`، `supplier_accepted`، `links`، `expected_date`، `status`، `issued_by`، `issued_at`، `ledger_block`، `ledger_tx_index` + `date_proposal`، `date_history`، `withdrawn_qty`، `withdrawals` |
| `receipts` | جدول | 014 |  | `shipment_id`، `receipt_no`، `accepted_qty`، `damaged_qty`، `shortage_qty`، `mismatch_qty`، `total_qty`، `final`، `discrepancy_ids`، `received_by`، `received_at`، `ledger_block`، `ledger_tx_index` |
| `alert_evaluations` | جدول | 016 |  | `part_id`، `location_id`، `stock_block`، `stock_tx`، `run_id`، `evaluated_at` |
| `approved_demand_monthly` | view | 016 |  |  |
| `forecast_runs` | جدول | 016 | 019 | `run_id`، `trigger`، `triggered_by`، `state`، `requested_at`، `started_at`، `finished_at`، `data_cutoff`، `code_version`، `params`، `sha256`، `error`، `alerts_evaluated_at` + `claimed_by` |
| `forecast_values` | جدول | 016 |  | `run_id`، `part_id`، `month`، `method`، `regime`، `value`، `lower`، `upper`، `history_months`، `alpha` |
| `part_lead_days` | view | 016 |  |  |
| `permission_changes` | جدول | 017 |  | `change_id`، `at`، `actor_id`، `target_id`، `action`، `before`، `after`، `request_id` |
| `forecast_manual_estimates` | جدول | 020 |  | `estimate_id`، `part_id`، `monthly_qty`، `lower_qty`، `upper_qty`، `basis`، `entered_by`، `entered_at` |
<!-- /gen -->

**جدول للعرض فقط:** `holds` يسجل كميات العمليات المفتوحة، ويكتب فيه مسار الاعتماد والصرف (`wethaq-api/src/gp2/operations.ts`). منذ PR #88 تظهر الكميات المعلقة في بطاقة العملية وقائمة المراجعة. لا يقرؤه أي قرار، وليس حجزًا (KB-4).

### 8.3 قواعد داخل قاعدة البيانات

| الحماية | كيف |
|---|---|
| سجل التدقيق وسجل الصلاحيات والتقديرات اليدوية إضافة فقط | trigger يمنع التعديل والحذف |
| مدخلات العملية ثابتة بعد حفظها، والعملية لا تُحذف | `operations_frozen`، `operations_no_delete` |
| توافق الأدوار مع البوابة ومع بعضها | `user_roles_guard` |
| تغيير نطاق حساب أو إيقافه ينهي جلساته | `users_access_guard` |
| تشغيل شهري واحد لكل شهر | فهرس فريد |

### 8.4 أدوار قاعدة البيانات

| الدور | صلاحيته | مستخدم الآن؟ |
|---|---|---|
| `wq_app` | العمليات والمحتوى، ولا يكتب نسخة الدفتر | معرّف ومختبر، **وغير مستخدم** في التشغيل |
| `wq_projector` | نسخة الدفتر | معرّف ومختبر، **وغير مستخدم** في التشغيل |
| `wq_forecast` | يقرأ مدخلاته ويكتب جدولين | نعم |

الـAPI والمتابِع يتصلان بحساب المالك. هذا نقص معروف وليس مخفيًا.

## 9. كيف يُكتشف التعديل؟

| الأداة | ماذا تقارن | متى |
|---|---|---|
| زر Verify | طلب واحد وعملياته، ونص سببه مع البصمة | عند الضغط |
| `wethaq-api/src/services/consistency.ts` | كل أعمدة اثني عشر جدولًا مع الدفتر، والصفوف الزائدة | بأمر |
| `wethaq-api/src/cli/blockcheck.ts` | يعيد تشغيل كل الكتل ويفحص الثوابت | بأمر |
| `wethaq-api/src/cli/rebuild.ts` | يعيد قراءة الكتل ويقارن، ولا يصلح النسخة | بأمر |
| `wethaq-api/src/cli/contentcheck.ts` | يقارن النصوص والسيريال وسجل التنبؤ ببصماتها على الدفتر | بأمر |

في 27 ديسمبر عُدّل 189 عمودًا واحدًا واحدًا، واكتُشفت كلها. النسخة السابقة كانت تكتشف 94 (WA-20، `docs/gp2/evidence/audit-closure-20261227/06-every-column.txt`).

**المحتوى خارج الدفتر (WA-68):** الأمر `npm run gp2:content` يقارن النصوص والأرقام التسلسلية المقروءة وحركة السيريال وسجل التنبؤ المحوّل إلى احتياج ببصماتها على الدفتر، ويكشف التعديل حتى لو عُدّلت البصمة المخزنة معه.

**ما لا يُقارن:** ملاحظة الاستلام وسبب الاختلاف وتعليق قبول الأمر (لا تُرسل بصمتها)، والتنبؤ الذي لم يُحوّل، والحسابات والأسماء والإعدادات وسجل التدقيق. الأمر يطبعها كأشياء لم تُفحص. الجدول الكامل: `docs/gp2/evidence/content-check-20270102/README.md`.

**ما لا يكتشفه شيء:** من يملك الجهاز كله، بمنظمتيه، يستطيع بناء تاريخ جديد. الحماية تحتاج منظمتين مستقلتين فعلًا.

## 10. تاريخ الترحيلات

لا يُعدّل ملف ترحيل بعد نشره. الأرقام في وثائق التصميم أقل بواحد بعد المرحلة 01، لأن main سبق إلى الرقم 008.
