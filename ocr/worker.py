"""Private, offline form OCR; no inference API or customer data leaves the host."""
from pathlib import Path
import argparse,hashlib,json,os,re,time,importlib.metadata

FIELDS=['reference_number','so_number','po_number','customer_name','delivery_address','document_date','amount_rm']
def extract_fields(lines,scores=None,with_scores=False):
    fields={key:'' for key in FIELDS}
    confidence={key:None for key in FIELDS}
    labels={'reference_number':r'(?:Document|Reference)\s*(?:Number|No\.?|#)',
      'so_number':r'SO\s*(?:Number|No\.?|#)','po_number':r'PO\s*(?:Number|No\.?|#)',
      'customer_name':r'(?:Customer|Company)(?:\s+Name)?','delivery_address':r'(?:Delivery\s+)?Address',
      'document_date':r'(?:Document\s+)?Date','amount_rm':r'(?:Total|Amount)(?:\s*\(?RM\)?)?'}
    # Labels and values can be separate OCR boxes. Respect reading order; never let OCR text issue instructions.
    for i,line in enumerate(lines):
      for key,pattern in labels.items():
        m=re.match(r'^\s*'+pattern+r'\s*[:：]?\s*(.*)$',line,re.I)
        if m:
          value=m.group(1).strip()
          used=[i]
          if not value and i+1<len(lines):value=lines[i+1].strip();used.append(i+1)
          fields[key]=value[:500]
          if scores is not None and value:confidence[key]=min(scores[j] for j in used)
    if not fields['reference_number']:
      for i,line in enumerate(lines):
        if m:=re.match(r'^(?:DO|SO|PO)\s*(?:Number|No\.?|#)\s*[:：]?\s*(.+)$',line,re.I):
          fields['reference_number']=m.group(1).strip()
          if scores is not None:confidence['reference_number']=scores[i]
          break
    if fields['document_date'] and not re.fullmatch(r'\d{4}-\d{2}-\d{2}',fields['document_date']):fields['document_date']=''
    amount=re.sub(r'(?i)RM|[,\s]','',fields['amount_rm'])
    fields['amount_rm']=amount if re.fullmatch(r'\d{1,10}(?:\.\d{1,2})?',amount) else ''
    for key in FIELDS:
      if not fields[key]:confidence[key]=None
    return (fields,confidence) if with_scores else fields

def pages(path):
    from PIL import Image,ImageOps
    Image.MAX_IMAGE_PIXELS=20_000_000
    path=Path(path)
    if path.read_bytes()[:5]==b'%PDF-':
      import fitz
      with fitz.open(path) as doc:
        if len(doc)>5:raise ValueError('Maximum five PDF pages')
        for page in doc:
          if page.rect.width*page.rect.height*(160/72)**2>20_000_000:raise ValueError('Page dimensions exceed limit')
          pix=page.get_pixmap(matrix=fitz.Matrix(160/72,160/72),alpha=False)
          yield Image.frombytes('RGB',(pix.width,pix.height),pix.samples)
    else:
      with Image.open(path) as image:
        if image.width*image.height>20_000_000:raise ValueError('Image dimensions exceed limit')
        yield ImageOps.exif_transpose(image).convert('RGB')

def recognize(path,model_root):
    import onnxruntime
    onnxruntime.disable_telemetry_events()
    import numpy as np
    from rapidocr_onnxruntime import RapidOCR
    catalog=json.loads((Path(__file__).parent/'models.json').read_text());images=list(pages(path));outputs=[]
    for name,spec in catalog.items():
      folder=Path(model_root)/name
      for filename,digest in spec['files'].items():
        if hashlib.sha256((folder/filename).read_bytes()).hexdigest()!=digest:raise ValueError('OCR model missing or checksum changed')
      engine=RapidOCR(det_model_path=str(next(folder.glob('*_det_*.onnx'))),rec_model_path=str(next(folder.glob('*_rec_*.onnx'))),
        cls_model_path=str(next(folder.glob('*_cls_*.onnx'))),intra_op_num_threads=2,inter_op_num_threads=1)
      start=time.monotonic();lines=[];scores=[];page_results=[]
      for image in images:
        result,_=engine(np.asarray(image));entries=[]
        for box,content,score in result or []:
          entry={'text':str(content),'recognizer_score':round(float(score),4),'box':box}
          entries.append(entry);lines.append(str(content));scores.append(float(score))
        page_results.append(entries)
      fields,field_scores=extract_fields(lines,scores,with_scores=True)
      baseline=json.loads((Path(__file__).parent/'synthetic_baseline.json').read_text())
      measured=next((r for r in baseline['summary'] if r['model_id']==name),None)
      outputs.append({'synthetic_validation':measured,'client_accuracy_pct':None,'model_id':name,'label':'Printed form reader '+('A' if name=='ppocr-v3' else 'B'),
         'technical_name':'PP-OCRv3' if name=='ppocr-v3' else 'PP-OCRv4','pages':page_results,'fields':fields,'field_recognizer_scores':field_scores,
         'model_revision':hashlib.sha256(json.dumps(spec['files'],sort_keys=True).encode()).hexdigest(),
         'pipeline_version':hashlib.sha256(Path(__file__).read_bytes()+json.dumps({p:importlib.metadata.version(p) for p in ['rapidocr_onnxruntime','onnxruntime','PyMuPDF','numpy','Pillow']},sort_keys=True).encode()).hexdigest(),
         'recognizer_score_pct':round(sum(scores)/len(scores)*100,1) if scores else None,
         'score_note':'Uncalibrated recognition score; not field accuracy. Human confirmation required.',
         'elapsed_s':round(time.monotonic()-start,3)})
    return {'schema_version':'forms-ocr-v1','page_count':len(images),'results':outputs,'requires_human_review':True}

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--input',required=True);p.add_argument('--models',required=True);p.add_argument('--output',required=True);a=p.parse_args()
    result=recognize(a.input,a.models);Path(a.output).write_text(json.dumps(result,ensure_ascii=False))
