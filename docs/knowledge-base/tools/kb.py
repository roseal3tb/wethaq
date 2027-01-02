#!/usr/bin/env python3
"""Builds and checks the knowledge base (docs/knowledge-base). Standard library and git only.

  python3 docs/knowledge-base/tools/kb.py build   rewrites the generated tables from the code
  python3 docs/knowledge-base/tools/kb.py check   fails if a generated table is out of date, a cited path, commit or
                                                  link does not exist, or a code file has no line in files.tsv

Generated tables sit between <!-- gen:NAME --> and <!-- /gen -->. Never edit them by hand.
"""
import csv, pathlib, re, subprocess, sys

ROOT = pathlib.Path(__file__).resolve().parents[3]
KB = ROOT / 'docs/knowledge-base'
SUPPLY = ROOT / 'chaincode/shipment/src/supply'
API = ROOT / 'wethaq-api/src'
CODE_DIRS = ('src/', 'chaincode/', 'wethaq-api/', 'forecast-service/', 'analysis/', 'fabric/', 'evaluation/', 'deploy/', 'demo-env/', '.github/', 'tests/', 'e2e')
CODE_EXT = ('.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '.py', '.sh', '.sql', '.css', '.yml', '.conf', '.env')


def git(*args):
    return subprocess.run(['git', '-C', str(ROOT), *args], capture_output=True, text=True, check=True).stdout


def read(path):
    return pathlib.Path(path).read_text(encoding='utf-8')


def cell(text):
    return re.sub(r'\s+', ' ', str(text)).replace('|', '\\|').strip()


def table(head, rows):
    out = ['| ' + ' | '.join(head) + ' |', '|' + '---|' * len(head)]
    return '\n'.join(out + ['| ' + ' | '.join(cell(c) for c in r) + ' |' for r in rows])


def tracked():
    """Files git tracks plus new ones it does not ignore, so the check works before a commit too."""
    return [f for f in git('ls-files', '--cached', '--others', '--exclude-standard').splitlines() if (ROOT / f).exists()]


def line_of(text, pos):
    return text.count('\n', 0, pos) + 1


# ---- contract --------------------------------------------------------------------------------------------------
CC = {n: i for i, n in enumerate(('SetPolicy SetConfig RegisterOpeningStock VoidOperation SubmitRequest ApproveRequest RejectRequest CancelRequest RequestCancellation '
      'DecideCancellation DispatchShipment ContinueAllocation RaisePurchaseNeed DecidePurchaseNeed IssuePurchaseOrder RejectPurchase RespondToPurchaseOrder '
      'ShipPurchaseOrder AssignCarrier RespondToAssignment RecordTransport ReceiveSupply ConfirmReceipt ResolveDiscrepancy SettleQuantity '
      'ProposeDeliveryDate DecideDeliveryDate WithdrawPurchaseOrder ReleaseCarrier').split(), 1)}   # numbers of Chaincode Design V1.2 §3; CC-26 and CC-27 came with WA-16, CC-28 with WA-13, CC-29 with WA-14


def write_functions():
    rows = []
    for name in ('functions.ts', 'phase01.ts', 'phase02.ts', 'phase03.ts', 'phase04.ts'):
        text = read(SUPPLY / name)
        marks = [(m.start(), m.group(1)) for m in re.finditer(r"^  fn: '([A-Za-z]+)',", text, re.M)]
        for i, (pos, fn) in enumerate(marks):
            start = text.rfind('\nexport const ', 0, pos)
            start = text.rfind('\nconst ', 0, pos) if start < 0 else max(start, text.rfind('\nconst ', 0, pos))
            end = text.find('\n};', pos)
            body = text[start:end]
            grants = [f"{g.group(1).title()}: {', '.join(re.findall(r'[a-z]+', g.group(2)))}" for g in re.finditer(r"msp: '?(ORG\d|Org\d)(?:MSP')?, roles: \[([^\]]*)\]", body)]
            event = re.search(r"event: '([A-Za-z]+)'", body)
            rejects = sorted(set(re.findall(r"reject: '([A-Za-z_]+)'", body)))
            rows.append((CC[fn], f'CC-{CC[fn]:02d}', f'`{fn}`', '؛ '.join(grants), f'`{event.group(1)}`' if event else '', '، '.join(f'`{r}`' for r in rejects) or 'لا شيء مباشر', f'`chaincode/shipment/src/supply/{name}:{line_of(text, pos)}`'))
    rows.sort()
    return [r[1:] for r in rows]


def gen_contract_write():
    rows = write_functions()
    return f'العدد: {len(rows)} دالة كتابة.\n\n' + table(['الرقم', 'الدالة', 'من يستدعيها (المنظمة: الدور)', 'الحدث', 'الرفض التجاري في نص الدالة', 'المكان'], rows)


def gen_contract_codes():
    found = {}
    for f in sorted(SUPPLY.glob('*.ts')):
        for m in re.finditer(r"reject: '([A-Za-z_]+)'", read(f)):
            found.setdefault(m.group(1), set()).add(f.name)
    return f'العدد: {len(found)} رمز رفض تجاري.\n\n' + table(['الرمز', 'الملفات'], [(f'`{k}`', '، '.join(f'`{x}`' for x in sorted(v))) for k, v in sorted(found.items())])


def gen_contract_gp1():
    text = read(ROOT / 'chaincode/shipment/src/contract.ts')
    rows = [(f'`{m.group(3)}`', 'كتابة' if m.group(1) == 'true' or m.group(1) == '' else 'قراءة', f'`chaincode/shipment/src/contract.ts:{line_of(text, m.start(3))}`')
            for m in re.finditer(r"@Transaction\((true|false|)\)(\s*@Returns\([^)]*\))?\s*(?:public )?async (\w+)", text)]
    return f'العدد: {len(rows)}.\n\n' + table(['الدالة', 'النوع', 'المكان'], rows)


# ---- API -------------------------------------------------------------------------------------------------------
def gen_api_gp2():
    rows = []
    for f in sorted((API / 'gp2').glob('*.ts')):
        text = read(f)
        for m in re.finditer(r"router\.(get|post|put|patch|delete)\((['`])([^'`]+)\2,([^\n]*)", text):
            path, rest = m.group(3), m.group(4)
            path = path.replace('${base}', '/{portal}')
            r = re.search(r"roles\(([^)]*)\)", rest)
            who = '، '.join(re.findall(r"'([A-Za-z]+)'", r.group(1))) if r else ''
            if r and not who and 'FORECAST_ROLES' in r.group(1):
                who = '، '.join(re.findall(r"'([A-Za-z]+)'", re.search(r'FORECAST_ROLES[^=]*= \[([^\]]*)\]', text).group(1)))
            if not who:
                who = 'بلا دخول' if path in ('/auth/login', '/{portal}/health') else 'أي حساب داخل'
            rows.append((m.group(1).upper(), f'`{path}`', who, f'`wethaq-api/src/gp2/{f.name}:{line_of(text, m.start())}`'))
    rows.sort(key=lambda r: (r[1], r[0]))
    return f'العدد: {len(rows)} مسارًا تحت `/api/v1`. المسارات بـ`{{portal}}` تتكرر لكل بوابة.\n\n' + table(['الطريقة', 'المسار', 'الأدوار', 'المكان'], rows)


def gen_api_gp1():
    text = read(API / 'app.ts')
    rows = []
    for m in re.finditer(r"api\.(get|post|put|patch|delete)\('([^']+)',([^\n]*)", text):
        need = re.search(r"requireRole\('(\w+)'\)", m.group(3))
        who = f'صلاحية `{need.group(1)}`' if need else ('أي حساب داخل' if re.search(r'\bauth(Pending)?\b', m.group(3)) else 'بلا دخول')
        rows.append((m.group(1).upper(), f'`{m.group(2)}`', who, f'`wethaq-api/src/app.ts:{line_of(text, m.start())}`'))
    return f'العدد: {len(rows)} مسارًا تحت `/api`.\n\n' + table(['الطريقة', 'المسار', 'من', 'المكان'], rows)


# ---- database --------------------------------------------------------------------------------------------------
def gen_db_tables():
    made, changed = {}, {}
    for f in sorted((ROOT / 'wethaq-api/migrations').glob('*.sql')):
        text = re.sub(r'--[^\n]*', '', read(f))
        for m in re.finditer(r'^\s*CREATE (TABLE|VIEW)(?: IF NOT EXISTS)? (\w+)(?: \(LIKE (\w+))?', text, re.M):
            cols = ''
            if m.group(1) == 'TABLE' and not m.group(3):
                body = text[m.end():text.find('\n);', m.end())]
                names = re.findall(r'^\s{2,4}(\w+)\s+[A-Z]', body, re.M)
                cols = '، '.join(f'`{c}`' for c in names if c not in ('PRIMARY', 'UNIQUE', 'CHECK', 'CONSTRAINT', 'FOREIGN'))
            made[m.group(2)] = ('جدول' if m.group(1) == 'TABLE' else 'view', f.name[:3], cols or (f'نفس `{m.group(3)}`' if m.group(3) else ''))
        for m in re.finditer(r'^\s*ALTER TABLE (\w+)([^;]*);', text, re.M):
            entry = changed.setdefault(m.group(1), {'at': set(), 'cols': []})
            entry['at'].add(f.name[:3])
            entry['cols'] += re.findall(r'ADD COLUMN (?:IF NOT EXISTS )?(\w+)', m.group(2))
    rows = []
    for name, (kind, at, cols) in sorted(made.items(), key=lambda x: (x[1][1], x[0])):
        c = changed.get(name, {'at': set(), 'cols': []})
        extra = '، '.join(f'`{x}`' for x in c['cols'])
        rows.append((f'`{name}`', kind, at, '، '.join(sorted(c['at'])), cols + (f' + {extra}' if extra else '')))
    n = sum(1 for r in rows if r[1] == 'جدول')
    return f'العدد: {n} جدولًا و{len(rows) - n} views في {len(list((ROOT / "wethaq-api/migrations").glob("*.sql")))} ملف ترحيل.\n\n' + table(['الاسم', 'النوع', 'أنشأه', 'عدّله', 'الأعمدة (وما أُضيف لاحقًا بعد +)'], rows)


# ---- files -----------------------------------------------------------------------------------------------------
def code_files():
    out = []
    for f in tracked():
        if '/evidence/' in f or f.startswith(('docs/', 'analysis/results/')) or not f.startswith(CODE_DIRS):
            continue
        if f.endswith(CODE_EXT) or f.rsplit('/', 1)[-1] in ('Dockerfile', 'Caddyfile', '.env.example', 'production.env.example', 'node22-ca.Dockerfile'):
            out.append(f)
    return sorted(out)


def purposes():
    return dict(line.split('\t', 1) for line in read(KB / 'tools/files.tsv').splitlines() if line and not line.startswith('#'))


GROUPS = [('dashboard', ('src/',)), ('chaincode', ('chaincode/',)), ('api', ('wethaq-api/',)), ('forecast', ('forecast-service/', 'analysis/')),
          ('ops', ('fabric/', 'deploy/', 'demo-env/', '.github/')), ('evaluation', ('evaluation/',))]


def is_test(f):
    return bool(re.search(r'(^tests/|/tests?/|^e2e)', f))


def gen_files(prefixes):
    p = purposes()
    return table(['الملف', 'وظيفته'], [(f'`{f}`', p.get(f, '')) for f in code_files() if f.startswith(prefixes) and not is_test(f)])


def gen_tests():
    p, rows, total = purposes(), [], 0
    for f in code_files():
        if not is_test(f) or re.search(r'helpers|Fixture|fabricStub|\.sql$|\.sh$', f):
            continue
        n = len(re.findall(r'^\s*(?:it|test)(?:\.(?:each|skipIf|runIf|skip)\([^\n]*?\))?\(|^\s*def test_', read(ROOT / f), re.M))
        total += n
        rows.append((f'`{f}`', n, p.get(f, '')))
    return f'{len(rows)} ملف اختبار فيها {total} تعريف اختبار في النص. العدد عند التشغيل أكبر، لأن تعريفًا واحدًا قد يعمل على عدة حالات.\n\n' + table(['الملف', 'تعريفات', 'ماذا يختبر'], rows)


# ---- requirements and findings ---------------------------------------------------------------------------------
STATUS_AR = {'Implemented and verified': 'منفذ ومتحقق منه', 'Implemented with incomplete verification': 'منفذ والتحقق ناقص', 'Partially met': 'متحقق جزئيًا',
             'Contradicted in part': 'متعارض جزئيًا', 'Deferred by documented scope': 'مؤجل بنطاق موثق', 'Blocked by external dependency': 'ينتظر أشخاصًا'}


def rtm():
    with open(ROOT / 'docs/gp2/handover/RTM_FINAL.csv', encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))


