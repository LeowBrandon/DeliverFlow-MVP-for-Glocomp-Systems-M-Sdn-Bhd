"""Check the browser-to-Colab route, rather than inferring it from localhost."""
import json
import uuid


def probe_script(url, nonce, timeout_ms=12000):
    config=json.dumps({'url':url,'nonce':nonce,'timeout':timeout_ms})
    return '''(async () => {
      const config = CONFIG;
      const base = new URL(config.url);
      const target = new URL('/colab/browser-check', base);
      target.searchParams.set('nonce', config.nonce);
      return await new Promise(resolve => {
        const frame = document.createElement('iframe');
        frame.style.display = 'none';
        let timer;
        function finish(result) {
          clearTimeout(timer);
          window.removeEventListener('message', received);
          frame.remove();
          resolve(result);
        }
        function received(event) {
          if (event.source !== frame.contentWindow || event.origin !== base.origin) return;
          if (event.data?.type !== 'deliverflow-browser-ready' || event.data?.nonce !== config.nonce) return;
          finish({ok:true, reason:'verified', url:base.href});
        }
        window.addEventListener('message', received);
        timer = setTimeout(() => finish({ok:false, reason:'browser_route_timeout'}), config.timeout);
        frame.src = target.href;
        document.body.appendChild(frame);
      });
    })()'''.replace('CONFIG',config)


def verify_url(url, output_module=None):
    if not isinstance(url,str) or not url.startswith('https://'):
        return {'ok':False,'reason':'no_https_app_url'}
    if output_module is None:
        from google.colab import output as output_module
    try:
        result=output_module.eval_js(probe_script(url,uuid.uuid4().hex),timeout_sec=20)
        if isinstance(result,dict) and result.get('ok') is True:
            return result
        return {'ok':False,'reason':'browser_route_timeout','url':url}
    except Exception as error:
        # Do not include notebook/RPC payloads in diagnostics; they can contain secrets.
        return {'ok':False,'reason':'browser_rpc_failed','error_type':type(error).__name__}


def verify_colab_link(port=8000, output_module=None):
    if output_module is None:
        from google.colab import output as output_module
    try:
        url=output_module.eval_js(f'google.colab.kernel.proxyPort({int(port)}, {{cache:false}})')
    except Exception as error:
        return {'ok':False,'reason':'no_colab_proxy_url','error_type':type(error).__name__}
    return verify_url(url,output_module)


def verify_current_link(context, output_module=None):
    process=context.get('TUNNEL_PROCESS')
    if context.get('APP_PUBLIC_LINK') and process is not None and process.poll() is None:
        return verify_url(context.get('APP_TUNNEL_URL'),output_module)
    return verify_colab_link(context.get('APP_PORT',8000),output_module)
