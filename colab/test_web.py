"""Distinguish missing app pages from backend readiness and Colab proxy failures."""
import http.server
import json
import threading
import unittest

import control


class WebTests(unittest.TestCase):
    def test_health_checks_the_page_even_when_the_backend_is_ready(self):
        state={'frontend_status':404,'frontend_type':'application/json','frontend_body':b'{"error":"Endpoint not found"}',
            'ready':{'ready':True,'workspace':'Colab'}}
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path=='/colab/ready':
                    self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
                    self.wfile.write(json.dumps(state['ready']).encode())
                else:
                    self.send_response(state['frontend_status']);self.send_header('Content-Type',state['frontend_type']);self.end_headers()
                    self.wfile.write(state['frontend_body'])
            def log_message(self,*args):pass
        server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        port=server.server_port
        try:
            self.assertEqual(control.app_health(port)['reason'],'frontend_unavailable')
            state['frontend_status']=200
            self.assertEqual(control.app_health(port)['reason'],'frontend_unavailable')
            state.update(frontend_type='text/html',frontend_body=b'<!doctype html><html><div id="root"></div></html>')
            self.assertTrue(control.app_health(port)['ready'])
            state['ready']={'ready':True,'workspace':'Another app'}
            self.assertEqual(control.app_health(port)['reason'],'wrong_service')
            state['ready']=[]
            self.assertEqual(control.app_health(port)['reason'],'wrong_service')
        finally:
            server.shutdown();server.server_close();thread.join()
        self.assertEqual(control.app_health(port)['reason'],'unreachable')


if __name__=='__main__':unittest.main()