def gen_rtm_counts():
    rows, r = [], rtm()
    fr = [x for x in r if x['ID'].startswith('FR')]
    for en, ar in STATUS_AR.items():
        a, b = [x['ID'] for x in fr if x['Status'] == en], [x['ID'] for x in r if x['Status'] == en and x['ID'].startswith('NFR')]
        rows.append((ar, len(a), len(b), len(a) + len(b), 'القائمة في الجدول التالي' if len(a) > 6 else '، '.join(a + b)))
    rows.append(('المجموع', len(fr), len(r) - len(fr), len(r), ''))
    return table(['الحالة', 'FR', 'NFR', 'المجموع', 'أيها'], rows)


def gen_rtm():
    return table(['الرقم', 'الأولوية', 'المتطلب', 'التنفيذ', 'الاختبار الآلي', 'الحالة', 'الناقص أو الملاحظة'],
                 [(x['ID'], x['Priority'], x['Requirement (baseline V1.3)'], x['Implementation'], x['Automated evidence'], STATUS_AR[x['Status']], x['Gap / note']) for x in rtm()])


def findings():
    with open(ROOT / 'docs/gp2/handover/AUDIT_CLOSURE_2026-12-27.csv', encoding='utf-8-sig') as f:
        return list(csv.DictReader(f))


