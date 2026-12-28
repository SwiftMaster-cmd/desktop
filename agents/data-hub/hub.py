#!/usr/bin/env python3
"""Loopback-only source host. Native MCP handles credentials; Firebase is the cross-device path."""
import argparse, datetime, fcntl, importlib.util, json, os, pathlib, secrets, shutil, signal, subprocess, sys, threading, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
ROOT=pathlib.Path(__file__).resolve().parents[2]
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path); value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
onepay=module('onepay_sync',ROOT/'scripts/onepay/sync.py')
immich=module('immich_metadata',ROOT/'agents/data-hub/immich.py')
metrics=module('linux_metrics',ROOT/'agents/linux-reporter.py')
CATALOG=json.loads((ROOT/'src/connection-sources.json').read_text())
SCOPES='oai_mcp_agent,atwork:read,banking-accounts:read,banking-transactions:read,credit-card:read,credit-score:read,identity:read,posloan:read,user:read,offline_access'
SITE='https://bossmans-desktop-v2-swift.violetpetal2.chatgpt.site/?view=connections'
class HubError(Exception):pass
def stamp():return datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z')
def save_config(path,value):
    path=pathlib.Path(path);path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
    temporary=path.with_suffix('.tmp');fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
    with os.fdopen(fd,'w') as f:json.dump(value,f)
    os.replace(temporary,path)
def check_binding(status,config):
    onepay.validate_binding(status,config['accountScope'])
    if status.get('financeAccountScope')!=config['financeAccountScope']:raise HubError('Account binding changed.')
    if status.get('hub') and status['hub']['id']!=config['hubId']:raise HubError('Another laptop owns this account hub.')
