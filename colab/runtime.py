"""Install and manage the private Colab inference runtime; no benchmark loop."""
from __future__ import annotations
import csv
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
import threading
import time
import urllib.error
import urllib.request
OLLAMA_VERSION = '0.40.11'
OLLAMA_SHA256 = '7bedab90dd122661be78798e9f0edf37fccf0cccf2699d2c58ea1a3afdc04b6d'
NODE_VERSION = '24.19.0'
NODE_SHA256 = '14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647'
BASE_URL = 'http://127.0.0.1:11434'

def sha256_hex(value):
    """Accept either documented digest representation without weakening checks."""
    if not isinstance(value, str):
        raise ValueError('SHA-256 digest must be a string')
    value = value.removeprefix('sha256:')
    if not re.fullmatch('[0-9a-fA-F]{64}', value):
        raise ValueError('Expected exactly 64 SHA-256 hex characters')
    return value.lower()

def api(path, payload=None, method=None, timeout=60, allow_empty=False):
    body = None if payload is None else json.dumps(payload).encode()
    request = urllib.request.Request(BASE_URL + path, data=body, headers={'Content-Type': 'application/json'}, method=method)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read()
        if not raw.strip():
            if allow_empty:
                return {}
            raise ValueError('Expected a JSON response from ' + path)
        return json.loads(raw)

def gpu_snapshot():
    out = subprocess.run(['nvidia-smi', '--query-gpu=name,memory.total,memory.used,memory.free', '--format=csv,noheader,nounits'], text=True, capture_output=True, timeout=15, check=True)
    parts = [p.strip() for p in out.stdout.splitlines()[0].split(',')]
    return dict(name=parts[0], total_mib=int(parts[1]), used_mib=int(parts[2]), free_mib=int(parts[3]))

def available_ram_mib():
    for line in Path('/proc/meminfo').read_text().splitlines():
        if line.startswith('MemAvailable:'):
            return int(line.split()[1]) // 1024
    return None

def verified_download(url, destination, expected_sha256):
    destination = Path(destination)
    partial = destination.with_suffix(destination.suffix + '.part')
    digest = hashlib.sha256()
    try:
        with urllib.request.urlopen(url, timeout=90) as source, partial.open('wb') as target:
            while (chunk := source.read(1024 * 1024)):
                target.write(chunk)
                digest.update(chunk)
        if digest.hexdigest() != expected_sha256:
            raise RuntimeError('Checksum mismatch for ' + url)
        partial.replace(destination)
    finally:
        partial.unlink(missing_ok=True)
    return destination

def install_runtime(root):
    root = Path(root)
    if platform.machine() != 'x86_64':
        raise RuntimeError('This notebook pins x86_64 Linux binaries; use a standard Colab GPU runtime.')
    if shutil.disk_usage(root).free < 8 * 1024 ** 3:
        raise RuntimeError('Less than 8 GiB free before installing the runtime.')
    target = root / 'runtime'
    target.mkdir(exist_ok=True)
    node_root = target / f'node-v{NODE_VERSION}-linux-x64'
    node = node_root / 'bin/node'
    if not node.exists():
        print('Installing checksum-verified Node', NODE_VERSION, flush=True)
        archive = verified_download(f'https://nodejs.org/dist/v{NODE_VERSION}/node-v{NODE_VERSION}-linux-x64.tar.xz', target / 'node.tar.xz', NODE_SHA256)
        with tarfile.open(archive) as stream:
            stream.extractall(target, filter='data')
        archive.unlink()
    if subprocess.check_output([str(node), '--version'], text=True).strip() != 'v' + NODE_VERSION:
        raise RuntimeError('Unexpected Node version in notebook runtime directory')
    ollama_root = target / 'ollama'
    marker = ollama_root / '.verified-archive-sha256'
    ollama = ollama_root / 'bin/ollama'
    if not ollama.exists() or not marker.exists() or marker.read_text().strip() != OLLAMA_SHA256:
        if importlib.util.find_spec('zstandard') is None:
            subprocess.run([os.sys.executable, '-m', 'pip', 'install', '--quiet', 'zstandard==0.25.0'], check=True)
        import zstandard
        print('Installing checksum-verified Ollama', OLLAMA_VERSION, flush=True)
        ollama_root.mkdir(exist_ok=True)
        archive = verified_download(f'https://github.com/ollama/ollama/releases/download/v{OLLAMA_VERSION}/ollama-linux-amd64.tar.zst', target / 'ollama.tar.zst', OLLAMA_SHA256)
        with archive.open('rb') as source:
            with zstandard.ZstdDecompressor().stream_reader(source) as reader:
                with tarfile.open(fileobj=reader, mode='r|') as stream:
                    stream.extractall(ollama_root, filter='data')
        archive.unlink()
        marker.write_text(OLLAMA_SHA256)
    os.environ['PATH'] = str(node.parent) + os.pathsep + os.environ['PATH']
    return (node, ollama)

