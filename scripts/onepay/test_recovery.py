import importlib.util,pathlib,unittest
spec=importlib.util.spec_from_file_location('sync',pathlib.Path(__file__).with_name('sync.py'));s=importlib.util.module_from_spec(spec);spec.loader.exec_module(s)
class Mock:
    def __init__(self,reason=None,unsafe=False):self.reason=reason;self.unsafe=unsafe;self.calls=[];self.source_calls=0;self.args=None
    def desktop(self,action,args=None):
        self.calls.append(action)
        if action=='get_onepay_status':return {'accountScope':'a'*64,'enabled':True,'version':3,'lastSyncAt':None}
        if action=='publish_onepay_snapshot':self.args=args;return {'version':4}
        raise AssertionError(action)
    def tools(self,server):
        if self.reason:raise s.ProviderUnavailable(self.reason)
        return {tool:{'annotations':{'readOnlyHint':not self.unsafe}} for tool in s.SOURCES.values()}
    def call(self,server,tool,args):self.source_calls+=1;return {'records':[]}
class Tests(unittest.TestCase):
    def test_auth_failure_is_saved_without_provider_reads_or_credentials(self):
        m=Mock('reauthorize');result=s.sync(m,'a'*64);self.assertEqual(result['availableSources'],0);self.assertEqual(m.source_calls,0);self.assertEqual(len(m.args['sources']),5);self.assertTrue(all(r=={'id':r['id'],'status':'unavailable','reason':'reauthorize'} for r in m.args['sources']))
    def test_unsafe_catalogue_never_executes_provider_calls(self):
        m=Mock(unsafe=True);s.sync(m,'a'*64);self.assertEqual(m.source_calls,0);self.assertTrue(all(r['reason']=='schema-changed' for r in m.args['sources']))
    def test_restored_safe_catalogue_can_publish_fresh_data(self):
        m=Mock();s.sync(m,'a'*64);self.assertEqual(m.source_calls,5);self.assertTrue(all(r['status']=='available' and 'reason' not in r for r in m.args['sources']))
    def test_startup_error_classification_does_not_publish_raw_error_text(self):
        class Fake(s.Client):
            def __init__(self,error):self.thread='synthetic';self.error=error
            def rpc(self,*args):return {'data':[{'name':'onepay','runtimeStatus':'failed','toolsError':self.error,'tools':{}}]}
        for error,expected in [('MCP startup failed: OAuth token refresh failed: Failed to parse server response','reauthorize'),('Unavailable gateway','provider-unavailable')]:
            with self.assertRaises(s.ProviderUnavailable) as raised:Fake(error).tools('onepay')
            self.assertEqual(raised.exception.reason,expected);self.assertNotIn(error,str(raised.exception))
if __name__=='__main__':unittest.main()