def gen_findings_open():
    r = [x for x in findings() if not x['الحالة الفعلية'].startswith('مغلقة')]
    return f'العدد: {len(r)}.\n\n' + table(['الرقم', 'الشدة', 'الملاحظة', 'الحالة', 'الأثر', 'القرار'], [(x['الرقم'], x['الشدة'], x['الملاحظة'], x['الحالة الفعلية'], x['الأثر'], x['القرار']) for x in r])


def gen_findings_closed():
    r = [x for x in findings() if x['الحالة الفعلية'].startswith('مغلقة')]
    return f'العدد: {len(r)}.\n\n' + table(['الرقم', 'الشدة', 'الملاحظة', 'كيف أُغلقت', 'الدليل'], [(x['الرقم'], x['الشدة'], x['الملاحظة'], x['القرار'], x['الدليل']) for x in r])


GEN = {'contract-write': gen_contract_write, 'contract-codes': gen_contract_codes, 'contract-gp1': gen_contract_gp1, 'api-gp2': gen_api_gp2, 'api-gp1': gen_api_gp1, 'db-tables': gen_db_tables,
       'tests': gen_tests, 'rtm-counts': gen_rtm_counts, 'rtm': gen_rtm, 'findings-open': gen_findings_open, 'findings-closed': gen_findings_closed,
       **{f'files-{n}': (lambda p=p: gen_files(p)) for n, p in GROUPS}}
