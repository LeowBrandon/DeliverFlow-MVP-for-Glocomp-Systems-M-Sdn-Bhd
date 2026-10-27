"""Notebook controls for the explicitly enabled temporary public app link."""
import importlib.util
from pathlib import Path


def offer_temporary_link(context):
    import ipywidgets as widgets
    from IPython.display import HTML,display
    display(HTML('<div style="padding:12px;border:1px solid #d7a14b;border-radius:8px">'
        '<b>Alternative: temporary public app link</b><p>Cloudflare will forward the DeliverFlow web app. '
        'Anyone with the URL can reach its sign-in page; reports and actions still require a valid token. '
        'Enable this only for data you are allowed to use through this route. '
        'The models stay private. The link ends when this Colab runtime or tunnel stops.</p></div>'))
    button=widgets.Button(description='Enable temporary public app link',layout=widgets.Layout(width='310px'),button_style='warning')
    result=widgets.Output()
    def load(name):
        spec=importlib.util.spec_from_file_location('deliverflow_access_'+name,Path(context['PROJECT'])/'colab'/f'{name}.py')
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
    def enable(_):
        button.disabled=True
        with result:
            process=None
            try:
                control=context['control'];browser=load('browser')
                existing=context.get('TUNNEL_PROCESS')
                if existing is not None and existing.poll() is None:
                    control.stop_process(existing)
                process,url=load('tunnel').start(context['ROOT'],context.get('APP_PORT',8000))
                for _ in range(2):
                    checked=browser.verify_url(url)
                    if checked.get('ok'):break
                if not checked.get('ok'):
                    raise RuntimeError('The browser could not reach the temporary link: '+checked['reason'])
                # Keep POD link generation on the chosen app URL as well as the portal.
                control.stop_process(context.get('APP_PROCESS'))
                app,ready=control.start_app(context['ROOT'],context['NODE'],context.get('APP_PORT',8000),
                    public_url=url,token_hours=context.get('TOKEN_HOURS',168),project=context['PROJECT'])
                context.update(APP_PROCESS=app,APP_READY=ready,TUNNEL_PROCESS=process,APP_URL=url,
                    APP_BROWSER_VERIFIED=True,APP_PUBLIC_LINK=True,APP_TUNNEL_URL=url)
                print('Temporary app link verified. Use the fresh token below to sign in.')
                context['show_workspace_access']()
                print('To close the temporary link: control.stop_process(TUNNEL_PROCESS).')
            except Exception as error:
                if process is not None:context['control'].stop_process(process)
                print(str(error));button.disabled=False
    button.on_click(enable)
    display(button,result)
    # Keep the widgets/callback alive in this notebook's state.
    context['DELIVERFLOW_LINK_CONTROLS']=(button,result)
