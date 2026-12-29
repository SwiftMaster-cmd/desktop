import importlib.util,pathlib,unittest,datetime
spec=importlib.util.spec_from_file_location('sync',pathlib.Path(__file__).with_name('sync.py'));s=importlib.util.module_from_spec(spec);spec.loader.exec_module(s)
class Mock:
    def __init__(self,paused=False,change=False):self.calls=[];self.statuses=0;self.paused=paused;self.change=change;self.writes=0
    def desktop(self,action,args=None):
        self.calls.append((action,args));
        if action=='get_onepay_status':
            self.statuses+=1;return {'accountScope':'a'*64,'version':1 if self.change and self.statuses>1 else 0,'enabled':not self.paused,'lastSyncAt':None}
        if action=='publish_onepay_snapshot':
            self.writes+=1
            if self.writes==1:raise s.SyncError('ambiguous network failure')
            return {'version':1}
        raise AssertionError(action)
    def tools(self,server):return {name:{'annotations':{'readOnlyHint':True}} for name in s.SOURCES.values()}
    def call(self,server,tool,args):self.calls.append((tool,args));return {'accounts':[]} if tool=='get_user_accounts' else {'records':[]}
class Tests(unittest.TestCase):
    def test_fixed_reads_no_model_and_identical_publish_retry(self):
        m=Mock();result=s.sync(m,'a'*64);self.assertEqual(result['availableSources'],5)
        writes=[a for name,a in m.calls if name=='publish_onepay_snapshot'];self.assertEqual(writes[0],writes[1]);self.assertEqual(set(name for name,a in m.calls if name.startswith('get_') and name!='get_onepay_status'),set(s.SOURCES.values()))
        trn=next(a for n,a in m.calls if n=='get_banking_transactions');self.assertEqual(trn['limit'],200);self.assertTrue(trn['from_date'].endswith('-01'));self.assertNotIn('next',trn)
    def test_binding_pause_and_concurrent_changes_stop_writes(self):
        for m,binding in [(Mock(),'b'*64),(Mock(change=True),'a'*64)]:
            with self.assertRaises(s.SyncError):s.sync(m,binding)
            self.assertEqual(m.writes,0)
        m=Mock(paused=True);self.assertEqual(s.sync(m,'a'*64)['state'],'paused');self.assertEqual(len(m.calls),1)
    def test_no_credentials_or_full_card_data(self):
        for value in [{'access_token':'secret'},{'details':{'cardNumber':'number'}},{'value':'1234 5678 9012 3456'}]:
            with self.assertRaises(s.SyncError):s.safe_payload(value)
    def test_cadence_and_requested_refresh(self):
        now=datetime.datetime.now(datetime.timezone.utc);status={'enabled':True,'lastSyncAt':now.isoformat()};self.assertFalse(s.due(status,now=now));self.assertTrue(s.due(status,now=now+datetime.timedelta(minutes=15)));status['refreshRequestedAt']=(now+datetime.timedelta(seconds=1)).isoformat();self.assertTrue(s.due(status,now=now));status['enabled']=False;self.assertFalse(s.due(status,force=True))
if __name__=='__main__':unittest.main()
