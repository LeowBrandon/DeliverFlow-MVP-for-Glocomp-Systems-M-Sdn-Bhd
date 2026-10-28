"""Ground-truth OCR measurements on labelled synthetic forms, never client accuracy."""
from pathlib import Path
import argparse,csv,json,statistics,unicodedata,re
from PIL import Image,ImageDraw,ImageFont,ImageFilter
from worker import recognize,FIELDS

def normalize(value):return ' '.join(unicodedata.normalize('NFKC',str(value)).casefold().split())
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

def benchmark(root,models):
    root=Path(root);cases=fixtures(root/'fixtures');runs=[]
    for case in cases:
      result=recognize(case['path'],models)
      for output in result['results']:
        predicted=' '.join(e['text'] for page in output['pages'] for e in page)
        gold=normalize(case['text']);pred=normalize(predicted)
        matches={k:normalize(output['fields'][k])==normalize(case['fields'][k]) for k in FIELDS}
        runs.append({'case_id':case['id'],'model_id':output['model_id'],'field_matches':matches,'correct_fields':sum(matches.values()),'total_fields':len(FIELDS),
          'character_errors':distance(gold,pred),'gold_characters':len(gold),'word_errors':distance(gold.split(),pred.split()),'gold_words':len(gold.split()),**output})
        print(case['id'],output['model_id'],sum(matches.values()),'/',len(FIELDS),flush=True)
    summary=[]
    for model in ['ppocr-v3','ppocr-v4']:
      rows=[r for r in runs if r['model_id']==model];correct=sum(r['correct_fields'] for r in rows);total=sum(r['total_fields'] for r in rows)
      summary.append({'model_id':model,'forms':len(rows),'correct_fields':correct,'total_fields':total,'field_exact_match_pct':round(correct/total*100,2),
        'character_error_rate_pct':round(sum(r['character_errors'] for r in rows)/sum(r['gold_characters'] for r in rows)*100,2),
        'word_error_rate_pct':round(sum(r['word_errors'] for r in rows)/sum(r['gold_words'] for r in rows)*100,2),
        'median_inference_s':statistics.median(r['elapsed_s'] for r in rows)})
    data={'dataset':'SYNTHETIC DO/SO/PO, clean/2-degree rotation/blur, 9 forms; 7 fields per form','client_samples':0,
      'accuracy_scope':'Exact normalized field matches against generated ground truth, not client accuracy or calibrated recognition confidence.',
      'model_source_provenance':json.loads((Path(models)/'provenance.json').read_text()),'summary':summary,'runs':runs}
    (root/'ocr-validation.json').write_text(json.dumps(data,indent=2))
    with (root/'ocr-comparison.csv').open('w',newline='') as f:
      w=csv.DictWriter(f,fieldnames=list(summary[0]));w.writeheader();w.writerows(summary)
    return data

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--output',required=True);p.add_argument('--models',required=True);a=p.parse_args();benchmark(a.output,a.models)
