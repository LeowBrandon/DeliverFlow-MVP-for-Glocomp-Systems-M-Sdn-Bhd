"""Ground-truth OCR measurements on labelled synthetic forms, never client accuracy."""
from pathlib import Path
import argparse,csv,json,statistics,unicodedata,re,sys
from decimal import Decimal
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'evaluation'))
from metrics import wilson,calibration,percentile
from PIL import Image,ImageDraw,ImageFont,ImageFilter
from worker import recognize,FIELDS

def normalize(value):return ' '.join(unicodedata.normalize('NFKC',str(value)).casefold().split())
def normalize_field(value,key):
    s=normalize(value)
    return str(Decimal(s).quantize(Decimal('.01'))) if key=='amount_rm' and re.fullmatch(r'\d+(?:\.\d{1,2})?',s) else s
def distance(a,b):
    row=list(range(len(b)+1))
    for i,x in enumerate(a,1):
      nextrow=[i]
      for j,y in enumerate(b,1):nextrow.append(min(row[j]+1,nextrow[-1]+1,row[j-1]+(x!=y)))
      row=nextrow
    return row[-1]

def fixtures(root):
    root=Path(root);root.mkdir(parents=True,exist_ok=True);cases=[]
    font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',31)
    heading=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',40)
    for i,kind in enumerate(['DO','SO','PO'],1):
      truth={'reference_number':f'{kind}-2026-00{i}','so_number':f'SO-2026-01{i}','po_number':f'PO-2026-02{i}',
        'customer_name':['ALPHA TEST TRADING','BETA SAMPLE SUPPLIES','GAMMA DEMO SERVICES'][i-1],
        'delivery_address':f'{i*10} Jalan Contoh Kuala Lumpur','document_date':f'2026-10-{20+i}','amount_rm':f'{i*1234}.50'}
      lines=['SYNTHETIC TEST FORM',kind+' - SAMPLE ONLY',
       'Reference Number: '+truth['reference_number'],'SO Number: '+truth['so_number'],'PO Number: '+truth['po_number'],
       'Customer Name: '+truth['customer_name'],'Delivery Address: '+truth['delivery_address'],
       'Document Date: '+truth['document_date'],'Amount RM: '+truth['amount_rm'],'NOT A CLIENT DOCUMENT']
      image=Image.new('RGB',(1450,1100),'white');draw=ImageDraw.Draw(image)
      draw.text((60,45),lines[0],font=heading,fill='#17333D');draw.text((60,115),lines[1],font=font,fill='black')
      for j,line in enumerate(lines[2:-1]):draw.text((60,245+j*90),line,font=font,fill='black')
      draw.text((60,1010),lines[-1],font=font,fill='#AD233C')
      for variant in ['clean','rotated','blurred']:
        transformed=image if variant=='clean' else image.rotate(2,expand=True,fillcolor='white') if variant=='rotated' else image.filter(ImageFilter.GaussianBlur(1.15))
        path=root/f'{kind.lower()}-{variant}.png';transformed.save(path)
        cases.append({'id':path.stem,'path':str(path),'document_type':kind,'fields':truth,'text':' '.join(lines)})
    (root/'ground_truth.json').write_text(json.dumps(cases,indent=2));return cases

