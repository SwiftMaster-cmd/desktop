#!/usr/bin/env python3
"""Read-only native MCP sync. No model turns, OAuth token handling or plaintext data files."""
import argparse, datetime, fcntl, json, os, pathlib, queue, re, shutil, subprocess, sys, threading, time, uuid
SOURCES = {'accounts':'get_user_accounts','transactions':'get_banking_transactions','credit':'get_credit_card_summary','payLater':'get_pay_later_summary','earnings':'get_atwork_earnings'}
class SyncError(Exception): pass
class ProviderUnavailable(SyncError):
    def __init__(self,reason):self.reason=reason;super().__init__('OnePay source is unavailable; a safe failure receipt will be published.')
LOCK_PATH=os.path.join(os.path.expanduser("~"),".codex","mcp-oauth-locks","desktop-onepay.lock")
LOCK_WAIT=120
class Client:
    def __init__(self, codex, disabled_servers=()):
        # Per-process overrides only; never rewrite saved MCP configuration.
        if any(server != "onepay" for server in disabled_servers):raise SyncError("Unsupported transient MCP override.")
        # OnePay is off in the shared Codex config so ordinary Codex chats never renew its sign-in; only this client turns it on.
        # One OnePay client at a time across processes: two renewals racing on a rotating refresh token make OnePay revoke the sign-in.
        # Only a client that turns OnePay on takes the lock; the hub's long-lived OnePay-off client must not hold it.
        self.lock_file=None
        if "onepay" not in disabled_servers:
            self.lock_file=open(LOCK_PATH,"a");deadline=time.monotonic()+LOCK_WAIT
        while self.lock_file:
            try:fcntl.flock(self.lock_file,fcntl.LOCK_EX|fcntl.LOCK_NB);break
            except OSError:
                if time.monotonic()>deadline:self.lock_file.close();raise SyncError("busy")
                time.sleep(0.5)
        toggle=[part for server in disabled_servers for part in ("-c", "mcp_servers."+server+".enabled=false")] or ["-c","mcp_servers.onepay.enabled=true"]
        command=[codex]+toggle+["app-server","--listen","stdio://"]
        self.process=subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1)
        self.messages=queue.Queue();self.identifier=0
        def reader():
            for line in self.process.stdout:
                try:self.messages.put(json.loads(line))
                except ValueError:pass
            self.messages.put(None)
        threading.Thread(target=reader,daemon=True).start()
        try:
            self.rpc('initialize',{'clientInfo':{'name':'desktop_onepay_sync','title':'Desktop read-only OnePay sync','version':'1.0.0'},'capabilities':{'experimentalApi':True}})
            self.send({'method':'initialized','params':{}})
            self.thread=self.rpc('thread/start',{'ephemeral':True,'cwd':str(pathlib.Path(__file__).resolve().parent)})['thread']['id']
        except Exception:
            self.close();raise

    def send(self,message):
        self.process.stdin.write(json.dumps(message)+'\n');self.process.stdin.flush()
    def rpc(self,method,params):
        self.identifier+=1;identifier=self.identifier;self.send({'id':identifier,'method':method,'params':params});deadline=time.monotonic()+90
        while time.monotonic()<deadline:
            try:message=self.messages.get(timeout=max(.01,deadline-time.monotonic()))
            except queue.Empty:break
            if message is None:raise SyncError('Native MCP transport closed. Check Codex login.')
            if message.get('id')==identifier:
                if 'error' in message:raise SyncError('Native MCP request failed. Check login or live schemas.')
                return message['result']
            if 'id' in message and 'method' in message:
                # A daemon must never approve new scopes, execute commands or accept an elicitation.
                self.send({'id':message['id'],'error':{'code':-32000,'message':'Unattended read-only sync cannot approve additional access. Complete authorization privately.'}})
        raise SyncError('Native MCP request timed out. The next run will check status before reading again.')
    def tools(self,server):
        result=self.rpc('mcpServerStatus/list',{'threadId':self.thread,'serverName':server,'detail':'toolsAndAuthOnly','limit':1})
        found=next((v for v in result.get('data',[]) if v.get('name')==server),None)
        if not found:raise ProviderUnavailable('schema-changed')
        if found.get('runtimeStatus')=='failed':
            problem=found.get('toolsError') or ''
            raise ProviderUnavailable('reauthorize' if 'OAuth token refresh failed' in problem or 'authentication' in problem.lower() else 'provider-unavailable')
        return found.get('tools',{})
    def call(self,server,tool,args):
        result=self.rpc('mcpServer/tool/call',{'threadId':self.thread,'server':server,'tool':tool,'arguments':args})
        if result.get('isError'):raise SyncError('MCP tool reported an error. Recheck connection, rules or live schema.')
        value=result.get('structuredContent')
        if value is None:
            blocks=[v.get('text','') for v in result.get('content',[]) if v.get('type')=='text']
            try:value=json.loads(''.join(blocks))
            except (ValueError,TypeError):raise SyncError('MCP tool did not return structured JSON.')
        # Some native apps wrap a tool result in content again.
        if isinstance(value,dict) and 'content' in value and not any(k in value for k in ('accountScope','sources','version')):
            try:value=json.loads(''.join(v.get('text','') for v in value['content'] if v.get('type')=='text'))
            except (ValueError,TypeError):pass
        if isinstance(value,dict) and value.get('error'):raise SyncError('Desktop rejected this request. Check account, version, pause state and published rules.')
        return value
    def desktop(self,action,args=None):
        return self.call('codex_apps','bossman_s_desktop.manage_desktop',{'action':action,'arguments':args or {}})
    def close(self):
        self.process.terminate()
        try:self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:self.process.kill();self.process.wait()
        finally:
            try:
                if self.lock_file:fcntl.flock(self.lock_file,fcntl.LOCK_UN);self.lock_file.close()
            except Exception:pass

