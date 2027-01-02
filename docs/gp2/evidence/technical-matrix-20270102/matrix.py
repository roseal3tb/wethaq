"""Builds the two evidence matrices (requirements 64, findings 69) and checks their references against the repository.

Inputs: requirements.tsv and findings.tsv (written by hand, this folder), run.json (the commit and the runs the evidence comes
from), RTM_FINAL.csv and AUDIT_CLOSURE_2026-12-27.csv (historical, never changed here).
It stops if an id is missing or extra, a source symbol is not in its file, a test file does not exist, or an A-Z step is not in
gf-az.mjs. It does not judge a status: the statuses are written by hand and each one that is not Verified has its reason.

Usage: python3 matrix.py [--check]     (--check compares the two CSV files instead of writing them)"""
import collections, csv, io, json, os, re, sys

here = os.path.dirname(os.path.abspath(__file__)); root = os.path.abspath(os.path.join(here, '..', '..', '..', '..'))
read = lambda p: open(os.path.join(root, p), encoding='utf-8-sig').read()
rows = lambda name, n: [(l.split('\t') + [''] * n)[:n] for l in read(os.path.join(here, name)).splitlines() if l]
STATUS = {'Verified', 'Implemented but unverified', 'Partial', 'Missing', 'Blocked', 'Not applicable'}
run = json.loads(read(os.path.join(here, 'run.json'))); commit, runs = run['commit'], run['runs']
problems = []
steps = set(re.findall(r"step\('(S\d+b?)", read('evaluation/gf/gf-az.mjs')))
rtm = {r['ID']: r for r in csv.DictReader(io.StringIO(read('docs/gp2/handover/RTM_FINAL.csv')))}
audit = {r['الرقم']: r for r in csv.DictReader(io.StringIO(read('docs/gp2/handover/AUDIT_CLOSURE_2026-12-27.csv')))}
OUTCOME = {'S': ('az', 'the step passed in the A-Z run'), 'guide': ('guide', 'passed in the guide and recovery run'), 'isolation': ('isolation', 'passed in the portal isolation run'),
           'NFR-03': ('az', 'measured in the A-Z run and in evidence/nfr03-20270102'), 'analysis': ('quality', 'result files match their checksums in CI'), 'replay': ('az', '0 differences after the rebuild'), 'content': ('az', 'each of six planted edits was found in the A-Z run'), 'sweep': ('az', 'every call by a role that is not allowed was refused')}


def evidence(tags, who):
    """Run links and outcomes for the tags of one row."""
    urls, outcomes = [], []
    for t in tags.split():
        if t == '-': continue
        for s in re.findall(r'S\d+b?', t):
            if s not in steps: problems.append(f'{who}: step {s} is not in gf-az.mjs')
        key = 'S' if re.match(r'S\d', t) else t
        name, text = OUTCOME.get(key, ('quality', 'tests passed in the quality checks'))
        url = runs[name]['url']
        if url not in urls: urls.append(url)
        if text not in outcomes: outcomes.append(text)
    return '; '.join(urls) or '-', '; '.join(outcomes) or 'no run'


def sources(text, who):
    for s in text.split(';'):
        if s == '-': continue
        path, symbol = s.split(':', 1)
        if not os.path.isfile(os.path.join(root, path)): problems.append(f'{who}: no file {path}')
        elif symbol not in read(path): problems.append(f'{who}: {symbol} is not in {path}')
    return text.replace(';', '; ')


req = []
for i, expected, src, tags, status, limit in rows('requirements.tsv', 6):
    if status not in STATUS: problems.append(f'{i}: status {status}')
    if status != 'Verified' and not limit: problems.append(f'{i}: {status} without a reason')
    tests = rtm[i]['Automated evidence'] if i in rtm else ''
    for f in re.findall(r'(?<![\w/])(?:wethaq-api|chaincode|forecast-service|tests|e2e-gp2)/[\w./-]+?\.(?:test\.ts|spec\.ts|py)', tests):
        if not os.path.isfile(os.path.join(root, f)): problems.append(f'{i}: no test {f}')
    url, outcome = evidence(tags, i) if status not in ('Missing', 'Blocked') else ('-', 'not run')
    req.append({'ID': i, 'Expected behaviour': expected, 'Source (file:symbol)': sources(src, i), 'Tests (from RTM_FINAL.csv)': tests, 'Evidence steps': tags, 'Code commit': commit if src != '-' else '-',
                'Run': url, 'Actual outcome': outcome, 'Limitation or reason': limit, 'Status now': status, 'Historical status (RTM_FINAL.csv, unchanged)': rtm.get(i, {}).get('Status', '')})
fin = []
for i, what, status, new, tags, limit in rows('findings.tsv', 6):
    if status not in STATUS: problems.append(f'{i}: status {status}')
    url, outcome = evidence(tags, i)
    if tags in ('document', 'browser', '-'): url, outcome = '-', 'not repeated now' if tags != '-' else 'no run'
    a = audit.get(i, {})
    fin.append({'ID': i, 'Finding': what, 'Severity': {'عالية': 'High', 'متوسطة': 'Medium', 'منخفضة': 'Low', 'ملاحظة': 'Note'}.get(a.get('الشدة'), ''),
                'Status now (of the remedy)': status, 'New evidence or change since 27 Dec 2026': new, 'Evidence steps': tags, 'Code commit': commit, 'Run': url, 'Actual outcome': outcome, 'Limitation that remains': limit,
                'Historical disposition (AUDIT_CLOSURE, unchanged)': {'مغلقة': 'Closed', 'مفتوحة (قيد معروف)': 'Open, known limit', 'مفتوحة (تنتظر أشخاصًا)': 'Open, waits for people'}.get(a.get('الحالة الفعلية'), '')})
for name, got, want in (('requirements', [r['ID'] for r in req], list(rtm)), ('findings', [r['ID'] for r in fin], list(audit))):
    if sorted(got) != sorted(want): problems.append(f'{name}: ids differ: {sorted(set(got) ^ set(want))}')
if problems: sys.exit('\n'.join(problems))
for name, data in (('requirements.csv', req), ('findings.csv', fin)):
    f = io.StringIO(); w = csv.DictWriter(f, list(data[0]), lineterminator='\n'); w.writeheader(); w.writerows(data)
    path = os.path.join(here, name)
    if '--check' in sys.argv:
        if open(path, encoding='utf-8').read() != f.getvalue(): sys.exit(f'{name} differs: run matrix.py')
    else: open(path, 'w', encoding='utf-8').write(f.getvalue())
fr = collections.Counter(r['Status now'] for r in req if r['ID'].startswith('FR')); nfr = collections.Counter(r['Status now'] for r in req if r['ID'].startswith('NFR'))
print('functional', sum(fr.values()), dict(fr)); print('non-functional', sum(nfr.values()), dict(nfr)); print('findings', len(fin), dict(collections.Counter(r['Status now (of the remedy)'] for r in fin)))
