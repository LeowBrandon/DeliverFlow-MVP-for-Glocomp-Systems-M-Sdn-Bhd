"""Restore the exact reviewed GitHub source, with an identical bundled fallback."""
from pathlib import Path
import base64
import hashlib
import io
import json
import os
import urllib.error
import urllib.parse
import urllib.request
import zipfile


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def github_archive(repository, commit):
    token = next((os.environ[name] for name in ['DELIVERFLOW_GITHUB_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN'] if os.environ.get(name)), None)
    if not token:
        try:
            from google.colab import userdata
            for name in ['DELIVERFLOW_GITHUB_TOKEN', 'GITHUB_TOKEN']:
                try:
                    token = userdata.get(name)
                except Exception:
                    continue
                if token:
                    break
        except ImportError:
            pass
    url = f'https://api.github.com/repos/{repository}/zipball/{commit}'
    headers = {'Accept': 'application/vnd.github+json', 'User-Agent': 'DeliverFlow-Colab'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    opener = urllib.request.build_opener(NoRedirect)
    for _ in range(5):
        try:
            with opener.open(urllib.request.Request(url, headers=headers), timeout=45) as response:
                raw = response.read(32 * 1024**2 + 1)
                if len(raw) > 32 * 1024**2:
                    raise ValueError('Repository archive is too large')
                return raw
        except urllib.error.HTTPError as error:
            if error.code not in [301, 302, 303, 307, 308]:
                raise
            redirected = urllib.parse.urljoin(url, error.headers['Location'])
            parsed = urllib.parse.urlsplit(redirected)
            if parsed.scheme != 'https' or parsed.hostname not in ['api.github.com', 'github.com', 'codeload.github.com']:
                raise ValueError('Unexpected repository archive redirect')
            url = redirected
            # API authentication is never forwarded to a redirect destination.
            headers = {'User-Agent': 'DeliverFlow-Colab'}
    raise RuntimeError('Too many repository archive redirects')


def restore_source(root, repository, commit, snapshot_b64, snapshot_sha256, manifest):
    root = Path(root)
    project = root / 'project'
    project.mkdir(parents=True, exist_ok=True)
    if manifest and all((project / name).is_file() and hashlib.sha256((project / name).read_bytes()).hexdigest() == expected
                        for name, expected in manifest.items()):
        print(f'Using the verified {repository} source already present ({commit[:12]}).')
        return project
    try:
        raw = github_archive(repository, commit)
        origin = 'GitHub download'
    except Exception:
        raw = base64.b64decode(snapshot_b64)
        if hashlib.sha256(raw).hexdigest() != snapshot_sha256:
            raise ValueError('Bundled repository snapshot checksum mismatch')
        origin = 'bundled snapshot of the same GitHub commit'
    extracted = {}
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        if sum(m.file_size for m in archive.infolist()) > 128 * 1024**2:
            raise ValueError('Repository archive expands beyond the source limit')
        for entry in archive.infolist():
            name = Path(entry.filename)
            if name.is_absolute() or '..' in name.parts or (entry.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError('Unsafe repository archive entry')
            if entry.is_dir() or len(name.parts) < 2:
                continue
            relative = str(Path(*name.parts[1:]))
            if relative not in manifest:
                continue
            payload = archive.read(entry)
            if hashlib.sha256(payload).hexdigest() != manifest[relative]:
                raise ValueError('Repository source checksum mismatch: ' + relative)
            extracted[relative] = payload
    if set(extracted) != set(manifest):
        raise ValueError('Repository source archive is incomplete')
    # Validate all existing files before writing any source or user-owned file.
    for relative, payload in extracted.items():
        destination = project / relative
        if destination.exists() and destination.read_bytes() != payload:
            raise RuntimeError('Existing source differs; preserving it: ' + str(destination))
    for relative, payload in extracted.items():
        destination = project / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(payload)
    (root / 'source-version.json').write_text(json.dumps({'repository': repository, 'commit': commit, 'origin': origin}, indent=2))
    print(f'DeliverFlow source: {repository} @ {commit[:12]} ({origin}).')
    return project
