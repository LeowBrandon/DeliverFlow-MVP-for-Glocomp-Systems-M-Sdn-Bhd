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

import importlib.util
from pathlib import Path
def link_helper(name):
    spec=importlib.util.spec_from_file_location('deliverflow_reopen_'+name,Path(PROJECT)/'colab'/f'{name}.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module

browser_result=link_helper('browser').verify_current_link(globals())
APP_BROWSER_VERIFIED=browser_result.get('ok') is True
if APP_BROWSER_VERIFIED:
    APP_URL=browser_result['url']
    display(HTML('<p>Browser connection verified. <a target="_blank" rel="noopener" href="'
        +html.escape(APP_URL,quote=True)+'">Open DeliverFlow</a></p>'))
    output.serve_kernel_port_as_iframe(port,height=1000)
else:
    print('Local app checks passed, but the browser route failed: '+browser_result['reason'])
    if 'show_workspace_access' in globals():
        link_helper('access').offer_temporary_link(globals())
    else:
        print('Run the current app-start or repair cell to enable the alternate app-link control.')
