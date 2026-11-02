"""Process controls for the interactive DeliverFlow Colab application."""
from pathlib import Path
import json
import re
import os
import shutil
import signal
import sys
import subprocess
import time
import urllib.error
import urllib.request
import zipfile


def app_health(port=8000):
    """Check both the local DeliverFlow backend and its built webpage."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f'http://127.0.0.1:{port}/colab/ready', timeout=5) as response:
            ready = json.load(response)
        if not isinstance(ready, dict) or ready.get('ready') is not True or ready.get('workspace') != 'Colab':
            return {'ready': False, 'reason': 'wrong_service', 'message': 'This port is not serving the DeliverFlow Colab app.'}
    except urllib.error.HTTPError as error:
        return {'ready': False, 'reason': 'wrong_service', 'message': f'DeliverFlow readiness returned HTTP {error.code}.'}
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return {'ready': False, 'reason': 'unreachable', 'message': 'The local DeliverFlow app is not reachable. Rerun the app-start cell in this runtime.'}
    try:
        with opener.open(f'http://127.0.0.1:{port}/', timeout=5) as response:
            content_type = response.headers.get_content_type()
            page = response.read(512 * 1024).lower()
        if content_type != 'text/html' or b'<html' not in page or b'id="root"' not in page:
            raise ValueError('The frontend HTML is unavailable')
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return {'ready': False, 'reason': 'frontend_unavailable', 'message': 'The backend responds, but the webpage is unavailable. Rerun the install/build cell, then the app-start cell.'}
    return {'ready': True, 'reason': 'healthy', 'message': 'DeliverFlow backend and webpage respond locally. Open the current Colab link or embedded view.'}


def install_project(root, node, project=None):
    root = Path(root)
    project = Path(project) if project is not None else root / 'project'
    environment = dict(os.environ, PATH=str(Path(node).parent) + os.pathsep + os.environ['PATH'])
    for component in ['backend', 'frontend']:
        print('Installing ' + component + ' dependencies…', flush=True)
        subprocess.run(['npm', 'ci', '--cache', str(root / 'npm-cache')], cwd=project / component,
            env=environment, check=True)
    print('Building the DeliverFlow interface…', flush=True)
    subprocess.run(['npm', 'run', 'build'], cwd=project / 'frontend', env=environment, check=True)
    install_ocr(root, project)
    verify_installation(root,node,project)


def verify_installation(root,node,project):
    root,project=Path(root),Path(project)
    index=project/'frontend/dist/index.html'
    if not index.is_file() or 'id="root"' not in index.read_text():raise RuntimeError('The frontend build did not produce the DeliverFlow page')
    setup_step(root,'backend-syntax-check',[str(node),'--check',str(project/'backend/scripts/colabServer.js')])
    environment=dict(os.environ,PYTHONNOUSERSITE='1');environment.pop('PYTHONPATH',None)
    setup_step(root,'ocr-inference-check',[str(root/'ocr-env/bin/python'),str(project/'ocr/selfcheck.py'),'--models',str(root/'ocr-models'),'--output',str(root/'setup-checks/ocr.json')],environment)
    evidence={'passed':True,'frontend_built':True,'backend_syntax_checked':True,'both_ocr_readers_executed':True,
      'ocr':json.loads((root/'setup-checks/ocr.json').read_text()),'gpu_insight_models':'Not checked by installation; checked in the following model-start and app cells.'}
    (root/'setup-checks/installation.json').write_text(json.dumps(evidence,indent=2))
    print('SETUP CHECKS PASSED: frontend build, backend syntax and real inference with both OCR readers.',flush=True)


def install_ocr(root, project):
    root,project=Path(root),Path(project)
    folder=root/'ocr-env';python=folder/'bin/python'
    if folder.is_symlink():raise RuntimeError('OCR environment must not be a symbolic link')
    if not usable_ocr_environment(folder):
        if folder.exists() and (not folder.is_dir() or (any(folder.iterdir()) and not (folder/'pyvenv.cfg').is_file())):
            raise RuntimeError('OCR environment directory contains unrecognised files; it was preserved.')
        command,environment=ocr_uv(root)
        interpreter=ocr_interpreter(root,uv=(command,environment))
        if folder.exists():
            # A failed `python -m venv` can leave a supported executable without pip.
            # Only replace a recognisable virtual environment or an empty directory.
            print('Rebuilding the incomplete OCR environment. Workspace records and model files are retained.',flush=True)
            shutil.rmtree(folder)
        setup_step(root,'ocr-environment',command+['venv','--python',str(interpreter),'--seed',str(folder)],environment)
        if not usable_ocr_environment(folder):raise RuntimeError('OCR environment was created without working isolated pip; inspect setup-logs/ocr-environment.log')
    print('Installing private CPU form readers (no LLM model downloads)…',flush=True)
    environment=dict(os.environ,PIP_CACHE_DIR=str(root/'pip-cache'))
    setup_step(root,'ocr-dependencies',[str(python),'-I','-m','pip','install','-r',str(project/'ocr/requirements.txt')],environment)
    setup_step(root,'ocr-models',[str(python),'-I',str(project/'ocr/setup_models.py'),'--destination',str(root/'ocr-models'),'--try-hf'],environment)
    setup_step(root,'ocr-import-check',[str(python),'-I','-c','import rapidocr_onnxruntime,onnxruntime,fitz,PIL; print("Both OCR readers can be imported")'],environment)
    print('OCR environment, dependencies and verified model artifacts are ready.',flush=True)


def setup_step(root,name,command,environment=None):
    """Capture child output so a saved Colab error includes the actual failure."""
    logs=Path(root)/'setup-logs';logs.mkdir(parents=True,exist_ok=True,mode=0o700)
    path=logs/(name+'.log')
    with path.open('w') as stream:
        path.chmod(0o600)
        result=subprocess.run(command,env=environment,stdout=stream,stderr=subprocess.STDOUT)
    if result.returncode:
        tail=path.read_text(errors='replace')[-8000:]
        raise RuntimeError(f'{name} failed (exit {result.returncode}). Full log: {path}\n{tail}')


def usable_ocr_environment(folder):
    folder=Path(folder)
    if folder.is_symlink() or not (folder/'pyvenv.cfg').is_file():return False
    script='import sys,pip,ssl; from pathlib import Path; assert sys.version_info[0]==3 and 10<=sys.version_info[1]<=12; assert sys.prefix!=sys.base_prefix; assert Path(pip.__file__).resolve().is_relative_to(Path(sys.prefix).resolve())'
    try:
        return subprocess.run([str(folder/'bin/python'),'-I','-c',script],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15).returncode==0
    except (OSError,subprocess.SubprocessError):return False


def supported_ocr_python(executable):
    try:
        version=json.loads(subprocess.check_output([str(executable),'-c','import sys,json;print(json.dumps(list(sys.version_info[:2])))'],text=True,timeout=10))
        return version[0]==3 and 10<=version[1]<=12
    except (OSError,subprocess.SubprocessError,ValueError,IndexError):return False


def ocr_uv(root):
    """Private environment creator and pip seeder; does not use system ensurepip."""
    root=Path(root)
    tool=root/'runtime/uv-tool';tool.mkdir(parents=True,exist_ok=True)
    env=dict(os.environ,UV_PYTHON_INSTALL_DIR=str(root/'runtime/ocr-python'),UV_CACHE_DIR=str(root/'uv-cache'),UV_NATIVE_TLS='true',UV_PYTHON_DOWNLOADS='manual')
    # `python -m uv` can choose a binary from the kernel's scripts directory
    # before the adjacent --target directory, even when PYTHONPATH points here.
    executable=tool/'bin/uv';command=[str(executable)]
    version,observed=ocr_uv_version(executable,env)
    if version!='0.9.7':
        print('Installing the private OCR environment tool…',flush=True)
        setup_step(root,'ocr-environment-tool',[sys.executable,'-m','pip','install','--cache-dir',str(root/'pip-cache'),'--upgrade','--target',str(tool),'uv==0.9.7'])
        version,observed=ocr_uv_version(executable,env)
    logs=root/'setup-logs';logs.mkdir(parents=True,exist_ok=True,mode=0o700)
    diagnostic=logs/'ocr-tool-version.json'
    diagnostic.write_text(json.dumps({'executable':str(executable),'expected_version':'0.9.7','detected_version':version,'version_output':observed},indent=2));diagnostic.chmod(0o600)
    if version!='0.9.7':
        raise RuntimeError(f'Private OCR tool check failed: expected uv 0.9.7 at {executable}; observed {observed!r}. Diagnostic: {diagnostic}')
    print('Private OCR tool verified: '+observed,flush=True)
    return command,env


def ocr_uv_version(executable,environment=None):
    try:
        result=subprocess.run([str(executable),'--version'],env=environment,text=True,capture_output=True,timeout=10)
        observed=(result.stdout or result.stderr).strip()
        # Official builds can append a target or commit/date in parentheses.
        match=re.fullmatch(r'uv\s+(\d+\.\d+\.\d+)(?:\s+\([^\r\n]*\))?',observed)
        return (match.group(1) if result.returncode==0 and match else None),observed
    except (OSError,subprocess.SubprocessError) as error:return None,type(error).__name__+': '+str(error)


def ocr_interpreter(root,uv=None):
    """Use complete private CPython, independent of Colab's system venv packages."""
    root=Path(root)
    for executable in (root/'runtime/ocr-python').glob('cpython-3.12.12-*/bin/python3.12'):
        if supported_ocr_python(executable):return executable
    print('Preparing private CPython 3.12 for OCR (the notebook kernel stays unchanged)…',flush=True)
    command,env=uv if uv is not None else ocr_uv(root)
    setup_step(root,'ocr-python',command+['python','install','--no-bin','3.12.12'],env)
    executable=subprocess.check_output(command+['python','find','--managed-python','3.12.12'],text=True,env=env,timeout=15).strip()
    if not supported_ocr_python(executable):raise RuntimeError('Could not prepare supported OCR Python 3.12')
    return executable


