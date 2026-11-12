"""Compare real OCR with a privately maintained, visually checked header reference."""
from pathlib import Path
import argparse,csv,hashlib,json,re,sys,unicodedata
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'evaluation'))
from metrics import wilson
from worker import recognize,FIELDS
CRITICAL=['reference_number','customer_name','delivery_address','document_date','amount_rm']
def strict(value):return ' '.join(unicodedata.normalize('NFKC',str(value)).casefold().split())
def canonical(value):return re.sub(r'[^\w]','',strict(value),flags=re.UNICODE)
def evaluate(manifest,models,output,results=None):
    manifest=Path(manifest).resolve();reference=json.loads(manifest.read_text());output=Path(output);output.mkdir(parents=True,exist_ok=True,mode=0o700)
    if reference.get('sample_origin') not in ['client_sample','synthetic']:raise ValueError('Label the reference origin')
    cases=reference['cases'];runs=[]
    if not cases or len({c['id'] for c in cases})!=len(cases):raise ValueError('Unique case identifiers are required')
    for case in cases:
        if set(case['fields'])!=set(FIELDS) or not all(isinstance(v,str) for v in case['fields'].values()):raise ValueError('Supply all seven reference fields as text, using empty text for absent values')
        if results:data=json.loads((Path(results)/(case['id']+'.json')).read_text())
        else:
            source=(manifest.parent/case['path']).resolve();data=recognize(source,models)
            private=output/(case['id']+'.private-ocr.json');private.write_text(json.dumps(data,indent=2));private.chmod(0o600)
        for prediction in data['results']:
            truth=case['fields'];fields=prediction['fields'];present=[k for k in FIELDS if truth[k]]
            matches={k:strict(fields[k])==strict(truth[k]) for k in FIELDS};canon={k:canonical(fields[k])==canonical(truth[k]) for k in FIELDS}
            false_positive=sum(bool(fields[k]) for k in FIELDS if not truth[k])
            runs.append({'case_id':case['id'],'model_id':prediction['model_id'],'model_revision':prediction.get('model_revision'),'pipeline_version':prediction.get('pipeline_version'),
             'source_pages':data['page_count'],'processed_pages':data.get('processed_page_count',data['page_count']),
             'populated_fields':len(present),'strict_correct':sum(matches[k] for k in present),'canonical_correct':sum(canon[k] for k in present),
             'blank_field_false_positives':false_positive,'strict_critical_document_pass':all(matches[k] for k in CRITICAL if truth[k]) and false_positive==0,
             'reference_and_date_pass':matches['reference_number'] and matches['document_date'],'field_matches':matches,'canonical_field_matches':canon,'elapsed_s':prediction['elapsed_s']})
    summary=[]
    for model in sorted({r['model_id'] for r in runs}):
        group=[r for r in runs if r['model_id']==model];n=sum(r['populated_fields'] for r in group)
        summary.append({'model_id':model,'documents':len(group),'populated_fields':n,'strict_correct':sum(r['strict_correct'] for r in group),
          'strict_field_agreement_pct':round(sum(r['strict_correct'] for r in group)/n*100,2) if n else None,
          'canonical_field_agreement_pct':round(sum(r['canonical_correct'] for r in group)/n*100,2) if n else None,
          'blank_field_false_positives':sum(r['blank_field_false_positives'] for r in group),
          'reference_and_date_documents':sum(r['reference_and_date_pass'] for r in group),
          'critical_document_confidence':wilson(sum(r['strict_critical_document_pass'] for r in group),len(group)),
          'processing_seconds_total':round(sum(r['elapsed_s'] for r in group),3)})
    report={'sample_origin':reference['sample_origin'],'reference_review':reference.get('reference_review','Not stated'),
      'client_acceptance':False,'scope':'Page-one printed header agreement on supplied development samples, not held-out acceptance, line-item or handwriting accuracy.',
      'normalisation':'Strict: NFKC/case/whitespace. Secondary canonical diagnostic additionally ignores spacing and punctuation; it is not exact-text accuracy.',
      'reference_sha256':hashlib.sha256(manifest.read_bytes()).hexdigest(),'summary':summary,'runs':runs}
    (output/'header-validation.json').write_text(json.dumps(report,indent=2))
    with (output/'header-comparison.csv').open('w',newline='') as stream:
        rows=[{k:v for k,v in s.items() if not isinstance(v,dict)} for s in summary];writer=csv.DictWriter(stream,fieldnames=list(rows[0]));writer.writeheader();writer.writerows(rows)
    print(json.dumps(summary,indent=2));return report
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--manifest',required=True);p.add_argument('--models',required=True);p.add_argument('--output',required=True);p.add_argument('--results',help='Score a directory of previously measured raw OCR results');a=p.parse_args();evaluate(a.manifest,a.models,a.output,a.results)
