# حلّ المشكلات — بيئة العرض

| العرض | السبب | الحل |
|---|---|---|
| `bringup.sh` يقول "Port 5440/4000/5173 in use" | خدمة سابقة ما زالت شغّالة | `./demo-env/stop.sh` ثم أعيدي، أو أوقفي ما يستخدم المنفذ |
| Docker error / لا يتصل | Docker Desktop غير مشغّل | شغّلي Docker Desktop وانتظري حتى يجهز، ثم أعيدي |
| الواجهة تفتح لكن "خطأ شبكة" عند الدخول | الـ API لم يجهز بعد | انتظري ثوانٍ، أو `./demo-env/health.sh`، وراجعي `demo-env/run/api.log` |
| دخول بوابة (مورّد/مستلم/ناقل) يرجع 403 `GP2_ACCOUNT` | استخدام لوحة GP1 لحساب بوابة GP2 | في الواجهة اختاري البوابة الصحيحة؛ أو برمجيًا استخدمي `/api/v1/auth/login` مع `portal` |
| "Incorrect email or password" | كلمة المرور لا تطابق `DEMO_PASSWORD` | الافتراضي `demo`؛ إن ضبطتِ كلمة مرور، أعيدي البذر: `./demo-env/stop.sh && DEMO_PASSWORD='..' ./demo-env/bringup.sh` |
| أريد بداية نظيفة | تراكمت بيانات تجريبية | `./demo-env/stop.sh --wipe` ثم `./demo-env/bringup.sh` (يمسح قرص العرض فقط) |
| تعذّر 5440 بسبب Postgres آخر | منفذ محجوز | عدّلي المنفذ في `demo-env/docker-compose.yml` و`demo.env` بشكل متطابق |
| السجلات | — | `demo-env/run/api.log` و`demo-env/run/web.log` |

**تأكيد العزل:** هذه البيئة تستخدم `wethaq-demo-db`/5440/`wethaq-demo-pgdata` فقط. للتأكد أن الأصل سليم:
`docker ps -a | grep wethaq-api-db` و`docker volume ls | grep wethaq-api_` — موجودة وغير متأثرة.
