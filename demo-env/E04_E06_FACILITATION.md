# إجراء التقييم البشري على بيئة العرض

البيئة جاهزة عبر `./demo-env/bringup.sh`. التفاصيل الكاملة للجلسات في `docs/gp2/handover/E04_SESSION_KIT.md` و`docs/gp2/handover/E06_ACCESSIBILITY_CHECKLIST.md`؛ هذا الملف يربطها بالبيئة.

## قبل كل جلسة
1. `./demo-env/start.sh` ثم `./demo-env/health.sh` (المتوقع `fail=0`).
2. لبداية نظيفة بين المجموعات: `./demo-env/stop.sh --wipe && ./demo-env/bringup.sh`.
3. افتحي http://localhost:5173، وجهّزي حسابات `DEMO_ACCOUNTS.md`.

## E-04 (جلسات الاستخدام مع المتطوعين)
- اتبعي السيناريوهات ونموذج الموافقة في `E04_SESSION_KIT.md`.
- وزّعي الأدوار على البوابات: وحدة ترفع طلبًا (unit) ← مدير يعتمد (ops: management2@) ← مشتريات تصدر أمرًا (ops: procurement@) ← مورّد ينفّذ (supplier: supplier1@) ← ناقل (delivery: carrier1@) ← مستلم يؤكد (unit: receiver.ds@).
- سجّلي الملاحظات والمقاييس كما في الـ kit. البيانات تركيبية، فلا حساسية.

## E-06 (الوصولية)
- اتبعي `E06_ACCESSIBILITY_CHECKLIST.md` على الواجهة على http://localhost:5173.
- غطّي الوضعين الفاتح والداكن، التنقل بلوحة المفاتيح، وقارئ الشاشة على الشاشات الرئيسية لكل بوابة.

## D-01 (التحقق من المجال)
- استخدمي `docs/gp2/handover/DOMAIN_VALIDATION_INSTRUMENT.md` مع خبير المجال، مستعرضين تدفّق العمل الحقيقي في البيئة.

## بعد الجلسات
- احفظي النتائج/الملاحظات خارج هذه البيئة (البيئة تركيبية وقابلة للمسح).
- `./demo-env/stop.sh` عند الانتهاء.
