import importlib.util, os, pathlib, sys, tempfile, unittest
spec=importlib.util.spec_from_file_location('onepay_sync',pathlib.Path(__file__).with_name('sync.py'));sync=importlib.util.module_from_spec(spec);spec.loader.exec_module(sync)

class SingleOwner(unittest.TestCase):
    def setUp(self):
        self.dir=tempfile.mkdtemp();sync.LOCK_PATH=os.path.join(self.dir,'onepay.lock');sync.LOCK_WAIT=0.6
        self.fake=os.path.join(self.dir,'codex');self.args=os.path.join(self.dir,'args')
        reply='import json,sys\nfor l in sys.stdin:\n m=json.loads(l)\n if "id" in m:print(json.dumps({"id":m["id"],"result":{"thread":{"id":"t"}}}),flush=True)\n'
        open(os.path.join(self.dir,'reply.py'),'w').write(reply)
        open(self.fake,'w').write(f'#!/bin/sh\necho "$@" >> {self.args}\nexec python3 -I {self.dir}/reply.py\n');os.chmod(self.fake,0o755)
    def test_only_one_onepay_client_at_a_time_and_it_enables_onepay(self):
        a=sync.Client(self.fake)
        with self.assertRaises(sync.SyncError):sync.Client(self.fake)  # a second check waits, never renews in parallel
        a.close();b=sync.Client(self.fake);b.close()  # free again once the first finishes
        lines=open(self.args).read().splitlines()
        self.assertTrue(all('mcp_servers.onepay.enabled=true' in l for l in lines))
    def test_desktop_client_with_onepay_disabled_still_says_so(self):
        c=sync.Client(self.fake,disabled_servers=('onepay',));c.close()
        self.assertIn('mcp_servers.onepay.enabled=false',open(self.args).read())

    def test_long_lived_desktop_client_does_not_block_onepay_checks(self):
        # The hub keeps a OnePay-disabled client open forever; it must not hold the OnePay lock.
        hub=sync.Client(self.fake,disabled_servers=('onepay',))
        try:c=sync.Client(self.fake);c.close()
        finally:hub.close()

if __name__=='__main__':unittest.main()