def start_app(root, node, port=8000, public_url=None, token_hours=168, project=None):
    if isinstance(token_hours, bool) or not isinstance(token_hours, int) or not 1 <= token_hours <= 720:
        raise ValueError('Colab token lifetime must be a whole number from 1 to 720 hours')
    root = Path(root)
    project = Path(project) if project is not None else root / 'project'
    state = root / 'workspace'
    state.mkdir(exist_ok=True, mode=0o700)
    marker = state / 'app-ready.json'
    marker.unlink(missing_ok=True)
    environment = dict(os.environ, PATH=str(Path(node).parent) + os.pathsep + os.environ['PATH'],
        DELIVERFLOW_APP_STATE=str(state), POD_STORAGE_ROOT=str(state / 'pod-media'), DELIVERFLOW_PORT=str(port),
        DELIVERFLOW_COLAB_TOKEN_HOURS=str(token_hours), DELIVERFLOW_COLAB_LISTEN_HOST='0.0.0.0',
        OLLAMA_API_URL='http://127.0.0.1:11434',OCR_PYTHON=str(root/'ocr-env/bin/python'),
        OCR_MODEL_ROOT=str(root/'ocr-models'),DOCUMENT_STORAGE_ROOT=str(state/'scanned-documents'))
    version=project.parent/'source-version.json'
    if version.exists():environment['DELIVERFLOW_SOURCE_COMMIT']=json.loads(version.read_text())['commit']
    manifests=root/'model-manifests.json'
    if manifests.exists():
        models=json.loads(manifests.read_text())
        for tag,prefix in [('gemma4:12b','AI_GEMMA4_12B'),('qwen3:4b','AI_QWEN3_4B'),('qwen3:8b','AI_QWEN3_8B')]:
            digest=models.get(tag,{}).get('digest','').removeprefix('sha256:')
            if len(digest)==64:environment[prefix+'_REVISION']=digest
    if public_url:
        environment['PUBLIC_BASE_URL'] = public_url
    log_path = root / 'app.log'
    with log_path.open('ab') as log:
        process = subprocess.Popen([str(node), 'scripts/colabServer.js'], cwd=project / 'backend',
            env=environment, stdout=log, stderr=subprocess.STDOUT)
    try:
        for attempt in range(360):
            if process.poll() is not None:
                raise RuntimeError('DeliverFlow startup failed:\n' + log_path.read_text(errors='replace')[-5000:])
            if marker.exists():
                health = app_health(port)
                if health['ready']:
                    return process, json.loads(marker.read_text())
                if health['reason'] != 'unreachable':
                    raise RuntimeError(health['message'])
            if attempt % 15 == 0:
                print('Starting DeliverFlow and preparing Qwen3 8B…', flush=True)
            time.sleep(1)
        raise RuntimeError('DeliverFlow startup exceeded six minutes. Inspect app.log.')
    except BaseException:
        stop_process(process)
        raise


def renew_access(root, process):
    """Rotate workspace credentials through the running app, without reopening PGlite."""
    if process is None or process.poll() is not None:
        raise RuntimeError('Start DeliverFlow before renewing its workspace tokens.')
    state = Path(root) / 'workspace'
    ready = json.loads((state / 'app-ready.json').read_text())
    # Older launchers do not handle SIGUSR1; never signal them.
    if not ready.get('can_renew_access'):
        raise RuntimeError('This older app needs the updated notebook before token renewal is available.')
    access_file = state / 'access-private.json'
    previous = json.loads(access_file.read_text()).get('generation')
    process.send_signal(signal.SIGUSR1)
    for _ in range(300):
        if process.poll() is not None:
            raise RuntimeError('DeliverFlow stopped while renewing workspace tokens.')
        access = json.loads(access_file.read_text())
        if access.get('generation') and access['generation'] != previous:
            return access
        time.sleep(0.1)
    raise RuntimeError('Token renewal did not finish within 30 seconds. Inspect app.log.')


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
            for name in ['database', 'pod-media', 'scanned-documents']:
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
