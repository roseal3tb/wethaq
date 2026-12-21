# وثاق GP2 — أين تُحسب القواعد وأين تُضبط الإعدادات

21 ديسمبر 2026 · PR 3 (الملاحظتان F-08 وF-11). الملف يصف الكود كما هو في هذا الـ PR.

## تحذير الطلب المتكرر (FR-RQ-05، BR-04، CR-12)

التحذير يُحسب في الـ API فقط، ويُفرض في الـ API. الـ chaincode لا يحسبه، بل يتحقق من اتساق ما يصله.

| المرحلة | المكان | ما يحدث |
| --- | --- | --- |
| الحساب | `repeatWarning()` في `wethaq-api/src/gp2/phase01Routes.ts` | طلب آخر من **نفس الوحدة لنفس الصنف**، حالته ليست Rejected ولا Cancelled، و`requested_at` بين (لحظة الحساب − `repeat_warning_days`) شاملًا، و`requested_at` للطلب المعتمد شاملًا. الطلبات **الأحدث** من الطلب المعتمد لا تُحتسب |
| العرض | `GET /api/v1/ops/requests/{id}/review` | نفس الدالة، والنتيجة تظهر في لوحة "Repeat request warning" |
| إعادة التقييم | `POST /api/v1/ops/requests/{id}/approval` | الدالة تُستدعى من جديد وقت الاعتماد، ولا يُؤخذ أي شيء من شاشة المراجعة |
| الفرض في الـ API | نفس المسار | إذا كان التحذير مطلوبًا بلا `acknowledgeRepeatWarning = true` ومبرر بطول `min_reason_chars` على الأقل ← 422 `REPEAT_WARNING_NOT_ACKNOWLEDGED`، ولا يُرسل شيء إلى السلسلة |
| الاتساق في الـ chaincode | CC-06 في `chaincode/shipment/src/supply/phase01.ts` | إذا وصل `repeatWarningRequired = true` بلا إقرار وهاش مبرر ← `INVALID_INPUT` (CT-06-7) بلا سجل. الـ chaincode يسجل الحقول الثلاثة على الطلب، لكنه لا يعيد حساب التحذير |

- "لحظة الحساب" هي `now()` في قاعدة البيانات. الدالة تقبل وقتًا ثابتًا للاختبارات فقط.
- عميل يستدعي الـ chaincode مباشرة بهوية Management يستطيع إرسال `repeatWarningRequired = false`. هذا مطابق للتصميم: BR-04 قاعدة API، وقواعد السلسلة هي الحصة والأحقية وفصل المهام.
- الاختبارات: `wethaq-api/test/pr3-audit-findings.test.ts` (داخل النافذة بـ 1 ms، عند بدايتها تمامًا، قبلها بـ 1 ms؛ تغيير `repeat_warning_days`؛ Rejected وCancelled؛ الأقدم والأحدث ونفس اللحظة؛ الاعتماد بلا إقرار، وبلا مبرر، وبمبرر قصير، وبإقرار ومبرر). وAPI-AC-26 في `gp2-phase01.test.ts`.

## الإعدادات (M-07، FR-RQ-13)

| الإعداد | المكان | قابل للتعديل من M-07 | من يقرؤه |
| --- | --- | --- | --- |
| `repeat_warning_days` | `app_settings` | نعم (1–365) | `repeatWarning()` |
| `min_reason_chars` | `app_settings` | نعم (5–200) | الـ API في كل مبرر أو ملاحظة؛ وكل نماذج البوابات عبر `GET /api/v1/auth/me` (`rules.minReasonChars`) |
| `quota_timezone` | `app_settings` | لا (للقراءة) | لا أحد: `Asia/Riyadh` ثابتة في الـ API والـ chaincode، وهي نفس القيمة المعروضة |
| `forecast_max_age_days`، `default_lead_days`، `warm_up_months`، `warm_up_gamma` | `app_settings` | لا (للقراءة) | الـ API، وview في 016، وخدمة التنبؤ |
| `mvcc_retries`، `hold_alert_minutes` | `app_settings` (الصفان باقيان) | **لا، ولا يُعرضان** | لا أحد |
| `MVCC_RETRIES` (افتراضي 20) | متغير بيئة للخادم | لا | محرك العمليات (`config.ts` ← `runtime.ts` ← `operations.ts`). التصميم افترض 1، والقياسات استخدمت 20 (سببه في `.env.example`، CT-X2) |
| `RECONCILE_ALERT_MINUTES` (افتراضي 15) | متغير بيئة للخادم | لا | العمليات التي لا تجيب عنها السلسلة تصير `needs_reconciliation` بعده |

**الحد الأدنى للمبرر في النماذج:**
- النماذج تأخذ القيمة من الجلسة (`GET /api/v1/auth/me` ← `rules.minReasonChars`)، ثم تحدّثها بلا تسجيل دخول جديد في أربع حالات (`startRulesRefresh` في `src/gp2/reasonRule.ts`):
  1. كل 30 ثانية (`RULES_REFRESH_MS`)، والصفحة ظاهرة.
  2. عند عودة الصفحة إلى الواجهة (`visibilitychange`).
  3. من أي رد 422 `REASON_TOO_SHORT` أو `REPEAT_WARNING_NOT_ACKNOWLEDGED` يحمل `min` (الخادم يضع `min` في الردين).
  4. فور حفظ Management للقيمة في M-07.
- الاتجاهان: رفع القيمة (15 ← 20) يجعل النموذج المفتوح يرفض النص القصير قبل الإرسال؛ وخفضها (20 ← 15) يرفع المنع عن نص صار صالحًا. أقصى مدة يبقى فيها نموذج مفتوح على قيمة قديمة: 30 ثانية، أو أقل عند عودة الصفحة أو أول رد مرفوض.
- فشل التحديث أو رد بلا قيمة لا يغيّر القيمة الأخيرة المعروفة.
- إذا لم تُعرف القيمة، يرفض النموذج النص الفارغ فقط ويكتب "the server checks the length". لا قيمة مفترضة.
- الخادم يتحقق من الطول دائمًا.
- الاختبارات: `tests/gp2-reason-rule.test.ts` (مؤقتات ثابتة: 15 ← 20 ← 15، الصفحة المخفية، الإيقاف، الأخطاء)، `wethaq-api/test/pr3-audit-findings.test.ts` (الاتجاهان على جلسات مفتوحة، و`min` في رد التحذير المتكرر)، `e2e-live/pr3-audit-findings.spec.ts` (نموذج مفتوح قبل التغيير في الاتجاهين).

## مصدر Verify (F-02)

- `POST /api/v1/ops/requests/{id}/verify` يعيد `ledgerKind` من الكائن الذي أجاب فعلًا (`c.ledger.kind`: `local` أو `fabric`)، و`/auth/me` يعيده كذلك.
- الواجهة تكتب المصدر من هذه القيمة فقط: "Hyperledger Fabric" عند `fabric`، و"the local development ledger (not Hyperledger Fabric)" عند `local`، ونصًا محايدًا إن لم يُعرف. لا تذكر Fabric مسبقًا.
- مع `LEDGER_MODE=local` لا تُعرض نتيجة السلسلة المحلية على أنها دليل Fabric.
