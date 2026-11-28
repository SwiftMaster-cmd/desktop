"""Fixed local Immich metadata adapter. No images, remote URLs, credentials or raw errors leave this module."""
import datetime,json,os,pathlib,re,urllib.request,urllib.error
BASE='http://127.0.0.1:2283/api'
ALLOWED={'asset.read','apiKey.read'}
class ImmichError(Exception):
    def __init__(self,state):self.state=state;super().__init__(state)
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):return None
def api(path,key,body=None):
    if path not in ('/api-keys/me','/search/metadata'):raise ImmichError('unavailable')
    request=urllib.request.Request(BASE+path,data=json.dumps(body).encode() if body is not None else None,headers={'x-api-key':key,'Content-Type':'application/json','Accept':'application/json'})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect()).open(request,timeout=8) as response:
            raw=response.read(2_000_001)
            if len(raw)>2_000_000:raise ImmichError('unavailable')
            return json.loads(raw)
    except urllib.error.HTTPError as e:raise ImmichError('authorization-required' if e.code==401 else 'permission-required' if e.code==403 else 'unavailable') from None
    except (OSError,ValueError):raise ImmichError('unavailable') from None
def verify_key(key,call=api):
    if not isinstance(key,str) or not 20<=len(key)<=256 or not key.isascii() or any(c.isspace() for c in key):raise ImmichError('authorization-required')
    value=call('/api-keys/me',key)
    permissions=value.get('permissions') if isinstance(value,dict) else None
    if not isinstance(permissions,list) or 'asset.read' not in permissions or not set(permissions)<=ALLOWED:raise ImmichError('permission-required')
def store_key(path,key,scope,call=api):
    verify_key(key,call)
    path=pathlib.Path(path);path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    if path.is_symlink():raise ImmichError('unavailable')
    temporary=path.with_suffix('.new')
    fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        with os.fdopen(fd,'w') as f:json.dump({'apiKey':key,'accountScope':scope},f)
        os.replace(temporary,path)
    finally:
        if temporary.exists():temporary.unlink()
def load_key(path,scope):
    try:
        path=pathlib.Path(path)
        with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW)) as f:
            stat=os.fstat(f.fileno())
            if stat.st_uid!=os.getuid() or stat.st_mode&0o077:raise ImmichError('permission-required')
            v=json.load(f)
        if v.get('accountScope')!=scope:raise ImmichError('authorization-required')
        return v['apiKey']
    except (FileNotFoundError,KeyError):raise ImmichError('authorization-required') from None
    except (OSError,ValueError):raise ImmichError('unavailable') from None
def query_body(query):
    if not isinstance(query,dict) or set(query)-{'text','takenAfter','takenBefore','type','favorite','limit','cursor'}:raise ImmichError('unavailable')
    size=query.get('limit',20)
    if type(size) is not int or not 1<=size<=20:raise ImmichError('unavailable')
    filters={'visibility':{'eq':'timeline'},'trashedAt':{'eq':None}}
    if 'text' in query:
        text=query['text']
        if not isinstance(text,str) or not 1<=len(text)<=160:raise ImmichError('unavailable')
        # Escape LIKE metacharacters: user text cannot turn a narrow search into a wildcard catalogue read.
        text=text.replace('\\','\\\\').replace('%','\\%').replace('_','\\_')
        filters['or']=[{'originalFileName':{'like':'%'+text+'%'}},{'description':{'like':'%'+text+'%'}}]
    dates={}
    for k,op in [('takenAfter','gte'),('takenBefore','lt')]:
        if k in query:
            try:
                if not isinstance(query[k],str) or not datetime.datetime.fromisoformat(query[k].replace('Z','+00:00')).tzinfo:raise ValueError()
            except ValueError:raise ImmichError('unavailable') from None
            dates[op]=query[k]
    if dates:filters['takenAt']=dates
    if 'type' in query:
        if query['type'] not in ('IMAGE','VIDEO'):raise ImmichError('unavailable')
        filters['type']={'eq':query['type']}
    if 'favorite' in query:
        if type(query['favorite']) is not bool:raise ImmichError('unavailable')
        filters['isFavorite']={'eq':query['favorite']}
    body={'filter':filters,'size':size,'withExif':False,'withPeople':False,'withStacked':False,'orderBy':{'field':'fileCreatedAt','direction':'desc'}}
    if 'cursor' in query:
        if not isinstance(query['cursor'],str) or not 1<=len(query['cursor'])<=2048:raise ImmichError('unavailable')
        body['cursor']=query['cursor']
    return body
def search(key,query,call=api):
    value=call('/search/metadata',key,query_body(query));assets=value.get('assets') if isinstance(value,dict) else None
    if not isinstance(assets,dict) or not isinstance(assets.get('items'),list):raise ImmichError('unavailable')
    rows=assets['items']
    if len(rows)>query.get('limit',20):raise ImmichError('unavailable')
    records=[]
    for row in rows:
        if not isinstance(row,dict) or not re.fullmatch(r'[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}',row.get('id','')):raise ImmichError('unavailable')
        if row.get('isTrashed') or row.get('visibility')!='timeline':continue
        if row.get('type') not in ('IMAGE','VIDEO'):raise ImmichError('unavailable')
        for field in ('fileCreatedAt','updatedAt'):
            try:
                if not isinstance(row.get(field),str) or not datetime.datetime.fromisoformat(row[field].replace('Z','+00:00')).tzinfo:raise ValueError()
            except ValueError:raise ImmichError('unavailable') from None
        records.append({'id':row['id'],'fileName':str(row.get('originalFileName',''))[:240],'type':row.get('type'),'takenAt':row.get('fileCreatedAt'),'updatedAt':row.get('updatedAt'),'favorite':row.get('isFavorite') is True})
    cursor=assets.get('nextCursor')
    if cursor is not None and (not isinstance(cursor,str) or len(cursor)>2048):raise ImmichError('unavailable')
    return {'records':records,'nextCursor':cursor}
def collect(path,scope,requests,call=api):
    results=[]
    try:
        key=load_key(path,scope);verify_key(key,call);state='available'
        for request in requests[:2]:
            try:results.append({'searchId':request['searchId'],'status':'succeeded',**search(key,request['query'],call)})
            except ImmichError as e:state=e.state;results.append({'searchId':request['searchId'],'status':state})
    except ImmichError as e:
        state=e.state;results=[{'searchId':r['searchId'],'status':state} for r in requests[:2]]
    return {'id':'immich','status':state,'results':results}
