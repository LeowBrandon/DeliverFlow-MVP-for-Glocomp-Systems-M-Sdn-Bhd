"""Private, offline form OCR; no inference API or customer data leaves the host."""
from pathlib import Path
import argparse,hashlib,json,os,re,time,importlib.metadata
from datetime import datetime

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

def extract_header(entries):
    """Label- and position-based page-one headers; no filename or client IDs."""
    fields,scores=extract_fields([e['text'] for e in entries],[e['recognizer_score'] for e in entries],True)
    boxes=[]
    for e in entries:
      xs=[p[0] for p in e['box']];ys=[p[1] for p in e['box']]
      boxes.append({**e,'x':min(xs),'y':min(ys),'right':max(xs),'bottom':max(ys),'cy':(min(ys)+max(ys))/2,'height':max(ys)-min(ys)})
    def clean(value):return value.strip(' \t:：.;')
    def labelled(pattern):
      for e in boxes:
        m=re.match(pattern,e['text'].strip(),re.I)
        if not m:continue
        value=clean(m.group(1))
        if value and not(value.isdigit() and len(value)<4):return value,e['recognizer_score'],e
        near=[n for n in boxes if n is not e and n['x']>=e['x']+(e['right']-e['x'])*.5 and abs(n['cy']-e['cy'])<=max(e['height'],n['height'])*.75 and clean(n['text'])]
        if near:
          n=min(near,key=lambda n:n['x']);return clean(n['text']),min(e['recognizer_score'],n['recognizer_score']),e
        if value:return value,e['recognizer_score'],e
      return '',None,None
    heading=' '.join(e['text'] for e in boxes[:25]).upper().replace(' ','')
    kind='DO' if 'DELIVERYORDER' in heading else 'SO' if 'SALESORDER' in heading else 'PO' if 'PURCHASEORDER' in heading else None
    value,score,_=labelled(r'^(?:D[O0]\s*(?:No\.?|Number)|Document\s*(?:No\.?|Number))\s*[:：]?\s*(.*)$')
    if value:
      match=re.search(r'\b(D[O0]|SO|PO)\s*[-:]?\s*(\d{4,})\b',value,re.I)
      if match:fields['reference_number']=('DO' if match[1].upper()=='D0' else match[1].upper())+' '+match[2];scores['reference_number']=score
      elif kind and re.fullmatch(r'\d{4,}',value):fields['reference_number']=kind+' '+value;scores['reference_number']=score
    if kind=='SO' and fields['reference_number'].upper().startswith('SO'):fields['so_number']=fields['reference_number'];scores['so_number']=scores['reference_number']
    if kind=='PO' and fields['reference_number'].upper().startswith('PO'):fields['po_number']=fields['reference_number'];scores['po_number']=scores['reference_number']
    value,score,_=labelled(r'^(?:Sales\s*Order|SO)\s*(?:No\.?|Number)\s*[:：]?\s*(.*)$')
    if value and re.fullmatch(r'(?:SO\s*)?[\d/-]+',value,re.I):fields['so_number']=value;scores['so_number']=score
    value,score,_=labelled(r'^(?:Purchase\s*Order|PO)\s*(?:No\.?|Number)\s*[:：]?\s*(.*)$')
    if value:fields['po_number']=value;scores['po_number']=score
    if kind=='SO' and not fields['po_number']:
      value,score,_=labelled(r'^Your\s*Reference\s*[:：]?\s*(.*)$')
      if re.fullmatch(r'PO[\w/-]+',value,re.I):fields['po_number']=value;scores['po_number']=score
    value,score,_=labelled(r'^(?:D[O0]\s*Date|Document\s*Date|Date)\s*[:：]?\s*(.*)$')
    if value:
      candidate=re.search(r'\d{4}-\d{2}-\d{2}|\d{1,2}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{4}',value)
      if candidate:
        raw=re.sub(r'\s','',candidate[0])
        for fmt in ['%Y-%m-%d','%d.%m.%Y','%d/%m/%Y','%d-%m-%Y']:
          try:fields['document_date']=datetime.strptime(raw,fmt).date().isoformat();scores['document_date']=score;break
          except ValueError:pass
    # Stop at the first table / contact row and keep the delivery column separate.
    def block(label_pattern):
      value,score,label=labelled(label_pattern)
      if label is None:return []
      table=[n['y'] for n in boxes if n['y']>label['bottom'] and re.match(r'^(?:Product\s*No|No\.?\s*Item\s*No|Description|Sales\s*Person|Qty\b|Unit\s*Price|Tax\b)',n['text'],re.I)]
      bottom=min(table) if table else label['bottom']+400
      rows=[(value,score)] if value else []
      for n in sorted(boxes,key=lambda n:(n['y'],n['x'])):
        if n['y']<=label['bottom'] or n['y']>=bottom or n['x']<label['x']-5:continue
        if re.match(r'^(?:Tel[i]?|Fax|Attn|Sales\s*Person)\s*[:：]',n['text'],re.I):break
        rows.append((clean(n['text']),n['recognizer_score']))
      return rows
    delivery=block(r'^Deliver\s*To\s*[:：]?\s*(.*)$')
    def is_code(s):return bool(re.fullmatch(r'[A-Z]{1,3}-[A-Z0-9-]+',s))
    if delivery:
      delivery=[row for row in delivery if row[0] and not is_code(row[0])]
      if kind!='PO' and delivery:
        fields['customer_name']=delivery[0][0];scores['customer_name']=delivery[0][1];delivery=delivery[1:]
      if delivery:fields['delivery_address']=' '.join(r[0] for r in delivery)[:500];scores['delivery_address']=min(r[1] for r in delivery)
    if kind=='PO':
      parties=block(r'^To\s*[:：]\s*(.*)$')
      company=next((r for r in parties if not is_code(r[0]) and re.search(r'Sdn\s*Bhd|Ltd|Berhad|Limited',r[0],re.I)),None)
      if company:fields['customer_name']=company[0];scores['customer_name']=company[1]
    # Do not mistake table tax, quantity, or masked amounts for the document total.
    if kind:
      value,score,_=labelled(r'^(?:Total\s*Amount|Gross(?:\s*Amount)?)\s*[:：]?\s*(.*)$')
      amount=re.sub(r'(?i)RM|MYR|[,\s]','',value)
      fields['amount_rm']=amount if re.fullmatch(r'\d{1,10}(?:\.\d{1,2})?',amount) else ''
      scores['amount_rm']=score if fields['amount_rm'] else None
    return fields,scores,kind

