"""Run the repository evaluation and package only its evidence, never app tokens."""
from pathlib import Path
from datetime import datetime,timezone
import json,subprocess,sys,zipfile

def report(project,folder,reviews=None):
    project,folder=Path(project),Path(folder)
    command=[sys.executable,str(project/'evaluation/business_report.py'),'--output',str(folder/'report')]
    ocr=folder/'ocr/ocr-validation.json';insights=folder/'insights.json'
    if ocr.exists():command+=['--ocr',str(ocr)]
    if insights.exists():command+=['--insights',str(insights)]
    if reviews:command+=['--reviews',str(reviews)]
    subprocess.run(command,check=True)
    archive=folder.parent/(folder.name+'.zip')
    with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED) as target:
        for path in sorted(folder.rglob('*')):
            if path.is_symlink():raise RuntimeError('Evaluation evidence must not contain symbolic links')
            if path.is_file():target.write(path,str(path.relative_to(folder)))
    return archive

def run_suite(root,project,node,run_ocr=True,run_insights=True):
    root,project=Path(root),Path(project)
    folder=root/('business-evaluation-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ'));folder.mkdir(mode=0o700)
    (folder/'evaluation-plan.json').write_text(json.dumps({'ocr_requested':run_ocr,'insights_requested':run_insights,'client_samples':0,'business_cases':['delivery_follow_up','cost_coverage','document_completeness']},indent=2))
    if run_ocr:
        subprocess.run([str(root/'ocr-env/bin/python'),str(project/'ocr/benchmark.py'),'--output',str(folder/'ocr'),'--models',str(root/'ocr-models')],cwd=project,check=True)
    if run_insights:
        subprocess.run([str(node),str(project/'evaluation/run_insights.mjs'),str(folder/'insights.json')],cwd=project,check=True)
    archive=report(project,folder)
    return folder,archive
