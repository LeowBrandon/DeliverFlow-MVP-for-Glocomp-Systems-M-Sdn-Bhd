import unittest
from types import SimpleNamespace

import browser


class BrowserTests(unittest.TestCase):
    def test_local_readiness_does_not_imply_browser_readiness(self):
        calls=[]
        def evaluate(script,**kwargs):
            calls.append(script)
            if 'proxyPort' in script:return 'https://example.colab.dev/'
            return {'ok':False,'reason':'browser_route_timeout'}
        result=browser.verify_colab_link(output_module=SimpleNamespace(eval_js=evaluate))
        self.assertFalse(result['ok'])
        self.assertEqual(result['reason'],'browser_route_timeout')
        self.assertEqual(len(calls),2)

    def test_only_a_completed_browser_handshake_verifies_the_url(self):
        def evaluate(script,**kwargs):
            if 'proxyPort' in script:return 'https://example.colab.dev/'
            return {'ok':True,'reason':'verified','url':'https://example.colab.dev/'}
        result=browser.verify_colab_link(output_module=SimpleNamespace(eval_js=evaluate))
        self.assertTrue(result['ok'])
        self.assertEqual(result['url'],'https://example.colab.dev/')
        self.assertFalse(browser.verify_url('http://public.example')['ok'])


if __name__=='__main__':unittest.main()