def benchmark(root,models,manifest=None):
    root=Path(root);root.mkdir(parents=True,exist_ok=True)
    if manifest:
      manifest=Path(manifest).resolve();dataset=json.loads(manifest.read_text());cases=dataset['cases']
      if dataset.get('sample_origin') not in ['synthetic','client_sample']:raise ValueError('Manifest needs synthetic or client_sample origin')
      for case in cases:
        if set(case['fields'])!=set(FIELDS):raise ValueError('Every case needs all seven reference fields (empty text allowed)')
        if not all(isinstance(v,str) for v in case['fields'].values()) or not isinstance(case.get('text'),str) or not case['text'].strip():raise ValueError('Use text reference fields and an independently checked nonempty full transcription')
        case['path']=str((manifest.parent/case['path']).resolve())
      if not cases or len({c['id'] for c in cases})!=len(cases):raise ValueError('Unique nonempty case IDs required')
    else:cases=fixtures(root/'fixtures');dataset={'sample_origin':'synthetic','split':'development','label_review':'generated synthetic truth'}
    runs=[]
    for case in cases:
      result=recognize(case['path'],models)
      for output in result['results']:
        predicted=' '.join(e['text'] for page in output['pages'] for e in page)
        gold=normalize(case['text']);pred=normalize(predicted)
        matches={k:normalize_field(output['fields'][k],k)==normalize_field(case['fields'][k],k) for k in FIELDS}
        populated=[k for k in FIELDS if normalize(case['fields'][k])]
        critical=['reference_number','customer_name','delivery_address','document_date','amount_rm']
        critical_pass=all(matches[k] for k in critical if k in populated) and not any(normalize(output['fields'][k]) for k in FIELDS if k not in populated)
        runs.append({'case_id':case['id'],'model_id':output['model_id'],'field_matches':matches,'correct_fields':sum(matches[k] for k in populated),'total_fields':len(populated),
          'critical_document_pass':critical_pass,'reference_fields':case['fields'],
          'character_errors':distance(gold,pred),'gold_characters':len(gold),'word_errors':distance(gold.split(),pred.split()),'gold_words':len(gold.split()),**output})
        print(case['id'],output['model_id'],sum(matches.values()),'/',len(FIELDS),flush=True)
    summary=[]
    for model in ['ppocr-v3','ppocr-v4']:
      rows=[r for r in runs if r['model_id']==model];correct=sum(r['correct_fields'] for r in rows);total=sum(r['total_fields'] for r in rows)
      summary.append({'model_id':model,'forms':len(rows),'correct_fields':correct,'total_fields':total,'field_exact_match_pct':round(correct/total*100,2) if total else None,
        'character_error_rate_pct':round(sum(r['character_errors'] for r in rows)/sum(r['gold_characters'] for r in rows)*100,2),
        'word_error_rate_pct':round(sum(r['word_errors'] for r in rows)/sum(r['gold_words'] for r in rows)*100,2),
        'median_inference_s':statistics.median(r['elapsed_s'] for r in rows),'p95_processing_s':percentile([r['elapsed_s'] for r in rows],.95),
        'critical_document_confidence':wilson(sum(r['critical_document_pass'] for r in rows),len(rows)),
        'field_recognition_calibration':calibration([(r.get('field_recognizer_scores',{}).get(k) or 0,r['field_matches'][k]) for r in rows for k in FIELDS if normalize(r['reference_fields'][k])]),
        'per_field':{k:{'correct':sum(r['field_matches'][k] for r in rows if normalize(r['reference_fields'][k])), 'total':sum(bool(normalize(r['reference_fields'][k])) for r in rows)} for k in FIELDS}})
    data={'dataset':'Supplied labelled manifest' if manifest else 'SYNTHETIC DO/SO/PO, clean/2-degree rotation/blur, 9 forms; 7 fields per form',
      'sample_origin':dataset['sample_origin'],'split':dataset.get('split','unspecified'),'label_review':dataset.get('label_review','unspecified'),
      'client_samples':len(cases) if dataset['sample_origin']=='client_sample' else 0,
      'accuracy_scope':'Exact normalized field matches against generated ground truth, not client accuracy or calibrated recognition confidence.',
      'model_source_provenance':json.loads((Path(models)/'provenance.json').read_text()),'summary':summary,'runs':runs}
    (root/'ocr-validation.json').write_text(json.dumps(data,indent=2))
    with (root/'ocr-comparison.csv').open('w',newline='') as f:
      flat=[{k:v for k,v in row.items() if not isinstance(v,dict)} for row in summary]
      w=csv.DictWriter(f,fieldnames=list(flat[0]));w.writeheader();w.writerows(flat)
    return data

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--output',required=True);p.add_argument('--models',required=True);p.add_argument('--manifest',help='Labelled held-out forms; see evaluation/client_ocr_manifest.example.json');a=p.parse_args();benchmark(a.output,a.models,a.manifest)
