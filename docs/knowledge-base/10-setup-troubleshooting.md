# 10. التشغيل والاستعادة وحل المشاكل

**مصدر الصفحة:** `docs/gp2/handover/RUNBOOK.md`، و`fabric/README.md`، و`fabric/recovered/README.md`، و`docs/gp482/BACKUP_AND_RECOVERY.md`، و`demo-env/TROUBLESHOOTING.md`. **الحالة:** مكتوبة بجانب كل قسم.

## 1. أوامر لا تُشغّل أبدًا بلا تفكير

| الأمر | ماذا يحذف |
|---|---|
| `fabric/up.sh --recreate` | الشبكة ودفترها **بلا سؤال**. بهذا حُذفت شبكة الفريق في 24 ديسمبر |
| `fabric/reset.sh` و`fabric/down.sh` | الشبكة والدفتر والهويات |
| `npm run seed -- --reset` | بيانات PostgreSQL بلا سؤال. يتوقف إذا كان دفتر Fabric غير فارغ |
| `fabric/restore.sh` | الشبكة الحالية قبل التأكد من الأرشيف (WA-58) |

المجلدات الثلاثة على جهاز rose (`~/wethaq-recovered` و`~/wethaq-backups-2026-12-23` و`~/wethaq-fresh`) لا تُعدّل ولا تُرفع. فيها مفاتيح خاصة.

## 2. أي بيئة أستخدم؟

| البيئة | متى | الأمر |
|---|---|---|
| الشبكة المستعادة | العمل اليومي وجلسات التقييم | `fabric/recovered/recover.sh start` |
| بيئة العرض | عرض سريع على جهاز واحد | `demo-env/bringup.sh` |
| دفتر محلي | تطوير الواجهة والـAPI | `LEDGER_MODE=local` |
| شبكة جديدة | تثبيت من الصفر | `fabric/up.sh` |

## 3. تشغيل الشبكة المستعادة

**الحالة: مؤكدة** على جهاز rose.

```bash
./fabric/recovered/recover.sh start      # تشغيل، ويطبع العنوان
./fabric/recovered/recover.sh status     # الحاويات وارتفاع الدفتر والمتابِع
./fabric/recovered/recover.sh stop       # إيقاف مع بقاء الدفتر
./fabric/recovered/recover.sh backup <اسم>   # نسخة متزامنة من الدفتر والقاعدة
```

- اللوحة: `http://localhost:8180`، والبوابات تحت `/portal`. الـAPI: `http://localhost:4100`.
- يجب أن يكون Docker Desktop شغالًا.
- تعمل من جديد وحدها مع Docker.

## 4. تثبيت من الصفر

**الحالة: موثقة.** نجح على Mac في 17 ديسمبر، ثم صُحح الدليل. **لم يُعد بعدها على جهاز جديد بلا مساعدة** (WA-59). في 30 ديسمبر نفّذ Claude الخطوات نفسها على جهاز سحابي بشبكة جديدة: نجحت كلها، ودورة كاملة 16 من 16. هذا **لا يغلق** WA-59، لأن المطلوب شخص يتبع الدليل وحده.

المتطلبات: Docker، وNode.js 22 بالضبط، وPython 3.13، وgit، و`jq`، و`openssl`. على Windows استخدم WSL2.

```bash
git clone <repo> wethaq && cd wethaq
nvm use 22
npm ci && (cd wethaq-api && npm ci)
python3 -m venv .venv && . .venv/bin/activate
pip install -r forecast-service/requirements.txt -r analysis/requirements.txt
./fabric/install.sh
./fabric/up.sh
cp wethaq-api/.env.example wethaq-api/.env     # ثم اضبط القيم
cd wethaq-api && npm run db:up && npm run migrate && npm run seed
```

ملفات المتطلبات تحدد نطاقات لإصدارات Python، لا إصدارات ثابتة. ما استُعمل فعلًا:

| المكتبة | الدراسة المسجلة | تجربة التثبيت في 30 ديسمبر 2026 |
|---|---|---|
| psycopg | لا تحتاجها | 3.3.11 |
| pandas | 3.1.1 | 3.1.2 |
| NumPy | 2.5.5 | 2.6.0 |
| scikit-learn | 1.9.1 | 1.10.0 |
| openpyxl | 3.1.5 | 3.1.5 |

الدراسة عملت على Python 3.13.18، ولم تُكرر بإصدارات التجربة. إصدارات حاوية التنبؤ على جهاز rose لم تُقرأ بعد.

