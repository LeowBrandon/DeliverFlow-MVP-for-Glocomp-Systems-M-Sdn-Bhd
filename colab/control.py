"""Process controls for the interactive DeliverFlow Colab application."""
from pathlib import Path
import json
import os
import shutil
import subprocess
import time
import urllib.error
import urllib.request
import zipfile


def install_project(root, node):
    root = Path(root)
    environment = dict(os.environ, PATH=str(Path(node).parent) + os.pathsep + os.environ['PATH'])
    for component in ['backend', 'frontend']:
        print('Installing ' + component + ' dependencies…', flush=True)
        subprocess.run(['npm', 'ci', '--cache', str(root / 'npm-cache')], cwd=root / 'project' / component,
            env=environment, check=True)
    print('Building the DeliverFlow interface…', flush=True)
    subprocess.run(['npm', 'run', 'build'], cwd=root / 'project/frontend', env=environment, check=True)


def start_app(root, node, port=8000, public_url=None):
    root = Path(root)
    state = root / 'workspace'
    state.mkdir(exist_ok=True, mode=0o700)
    marker = state / 'app-ready.json'
    marker.unlink(missing_ok=True)
    environment = dict(os.environ, PATH=str(Path(node).parent) + os.pathsep + os.environ['PATH'],
        DELIVERFLOW_APP_STATE=str(state), POD_STORAGE_ROOT=str(state / 'pod-media'), DELIVERFLOW_PORT=str(port), OLLAMA_API_URL='http://127.0.0.1:11434')
    if public_url:
        environment['PUBLIC_BASE_URL'] = public_url
    log_path = root / 'app.log'
    with log_path.open('ab') as log:
        process = subprocess.Popen([str(node), 'scripts/colabServer.js'], cwd=root / 'project/backend',
            env=environment, stdout=log, stderr=subprocess.STDOUT)
    try:
        for attempt in range(360):
            if process.poll() is not None:
                raise RuntimeError('DeliverFlow startup failed:\n' + log_path.read_text(errors='replace')[-5000:])
            if marker.exists():
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/colab/ready', timeout=3) as response:
                    if json.load(response).get('ready'):
                        return process, json.loads(marker.read_text())
            if attempt % 15 == 0:
                print('Starting DeliverFlow and preparing Qwen3 8B…', flush=True)
            time.sleep(1)
        raise RuntimeError('DeliverFlow startup exceeded six minutes. Inspect app.log.')
    except BaseException:
        stop_process(process)
        raise


def stop_process(process):
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=30)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=10)


def backup_workspace(root):
    root = Path(root)
    # Call only after stopping the app, so PGlite has closed/flushed its files.
    folder = root / 'workspace/database'
    if not folder.exists():
        raise RuntimeError('There is no workspace database to save')
    archive = root.parent / 'DeliverFlow_Workspace_Backup.zip'
    temporary = archive.with_suffix('.zip.part')
    try:
        # PostgreSQL-WASM can preserve epoch timestamps in its initial files.
        # ZIP's representable dates start in 1980; clamp metadata, not contents.
        with zipfile.ZipFile(temporary, 'w', zipfile.ZIP_DEFLATED, strict_timestamps=False) as output:
            for name in ['database', 'pod-media']:
                tree = root / 'workspace' / name
                if not tree.exists():
                    continue
                output.write(tree, name)
                for path in sorted(tree.rglob('*')):
                    if path.is_symlink():
                        raise RuntimeError('Workspace backup does not follow symbolic links')
                    output.write(path, str(Path(name) / path.relative_to(tree)))
        temporary.replace(archive)
    finally:
        temporary.unlink(missing_ok=True)
    return str(archive)
