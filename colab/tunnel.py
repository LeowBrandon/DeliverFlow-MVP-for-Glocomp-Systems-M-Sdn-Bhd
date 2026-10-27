"""Optional temporary public web-app route; never expose the Ollama port."""
from pathlib import Path
import hashlib
import re
import subprocess
import time
import urllib.request

VERSION='2026.10.4'
SHA256='ae5e8add7884b0531d66bbca4570d1de491ff6da51e4ebe7eb160cdf241d9e42'
URL=f'https://github.com/cloudflare/cloudflared/releases/download/{VERSION}/cloudflared-linux-amd64'


def install(root):
    folder=Path(root)/'runtime';folder.mkdir(parents=True,exist_ok=True)
    binary=folder/'cloudflared'
    if binary.exists() and hashlib.sha256(binary.read_bytes()).hexdigest()==SHA256:
        binary.chmod(0o700);return binary
    temporary=binary.with_suffix('.part')
    try:
        digest=hashlib.sha256()
        with urllib.request.urlopen(URL,timeout=60) as source,temporary.open('wb') as target:
            while chunk:=source.read(1024*1024):
                digest.update(chunk);target.write(chunk)
        if digest.hexdigest()!=SHA256:raise RuntimeError('Cloudflare tunnel binary checksum mismatch')
        temporary.chmod(0o700);temporary.replace(binary)
    finally:
        temporary.unlink(missing_ok=True)
    return binary


def start(root,port=8000):
    if not isinstance(port,int) or isinstance(port,bool) or not 1024<=port<=65535 or port==11434:
        raise ValueError('Choose the DeliverFlow web-app port, never the inference port')
    binary=install(root)
    log_path=Path(root)/'app-tunnel.log'
    # HOME is never reassigned; an explicit empty config avoids unrelated tunnel settings.
    config=Path(root)/'runtime/quick-tunnel.yml';config.write_text('{}\n')
    with log_path.open('wb') as log:
        process=subprocess.Popen([str(binary),'tunnel','--config',str(config),'--no-autoupdate',
            '--url',f'http://127.0.0.1:{port}','--protocol','http2'],stdout=log,stderr=subprocess.STDOUT)
    try:
        for attempt in range(60):
            if process.poll() is not None:raise RuntimeError('The temporary tunnel stopped. Inspect app-tunnel.log in Colab.')
            log_text=log_path.read_text(errors='replace')
            match=re.search(r'https://[a-z0-9-]+\.trycloudflare\.com\b',log_text)
            if match and 'Registered tunnel connection' in log_text:return process,match.group(0)
            if attempt%15==0:print('Preparing temporary app link…',flush=True)
            time.sleep(1)
        raise RuntimeError('No temporary app link was issued within 60 seconds.')
    except BaseException:
        process.terminate()
        try:process.wait(timeout=10)
        except subprocess.TimeoutExpired:process.kill();process.wait(timeout=5)
        raise
