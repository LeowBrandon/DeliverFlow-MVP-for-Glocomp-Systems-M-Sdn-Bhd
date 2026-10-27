import contextlib
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import Mock,patch

import access
import tunnel


class AccessTests(unittest.TestCase):
    def fixture(self,verified):
        old=SimpleNamespace(name='old-app')
        app=SimpleNamespace(name='new-app')
        process=SimpleNamespace(name='tunnel')
        control=SimpleNamespace(stop_process=Mock(),start_app=Mock(return_value=(app,{'ready':True})))
        context={'PROJECT':'/project','ROOT':'/runtime','NODE':'/node','APP_PROCESS':old,
            'APP_PORT':8000,'TOKEN_HOURS':168,'control':control,'show_workspace_access':Mock()}
        start=Mock(return_value=(process,'https://demo.trycloudflare.com'))
        modules={'browser':SimpleNamespace(verify_url=Mock(return_value={'ok':verified,'reason':'verified' if verified else 'browser_route_timeout'})),
            'tunnel':SimpleNamespace(start=start)}
        class Button:
            def __init__(self,**kwargs):self.disabled=False
            def on_click(self,callback):self.click=callback
        widgets=SimpleNamespace(Button=Button,Output=lambda:contextlib.nullcontext(),Layout=lambda **kwargs:kwargs)
        display=SimpleNamespace(HTML=lambda text:text,display=Mock())
        def spec(name,path):return SimpleNamespace(name=name,loader=SimpleNamespace(exec_module=lambda module:None))
        return context,old,app,process,start,modules,widgets,display,spec

    def test_public_link_requires_button_click_and_configures_the_app_url(self):
        context,old,app,process,start,modules,widgets,display,spec=self.fixture(True)
        with patch.dict(sys.modules,{'ipywidgets':widgets,'IPython.display':display}), \
             patch('importlib.util.spec_from_file_location',side_effect=spec), \
             patch('importlib.util.module_from_spec',side_effect=lambda s:modules[s.name.rsplit('_',1)[1]]):
            access.offer_temporary_link(context)
            start.assert_not_called();context['control'].start_app.assert_not_called()
            context['DELIVERFLOW_LINK_CONTROLS'][0].click(None)
        self.assertIs(context['APP_PROCESS'],app)
        self.assertIs(context['TUNNEL_PROCESS'],process)
        self.assertEqual(context['APP_URL'],'https://demo.trycloudflare.com')
        self.assertTrue(context['APP_BROWSER_VERIFIED'])
        context['control'].start_app.assert_called_once_with('/runtime','/node',8000,
            public_url='https://demo.trycloudflare.com',token_hours=168,project='/project')
        context['show_workspace_access'].assert_called_once()

    def test_unreachable_tunnel_is_stopped_without_restarting_the_app(self):
        context,old,app,process,start,modules,widgets,display,spec=self.fixture(False)
        with patch.dict(sys.modules,{'ipywidgets':widgets,'IPython.display':display}), \
             patch('importlib.util.spec_from_file_location',side_effect=spec), \
             patch('importlib.util.module_from_spec',side_effect=lambda s:modules[s.name.rsplit('_',1)[1]]):
            access.offer_temporary_link(context)
            context['DELIVERFLOW_LINK_CONTROLS'][0].click(None)
        self.assertIs(context['APP_PROCESS'],old)
        context['control'].start_app.assert_not_called()
        context['control'].stop_process.assert_called_once_with(process)

    def test_inference_port_cannot_be_tunnelled(self):
        for port in [11434,0,80,True,65536]:
            with self.assertRaises(ValueError):tunnel.start('/unused',port)


if __name__=='__main__':unittest.main()