BLOCK = re.compile(r'(<!-- gen:([\w-]+) -->\n)(.*?)(\n<!-- /gen -->)', re.S)


def rendered(text):
    return BLOCK.sub(lambda m: m.group(1) + GEN[m.group(2)]() + m.group(4), text)


# ---- checks ----------------------------------------------------------------------------------------------------
def check():
    bad, known, dirs = [], set(tracked()), set()
    for f in known:
        parts = f.split('/')
        dirs.update('/'.join(parts[:i]) for i in range(1, len(parts)))
    tops = {f.split('/')[0] for f in known if '/' in f}
    pages = sorted(KB.glob('*.md'))
    used, counts = set(), {'paths': 0, 'commits': 0, 'links': 0}
    for page in pages:
        text = read(page)
        used.update(m.group(2) for m in BLOCK.finditer(text))
        if rendered(text) != text:
            bad.append(f'{page.name}: a generated table is out of date (run: kb.py build)')
        prose = re.sub(r'```.*?```', '', text, flags=re.S)
        for m in re.finditer(r'`([^`\n]+)`', prose):
            token = m.group(1)
            if re.fullmatch(r'[0-9a-f]{7,40}', token) and re.search(r'\d', token):
                counts['commits'] += 1
                if subprocess.run(['git', '-C', str(ROOT), 'cat-file', '-e', token], capture_output=True).returncode:
                    bad.append(f'{page.name}: `{token}` is not in git')
                continue
            path = re.sub(r':\d+(-\d+)?$', '', token)
            if '/' not in path or path.split('/')[0] not in tops or re.search(r'[\s*{}<>$~]', path):
                continue
            counts['paths'] += 1
            if path not in known and path.rstrip('/') not in dirs:
                bad.append(f'{page.name}: `{path}` does not exist')
            line = re.search(r':(\d+)', token[len(path):])
            if line and path in known and int(line.group(1)) > read(ROOT / path).count('\n') + 1:
                bad.append(f'{page.name}: `{token}` is past the end of the file')
        for m in re.finditer(r'\]\(([^)#\s]+)(#[^)]*)?\)', prose):
            if re.match(r'https?:', m.group(1)):
                continue
            counts['links'] += 1
            if not (page.parent / m.group(1)).resolve().exists():
                bad.append(f'{page.name}: link {m.group(1)} is broken')
    p, code = purposes(), code_files()
    bad += [f'files.tsv: {f} has no line' for f in code if f not in p] + [f'files.tsv: {f} no longer exists' for f in p if f not in code]
    bad += [f'no page uses the generated table {n}' for n in GEN if n not in used]
    print('\n'.join(bad) or f"OK: {len(pages)} pages, {counts['paths']} paths, {counts['commits']} commits, {counts['links']} links, {len(used)} generated tables, {len(code)} code files")
    return 1 if bad else 0


if __name__ == '__main__':
    if sys.argv[1:] == ['build']:
        for page in sorted(KB.glob('*.md')):
            text = read(page)
            new = rendered(text)
            if new != text:
                page.write_text(new, encoding='utf-8')
                print('updated', page.name)
    elif sys.argv[1:] == ['check']:
        sys.exit(check())
    else:
        sys.exit(__doc__)
