import copy,http.client,json,pathlib,tempfile,threading,time,unittest,subprocess,shutil
from unittest.mock import patch
from hub import Hub,HubError,check_binding,make_handler,save_config,onepay,immich
from http.server import ThreadingHTTPServer
from install import service_unit
CONFIG={'schemaVersion':1,'accountScope':'a'*64,'financeAccountScope':'b'*64,'hubId':'test-hub-identity-123456','codex':'/bin/false','port':41820,'paused':False}
STATUS={'version':0,'accountScope':'a'*64,'financeAccountScope':'b'*64,'hub':None,'sources':[{'id':'system','name':'System','status':'not-reported','refreshRequest':{'requestId':'observed-system-request'}},{'id':'onepay','name':'OnePay','status':'unavailable','refreshRequest':None}]}
SAMPLE={'cpuPercent':12,'memoryUsed':10,'memoryTotal':100,'diskUsed':10,'diskTotal':100,'uptimeSeconds':1,'batteryPercent':None,'charging':False,'powerOnline':True}
class Mock:
    def __init__(self,*args,**kwargs):self.calls=[];self.disabled=kwargs.get('disabled_servers');self.fail_once=False;self.fail_always=False;self.binding_error=False
    def desktop(self,action,args=None):
        self.calls.append((action,copy.deepcopy(args)))
        if action=='get_data_hub_status':return {**copy.deepcopy(STATUS),'accountScope':'c'*64 if self.binding_error else 'a'*64}
        if self.fail_once:self.fail_once=False;raise onepay.SyncError('ambiguous publication')
        if self.fail_always:raise onepay.SyncError('network failure with private details')
        return {'version':1}
    def close(self):pass
