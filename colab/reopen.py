"""Paste/run this cell in the original Colab notebook to diagnose an app 404.

It checks the local backend and frontend, obtains the current Colab proxy URL,
and offers the embedded app view. It does not restart processes or change data.
"""
import html
import json
import urllib.error
import urllib.request
from google.colab import output
from IPython.display import HTML, display

port = globals().get('APP_PORT', 8000)
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
try:
    with opener.open(f'http://127.0.0.1:{port}/colab/ready', timeout=5) as response:
        ready = json.load(response)
    if not isinstance(ready, dict) or ready.get('ready') is not True or ready.get('workspace') != 'Colab':
        raise RuntimeError('This port is not serving the DeliverFlow Colab app.')
except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
    raise RuntimeError('DeliverFlow is not reachable in this runtime. Reconnect the original notebook and rerun Start DeliverFlow and open the app. If its workspace files are gone, use Run all and restore a saved backup. Do not keep using the old browser URL.') from error

try:
    with opener.open(f'http://127.0.0.1:{port}/', timeout=5) as response:
        page = response.read(512 * 1024).lower()
        if response.headers.get_content_type() != 'text/html' or b'<html' not in page or b'id="root"' not in page:
            raise ValueError('Expected the DeliverFlow frontend')
except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
    raise RuntimeError('The DeliverFlow backend responds, but the webpage is unavailable. Rerun the install/build cell and then the app-start cell. Keep your existing workspace files.') from error

APP_URL = output.eval_js(f'google.colab.kernel.proxyPort({port})')
display(HTML('<p>DeliverFlow responds inside this runtime. '
    '<a target="_blank" rel="noopener" href="' + html.escape(APP_URL, quote=True) + '">Open current DeliverFlow link</a></p>'))
print('If the new tab still returns 404, try the embedded app below while signed into the same Google account as this notebook. This check does not verify the external Colab proxy.')
output.serve_kernel_port_as_iframe(port, height=1000)