def start_server(root, ollama):
    root = Path(root)
    try:
        api('/api/version', timeout=2)
    except (OSError, urllib.error.URLError):
        pass
    else:
        raise RuntimeError('Port 11434 already has an Ollama service. Run the notebook cleanup cell first; do not stop unrelated services.')
    env = dict(os.environ, OLLAMA_HOST='127.0.0.1:11434', OLLAMA_MODELS=str(root / 'models'), OLLAMA_NUM_PARALLEL='1', OLLAMA_MAX_LOADED_MODELS='1', OLLAMA_CONTEXT_LENGTH='4096', OLLAMA_KEEP_ALIVE='5m', OLLAMA_NO_CLOUD='1')
    log = (root / 'ollama.log').open('ab')
    process = subprocess.Popen([str(ollama), 'serve'], env=env, stdout=log, stderr=subprocess.STDOUT)
    try:
        for _ in range(120):
            if process.poll() is not None:
                raise RuntimeError('Ollama exited: ' + (root / 'ollama.log').read_text(errors='replace')[-4000:])
            try:
                version = api('/api/version', timeout=2)
                if version.get('version') != OLLAMA_VERSION:
                    raise RuntimeError('Ollama server version does not match the pinned runtime')
                return process
            except (OSError, urllib.error.URLError):
                time.sleep(0.5)
        raise RuntimeError('Ollama startup did not become ready within 60 seconds')
    except BaseException:
        process.terminate()
        process.wait(timeout=30)
        raise
    finally:
        log.close()

def registry_manifest(tag):
    name, version = tag.split(':', 1)
    url = f'https://registry.ollama.ai/v2/library/{name}/manifests/{version}'
    request = urllib.request.Request(url, headers={'Accept': 'application/vnd.docker.distribution.manifest.v2+json'})
    with urllib.request.urlopen(request, timeout=45) as response:
        raw = response.read()
        digest = 'sha256:' + hashlib.sha256(raw).hexdigest()
        header_digest = response.headers.get('Docker-Content-Digest')
        if header_digest and sha256_hex(header_digest) != sha256_hex(digest):
            raise RuntimeError('Registry manifest digest mismatch')
    data = json.loads(raw)
    return dict(url=url, digest=digest, download_bytes=sum((x['size'] for x in data['layers'])) + data.get('config', {}).get('size', 0), manifest=data)

def pull_model(tag):
    request = urllib.request.Request(BASE_URL + '/api/pull', data=json.dumps({'model': tag, 'stream': True}).encode(), headers={'Content-Type': 'application/json'})
    started = time.monotonic()
    last = None
    succeeded = False
    with urllib.request.urlopen(request, timeout=120) as response:
        for raw in response:
            if time.monotonic() - started > 1800:
                raise TimeoutError('Model download exceeded 30 minutes')
            event = json.loads(raw)
            if event.get('error'):
                raise RuntimeError(event['error'])
            status = event.get('status')
            progress = int(event.get('completed', 0) * 10 / event['total']) * 10 if event.get('total') else None
            key = (status, progress)
            if key != last:
                print(tag, status, '' if progress is None else str(progress) + '%', flush=True)
                last = key
            if status == 'success':
                succeeded = True
    if not succeeded:
        raise RuntimeError('Download ended without an Ollama success status')

def unload(tag):
    api('/api/generate', {'model': tag, 'keep_alive': 0}, timeout=180)
    for _ in range(30):
        loaded = api('/api/ps').get('models', [])
        if not any((m.get('name') == tag or m.get('model') == tag for m in loaded)):
            return
        time.sleep(1)
    raise RuntimeError('Model remained resident after unload: ' + tag)