def pages(path,all_pages=False):
    from PIL import Image,ImageOps
    Image.MAX_IMAGE_PIXELS=20_000_000
    path=Path(path)
    if path.read_bytes()[:5]==b'%PDF-':
      import fitz
      with fitz.open(path) as doc:
        if len(doc)>5:raise ValueError('Maximum five PDF pages')
        for page in (doc if all_pages else [doc[0]]):
          if page.rect.width*page.rect.height*(160/72)**2>20_000_000:raise ValueError('Page dimensions exceed limit')
          pix=page.get_pixmap(matrix=fitz.Matrix(160/72,160/72),alpha=False)
          yield Image.frombytes('RGB',(pix.width,pix.height),pix.samples)
    else:
      with Image.open(path) as image:
        if image.width*image.height>20_000_000:raise ValueError('Image dimensions exceed limit')
        yield ImageOps.exif_transpose(image).convert('RGB')

def recognize(path,model_root,all_pages=False):
    import onnxruntime
    onnxruntime.disable_telemetry_events()
    import numpy as np
    from rapidocr_onnxruntime import RapidOCR
    catalog=json.loads((Path(__file__).parent/'models.json').read_text());images=list(pages(path,all_pages));outputs=[]
    source_pages=len(images)
    if Path(path).read_bytes()[:5]==b'%PDF-':
      import fitz
      with fitz.open(path) as document:source_pages=len(document)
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
      fields,field_scores,kind=extract_header(page_results[0])
      baseline=json.loads((Path(__file__).parent/'synthetic_baseline.json').read_text())
      measured=next((r for r in baseline['summary'] if r['model_id']==name),None)
      outputs.append({'synthetic_validation':measured,'client_accuracy_pct':None,'model_id':name,'label':'Printed form reader '+('A' if name=='ppocr-v3' else 'B'),
         'technical_name':'PP-OCRv3' if name=='ppocr-v3' else 'PP-OCRv4','pages':page_results,'fields':fields,'field_recognizer_scores':field_scores,'detected_document_type':kind,
         'model_revision':hashlib.sha256(json.dumps(spec['files'],sort_keys=True).encode()).hexdigest(),
         'pipeline_version':hashlib.sha256(Path(__file__).read_bytes()+json.dumps({p:importlib.metadata.version(p) for p in ['rapidocr_onnxruntime','onnxruntime','PyMuPDF','numpy','Pillow']},sort_keys=True).encode()).hexdigest(),
         'recognizer_score_pct':round(sum(scores)/len(scores)*100,1) if scores else None,
         'score_note':'Uncalibrated recognition score; not field accuracy. Human confirmation required.',
         'elapsed_s':round(time.monotonic()-start,3)})
    return {'schema_version':'forms-ocr-v1','page_count':source_pages,'processed_page_count':len(images),'header_source_page':1,
      'extraction_scope':'Page-one headers; remaining pages retained in the original file. Line items, serial attachments and handwriting are not automatically verified.',
      'results':outputs,'requires_human_review':True}

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--input',required=True);p.add_argument('--models',required=True);p.add_argument('--output',required=True);p.add_argument('--all-pages',action='store_true',help='OCR all pages for diagnostics; header fields still use page one');a=p.parse_args()
    result=recognize(a.input,a.models,a.all_pages);Path(a.output).write_text(json.dumps(result,ensure_ascii=False))