class Tests(unittest.TestCase):
    def test_one_onepay_client_kept_across_syncs_recreated_after_failure_closed_for_login(self):
        # Owner, Dec 28 (~50 re-logins): each renewal rotates OnePay's refresh token, so the same process must keep using it.
        made=[];closed=[]
        class C(Mock):
            def __init__(s,*a,**k):super().__init__(*a,**k);made.append(s)
            def close(s):closed.append(s)
        self.hub.client_factory=C
        def run_sync():
            self.hub.last_onepay_run=-1e9
            with patch('hub.threading.Thread') as T, patch.object(onepay,'sync',lambda *a,**k:None):
                self.hub.start_onepay(None);T.call_args.kwargs['target']()
        run_sync();run_sync()
        self.assertEqual(len(made),1,'second sync reuses the first client');self.assertEqual(closed,[])
        with patch.object(onepay,'sync',side_effect=onepay.SyncError('x')):
            self.hub.last_onepay_run=-1e9
            with patch('hub.threading.Thread') as T:self.hub.start_onepay(None);T.call_args.kwargs['target']()
        self.assertEqual(closed,[made[0]],'a failed sync drops the client');run_sync();self.assertEqual(len(made),2)
        with patch('hub.subprocess.Popen'),patch('hub.threading.Thread'):self.hub.control('authorize','onepay')
        self.assertEqual(closed[-1],made[1],'login closes the live client first');self.assertIsNone(self.hub.onepay_client)
    def setUp(self):self.tmp=tempfile.TemporaryDirectory();self.path=pathlib.Path(self.tmp.name)/'enrollment.json';self.hub=Hub(copy.deepcopy(CONFIG),self.path,client_factory=Mock,collect=lambda previous:(copy.deepcopy(SAMPLE),(1,1)));self.hub.force_onepay=False;self.hub.next_onepay=float('inf')
    def tearDown(self):self.tmp.cleanup()
    def test_binding_changes_stop_all_writes(self):
        self.hub.client=Mock();self.hub.client.binding_error=True
        with self.assertRaises(onepay.SyncError):self.hub.step()
        self.assertEqual(len(self.hub.client.calls),1)
        with self.assertRaises(HubError):check_binding({**STATUS,'hub':{'id':'other-device'}},CONFIG)
    def test_reuse_metrics_native_client_and_same_key_for_unknown_outcome(self):
        self.hub.client=Mock();self.hub.client.fail_once=True;self.hub.step();self.hub.step()
        writes=[a for n,a in self.hub.client.calls if n=='publish_data_hub_report'];self.assertEqual(writes[0],writes[1]);self.assertNotEqual(writes[1]['requestId'],writes[2]['requestId']);self.assertEqual(writes[0]['acknowledgeRefresh']['system'],'observed-system-request');self.assertEqual(self.hub.status()['system']['latest']['cpuPercent'],12)
    def test_pause_is_persisted_and_publishes_health_only(self):
        self.hub.control('pause');self.assertTrue(json.loads(self.path.read_text())['paused']);self.hub.step();write=self.hub.client.calls[-1][1];self.assertEqual(write['reports'],[]);self.assertEqual(write['runtimeState'],'paused')
        with self.assertRaises(HubError):self.hub.control('refresh','onepay')
        self.hub.control('resume');self.assertFalse(self.hub.config['paused']);self.assertEqual(self.path.stat().st_mode&0o777,0o600)
    def test_fixed_controls_and_no_duplicate_onepay_worker(self):
        for action,provider in [('execute','onepay'),('refresh','arbitrary'),('authorize','system')]:
            with self.assertRaises(HubError):self.hub.control(action,provider)
        self.hub.busy=True
        with patch('hub.threading.Thread') as thread:self.hub.start_onepay(None);thread.assert_not_called()
        with self.assertRaises(HubError):self.hub.control('authorize','onepay')
    def test_new_finance_and_hub_requests_trigger_once_without_repeating_pending_work(self):
        sources=copy.deepcopy(STATUS['sources']);sources[1]['financeRefreshRequestedAt']='2026-11-28T02:00:00Z';sources[1]['lastAttemptAt']='2026-11-28T01:00:00Z';sources[1]['refreshRequest']={'requestId':'new-onepay-request'};starts=[]
        def start(request,legacy=None):
            starts.append((request,legacy));self.hub.last_onepay_request=request;self.hub.last_legacy_request=legacy
        self.hub.start_onepay=start
        with patch.dict(STATUS,{'sources':sources}):self.hub.step();self.hub.step()
        self.assertEqual(starts,[('new-onepay-request','2026-11-28T02:00:00Z')])
    def test_installed_unit_passes_real_systemd_validation(self):
        unit=pathlib.Path(self.tmp.name)/'bossmans-data-hub.service';unit.write_text(service_unit(self.path,CONFIG))
        self.assertIn('WorkingDirectory=/',unit.read_text());self.assertNotIn('WorkingDirectory="',unit.read_text())
        if shutil.which('systemd-analyze'):
            result=subprocess.run(['systemd-analyze','--user','verify',str(unit)],capture_output=True,text=True)
            self.assertEqual(result.returncode,0,result.stderr)
    def test_local_api_rejects_dns_rebinding_cors_and_missing_csrf(self):
        server=ThreadingHTTPServer(('127.0.0.1',0),make_handler(self.hub));self.hub.config['port']=server.server_port;threading.Thread(target=server.serve_forever,daemon=True).start();host='127.0.0.1:'+str(server.server_port)
        def request(method,path,headers={},body=None):
            connection=http.client.HTTPConnection('127.0.0.1',server.server_port);connection.request(method,path,body,headers);response=connection.getresponse();value=response.read();connection.close();return response.status,value
        try:
            self.assertEqual(request('GET','/api/status',{'Host':'evil.test'})[0],403);self.assertEqual(request('GET','/api/status',{'Origin':'https://evil.test'})[0],403);self.assertEqual(request('OPTIONS','/api/control')[0],403)
            code,raw=request('GET','/api/status');self.assertEqual(code,200);status=json.loads(raw);self.assertNotIn('accountScope',status);self.assertNotIn('financeAccountScope',status)
            self.assertEqual(request('POST','/api/control',{'Origin':'http://'+host},'{"action":"pause"}')[0],403)
            self.assertEqual(request('POST','/api/immich-key',{'Origin':'http://'+host},'{"apiKey":"synthetic-key"}')[0],403)
            with patch.object(self.hub,'configure_immich',return_value={'accepted':True,'notice':'Saved privately'}) as configure:
                code,raw=request('POST','/api/immich-key',{'Origin':'http://'+host,'X-Hub-CSRF':status['csrf']},'{"apiKey":"synthetic-not-real-key"}')
                self.assertEqual(code,200);configure.assert_called_once_with('synthetic-not-real-key');self.assertNotIn(b'synthetic-not-real-key',raw)
            code,raw=request('POST','/api/control',{'Origin':'http://'+host,'X-Hub-CSRF':status['csrf']},'{"action":"pause"}');self.assertEqual(code,200);self.assertTrue(self.hub.config['paused'])
        finally:server.shutdown();server.server_close()
    def test_photo_requests_reuse_completed_attempt_on_retry_and_pause_blocks_reads(self):
        status={**copy.deepcopy(STATUS),'photoSearchRequests':[{'searchId':'synthetic-search-identity','query':{'text':'sample'},'expiresAt':'2099-01-01T00:00:00Z'}]}
        report={'id':'immich','status':'available','results':[{'searchId':'synthetic-search-identity','status':'succeeded','records':[]}]}
        self.hub.client=Mock();self.hub.client.fail_always=True
        with patch.dict(STATUS,status),patch.object(immich,'collect',return_value=report) as collect:
            with self.assertRaises(onepay.SyncError):self.hub.step()
            self.hub.client.fail_always=False;self.hub.step();self.assertEqual(collect.call_count,1)
            self.assertIsNone(self.hub.photo_report)
            self.hub.control('pause');self.hub.step();self.assertEqual(collect.call_count,1)
        with patch.object(immich,'store_key') as store:
            self.hub.configure_immich('synthetic-key');store.assert_called_once_with(self.hub.immich_path,'synthetic-key',CONFIG['accountScope'])
    def test_failure_is_redacted_and_retry_preserves_the_last_acknowledged_state(self):
        self.hub.client=Mock();self.hub.step();previous=self.hub.status()['firebase']['lastSuccessAt'];self.hub.client.fail_always=True
        with self.assertRaises(onepay.SyncError):self.hub.step()
        self.assertEqual(self.hub.status()['firebase']['lastSuccessAt'],previous)
if __name__=='__main__':unittest.main()
