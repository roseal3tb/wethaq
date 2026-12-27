# حسابات العرض (WETHAQ demo)

كلمة المرور لكل الحسابات: **`demo`** (أو ما ضبطتِه في `DEMO_PASSWORD`). كلها بيانات تركيبية.

## بوابات GP2 (الواجهة: اختاري البوابة ثم سجّلي الدخول)
| البوابة | البريد | الدور |
|---|---|---|
| Operations (ops) | procurement@wethaq.demo | المشتريات |
| Operations (ops) | management2@wethaq.demo | مدير ثانٍ (لإثبات أن من يرفع الاحتياج لا يعتمده) |
| Unit (unit) | receiver.ds@wethaq.demo | مستلم الوحدة DS |
| Unit (unit) | receiver.dc@wethaq.demo | مستلم الوحدة DC |
| Supplier (supplier) | supplier1@wethaq.demo | المورّد SUP-1 |
| Supplier (supplier) | supplier2@wethaq.demo | المورّد SUP-2 |
| Delivery (delivery) | carrier1@wethaq.demo | الناقل CAR-1 |
| Delivery (delivery) | carrier2@wethaq.demo | الناقل CAR-2 |

## لوحة GP1 (دخول مباشر بدون اختيار بوابة)
| البريد | الدور |
|---|---|
| management@wethaq.demo | معتمِد (Approver) |
| planner@wethaq.demo | مخطّط |
| dispatcher@wethaq.demo | مرسِل |
| receiver@wethaq.demo | مستلم |
| admin@wethaq.demo | مدير النظام |

## للاختبار البرمجي (اختياري)
- دخول GP1: `POST http://localhost:4000/api/auth/login` بالجسم `{"email","password"}`.
- دخول بوابة GP2: `POST http://localhost:4000/api/v1/auth/login` بالجسم `{"email","password","portal"}` حيث `portal` ∈ `ops|unit|supplier|delivery`.

> ملاحظة: حساب بوابة GP2 يُرفض على `/api/auth/login` (رمز `GP2_ACCOUNT`) — هذا سلوك صحيح؛ استخدمي `/api/v1/auth/login` مع `portal`.
