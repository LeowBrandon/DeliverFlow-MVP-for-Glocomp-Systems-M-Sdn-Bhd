"""Offline synthetic smoke check of both installed readers; never client accuracy."""
from pathlib import Path
import argparse,json,platform
from PIL import Image,ImageDraw,ImageFont
from worker import recognize

def check(models,output):
    output=Path(output);output.parent.mkdir(parents=True,exist_ok=True)
    source=output.with_suffix('.png')
    image=Image.new('RGB',(1400,900),'white');draw=ImageDraw.Draw(image)
    font=ImageFont.load_default(size=32)
    for i,line in enumerate(['SYNTHETIC INSTALLATION CHECK','Reference Number: DO-SETUP-001','Customer Name: SAMPLE COMPANY',
      'Delivery Address: 10 Sample Road','Document Date: 2026-11-02','Amount RM: 100.00','NOT A CLIENT DOCUMENT']):
        draw.text((50,40+i*110),line,fill='black',font=font)
    image.save(source)
    result=recognize(source,models)
    if {r['model_id'] for r in result['results']}!={'ppocr-v3','ppocr-v4'}:raise RuntimeError('Both expected OCR readers must return a result')
    if not all(any(page for page in r['pages']) for r in result['results']):raise RuntimeError('An installed OCR reader did not recognise the synthetic check image')
    summary={'passed':True,'python':platform.python_version(),'scope':'Synthetic installation smoke check; not accuracy or business acceptance',
      'readers':[{'model_id':r['model_id'],'model_revision':r['model_revision'],'elapsed_s':r['elapsed_s'],'text_boxes':sum(len(p) for p in r['pages'])} for r in result['results']]}
    output.write_text(json.dumps(summary,indent=2));print('Both real OCR readers passed the installation smoke check.')
    return summary

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--models',required=True);p.add_argument('--output',required=True);a=p.parse_args();check(a.models,a.output)
