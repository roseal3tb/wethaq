"""Writes MANIFEST.json next to the analysis results: the SHA-256 of each result file, of the scripts that
produced it and of the input datasets, with the Python and package versions of the run. The API uses it to
label each served result as verified, modified (the file changed after the manifest was written) or outdated
(a script changed after the results were produced). Usage:
    python3 write_manifest.py <results dir> <Wethaq_Datasets folder> <scripts dir>
    python3 write_manifest.py --only <result file> <results dir> <its input dataset> <scripts dir>
The second form is for one result that was produced again alone: every other entry stays as it was, and the entry says
when it was produced, with which versions and from which input file.
Result files are looked up in <results dir> and in <results dir>/sprint4 (the layout of run_all.sh's out/)."""
import hashlib, json, os, platform, sys
from datetime import datetime, timezone
from importlib import metadata

only = sys.argv[2] if sys.argv[1] == '--only' else None
results_dir, data_dir, scripts_dir = sys.argv[3:6] if only else sys.argv[1:4]
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()
RESULTS = {
    'assessment.json': ['assess.py'],
    'forecast_results.json': ['forecast.py'],
    'raf-forecasts.json': ['raf_export.py', 'forecast.py'],
    'raf_rolling.json': ['rolling_raf.py', 'forecast.py'],
    'inventory_sim.json': ['inventory_sim.py', 'forecast.py'],
    'inventory_backorder.json': ['inventory_backorder.py', 'inventory_sim.py', 'forecast.py'],
    'raf_walkforward_service.json': ['walkforward_service.py', 'forecast.py'],
    'raf_segments.json': ['segments_raf.py', 'forecast.py'],
}
DATASETS = [
    '01_RAF_Spare_Parts_Demand/Data/RAF_long.csv',
    '04_Optional_Extras/A_Synthetic_Aviation_Demand_12960/obj1_synthetic_demand.csv',
    '04_Optional_Extras/A_Synthetic_Aviation_Demand_12960/generate_obj1_synthetic_demand.py',
]

def find(name):
    for d in (results_dir, os.path.join(results_dir, 'sprint4')):
        if os.path.isfile(os.path.join(d, name)): return os.path.join(d, name)
    sys.exit(f'Missing result file: {name}')

def version(pkg):
    try: return metadata.version(pkg)
    except metadata.PackageNotFoundError: return None

if only:
    out = os.path.join(results_dir, 'MANIFEST.json')
    manifest = json.load(open(out))
    for s in RESULTS[only]:
        if not any(s in used for name, used in RESULTS.items() if name != only): manifest['scripts'][s] = sha(os.path.join(scripts_dir, s))
        if manifest['scripts'].setdefault(s, sha(os.path.join(scripts_dir, s))) != sha(os.path.join(scripts_dir, s)): sys.exit(f'{s} also changed: the other results it produces must be run again too')
    manifest['results'][only] = {'sha256': sha(find(only)), 'bytes': os.path.getsize(find(only)), 'scripts': RESULTS[only],
        'producedAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'python': platform.python_version(), 'packages': {p: version(p) for p in ('pandas', 'numpy', 'scikit-learn')},
        'input': {'file': os.path.basename(data_dir), 'sha256': sha(data_dir)}}
    json.dump(manifest, open(out, 'w'), indent=2)
    print(f'updated {only} in {out}')
    sys.exit(0)

manifest = {
    'writtenAt': datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    'python': platform.python_version(),
    'packages': {p: version(p) for p in ('pandas', 'numpy', 'scikit-learn', 'openpyxl')},
    'datasets': [{'file': f, 'sha256': sha(os.path.join(data_dir, f))} for f in DATASETS],
    'scripts': {s: sha(os.path.join(scripts_dir, s)) for s in sorted({s for v in RESULTS.values() for s in v})},
    'results': {name: {'sha256': sha(find(name)), 'bytes': os.path.getsize(find(name)), 'scripts': scripts} for name, scripts in RESULTS.items()},
}
out = os.path.join(results_dir, 'MANIFEST.json')
json.dump(manifest, open(out, 'w'), indent=2)
print(f'wrote {out}')
