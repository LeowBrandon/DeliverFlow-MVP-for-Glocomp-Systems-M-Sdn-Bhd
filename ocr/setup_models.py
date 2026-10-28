"""Install digest-verified PP-OCRv3/v4 artifacts; HF provenance is recorded separately."""
from pathlib import Path
import argparse,hashlib,json,subprocess,sys,tempfile,zipfile

ROOT=Path(__file__).resolve().parent
def setup(destination,try_hf=False):
    destination=Path(destination);destination.mkdir(parents=True,exist_ok=True)
    catalog=json.loads((ROOT/'models.json').read_text());provenance={}
    for name,spec in catalog.items():
        folder=destination/name;folder.mkdir(exist_ok=True)
        hf_files=None;revision=None;hf_error=None
        if try_hf:
            try:
                from huggingface_hub import HfApi,hf_hub_download
                info=HfApi().model_info(spec['hf_repository']);revision=info.sha
                hf_files=HfApi().list_repo_files(spec['hf_repository'],revision=revision)
            except Exception as error:hf_error=type(error).__name__
        missing=[];hf_matched=[]
        for filename,digest in spec['files'].items():
            target=folder/filename
            if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest()==digest:continue
            found=False
            if hf_files:
                for path in hf_files:
                    if Path(path).name!=filename:continue
                    payload=Path(hf_hub_download(spec['hf_repository'],path,revision=revision)).read_bytes()
                    if hashlib.sha256(payload).hexdigest()==digest:target.write_bytes(payload);found=True;hf_matched.append(filename);break
            if not found:missing.append(filename)
        if missing:
            with tempfile.TemporaryDirectory() as temp:
                subprocess.run([sys.executable,'-m','pip','download','--no-deps','rapidocr_onnxruntime=='+spec['package_version'],'--dest',temp],check=True,stdout=sys.stderr)
                wheel=next(Path(temp).glob('*.whl'))
                if hashlib.sha256(wheel.read_bytes()).hexdigest()!=spec['wheel_sha256']:raise ValueError('OCR wheel checksum mismatch')
                with zipfile.ZipFile(wheel) as archive:
                    for filename in missing:
                        entry=next(n for n in archive.namelist() if Path(n).name==filename)
                        payload=archive.read(entry)
                        if hashlib.sha256(payload).hexdigest()!=spec['files'][filename]:raise ValueError('OCR model checksum mismatch')
                        (folder/filename).write_bytes(payload)
        provenance[name]={'family':name,'hf_repository':spec['hf_repository'],'hf_revision_queried':revision,
            'hf_access_error':hf_error,'hf_artifacts_verified':len(hf_matched)==len(spec['files']),'artifact_source':'verified official RapidOCR wheel fallback' if missing else 'verified existing artifacts or HF download',
            'files':spec['files'],'client_form_validation':'pending'}
    (destination/'provenance.json').write_text(json.dumps(provenance,indent=2))
    return provenance
if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--destination',required=True);p.add_argument('--try-hf',action='store_true');a=p.parse_args()
    print(json.dumps(setup(a.destination,a.try_hf),indent=2))
