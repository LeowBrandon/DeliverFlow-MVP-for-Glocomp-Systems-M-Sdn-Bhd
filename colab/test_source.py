import base64
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
import venv
import sys
from unittest.mock import patch
import urllib.error
import zipfile
from types import SimpleNamespace

import source
import control


class SourceTests(unittest.TestCase):
    def test_uv_version_accepts_official_build_suffix_but_rejects_other_versions(self):
        for output,expected in [('uv 0.9.7','0.9.7'),('uv 0.9.7 (abc123 2025-11-01)','0.9.7'),('uv 0.9.7 (x86_64-unknown-linux-gnu)','0.9.7'),('uv 0.9.70','0.9.70'),('uv 0.12.23 (x86_64-unknown-linux-gnu)','0.12.23'),('unexpected version',None)]:
            with self.subTest(output=output),patch.object(control.subprocess,'run',return_value=SimpleNamespace(returncode=0,stdout=output,stderr='')):
                self.assertEqual(control.ocr_uv_version('/private/bin/uv')[0],expected)

    def test_uv_uses_absolute_private_binary_despite_a_conflicting_global_install(self):
        with tempfile.TemporaryDirectory() as folder:
            binary=Path(folder)/'runtime/uv-tool/bin/uv';binary.parent.mkdir(parents=True)
            binary.write_text('#!/bin/sh\nprintf "uv 0.9.7 (abc123 2025-11-01)\\n"\n');binary.chmod(0o700)
            global_bin=Path(folder)/'global';global_bin.mkdir();other=global_bin/'uv'
            other.write_text('#!/bin/sh\nprintf "uv 0.12.23\\n"\n');other.chmod(0o700)
            with patch.dict(os.environ,{'PATH':str(global_bin)+os.pathsep+os.environ['PATH']}),patch.object(control,'setup_step',side_effect=AssertionError('Correct private tool must be reused')):
                command,_=control.ocr_uv(folder)
            self.assertEqual(command,[str(binary)])
            diagnostic=json.loads((Path(folder)/'setup-logs/ocr-tool-version.json').read_text())
            self.assertEqual(diagnostic['detected_version'],'0.9.7')

    def test_ocr_python_313_is_not_reused_and_312_is_supported(self):
        with patch.object(control.subprocess,'check_output',return_value='[3,13]'):
            self.assertFalse(control.supported_ocr_python('python'))
        with patch.object(control.subprocess,'check_output',return_value='[3,12]'):
            self.assertTrue(control.supported_ocr_python('python'))
        with tempfile.TemporaryDirectory() as folder:
            managed=Path(folder)/'runtime/ocr-python/cpython-3.12.12-test/bin/python3.12';managed.parent.mkdir(parents=True);managed.touch()
            with patch.object(control,'supported_ocr_python',return_value=True),patch.object(control,'ocr_uv',side_effect=AssertionError('Do not download cached Python')):
                self.assertEqual(control.ocr_interpreter(folder),managed)

    def test_partial_ocr_environment_with_supported_python_but_no_pip_is_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            target=Path(folder)/'ocr-env';venv.EnvBuilder(with_pip=False).create(target)
            self.assertTrue(control.supported_ocr_python(target/'bin/python'))
            self.assertFalse(control.usable_ocr_environment(target))
            # Even a global pip on PYTHONPATH must not make a broken venv appear ready.
            import pip
            with patch.dict(os.environ,{'PYTHONPATH':str(Path(pip.__file__).parents[1])}):
                self.assertFalse(control.usable_ocr_environment(target))

    def test_setup_failure_preserves_the_actual_child_error_in_saved_notebook_output(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaisesRegex(RuntimeError,'ensurepip is unavailable'):
                control.setup_step(folder,'ocr-environment',[sys.executable,'-c','import sys;print("ensurepip is unavailable");sys.exit(1)'])
            self.assertIn('ensurepip is unavailable',(Path(folder)/'setup-logs/ocr-environment.log').read_text())

    def test_unrecognised_directory_is_preserved_before_download_or_cleanup(self):
        with tempfile.TemporaryDirectory() as folder:
            target=Path(folder)/'ocr-env';target.mkdir();file=target/'user-data';file.write_text('preserve')
            with patch.object(control,'ocr_uv',side_effect=AssertionError('No downloads for unknown directory')):
                with self.assertRaisesRegex(RuntimeError,'preserved'):control.install_ocr(folder,folder)
            self.assertEqual(file.read_text(),'preserve')
    def fixture(self):
        data={'backend/package.json':b'{"private":true}', 'frontend/src/App.jsx':b'export default function App(){}'}
        stream=io.BytesIO()
        with zipfile.ZipFile(stream,'w') as archive:
            for name,payload in data.items():archive.writestr('deliverflow/'+name,payload)
        raw=stream.getvalue()
        return data,base64.b64encode(raw).decode(),hashlib.sha256(raw).hexdigest(),{k:hashlib.sha256(v).hexdigest() for k,v in data.items()}

    def test_private_github_fallback_is_the_exact_reviewed_source_and_repeatable(self):
        data,encoded,digest,manifest=self.fixture()
        with tempfile.TemporaryDirectory() as folder,patch.object(source,'github_archive',side_effect=OSError('blocked')) as network:
            project=source.restore_source(folder,'owner/repo','a'*40,encoded,digest,manifest)
            self.assertEqual((project/'frontend/src/App.jsx').read_bytes(),data['frontend/src/App.jsx'])
            source.restore_source(folder,'owner/repo','a'*40,encoded,digest,manifest)
            self.assertEqual(network.call_count,1)
            info=json.loads((Path(folder)/'source-version.json').read_text())
            self.assertEqual(info['commit'],'a'*40)

    def test_changed_user_source_is_preserved_and_bad_snapshot_is_rejected(self):
        _,encoded,digest,manifest=self.fixture()
        with tempfile.TemporaryDirectory() as folder,patch.object(source,'github_archive',side_effect=OSError()):
            project=source.restore_source(folder,'owner/repo','b'*40,encoded,digest,manifest)
            file=project/'frontend/src/App.jsx';file.write_text('// user change')
            with self.assertRaises(RuntimeError):source.restore_source(folder,'owner/repo','b'*40,encoded,digest,manifest)
            self.assertEqual(file.read_text(),'// user change')
        with tempfile.TemporaryDirectory() as folder,patch.object(source,'github_archive',side_effect=OSError()):
            with self.assertRaises(ValueError):source.restore_source(folder,'owner/repo','b'*40,encoded,'0'*64,manifest)

    def test_redirect_strips_github_authorization(self):
        class Opener:
            def __init__(self):self.calls=[]
            def open(self,request,timeout):
                self.calls.append(request)
                if len(self.calls)==1:raise urllib.error.HTTPError(request.full_url,302,'Found',{'Location':'https://codeload.github.com/owner/repo/zip/commit'},None)
                return io.BytesIO(b'archive')
        opener=Opener()
        with patch.dict(os.environ,{'DELIVERFLOW_GITHUB_TOKEN':'private-test-value'}),patch('urllib.request.build_opener',return_value=opener):
            self.assertEqual(source.github_archive('owner/repo','c'*40),b'archive')
        self.assertEqual(opener.calls[0].get_header('Authorization'),'Bearer private-test-value')
        self.assertIsNone(opener.calls[1].get_header('Authorization'))

    def test_backup_includes_database_and_pod_media_without_private_access_file(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)/'runtime';db=root/'workspace/database';db.mkdir(parents=True)
            file=db/'PG_VERSION';file.write_bytes(b'17');os.utime(file,(0,0))
            media=root/'workspace/pod-media';media.mkdir();(media/'example.jpg').write_bytes(b'example')
            (root/'workspace/access-private.json').write_text('private test access')
            name=control.backup_workspace(root)
            with zipfile.ZipFile(name) as archive:
                self.assertIsNone(archive.testzip())
                self.assertEqual(archive.read('database/PG_VERSION'),b'17')
                self.assertEqual(archive.read('pod-media/example.jpg'),b'example')
                self.assertNotIn('access-private.json',str(archive.namelist()))

    def test_renewal_uses_existing_process_and_refuses_older_launchers(self):
        with tempfile.TemporaryDirectory() as temp:
            state=Path(temp)/'workspace';state.mkdir()
            ready=state/'app-ready.json';access=state/'access-private.json'
            ready.write_text('{}');access.write_text(json.dumps({'generation':'old'}))
            sent=[]
            def signal(sig):
                sent.append(sig)
                access.write_text(json.dumps({'generation':'new','expires_hours':168}))
            process=SimpleNamespace(poll=lambda:None,send_signal=signal)
            with self.assertRaisesRegex(RuntimeError,'older app'):
                control.renew_access(temp,process)
            self.assertEqual(sent,[])
            ready.write_text(json.dumps({'can_renew_access':True}))
            self.assertEqual(control.renew_access(temp,process)['expires_hours'],168)
            self.assertEqual(sent,[control.signal.SIGUSR1])


if __name__=='__main__':unittest.main(verbosity=2)