بعدها، بالترتيب: حسابات GP2 من القسم 4 في `docs/gp2/handover/RUNBOOK.md`، ثم تشغيل الـAPI والواجهة، ثم **ضبط المستودع من شاشة Settings**. بدون هذه الخطوة تُرفض كل الطلبات بـ`WarehouseNotConfigured`. ثم السياسات، ثم المخزون الافتتاحي.

## 5. الإعدادات

المصدر: `wethaq-api/src/config.ts` و`wethaq-api/.env.example`. **الحالة: مؤكدة.**

| المتغير | الافتراضي | ملاحظة |
|---|---|---|
| `LEDGER_MODE` | `local` | `local` أو `fabric`، بلا رجوع تلقائي |
| `DATABASE_URL` | قاعدة محلية على 5434 | |
| `PORT` | 4000 | |
| `PORTAL` | `all` | أو بوابة واحدة |
| `JWT_SECRET` | عشوائي لكل تشغيل | في الإنتاج: 32 حرفًا أو أكثر وغير معروف، وإلا لا يبدأ |
| `JWT_TTL` | 8 ساعات | |
| `SERIAL_PEPPER` | يُضبط | لا تغيّره بعد أول سيريال |
| `DEMO_ROLE_SWITCH` | مغلق في الإنتاج | يُغلق في كل تقييم رسمي |
| `DEMO_PASSWORD` | | ممنوع في الإنتاج |
| `CORS_ORIGIN` | | لا يقبل `*` |
| `TEMP_PASSWORD_HOURS` | 24 | |
| `COMMIT_WAIT_MS` | 2000 | مدة الانتظار قبل 202 |
| `MVCC_RETRIES` | 20 | القيمة 1 جعلت 2 فقط من 20 موافقة متزامنة تنجح |
| `RESUME_INTERVAL_S` | 10 | |
| `RECONCILE_ALERT_MINUTES` | 15 | |
| `RECONCILE_INTERVAL_MS` | 30000 | عمليات GP1 |
| `PENDING_EXPIRY_MS` | 5 دقائق | |
| `ROLE_IDENTITIES` | `fabric/role-identities.conf` | |
| `FORECAST_DB_ROLE` | `wq_forecast` | خدمة التنبؤ |
| `FORECAST_POLL_S` | 30 | خدمة التنبؤ |

لا يُرفع ملف `.env`. لا تُكتب كلمة مرور العرض في أي وثيقة.

## 6. النسخ الاحتياطي

**القاعدة: الدفتر وقاعدة البيانات من نفس اللحظة، ويُستعادان معًا.**

| الأداة | تحفظ |
|---|---|
| `fabric/recovered/recover.sh backup` | الاثنين معًا، مع بصمات. هي المفضلة |
| `fabric/backup.sh` | Fabric فقط. **لا ينشئ شيئًا إذا كانت الشبكة متوقفة**، وينتهي بلا خطأ. تأكد من وجود الملف |
| `pg_dump` | PostgreSQL فقط. استخدم نفس الإصدار الرئيسي للخادم |

النسخ فيها مفاتيح خاصة. تُحفظ مشفرة ولا تُشارك.

## 7. التحديث والرجوع

| ماذا | الأمر | الرجوع |
|---|---|---|
| التطبيق فقط | `fabric/recovered/update-app.sh update <commit>` | `update-app.sh rollback <commit>` |
| العقد مع التطبيق | `fabric/recovered/upgrade-contract.sh upgrade <commit> <version>` | `revert` على الدفتر نفسه، أو `restore <backup> --yes` |

- كلاهما يأخذ نسخة احتياطية أولًا، ويرفض commit غير موجود على main.
- `revert` ينشر العقد القديم برقم sequence جديد. الدفتر لا ينسى نسخة.
- `restore` يخرج ما سُجل بعد النسخة من البيئة، ويحفظه في نسخة أولًا.
- **لا ترقية للعقد ولا تغيير لكلمات مرور الشهادات بلا موافقة صريحة من rose.**

**الحالة: مؤكدة.** جُرّب التحديث والرجوع والترقية على شبكات مؤقتة ثم على الجهاز.

## 8. حل المشاكل

### التشغيل

