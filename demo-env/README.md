# WETHAQ — بيئة التقييم والعرض المعزولة

بيئة قابلة للتشغيل وإعادة الإنتاج، معزولة تمامًا عن بيئة الفريق الأصلية. **المساران مدعومان:**

| الوضع | ما هو | الغرض |
|---|---|---|
| **1) التقييم المحلي** (هذا المجلد، جاهز ومُتحقَّق) | `LEDGER_MODE=local`: دفتر تطوير داخل PostgreSQL يشغّل نفس منطق الكود الذكي، **بدون Fabric** | E-04، E-06، التحقق من المجال، عرض التطبيق |
| **2) تكامل Fabric الحقيقي** (تصميم + مسار نظيف) | شبكة Hyperledger Fabric فعلية | العرض التقني النهائي لسلوك الدفتر الموزّع |

> ⚠️ **وضع التقييم المحلي ليس Fabric.** نتائجه **ليست** دليلًا على اعتماد البلوكتشين أو الإجماع أو عدم القابلية للتغيير أو الثقة التنظيمية الموزّعة. دليل Fabric الحقيقي في PR #56 (شبكة D3 تجريبية)، وتفاصيل المسار الثاني في `FABRIC_ISOLATION_INVESTIGATION.md`.

## السلامة والعزل
- قاعدة PostgreSQL معزولة: مشروع Docker `wethaq-demo`، حاوية `wethaq-demo-db`، منفذ **5440**، قرص `wethaq-demo_wethaq-demo-pgdata`.
- **لا تلمس** القاعدة الأصلية (`wethaq-api-db`/5434) ولا حاويات/أقراص/شهادات Fabric.
- `stop.sh` يوقف فقط ما شغّلته هذه البيئة (عبر ملفات PID) ومشروع `wethaq-demo` فقط — لا يمكنه لمس أي خدمة أصلية.

## المتطلبات
Docker Desktop شغّال، Node.js 20+، npm، Python 3 (للتنبؤ)، و`psql`/`openssl` مستحسنة.

## ⏳ التشغيل ينتظر جهازك
لأن Docker daemon غير متاح في بيئة Claude، **لم يُنفَّذ تشغيل Docker بعد**؛ يُنفَّذ على لابتوبك:
```
cd ~/Documents/GitHub/wethaq
git pull --ff-only origin main
./demo-env/bringup.sh
```
بعده: الواجهة **http://localhost:5173** · الـ API **http://localhost:4000/api** · الحسابات في `DEMO_ACCOUNTS.md` (كلمة المرور `demo`).

التشغيل اليومي: `./demo-env/start.sh` · `./demo-env/stop.sh` · `./demo-env/health.sh` · بداية نظيفة: `./demo-env/stop.sh --wipe && ./demo-env/bringup.sh`

## منافذ قابلة للضبط + فحص تعارض
الافتراضي DB=5440، API=4000، WEB=5173. `bringup.sh` يفحص الثلاثة ويرفض التشغيل إن كان أيها مستخدمًا (حماية من المساس بأي شيء). للتغيير:
```
DEMO_API_PORT=4100 DEMO_WEB_PORT=5181 DEMO_DB_PORT=5441 ./demo-env/bringup.sh
```
عند تغيير منفذ الـ API، تنادي الواجهة الـ API مباشرة عبر `VITE_API_URL` مع CORS للأصل (الافتراضي 4000 يستخدم وكيل Vite). الأسرار والمنافذ المختارة تُحفظ في `demo-env/demo.env` (غير متتبّع).

## كلمة مرور مخصّصة
`DEMO_PASSWORD='كلمتك' ./demo-env/bringup.sh`

## ملاحظة
بيانات تركيبية فقط؛ لا بيانات حقيقية. ما تُنفَّذ/ما يبقى غير متحقَّق موثّق في `VERIFIED_RESULTS.md`.
