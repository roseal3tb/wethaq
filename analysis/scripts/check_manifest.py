"""Checks analysis/results against results/MANIFEST.json without the datasets (used in CI): every result file must
have the recorded SHA-256, and every script that produced it must be unchanged since. The walk-forward result and the simulation
with waiting demand must also come from the forecast service's current model.py (audit findings WA-41 and WA-31), and the tables of the report must equal the
result files (report_tables.py, audit finding WA-29). Exit code 1 otherwise.
Usage: python3 check_manifest.py [results dir] [scripts dir]"""
import hashlib, json, os, subprocess, sys
here = os.path.dirname(os.path.abspath(__file__))
results = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, '..', 'results')
scripts = sys.argv[2] if len(sys.argv) > 2 else here
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
manifest = json.load(open(os.path.join(results, 'MANIFEST.json')))
problems = []
for name, entry in manifest['results'].items():
    path = os.path.join(results, name)
    if not os.path.isfile(path): problems.append(f'{name}: missing'); continue
    if sha(path) != entry['sha256']: problems.append(f'{name}: differs from the manifest (changed after the results were produced)')
    for script in entry.get('scripts', []):
        if sha(os.path.join(scripts, script)) != manifest['scripts'][script]:
            problems.append(f'{name}: {script} changed after these results were produced (run run_all.sh again and rewrite the manifest)')
model = os.path.join(here, '..', '..', 'forecast-service', 'wethaq_forecast', 'model.py')
for name, key, script in (('raf_walkforward_service.json', 'model', 'walkforward_service.py'), ('inventory_backorder.json', 'service_model', 'inventory_backorder.py'), ('raf_segments.json', 'model', 'segments_raf.py')):
    path = os.path.join(results, name)
    if os.path.isfile(path) and os.path.isfile(model) and json.load(open(path, encoding='utf-8'))[key]['model_py_sha256'] != sha(model):
        problems.append(f'{name}: uses another version of forecast-service/wethaq_forecast/model.py (run {script} again)')
if len(sys.argv) == 1:
    tables = subprocess.run([sys.executable, '-I', os.path.join(here, 'report_tables.py'), '--check'], capture_output=True, text=True)
    print((tables.stdout + tables.stderr).strip())
    if tables.returncode: problems.append('docs/gp2/report: a table of section 7.6 differs from the result files (run report_tables.py --write)')
for p in problems: print('PROBLEM', p)
print(f"{len(manifest['results'])} result files checked against MANIFEST.json written {manifest.get('writtenAt')}: {'ok' if not problems else f'{len(problems)} problems'}")
sys.exit(1 if problems else 0)
