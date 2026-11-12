"""Build a Colab notebook from an exact, committed revision of the GitHub app."""
from pathlib import Path
import base64
import hashlib
import json
import argparse
import io
import subprocess
import zipfile

BASE = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--commit', default='HEAD')
parser.add_argument('--output', type=Path, default=BASE / 'colab/DeliverFlow.ipynb')
parser.add_argument('--recovery-output', type=Path, help='Optional upgrade cell for an older running Colab notebook')
parser.add_argument('--setup-repair-output', type=Path, help='Optional exact-source repair for a notebook that failed before app startup')
args = parser.parse_args()
commit = subprocess.check_output(['git', 'rev-parse', args.commit + '^{commit}'], cwd=BASE, text=True).strip()
original = subprocess.check_output(['git', 'archive', '--format=zip', '--prefix=deliverflow/', commit], cwd=BASE)
files = {}
with zipfile.ZipFile(io.BytesIO(original)) as source:
    for item in source.infolist():
        if item.is_dir() or item.filename.endswith('.ipynb'):
            continue
        relative = str(Path(item.filename).relative_to('deliverflow'))
        files[relative] = source.read(item)
manifest = {name: hashlib.sha256(value).hexdigest() for name, value in files.items()}
snapshot = io.BytesIO()
with zipfile.ZipFile(snapshot, 'w', zipfile.ZIP_DEFLATED) as output:
    for name, value in sorted(files.items()):
        info = zipfile.ZipInfo('deliverflow/' + name, date_time=(2026, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        output.writestr(info, value)
archive = snapshot.getvalue()
source_hash = hashlib.sha256(archive).hexdigest()
source_loader = files['colab/source.py'].decode()
cells = []
def md(text):
    cells.append(dict(cell_type='markdown',metadata={},source=text.splitlines(keepends=True)))
def code(text):
    cells.append(dict(cell_type='code',metadata={},execution_count=None,outputs=[],source=text.splitlines(keepends=True)))

md('''# DeliverFlow W9: daily reconciliation, OCR and business insights

This notebook runs the **GitHub DeliverFlow app, its backend, workspace database and integrated three-model feature inside Colab**. Your laptop only opens the app in a browser. It is an interactive app launcher: it does not run the previous benchmark or delete weights after a model is used.

Select **Runtime → Change runtime type → T4 GPU**, then choose **Runtime → Run all**. Setup downloads the models and builds the app; allow several minutes. When the app link appears, open it, sign in with the Colab workspace token below, and choose **Management reports**. Use **Open evaluation workspace** to access all three models in the existing comparison cards. Qwen3 8B is the initial evaluation choice. **Model evaluation** shows the confidence and business-decision evidence for both OCR readers and all three insight models.

The app uses a separate workspace with labelled sample records so reports are immediately available. Your earlier production/laptop database is not connected. The workspace database and model files remain on Colab's temporary disk while that runtime exists. Keep the runtime active while using the app; this is temporary personal hosting. Use the optional backup cell to save your database before deleting the runtime. The Colab proxy is the default app route. If that browser route is blocked, an optional button can enable a temporary public app link through Cloudflare; it explains the data/access implications before you click. The inference service stays private.

If your earlier benchmark notebook is still using the GPU/model port, run its cleanup cell first or start a fresh Colab GPU runtime.
''')
code(('''from pathlib import Path
import base64, hashlib, html, importlib.util, io, json, os, shutil, sys, time, zipfile

SOURCE_COMMIT = 'COMMIT_PLACEHOLDER'
SOURCE_ROOT = Path('/content/deliverflow-repository-' + SOURCE_COMMIT[:10])
EXISTING_RUNTIME_ROOT = ''  # Optional: old ROOT path after stopping the older app in this runtime.
ROOT = Path(EXISTING_RUNTIME_ROOT) if EXISTING_RUNTIME_ROOT else SOURCE_ROOT
ROOT.mkdir(parents=True, exist_ok=True)
APP_PORT = 8000
TOKEN_HOURS = 168  # Seven days; configurable from 1 to 720 hours (30 days).
RESTORE_DATABASE = False  # Optional: upload a previous workspace backup before starting.
''').replace('COMMIT_PLACEHOLDER', commit))
md('''## 1. Prepare the app

This is the actual repository app with the AI feature integrated into Management reports. Setup tries to fetch the exact GitHub revision below. For a private repository without Colab GitHub credentials, it uses a verified bundle of that same commit, so a token or project upload is optional. There are no runtime source overlays or old uploaded-ZIP app replacements. The repository backend handles model selection, preparation, generation, auditing and feedback.
''')
code('''REPOSITORY = 'LOITECKSHEN/deliverflow'
SNAPSHOT_BASE64 = ''' + repr(base64.b64encode(archive).decode()) + '''
SNAPSHOT_SHA256 = ''' + repr(source_hash) + '''
SOURCE_MANIFEST = json.loads(''' + repr(json.dumps(manifest)) + ''')
SOURCE_LOADER = ''' + repr(source_loader) + '''
import types
source = types.ModuleType('deliverflow_repository_source')
exec(compile(SOURCE_LOADER, '<verified repository source loader>', 'exec'), source.__dict__)
PROJECT = source.restore_source(SOURCE_ROOT, REPOSITORY, SOURCE_COMMIT, SNAPSHOT_BASE64, SNAPSHOT_SHA256, SOURCE_MANIFEST)
print('App entry point:', 'backend/scripts/colabServer.js')
''')
md('''## 2. Install the runtime and app

The pinned official Ollama/Node archives keep the SHA-256 and TLS verification used in your successful Colab run. The app uses this repository's lockfiles and a persistent PostgreSQL-WASM workspace database. No separate database service or credentials are needed.

OCR uses private CPython 3.12 and a separately seeded pip environment. It does not need Colab's system `python3.12-venv` or `ensurepip` packages. Setup detects and repairs incomplete OCR environments, retaining workspace data and model downloads. If a step fails, its captured error and `setup-logs/` file identify the actual cause.
''')
code('''def load_helper(name):
    spec = importlib.util.spec_from_file_location('deliverflow_app_' + name, PROJECT / 'colab' / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

runtime = load_helper('runtime')
control = load_helper('control')
browser = load_helper('browser')
access_controls = load_helper('access')
if not shutil.which('nvidia-smi'):
    raise RuntimeError('Select a T4 GPU runtime before continuing.')
print('GPU:', runtime.gpu_snapshot())
NODE, OLLAMA = runtime.install_runtime(ROOT)
control.install_project(ROOT, NODE, project=PROJECT)
''')
md('''## 3. Restore a workspace database (optional)

Leave `RESTORE_DATABASE = False` for your first launch. This step is only for a backup made by the final cell of this app notebook. Restoring preserves the current runtime's existing database by refusing to overwrite it. Access tokens are refreshed when the app starts.
''')
code('''if RESTORE_DATABASE:
    if (ROOT / 'workspace/database').exists():
        raise RuntimeError('A workspace database already exists; it will not be overwritten.')
    from google.colab import files
    uploaded = files.upload()
    if len(uploaded) != 1:
        raise RuntimeError('Select one DeliverFlow_Workspace_Backup.zip.')
    with zipfile.ZipFile(io.BytesIO(next(iter(uploaded.values())))) as backup:
        if sum(m.file_size for m in backup.infolist()) > 1024**3:
            raise RuntimeError('Backup exceeds the 1 GiB restore limit for this notebook.')
        for member in backup.infolist():
            part = Path(member.filename)
            if part.is_absolute() or '..' in part.parts or not part.parts or part.parts[0] not in ['database', 'pod-media', 'scanned-documents']:
                raise RuntimeError('Unexpected backup path')
            if (member.external_attr >> 16) & 0o170000 == 0o120000:
                raise RuntimeError('Symbolic links are not allowed in a backup')
        backup.extractall(ROOT / 'workspace')
    print('Workspace database restored.')
else:
    print("Using this runtime's workspace database, or creating a fresh workspace.")
''')
md('''## 4. Start inference and download all three models

All three downloads stay on Colab disk; one model is active on the GPU at a time. Standard reports do not wait for AI. Explicit evaluation can load/switch a model within a 30-second total budget per model; an ordinary optional AI request uses a resident model with a 10-second budget. A cold or over-budget call returns a labelled standard result. Background preparation of the default model has a separate budget and does not delay app readiness.
''')
code('''if 'OLLAMA_PROCESS' not in globals() or OLLAMA_PROCESS.poll() is not None:
    OLLAMA_PROCESS = runtime.start_server(ROOT, OLLAMA)

MODEL_TAGS = ['qwen3:4b', 'qwen3:8b', 'gemma4:12b']
manifests = {tag: runtime.registry_manifest(tag) for tag in MODEL_TAGS}
existing = {m['name']: m for m in runtime.api('/api/tags').get('models', [])}
needed = sum(manifests[tag]['download_bytes'] for tag in MODEL_TAGS if tag not in existing)
if shutil.disk_usage(ROOT).free < needed + 8 * 1024**3:
    raise RuntimeError('Not enough free disk for the models plus an 8 GiB working margin.')
for tag in MODEL_TAGS:
    runtime.pull_model(tag)
    local = next(m for m in runtime.api('/api/tags')['models'] if m['name'] == tag)
    if runtime.sha256_hex(local['digest']) != runtime.sha256_hex(manifests[tag]['digest']):
        raise RuntimeError('Downloaded model digest differs: ' + tag)
    print(tag, 'downloaded and verified; kept for the app.')
(ROOT / 'model-manifests.json').write_text(json.dumps(manifests, indent=2))
print('All three model downloads are available to DeliverFlow.')
''')
md('''## 5. Start DeliverFlow and open the app

The first launch creates labelled sample delivery records and begins preparing Qwen3 8B in the background. The app becomes available without waiting for model loading or generation. If a model cannot start or return a valid selection within its budget, the app displays its labelled standard summary. The launch does not run the controlled three-model benchmark.

The generated access tokens are private to this temporary workspace and expire after `TOKEN_HOURS` (seven days by default). The sign-in box shows the exact expiry in Malaysia time. Use **ADMIN** or **MANAGEMENT** for the model controls. Other role tokens are available if you want to use the corresponding app screens. Keep these notebook outputs private.
''')
code('''from google.colab import output
APP_URL = output.eval_js(f'google.colab.kernel.proxyPort({APP_PORT}, {{cache:false}})')
ready_marker = ROOT / 'workspace/app-ready.json'
if globals().get('APP_PROCESS') is not None and APP_PROCESS.poll() is None and ready_marker.exists():
    if json.loads(ready_marker.read_text()).get('source_commit') != SOURCE_COMMIT:
        control.stop_process(APP_PROCESS)
if 'APP_PROCESS' not in globals() or APP_PROCESS.poll() is not None:
    APP_PROCESS, APP_READY = control.start_app(ROOT, NODE, APP_PORT, public_url=APP_URL, token_hours=TOKEN_HOURS, project=PROJECT)
    print(APP_READY['status']['message'])
    print('GitHub app revision:', SOURCE_COMMIT[:12])
else:
    print('DeliverFlow is already running.')

health = control.app_health(APP_PORT)
if not health['ready']:
    raise RuntimeError(health['message'])
# Resolve the current runtime's URL after checking the local application.
APP_URL = output.eval_js(f'google.colab.kernel.proxyPort({APP_PORT}, {{cache:false}})')
browser_result = browser.verify_current_link(globals())
APP_BROWSER_VERIFIED = browser_result.get('ok') is True
if APP_BROWSER_VERIFIED:
    APP_URL = browser_result['url']
    print('Browser-to-DeliverFlow connection verified.')
else:
    print('DeliverFlow runs locally, but the browser could not reach it through Colab: ' + browser_result['reason'])

from IPython.display import display, HTML
from datetime import datetime
from zoneinfo import ZoneInfo

def show_workspace_access():
    access_info = json.loads((ROOT / 'workspace/access-private.json').read_text())
    access = access_info['tokens']
    if not access:
        print('No active workspace role accounts are available. Check account status in the app.')
        return
    role_options = ''.join('<option value="' + html.escape(token, quote=True) + '">' + role + '</option>'
        for role, token in access.items())
    first_token = next(iter(access.values()))
    expires = datetime.fromisoformat(access_info['expires_at'].replace('Z', '+00:00')).astimezone(ZoneInfo('Asia/Kuala_Lumpur'))
    display(HTML('<div style="padding:16px;border:1px solid #ddd;border-radius:8px">'
        '<b>DeliverFlow workspace sign-in</b><p>Choose ADMIN or MANAGEMENT, reveal and copy the access token, '
        'then paste it into the Access token field in DeliverFlow.</p>'
        '<select onchange="this.nextElementSibling.value=this.value">' + role_options + '</select> '
        '<input type="password" readonly style="width:560px;max-width:90%;padding:8px" value="' + html.escape(first_token, quote=True) + '"> '
        '<button onclick="const p=this.previousElementSibling;p.type=p.type===&quot;password&quot;?&quot;text&quot;:&quot;password&quot;">Show / hide token</button>'
        '<p>Expires: ' + html.escape(expires.strftime('%d %b %Y, %I:%M %p MYT')) + ' (' + str(access_info['expires_hours']) + ' hours). '
        'Stopping/restarting the app revokes these tokens. A token does not keep Colab alive.</p></div>'))
    if globals().get('APP_BROWSER_VERIFIED', False):
        display(HTML('<p><a target="_blank" rel="noopener" href="' + html.escape(APP_URL, quote=True)
            + '" style="font-size:20px;font-weight:bold">Open verified DeliverFlow link</a></p>'))
    else:
        print('The Colab browser route is not verified. See Reopen DeliverFlow / diagnose a 404 below; repeating token renewal will not repair a blocked browser route.')

show_workspace_access()
if not APP_BROWSER_VERIFIED:
    access_controls.offer_temporary_link(globals())
print('The app stays running after Run all finishes. Keep this Colab runtime connected.')
''')
md('''## W9: daily reconciliation and incomplete deliveries

Open **End-of-day report** to cross-check delivery jobs, DOs, drivers, failures, POD metadata and return confirmations. Choose a Malaysia date, save a snapshot, then print/save PDF or export CSV/JSON. Saved snapshots are immutable. Drivers have an own-assignment manifest. The Planning page automatically lists outstanding work from the next calendar day; a recorded customer-agreed date takes priority. Logistics still reserves resources using the existing scheduling and approval checks. A planning obligation is not a confirmed departure.

Open **Scanned forms** to upload a PNG/JPEG/PDF as its correct DO/SO/PO type and choose **Client sample for review** for Felicia\'s actual forms. Both local OCR readers extract printed page-one headers, retaining the complete original for review. Correct and confirm the fields before saving. Product tables, serial attachments, terms and handwriting require manual checking; scanned forms do not automatically create or approve operational deliveries.

AI options stay outside normal accepted recommendations until the confidence/approval policy is met. Load a standard **Management report** first, then open the **evaluation workspace** to compare options and collect business feedback. Four actual client development samples were checked locally; independent client acceptance remains pending. The W9 handoff reports 20/21 strict header agreement for V3 and 14/21 for V4, not general accuracy. Client files and private reference values are not embedded in this notebook. No current W9 live T4 performance is claimed.

The form readers run on CPU, preserving the GPU for the report model. Setup tries Hugging Face and records provenance, with checksum-verified official RapidOCR package artifacts as the fallback.
''')
md('''## Evaluate confidence, performance and business decisions

Inside DeliverFlow, use **Scanned forms → confirm fields** and **Management reports → evaluation workspace → Evaluate business usefulness**. The new **Model evaluation** page shows both OCR readers and all three insight models, separate synthetic/client evidence, conservative review confidence and added value over the standard summary.

For a controlled benchmark, set both switches below to **True** and run this cell. It reads nine labelled synthetic forms and evaluates five business-report cases twice per insight model, with separate full-generation warm-up and empty-data controls. The three use cases are **delivery follow-up**, **cost-estimate coverage** and **document completeness**. Calls run one model at a time on T4. Required-topic agreement uses a frozen developer reference; human usefulness remains unmeasured until reviewed.

This temporarily pauses the app to prevent competing inference, then restarts it and displays fresh sign-in tokens. Finish current app operations first. Model downloads, documents and database are retained; Ollama keeps running. Both switches are off during normal Run all. The downloaded ZIP contains measured results, a readable HTML report, OCR confidence diagnostics and a blank decision review CSV. It excludes workspace credentials and business database backups.
''')
code('''RUN_OCR_EVALUATION = False
RUN_INSIGHT_EVALUATION = False
if RUN_OCR_EVALUATION or RUN_INSIGHT_EVALUATION:
    evaluation_tools = load_helper('evaluation')
    was_running = globals().get('APP_PROCESS') is not None and APP_PROCESS.poll() is None
    if was_running:
        print('Pausing the app for exclusive evaluation. Workspace data and weights are retained.')
        control.stop_process(APP_PROCESS)
    try:
        EVALUATION_DIR, EVALUATION_ZIP = evaluation_tools.run_suite(ROOT, PROJECT, NODE, RUN_OCR_EVALUATION, RUN_INSIGHT_EVALUATION)
        from IPython.display import HTML, display
        display(HTML((EVALUATION_DIR / 'report/Business_Evaluation_Report.html').read_text()))
        from google.colab import files
        files.download(str(EVALUATION_ZIP))
    finally:
        if was_running:
            APP_PROCESS, APP_INFO = control.start_app(ROOT, NODE, APP_PORT, public_url=globals().get('APP_URL'), token_hours=TOKEN_HOURS, project=PROJECT)
            show_workspace_access()
            print('App restarted. Sign in with a fresh token; earlier tokens were revoked.')
else:
    print('Optional benchmark skipped. Use Model evaluation in the app, or set both evaluation switches True for a controlled run.')
''')
md('''## Add human business reviews to the benchmark (optional)

Open the downloaded `report/Business_Evaluation_Report.html`, compare every valid AI output with its standard summary and fill `report/business-reviews.csv`. Use `yes`/`no` for each check; comparison is `better`, `same`, `worse` or `cannot_judge`; decision is `follow_up`, `verify_data` or `no_action`. Include the next action, responsible team and evidence in `action_note`. Keep the synthetic labels and review keys unchanged. Both repetitions of a case need reviews before it contributes one independent usefulness result.

Set the switch below to True and upload only the completed CSV. This updates the report and ZIP without rerunning models. App scorecards and this controlled benchmark are separate evidence sets; benchmark results are not inserted as client reviews.
''')
code('''UPLOAD_COMPLETED_REVIEW_SHEET = False
if UPLOAD_COMPLETED_REVIEW_SHEET:
    if 'EVALUATION_DIR' not in globals() or not (EVALUATION_DIR / 'insights.json').exists():
        raise RuntimeError('Run the insight evaluation above in this runtime first.')
    from google.colab import files
    uploaded = files.upload()
    if len(uploaded) != 1 or not next(iter(uploaded)).lower().endswith('.csv'):
        raise RuntimeError('Select one completed business-reviews.csv file.')
    review_content = next(iter(uploaded.values()))
    if len(review_content) > 1024 * 1024:
        raise RuntimeError('The review CSV exceeds 1 MB.')
    review_path = EVALUATION_DIR / 'completed-business-reviews.csv'
    review_path.write_bytes(review_content)
    EVALUATION_ZIP = load_helper('evaluation').report(PROJECT, EVALUATION_DIR, review_path)
    display(HTML((EVALUATION_DIR / 'report/Business_Evaluation_Report.html').read_text()))
    files.download(str(EVALUATION_ZIP))
else:
    print('No review sheet uploaded. Human usefulness remains unmeasured until reviews are recorded.')
''')
md('''## Renew workspace tokens without restarting (optional)

If a token expires, set `RENEW_ACCESS = True` and run the following cell. Copy a fresh token from its new sign-in box and sign in again. Renewal rotates **all workspace role tokens**, so anyone using an earlier token needs the new one. It keeps the app, database, model downloads and running model service intact. Complete any current app operation before renewal.

Only the notebook operator can run this control; an expired browser token cannot renew itself. Keep the cell set to False during normal **Run all**. To change the lifetime, change `TOKEN_HOURS` and restart only the app with the app-start cell after `control.stop_process(APP_PROCESS)`; do not rerun model downloads.
''')
code('''RENEW_ACCESS = False
if RENEW_ACCESS:
    control.renew_access(ROOT, globals().get('APP_PROCESS'))
    show_workspace_access()
    print('New tokens issued. Sign in again; previous workspace tokens are revoked.')
else:
    print('No tokens changed. Set RENEW_ACCESS=True only when you want fresh sign-in tokens.')
''')
md('''## Use the models inside DeliverFlow

1. Open **DeliverFlow**, paste your workspace token, and select **Open workspace**.
2. Open **Management reports** in the sidebar, then select **Load report**.
3. Check **Open evaluation workspace**, choose a report review option (technical model names appear beside the outputs) and select **Generate review topics**.
4. Use **Compare review options** to display all three model cards for one report snapshot. Explicit evaluation loads each model in turn, with up to 30 seconds per model (roughly 90 seconds for three, plus overhead). A timeout is a labelled fallback, not a successful AI answer. Record **Evaluate business usefulness** for each model and open **Model evaluation** to compare confidence, validity, latency and added business value.
5. After generating with one model, wait at least ten seconds before repeating the same model or comparing all three; the existing per-model/user throttle remains active.

The app backend performs one native structured generation for each uncached request; repeated eligible cache hits reuse that exact report result. It validates topic/action IDs and renders figures from recorded data. Qwen3 8B is a provisional evaluation candidate from historical results. The W9 configuration `management-focus-v2-forms/schema-v1/native-single-v1` still needs a fresh live T4 run and Felicia\'s final model/integration decision. Older benchmark results and controlled local inference tests do not establish W9 GPU latency or business usefulness.

If the new browser window is blocked, run the optional inline-view cell below. The app has its own sign-in; the Ollama port stays private. Colab may stop a free runtime; reconnecting a deleted runtime requires starting the app again. Restoring a downloaded workspace backup restores your records but does not restore old access tokens.
''')
code('''SHOW_INSIDE_NOTEBOOK = False  # Optional alternative to the Open DeliverFlow browser link.
if SHOW_INSIDE_NOTEBOOK:
    from google.colab import output
    output.serve_kernel_port_as_iframe(APP_PORT, height=1000)
''')
md('''## Reopen DeliverFlow / diagnose a 404

Run this cell if an earlier app link returns **404**. It checks the backend and webpage inside this runtime, obtains the current app link and opens an embedded app view. It does not restart the app, rotate tokens or change the database.

A seven-day app token does not make the Colab address permanent. The runtime must still be connected and running. Use the same Google account as this notebook. If the runtime was deleted, start the app again and restore a saved workspace backup.
''')
code('REOPEN_APP = False  # Set True and run this cell if an earlier app link returns 404.\n'
    + 'if REOPEN_APP:\n' + ''.join('    ' + line if line.strip() else line for line in files['colab/reopen.py'].decode().splitlines(keepends=True))
    + "else:\n    print('Set REOPEN_APP=True to check and reopen DeliverFlow.')\n")
md('''## Stop and optionally save your workspace

Leave both switches False while using DeliverFlow. This cell is intentionally inactive during **Run all** so it does not stop your app immediately after launch.

When finished, set `STOP_APP = True` and rerun this cell. Set `SAVE_DATABASE_BACKUP = True` as well to download your workspace database after a clean shutdown. The backup includes the database, scanned source forms and uploaded POD media; it excludes model weights, app access-token files and runtime binaries. Keep the backup private because it contains your workspace records. To restart in the same runtime, rerun the model-start cell and app-start cell; the existing model files and database are retained.
''')
code('''STOP_APP = False
SAVE_DATABASE_BACKUP = False
if SAVE_DATABASE_BACKUP and not STOP_APP:
    raise RuntimeError('Set STOP_APP=True to close the database cleanly before saving a backup.')
if STOP_APP:
    control.stop_process(globals().get('TUNNEL_PROCESS'))
    control.stop_process(globals().get('APP_PROCESS'))
    control.stop_process(globals().get('OLLAMA_PROCESS'))
    print("Stopped this notebook's app and model service. The files remain on this runtime.")
    if SAVE_DATABASE_BACKUP:
        from google.colab import files
        files.download(control.backup_workspace(ROOT))
else:
    print('DeliverFlow remains running. Open the app link above.')
''')

for i, cell in enumerate(cells):
    cell['id'] = f'deliverflow-app-{i:02}'
    if cell['cell_type']=='code':
        compile(''.join(cell['source']),cell['id'],'exec')
doc=dict(nbformat=4,nbformat_minor=5,metadata={'colab':{'name':args.output.name,'provenance':[]},
    'kernelspec':{'display_name':'Python 3','language':'python','name':'python3'},'language_info':{'name':'python'},'accelerator':'GPU'},cells=cells)
path=args.output
path.parent.mkdir(parents=True, exist_ok=True)
path.write_text(json.dumps(doc,indent=1,ensure_ascii=False))
print(path,path.stat().st_size,'bytes;',len(cells),'cells')

if args.setup_repair_output:
    source_cell=next(''.join(c['source']) for c in cells if c['cell_type']=='code' and 'SNAPSHOT_BASE64 = ' in ''.join(c['source']))
    repair='''"""Run in the original notebook after setup failed. Retains its runtime files.

Loads the exact fixed app revision, repairs OCR setup, then leaves model/app
startup to the remaining original notebook cells. Does not require an app DB.
"""
from pathlib import Path
import importlib.util,json
if 'ROOT' not in globals():
    raise RuntimeError('Run the original notebook first through its failed installation cell, then run this repair in that same notebook.')
if globals().get('APP_PROCESS') is not None and APP_PROCESS.poll() is None:
    raise RuntimeError('The app is already running. This repair is for failed setup; use the normal update procedure for a running app.')
ROOT=Path(ROOT)
if not ROOT.is_dir():raise RuntimeError('The original runtime directory is unavailable. Use the fixed full notebook if the runtime was deleted.')
SOURCE_COMMIT='''+repr(commit)+'''
SOURCE_ROOT=Path('/content/deliverflow-repository-'+SOURCE_COMMIT[:10])
'''+source_cell+'''
def load_helper(name):
    spec=importlib.util.spec_from_file_location('deliverflow_fixed_'+name,PROJECT/'colab'/(name+'.py'))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
runtime=load_helper('runtime')
control=load_helper('control')
browser=load_helper('browser')
access_controls=load_helper('access')
NODE,OLLAMA=runtime.install_runtime(ROOT)
control.install_project(ROOT,NODE,project=PROJECT)
print('SETUP REPAIRED. Continue with Step 3 (optional restore), then Step 4 (models) and Step 5 (start DeliverFlow). Do not rerun the earlier source-loading cells.')
'''
    compile(repair,'DeliverFlow_Fix_Setup.py','exec')
    args.setup_repair_output.parent.mkdir(parents=True,exist_ok=True)
    args.setup_repair_output.write_text(repair)
    print(args.setup_repair_output,args.setup_repair_output.stat().st_size,'bytes; failed-setup repair')

if args.recovery_output:
    source_cell = next(''.join(c['source']) for c in cells if c['cell_type']=='code' and 'SNAPSHOT_BASE64 = ' in ''.join(c['source']))
    launch_cell = next(''.join(c['source']) for c in cells if c['cell_type']=='code' and 'def show_workspace_access():' in ''.join(c['source']))
    display_cell = launch_cell[launch_cell.index('from IPython.display import display, HTML'):launch_cell.index('if not APP_BROWSER_VERIFIED:\n    access_controls.offer_temporary_link(globals())')]
    recovery = '''"""Run inside the original DeliverFlow Colab notebook to repair browser access.

This restores an exact repository revision, keeps the workspace/model files and
updates the integrated app, repairs web access and rotates credentials. Existing model downloads are retained; no runtime source overlays are performed.
"""
from pathlib import Path
import html, importlib.util, json

TOKEN_HOURS = 168
EXPECTED_APP_COMMIT = None
if not all(name in globals() for name in ['ROOT', 'NODE', 'control', 'APP_PROCESS']):
    raise RuntimeError('Run this cell in the original DeliverFlow notebook with its existing runtime. If that runtime is gone, use the full updated notebook and restore a workspace backup.')
ROOT = Path(ROOT)
if not (ROOT / 'workspace/database').exists():
    raise RuntimeError('The existing workspace database is unavailable. Nothing was changed.')
from google.colab import output
APP_PORT = globals().get('APP_PORT', 8000)
APP_URL = output.eval_js(f'google.colab.kernel.proxyPort({APP_PORT}, {{cache:false}})')
ready_file = ROOT / 'workspace/app-ready.json'
access_file = ROOT / 'workspace/access-private.json'
ready = json.loads(ready_file.read_text()) if ready_file.exists() else {}
access_info = json.loads(access_file.read_text()) if access_file.exists() else {}
if (APP_PROCESS is not None and APP_PROCESS.poll() is None and ready.get('can_renew_access')
        and access_info.get('expires_hours') == TOKEN_HOURS and hasattr(control, 'renew_access')
        and hasattr(control, 'app_health') and ready.get('listen_host') == '0.0.0.0'
        and ready.get('browser_check_version') == 1 and ready.get('source_commit') == EXPECTED_APP_COMMIT):
    control.renew_access(ROOT, APP_PROCESS)
else:
    SOURCE_COMMIT = ''' + repr(commit) + '''
    SOURCE_ROOT = Path('/content/deliverflow-repository-' + SOURCE_COMMIT[:10])
'''
    recovery += '\n'.join('    ' + line if line else '' for line in source_cell.splitlines()) + '\n'
    recovery += '''    spec = importlib.util.spec_from_file_location('deliverflow_updated_control', PROJECT / 'colab/control.py')
    new_control = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(new_control)
    print('Preparing the updated repository app. Existing models and workspace files are retained.')
    new_control.install_project(ROOT, NODE, project=PROJECT)
    control.stop_process(APP_PROCESS)
    control = new_control
    APP_PROCESS, APP_READY = control.start_app(ROOT, NODE, APP_PORT, public_url=APP_URL,
        token_hours=TOKEN_HOURS, project=PROJECT)
'''
    recovery += '''
health = control.app_health(APP_PORT)
if not health['ready']:
    raise RuntimeError(health['message'])
APP_URL = output.eval_js(f'google.colab.kernel.proxyPort({APP_PORT}, {{cache:false}})')
if 'PROJECT' not in globals():
    raise RuntimeError('The app source path is missing. Run this repair in the original notebook.')
spec = importlib.util.spec_from_file_location('deliverflow_browser_check', PROJECT / 'colab/browser.py')
browser = importlib.util.module_from_spec(spec)
spec.loader.exec_module(browser)
browser_result = browser.verify_current_link(globals())
APP_BROWSER_VERIFIED = browser_result.get('ok') is True
if APP_BROWSER_VERIFIED:
    APP_URL = browser_result['url']
    print('Browser-to-DeliverFlow connection verified.')
else:
    print('The app is running, but Colab browser access failed: ' + browser_result['reason'])
'''
    recovery += '\n' + display_cell
    recovery += '''
if not APP_BROWSER_VERIFIED:
    spec = importlib.util.spec_from_file_location('deliverflow_access_controls', PROJECT / 'colab/access.py')
    access_controls = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(access_controls)
    access_controls.offer_temporary_link(globals())
'''
    recovery += "\nprint('Fresh seven-day tokens issued. Sign out in DeliverFlow and sign in with a new token. All earlier workspace role tokens are revoked. Colab runtime limits still apply.')\n"
    recovery=recovery.replace('EXPECTED_APP_COMMIT = None','EXPECTED_APP_COMMIT = '+repr(commit))
    compile(recovery, 'DeliverFlow_Upgrade_Access.py', 'exec')
    args.recovery_output.parent.mkdir(parents=True, exist_ok=True)
    args.recovery_output.write_text(recovery)
    print(args.recovery_output, args.recovery_output.stat().st_size, 'bytes; exact-source upgrade cell')
