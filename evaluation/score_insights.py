"""Explicit topic agreement with a versioned reference, not invented confidence."""
from pathlib import Path
import argparse,json,hashlib

def score(data,reference):
    if 'models' in data:
        runs=[{'model_id':model['id'],'case_id':r['case_id'],'result':r['result']} for model in data['models'] for r in model['runs'] if r['phase']=='warm']
        evaluated='Historical Colab v2 adapter, management-focus-v1'
    else:
        runs=[r for r in data['results'] if r['phase']=='scored'];evaluated='Current app configuration; see per-run prompt_version'
    rows=[]
    for model in sorted({r['model_id'] for r in runs}):
        samples=[r for r in runs if r['model_id']==model];valid=exact=matched=predicted=expected=0
        for run in samples:
            gold=set(reference['cases'][run['case_id']]);result=run['result']
            selected={r['metric_id'] for r in result['observations']} if result['source']=='ai' else set()
            valid+=result['source']=='ai';exact+=bool(selected) and selected==gold
            matched+=len(gold&selected);predicted+=len(selected);expected+=len(gold)
        precision=matched/predicted if predicted else 0;recall=matched/expected if expected else 0
        rows.append({'model_id':model,'attempts':len(samples),'valid_outputs':valid,'reference_exact_set_match_pct':round(exact/len(samples)*100,2),
            'reference_precision_pct':round(precision*100,2),'reference_recall_pct':round(recall*100,2),
            'reference_f1_pct':round(2*precision*recall/(precision+recall)*100,2) if precision+recall else 0})
    return {'configuration_evaluated':evaluated,'reference_version':reference['version'],'client_approved_reference':reference['client_approved'],
      'uncovered_reference_cases':sorted(set(reference['cases'])-{r['case_id'] for r in runs}),'reference_defined_after_historical_baseline':reference.get('defined_after_historical_baseline',False),
      'metric_label':'Reference agreement' if not reference['client_approved'] else 'Accuracy against the supplied approved reference',
      'warning':'No calibrated per-answer confidence or client usefulness is established by topic overlap. Failed/fallback responses are scored as no AI selection.',
      'reference_sha256':hashlib.sha256(json.dumps(reference,sort_keys=True).encode()).hexdigest(),'models':rows}

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--input',required=True);p.add_argument('--reference',default=str(Path(__file__).with_name('topic_reference.json')));p.add_argument('--output',required=True);a=p.parse_args()
    result=score(json.loads(Path(a.input).read_text()),json.loads(Path(a.reference).read_text()));Path(a.output).write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