| العرض | السبب | الحل | الحالة |
|---|---|---|---|
| Docker لا يستجيب | Docker Desktop مغلق | شغّله وانتظر حتى يجهز | موثقة |
| منفذ مستخدم | بيئة أخرى شغالة | أوقفها، أو اقرأ المنفذ البديل الذي يطبعه `recover.sh start` | موثقة |
| فشل `npm ci` أو حزم ناقصة | Node غير 22 | `nvm use 22` في كل نافذة | مؤكدة |
| `up.sh` يتوقف عند `configtxlator` | نسخة قبل PR #37 على macOS | حدّث إلى main | مؤكدة |
| `migrate` يفشل مباشرة | القاعدة لم تجهز | `npm run db:up` ينتظر، ثم أعد | مؤكدة |
| `backup.sh` لم ينشئ ملفًا | الشبكة متوقفة | شغّلها ثم أعد | مؤكدة |

### الدخول

| العرض | السبب | الحل |
|---|---|---|
| 403 `GP2_ACCOUNT` | حساب GP2 على لوحة GP1 | ادخل من `/portal` |
| "Choose your own password first." | كلمة مؤقتة | ادخل من `/login` وغيّرها |
| 429 | أكثر من 10 محاولات في الدقيقة | انتظر دقيقة |
| خرج الحساب فجأة | تغيّر دوره أو حالته | سلوك مقصود، ادخل من جديد |

### العمليات

| العرض | المعنى | ماذا تفعل |
|---|---|---|
| `WarehouseNotConfigured` | المستودع غير مضبوط | Settings ثم Set warehouse |
| `ItemNotAuthorized` أو `PolicyExpired` | لا سماح | شاشة Policies |
| `QuotaExceeded` | الحصة لا تكفي | كمية أقل أو شهر جديد أو رفع الحصة |
| `SOD_VIOLATION` | نفس الشخص في الخطوتين | حساب آخر مخول |
| `SerialsRequired` | القطعة مسلسلة | أدخل الأرقام |
| `CONCURRENT_UPDATE` | تزاحم أكثر من 20 مرة | أعد المحاولة. لم يُسجل شيء |
| `StaleOperation` | فرق الساعة أكثر من 300 ثانية | صحح ساعة الجهاز |
| النتيجة غير معروفة | لم يصل رد Fabric | **لا تعد الإدخال.** الصفحة تتابع نفس العملية |
| "Not completed" | توقفت قبل التسجيل | حدّث الصفحة وتأكد، ثم أعد |

### المتابِع والدفتر

| العرض | السبب | الحل |
|---|---|---|
| `/api/health/ready` يجيب بـ503 | الجواب يذكر الجزء المتوقف: `peer0.org1` أو `peer0.org2` أو `orderer` | تشغيل الجزء المذكور. إن كان الـorderer على عنوان آخر، يُضبط `FABRIC_ORDERER_ENDPOINT` |
| الشاشات قديمة | المتابِع متأخر أو متوقف | `/api/health/ready`، حقل `projector` يقول أين ولماذا |
| المتابِع متوقف عند قطعة أو موقع غير معروف | قاعدة أقدم من الدفتر | أدخل القطعة أو الموقع بنفس الرقم. يكمل وحده |
| "Unknown account" | حساب أُنشئ بعد النسخة | الأدمن يصحح الاسم. لا أحد يدخل بالحساب البديل |
| المتابِع يرفض البدء بعد شبكة جديدة | الدفتر بدأ من الصفر والقاعدة قديمة | أعد بناء القاعدة. لا تخلط دفترين |
| فرق بين الجداول والدفتر | تعديل مباشر أو نسخة غير متزامنة | `npx tsx src/cli/rebuild.ts` من `wethaq-api` يعرض الفروق فقط ولا يصلحها. الإصلاح خطوة منفصلة يقررها المشغّل |

### التنبؤ

| العرض | السبب | الحل |
|---|---|---|
| "لا يوجد تنبؤ صالح" | لم يعمل، أو أقدم من 35 يومًا | شغّل الخدمة ثم Run forecast |
| تشغيل عالق على queued | الخدمة متوقفة | شغّل `python3 -m wethaq_forecast.service` |
| `relation "forecast_manual_estimates" does not exist` | خدمة جديدة على قاعدة قديمة | `npm run migrate` أولًا |
| تشغيل running من نسخة قبل 019 | لا مالك مسجل | الأمر في `forecast-service/README.md` بعد التأكد أن العامل القديم متوقف |

## 9. بعد أي تشغيل أو استعادة

1. الارتفاع نفسه على الـpeers الاثنين.
2. المتابِع عند آخر كتلة.
3. `npx tsx src/cli/blockcheck.ts`: صفر مخالفات.
4. `npx tsx src/cli/rebuild.ts`: صفر اختلافات.
5. دخول كل بوابة مرة.