def validate_binding(status,binding):
    if not re.fullmatch('[a-f0-9]{64}',binding or '') or status.get('accountScope')!=binding:
        raise SyncError('Desktop Firebase link changed. Sync stopped; rebind only to the intended account.')

def due(status,force=False,now=None):
    if not status.get('enabled'):return False
    if force or not status.get('lastSyncAt'):return True
    last=datetime.datetime.fromisoformat(status['lastSyncAt'].replace('Z','+00:00'))
    requested=status.get('refreshRequestedAt')
    return bool(requested and requested>status['lastSyncAt']) or ((now or datetime.datetime.now(datetime.timezone.utc))-last).total_seconds()>=900

def safe_payload(value):
    # No credential tools are called. Reject unexpected identifiers before any network write.
    raw=json.dumps(value,allow_nan=False)
    if len(raw.encode())>180000:raise SyncError('Source exceeds the bounded snapshot.')
    def visit(v,depth=0):
        if depth>12:raise SyncError('Source nesting exceeds the bounded snapshot.')
        if isinstance(v,dict):
            for k,x in v.items():
                key=re.sub('[^a-z0-9]','',k.lower())
                if re.search('token|password|secret|credential|authorization|privatekey',key) or key in ('cvv','cvc','pin','pan','routingnumber','accountnumber','cardnumber','ssn','socialsecuritynumber','prototype','constructor') or k=='__proto__':raise SyncError('Source unexpectedly included restricted fields.')
                visit(x,depth+1)
        elif isinstance(v,list):
            if len(v)>500:raise SyncError('Source array exceeds the bounded snapshot.')
            for x in v:visit(x,depth+1)
        elif isinstance(v,str) and (len(v)>12000 or re.search(r'\bBearer\s+[A-Za-z0-9._-]{20,}|\b(?:\d[ -]?){13,19}\b',v)):raise SyncError('Source unexpectedly included a credential or full financial identifier.')
    visit(value)
    return value

def sync(client,binding,force=False):
    status=client.desktop('get_onepay_status');validate_binding(status,binding)
    if not due(status,force):return {'state':'paused' if not status.get('enabled') else 'current','version':status['version']}
    failure=None
    try:
        tools=client.tools('onepay')
        if any(tools.get(tool,{}).get('annotations',{}).get('readOnlyHint') is not True for tool in SOURCES.values()):failure='schema-changed'
    except ProviderUnavailable as error:failure=error.reason
    rows=[]
    for identifier,tool in SOURCES.items():
        if failure:
            rows.append({'id':identifier,'status':'unavailable','reason':failure});continue
        args={}
        if identifier=='transactions':
            # Reach back to the start of last month so month totals can be complete; the Desktop ledger keeps every row it has seen.
            today=datetime.datetime.now(datetime.timezone.utc).date();start=(today.replace(day=1)-datetime.timedelta(days=1)).replace(day=1)
            args={'limit':200,'from_date':start.isoformat()}
        try:rows.append({'id':identifier,'status':'available','data':safe_payload(client.call('onepay',tool,args))})
        except (SyncError,ValueError,TypeError):
            if identifier!='transactions':rows.append({'id':identifier,'status':'unavailable','reason':'provider-unavailable'});continue
            try:rows.append({'id':identifier,'status':'available','data':safe_payload(client.call('onepay',tool,{'limit':50,'from_date':(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=30)).date().isoformat()}))})
            except (SyncError,ValueError,TypeError):rows.append({'id':identifier,'status':'unavailable','reason':'provider-unavailable'})
    # Recheck account/pause after provider reads; do not replay a stale snapshot over another writer.
    current=client.desktop('get_onepay_status');validate_binding(current,binding)
    if not current.get('enabled'):return {'state':'paused','version':current['version']}
    if current['version']!=status['version']:raise SyncError('Finance changed during provider reads. Retry from a fresh source check.')
    args={'accountScope':binding,'expectedVersion':status['version'],'requestId':str(uuid.uuid4()),'sources':rows}
    # Ambiguous publication gets one identical retry, never a second operation ID.
    for attempt in range(2):
        try:result=client.desktop('publish_onepay_snapshot',args);break
        except SyncError:
            if attempt:raise
    return {'state':'synced','version':result['version'],'availableSources':sum(r['status']=='available' for r in rows),'totalSources':len(rows)}

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--binding',required=True);parser.add_argument('--codex',default=shutil.which('codex'));parser.add_argument('--force',action='store_true');parser.add_argument('--inspect',action='store_true');args=parser.parse_args()
    if not args.codex:raise SyncError('Codex CLI is not installed.')
    runtime=pathlib.Path(os.environ.get('XDG_RUNTIME_DIR','/tmp'))/('desktop-onepay-'+str(os.getuid())+'.lock')
    with runtime.open('w') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:print(json.dumps({'state':'already-running'}));return
        client=None
        try:
            client=Client(args.codex)
            if args.inspect:
                status=client.desktop('get_onepay_status');validate_binding(status,args.binding)
                print(json.dumps({k:status.get(k) for k in ('enabled','version','lastSyncAt','sources')}))
            else:print(json.dumps(sync(client,args.binding,args.force)))
        finally:
            if client:client.close()
if __name__=='__main__':
    try:main()
    except Exception as error:
        # Never log provider response bodies, callback URLs, arguments or credentials.
        print(json.dumps({'state':'failed','notice':str(error) if isinstance(error,SyncError) else 'Sync failed. Check the local service and connections.'}),file=sys.stderr);sys.exit(1)