class Hub:
    def __init__(self,config,path,client_factory=onepay.Client,collect=metrics.collect):
        self.config=config;self.path=path;self.immich_path=pathlib.Path(path).with_name('immich-key.json');self.next_immich=0;self.photo_report=None;self.client_factory=client_factory;self.onepay_client=None;self.collect=collect
        self.lock=threading.RLock();self.wake=threading.Event();self.stop=threading.Event();self.client=None;self.previous_cpu=None
        self.busy=False;self.force_onepay=True;self.force_system=True;self.onepay_done=None;self.next_onepay=0;self.last_onepay_request=None;self.last_legacy_request=None;self.login_process=None
        self.nonce=secrets.token_urlsafe(32);self.state={'startedAt':stamp(),'firebase':{'state':'starting','lastSuccessAt':None},'sources':[], 'authorization':{'state':'idle'}}
    def status(self):
        with self.lock:
            # Local API exposes metadata and aggregate metrics only, never raw financial data or native errors.
            return json.loads(json.dumps({**self.state,'paused':self.config.get('paused',False),'onepayBusy':self.busy,'localUrl':f"http://127.0.0.1:{self.config['port']}",'siteUrl':SITE,'sources':self.state['sources'],'catalogue':CATALOG}))
    def configure_immich(self,key):
        try:immich.store_key(self.immich_path,key,self.config['accountScope'])
        except immich.ImmichError as e:raise HubError('This key needs asset.read to connect Photos. Other permissions enable the supported organization features.' if e.state=='permission-required' else 'Immich key could not be verified on this laptop. Check the key and local Immich server.') from None
        with self.lock:self.next_immich=0;self.wake.set()
        return {'accepted':True,'notice':'Immich key verified and saved privately on this laptop. Supported features follow its permissions. It is never sent to Firebase.'}
    def control(self,action,source=None):
        with self.lock:
            if action in ('pause','resume'):
                self.config['paused']=action=='pause';save_config(self.path,self.config)
                if action=='resume':self.force_system=True;self.force_onepay=True
            elif action=='refresh':
                if source not in ('system','onepay','immich'):raise HubError('Choose an installed source.')
                if self.config.get('paused'):raise HubError('Resume the local hub before refreshing.')
                if source=='system':self.force_system=True
                elif source=='immich':self.next_immich=0
                else:self.force_onepay=True
            elif action=='disconnect-immich':
                self.immich_path.unlink(missing_ok=True);self.next_immich=0
            elif action=='authorize':
                if source!='onepay':raise HubError('Only native OnePay authorization is supported.')
                if self.busy or self.login_process and self.login_process.poll() is None:raise HubError('Wait for the current OnePay operation to finish.')
                # A user click starts the native private login. The CLI opens the laptop browser and owns its callback.
                # Suppress all output: no authorization URLs, callback codes, provider bodies or credentials in logs.
                self.close_onepay() # the login writes a new sign-in; the old client must not keep renewing the previous one
                self.login_process=subprocess.Popen([self.config['codex'],'-c','mcp_servers.onepay.enabled=true','mcp','login','onepay','--scopes',SCOPES],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                self.state['authorization']={'state':'waiting-for-private-login','startedAt':stamp(),'notice':'Complete the sign-in in the browser opened on this Linux laptop. This is read-only access.'}
                threading.Thread(target=self.wait_login,args=(self.login_process,),daemon=True).start()
            else:raise HubError('Unknown local operation.')
            self.wake.set()
        return {'accepted':True,'notice':'Local control accepted. Refresh requests are attempts, not proof of successful source reads.'}
    def wait_login(self,process):
        try:code=process.wait(timeout=300)
        except subprocess.TimeoutExpired:process.terminate();code=-1
        with self.lock:
            self.state['authorization']={'state':'authorized' if code==0 else 'login-incomplete','completedAt':stamp(),'notice':'Native sign-in completed; checking actual source access next.' if code==0 else 'Private sign-in did not complete. Try again on the Linux laptop.'}
            if code==0:self.force_onepay=True;self.wake.set()
    def close_onepay(self):
        client,self.onepay_client=self.onepay_client,None
        if client:
            try:client.close()
            except Exception:pass
    def start_onepay(self,request,legacy=None):
        with self.lock:
            if self.busy or self.config.get('paused') or self.login_process and self.login_process.poll() is None:return
            if time.monotonic()-getattr(self,'last_onepay_run',-1e9)<60:return # back-to-back checks share one renewal
            self.last_onepay_run=time.monotonic()
            self.busy=True;self.force_onepay=False;self.last_onepay_request=request;self.last_legacy_request=legacy;self.next_onepay=time.monotonic()+900
        def run():
            # One long-lived OnePay client (owner, Dec 28: ~50 re-logins). OnePay hands out a new refresh token on every renewal;
            # a fresh process per sync reloaded the saved one and was killed mid-renewal, so an old token got reused and OnePay
            # revoked the sign-in. Keeping one process means its newest token is always the one used. Recreated only after a failure.
            ok=False
            try:
                if self.onepay_client is None:self.onepay_client=self.client_factory(self.config['codex'])
                client=self.onepay_client
                check_binding(client.desktop('get_data_hub_status'),self.config)
                onepay.sync(client,self.config['financeAccountScope'],force=True);ok=True
            except Exception:self.close_onepay() # Fixed safe status only; provider errors must never reach the local log/API.
            finally:
                with self.lock:
                    self.busy=False;self.onepay_done={'ack':request if ok else None,'completedAt':stamp(),'state':'checked' if ok else 'failed'}
                    self.state['lastOnePayAttempt']={'completedAt':stamp(),'state':'checked' if ok else 'failed','notice':'Read the source status for actual provider availability.' if ok else 'Native OnePay sync could not finish. Check the linked account and local authorization.'}
                self.wake.set()
        threading.Thread(target=run,daemon=True).start()
    def step(self):
        if self.client is None:self.client=self.client_factory(self.config['codex'],disabled_servers=('onepay',))
        current=self.client.desktop('get_data_hub_status',{'includeSystemReport':True});check_binding(current,self.config)
        by_id={s['id']:s for s in current['sources']}
        with self.lock:
            paused=self.config.get('paused',False);done=self.onepay_done
            self.state['sources']=[{k:s.get(k) for k in ('id','name','status','stale','lastSuccessAt','lastAttemptAt','notice','refreshRequest','capabilities')} for s in current['sources']]
            legacy=by_id['onepay'].get('financeRefreshRequestedAt')
            if legacy and by_id['onepay'].get('lastAttemptAt') and legacy<=by_id['onepay']['lastAttemptAt']:legacy=None
            if not paused and (self.force_onepay or time.monotonic()>=self.next_onepay or (by_id['onepay'].get('refreshRequest') or {}).get('requestId') not in (None,self.last_onepay_request) or legacy not in (None,self.last_legacy_request)):
                self.start_onepay((by_id['onepay'].get('refreshRequest') or {}).get('requestId'),legacy)
        reports=[];acks={}
        if not paused:
            report,self.previous_cpu=self.collect(self.previous_cpu);reports.append({'id':'system','collectedAt':stamp(),'report':report})
            if by_id['system'].get('refreshRequest'):acks['system']=by_id['system']['refreshRequest']['requestId']
            # Observing OnePay reads only its existing Firebase metadata. Raw financial snapshots are not copied here.
            reports.append({'id':'onepay'})
            requests=current.get('photoSearchRequests',[])[:2];operations=current.get('photoOperationRequests',[])[:1];receipt_ids=current.get('photoOperationReceiptIds',[])
            refresh=by_id.get('immich',{}).get('refreshRequest')
            if requests or operations or receipt_ids or refresh or time.monotonic()>=self.next_immich:
                if self.photo_report is None:self.photo_report=immich.collect(self.immich_path,self.config['accountScope'],requests,operations=operations,receipt_ids=receipt_ids)
                pending_ids={r['searchId'] for r in requests};pending_ops={r['operationId'] for r in operations}|set(receipt_ids)
                reports.append({**self.photo_report,'results':[r for r in self.photo_report['results'] if r['searchId'] in pending_ids],'operationResults':[r for r in self.photo_report.get('operationResults',[]) if r['operationId'] in pending_ops]})
                if refresh:acks['immich']=refresh['requestId']
            if done and done.get('ack'):acks['onepay']=done['ack']
        args={'expectedVersion':current['version'],'requestId':str(uuid.uuid4()),'accountScope':self.config['accountScope'],'hubId':self.config['hubId'],'runtimeState':'paused' if paused else 'running','localPort':self.config['port'],'reports':reports,'acknowledgeRefresh':acks}
        # Unknown outcomes receive one identical retry (the server checks idempotency before version).
        for attempt in range(2):
            try:result=self.client.desktop('publish_data_hub_report',args);break
            except onepay.SyncError:
                if attempt:raise
        with self.lock:
            if done is self.onepay_done:self.onepay_done=None
            self.force_system=False
            if self.photo_report is not None:self.photo_report=None;self.next_immich=time.monotonic()+900
            self.state['firebase']={'state':'connected','lastSuccessAt':stamp(),'version':result['version'],'notice':'Private Firebase acknowledged this hub report.'}
            if reports:self.state['system']={'latest':{**report,'receivedAt':stamp()},'history':(current.get('systemReport') or {}).get('history',[])}
    def loop(self):
        while not self.stop.is_set():
            self.wake.clear()
            try:self.step()
            except Exception:
                with self.lock:self.state['firebase']={**self.state['firebase'],'state':'unavailable','notice':'Intake failed. Check the linked Desktop account, native Codex login, published Firebase rules and network. Saved data was retained.'}
                if self.client:self.client.close();self.client=None
            self.wake.wait(20)
        if self.client:self.client.close()
        if self.login_process and self.login_process.poll() is None:self.login_process.terminate()

def make_handler(hub):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def reply(self,status,body,kind='application/json'):
            raw=json.dumps(body).encode() if kind=='application/json' else body
            self.send_response(status);self.send_header('Content-Type',kind);self.send_header('Content-Length',str(len(raw)));self.send_header('Cache-Control','no-store');self.send_header('X-Content-Type-Options','nosniff');self.send_header('Referrer-Policy','no-referrer')
            self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
            self.end_headers();self.wfile.write(raw)
        def allowed(self):
            expected=f"127.0.0.1:{hub.config['port']}"
            return self.headers.get('Host')==expected and self.headers.get('Origin') in (None,'http://'+expected) and self.headers.get('Sec-Fetch-Site') not in ('cross-site','same-site')
        def do_GET(self):
            if not self.allowed():return self.reply(403,{'error':'Open the control panel directly at its loopback address.'})
            if self.path=='/api/status':return self.reply(200,{**hub.status(),'csrf':hub.nonce})
            files={'/':('index.html','text/html; charset=utf-8'),'/app.js':('app.js','text/javascript; charset=utf-8'),'/style.css':('style.css','text/css; charset=utf-8')}
            if self.path not in files:return self.reply(404,{'error':'No such local endpoint.'})
            name,kind=files[self.path];return self.reply(200,(ROOT/'agents/data-hub'/name).read_bytes(),kind)
        def do_POST(self):
            if not self.allowed() or self.headers.get('Origin')!=f"http://127.0.0.1:{hub.config['port']}" or self.headers.get('X-Hub-CSRF')!=hub.nonce:return self.reply(403,{'error':'Local origin and CSRF protection required.'})
            if self.path not in ('/api/control','/api/immich-key'):return self.reply(404,{'error':'No such local endpoint.'})
            try:
                size=int(self.headers.get('Content-Length','0'))
                if size<2 or size>1000:raise HubError('Use a bounded local control request.')
                data=json.loads(self.rfile.read(size))
                if self.path=='/api/immich-key':
                    if not isinstance(data,dict) or set(data)!={'apiKey'}:raise HubError('Send only the private Immich key.')
                    return self.reply(200,hub.configure_immich(data['apiKey']))
                if not isinstance(data,dict) or set(data)-{'action','providerId'}:raise HubError('Use a fixed local action and installed provider.')
                return self.reply(200,hub.control(data.get('action'),data.get('providerId')))
            except (ValueError,HubError) as error:return self.reply(409,{'error':str(error) if isinstance(error,HubError) else 'Invalid local control JSON.'})
        def do_OPTIONS(self):self.reply(403,{'error':'Cross-origin access is disabled.'})
    return Handler

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',required=True);parser.add_argument('--setup',action='store_true');parser.add_argument('--codex',default=shutil.which('codex'));parser.add_argument('--port',type=int,default=41820);args=parser.parse_args();path=pathlib.Path(args.config).resolve()
    if args.setup:
        if path.exists():raise HubError('Existing enrollment retained. Inspect it locally before changing accounts.')
        if not args.codex or not 1024<=args.port<=65535:raise HubError('A native Codex CLI and unprivileged port are required.')
        client=onepay.Client(args.codex,disabled_servers=('onepay',))
        try:
            status=client.desktop('get_data_hub_status')
            config={'schemaVersion':1,'accountScope':status['accountScope'],'financeAccountScope':status['financeAccountScope'],'hubId':status['hub']['id'] if status.get('hub') else str(uuid.uuid4()),'codex':str(pathlib.Path(args.codex).resolve()),'port':args.port,'paused':False}
            check_binding(status,config);save_config(path,config)
        finally:client.close()
        print(json.dumps({'state':'enrolled','controlPanel':f'http://127.0.0.1:{args.port}','notice':'Only non-secret account/device bindings are saved locally.'}));return
    config=json.loads(path.read_text())
    if config.get('schemaVersion')!=1 or not 1024<=config.get('port',0)<=65535:raise HubError('Unsupported local enrollment.')
    # One instance per enrolled account/runtime file; no duplicate provider workers.
    with path.with_suffix('.lock').open('w') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise HubError('This hub enrollment is already running.')
        hub=Hub(config,path);server=ThreadingHTTPServer(('127.0.0.1',config['port']),make_handler(hub));server.daemon_threads=True
        threading.Thread(target=hub.loop,daemon=True).start()
        def stop(*_):hub.stop.set();hub.wake.set();threading.Thread(target=server.shutdown,daemon=True).start()
        signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
        print(json.dumps({'state':'listening','controlPanel':f"http://127.0.0.1:{config['port']}"}),flush=True)
        try:server.serve_forever(poll_interval=.5)
        finally:
            hub.stop.set();hub.wake.set();server.server_close()
            deadline=time.monotonic()+30 # let a running sync finish its renewal before the client goes away
            while hub.busy and time.monotonic()<deadline:time.sleep(.2)
            hub.close_onepay()
if __name__=='__main__':
    try:main()
    except Exception as error:
        print(json.dumps({'state':'stopped','notice':str(error) if isinstance(error,HubError) else 'Local hub failed. Check enrollment, native login and port availability.'}),file=sys.stderr);sys.exit(1)
