"""Bounded Immich organization operations and durable at-most-once mutation receipts."""
import datetime,hashlib,json,os,pathlib,re,uuid
DEFINITIONS={d['id']:d for d in json.loads((pathlib.Path(__file__).resolve().parents[2]/'src/immich-operations.json').read_text())}
URL='https://pop-os.tail9425a0.ts.net'
class OperationError(Exception):
    def __init__(self,state):self.state=state;super().__init__(state)
def validate(value,schema):
    kind=schema.get('type')
    if kind=='object':
        if not isinstance(value,dict) or set(value)-set(schema['properties']) or any(k not in value for k in schema.get('required',[])):raise OperationError('unavailable')
        for k,v in value.items():validate(v,schema['properties'][k])
    elif kind=='string':
        if not isinstance(value,str) or len(value.strip())<schema.get('minLength',0) or len(value)>schema.get('maxLength',10000) or schema.get('pattern') and not re.fullmatch(schema['pattern'],value):raise OperationError('unavailable')
        if schema.get('format')=='uuid':identity(value)
        if schema.get('format')=='date-time':date(value)
    elif kind=='integer':
        if type(value) is not int or not schema['minimum']<=value<=schema['maximum']:raise OperationError('unavailable')
    elif kind=='boolean' and type(value) is not bool:raise OperationError('unavailable')
def identity(value):
    if not isinstance(value,str) or not re.fullmatch(r'[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}',value):raise OperationError('unavailable')
    return value
def date(value):
    try:
        if not isinstance(value,str) or not datetime.datetime.fromisoformat(value.replace('Z','+00:00')).tzinfo:raise ValueError()
    except ValueError:raise OperationError('unavailable') from None
    return value
def album(row):
    id=identity(row.get('id'));count=row.get('assetCount')
    if type(count) is not int or count<0:raise OperationError('unavailable')
    return {'id':id,'name':str(row.get('albumName',''))[:160],'description':str(row.get('description') or '')[:2000],'descriptionTruncated':len(str(row.get('description') or ''))>2000,'assetCount':count,'version':date(row.get('updatedAt')),'reference':'immich-album:'+id,'url':URL+'/albums/'+id}
def tag(row):
    id=identity(row.get('id'));return {'id':id,'name':str(row.get('name',''))[:100],'version':date(row.get('updatedAt')),'reference':'immich-tag:'+id}
def asset(row):
    id=identity(row.get('id'))
    if row.get('isTrashed') or row.get('visibility')!='timeline' or row.get('type') not in ('IMAGE','VIDEO'):raise OperationError('unavailable')
    tags=row.get('tags',[])
    if not isinstance(tags,list) or len(tags)>50:raise OperationError('unavailable')
    return {'id':id,'fileName':str(row.get('originalFileName',''))[:240],'type':row['type'],'takenAt':date(row.get('fileCreatedAt')),'version':date(row.get('updatedAt')),'favorite':row.get('isFavorite') is True,'description':str((row.get('exifInfo') or {}).get('description') or '')[:2000],'descriptionTruncated':len(str((row.get('exifInfo') or {}).get('description') or ''))>2000,'tags':[tag(t) for t in tags],'reference':'immich-asset:'+id,'url':URL+'/photos/'+id}
def atomic(path,value):
    path=pathlib.Path(path);path.parent.mkdir(parents=True,mode=0o700,exist_ok=True)
    if path.is_symlink():raise OperationError('unavailable')
    temporary=path.with_name(path.name+'.'+str(uuid.uuid4())+'.tmp');fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        with os.fdopen(fd,'w') as f:json.dump(value,f);f.flush();os.fsync(f.fileno())
        os.replace(temporary,path)
        directory=os.open(path.parent,os.O_RDONLY)
        try:os.fsync(directory)
        finally:os.close(directory)
    finally:
        if temporary.exists():temporary.unlink()
def journal(path,scope):
    try:
        with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW)) as f:
            stat=os.fstat(f.fileno())
            if stat.st_uid!=os.getuid() or stat.st_mode&0o077 or stat.st_size>8_000_000:raise OperationError('unavailable')
            value=json.load(f)
        if value.get('accountScope')!=scope or not isinstance(value.get('receipts'),dict):raise OperationError('unavailable')
        return value
    except FileNotFoundError:return {'accountScope':scope,'receipts':{}}
def execute(key,task,permissions,path,scope,call):
    op=task.get('operation');definition=DEFINITIONS.get(op);args=task.get('input');operation_id=task.get('operationId')
    if not definition or not isinstance(operation_id,str) or not re.fullmatch(r'[A-Za-z0-9_-]{20,80}',operation_id):raise OperationError('unavailable')
    validate(args,definition['inputSchema'])
    if args.get('changes') is not None and not args['changes']:raise OperationError('unavailable')
    checksum=hashlib.sha256(json.dumps({'operation':op,'input':args},sort_keys=True).encode()).hexdigest();saved=None
    if definition['write']:
        saved=journal(path,scope);prior=saved['receipts'].get(operation_id)
        if prior:
            if prior['hash']!=checksum:raise OperationError('conflict')
            return prior['result']
        if 'all' not in permissions and not set(definition['permissions'])<=set(permissions):return {'operationId':operation_id,'status':'permission-required'}
        if len(saved['receipts'])>=512:raise OperationError('unavailable') # Stop new writes; never evict unknown outcomes or silently replay old mutations.
        # Persist the reservation before any provider call. A process crash is an uncertain write, not permission to retry.
        saved['receipts'][operation_id]={'hash':checksum,'result':{'operationId':operation_id,'status':'uncertain'}};atomic(path,saved)
    elif 'all' not in permissions and not set(definition['permissions'])<=set(permissions):return {'operationId':operation_id,'status':'permission-required'}
    touched=False
    def read(p):return call(p,key)
    def write(p,body,method):
        nonlocal touched
        touched=True;return call(p,key,body,method=method)
    def owned(id):
        rows=read('/albums?isOwned=true')
        if not isinstance(rows,list) or not any(r.get('id')==id for r in rows):raise OperationError('permission-required')
        return album(read('/albums/'+id))
    def version(row):
        if row['version']!=args['expectedSourceVersion']:raise OperationError('conflict')
    def tags():
        rows=read('/tags')
        if not isinstance(rows,list):raise OperationError('unavailable')
        return [tag(r) for r in rows]
    try:
        if op in ('list_albums','list_tags'):
            rows=read('/albums?isOwned=true') if op=='list_albums' else read('/tags')
            if not isinstance(rows,list):raise OperationError('unavailable')
            rows=sorted(rows,key=lambda r:r['id']);start=args.get('offset',0);size=args.get('limit',20);page=rows[start:start+size];kind='albums' if op=='list_albums' else 'tags'
            output={kind:[(album if kind=='albums' else tag)(r) for r in page],'returned':len(page),'nextOffset':start+size if start+size<len(rows) else None}
        elif op=='get_album':output={'album':owned(args['albumId'])}
        elif op=='get_asset':output={'asset':asset(read('/assets/'+args['assetId']))}
        elif op=='create_album':
            value=write('/albums',{'albumName':args['name'],'description':args.get('description') or None,'assetIds':[],'albumUsers':[]},'POST');output={'album':album(value)}
        elif op=='create_tag':output={'tag':tag(write('/tags',{'name':args['name']},'POST'))}
        elif op=='update_album':
            before=owned(args['albumId']);version(before);changes=args['changes'];body={('albumName' if k=='name' else k):(v or None if k=='description' else v) for k,v in changes.items()}
            if any(before[k]!=v for k,v in changes.items()):write('/albums/'+before['id'],body,'PATCH');after=owned(before['id'])
            else:after=before
            if any(after[k]!=v for k,v in changes.items()):raise OperationError('uncertain')
            output={'album':after}
        elif op=='update_asset':
            before=asset(read('/assets/'+args['assetId']));version(before);changes=args['changes'];body={('isFavorite' if k=='favorite' else k):v for k,v in changes.items()}
            if any(before[k]!=v for k,v in changes.items()):write('/assets/'+before['id'],body,'PUT');after=asset(read('/assets/'+before['id']))
            else:after=before
            if any(after[k]!=v for k,v in changes.items()):raise OperationError('uncertain')
            output={'asset':after}
        else:
            asset(read('/assets/'+args['assetId']))
            if 'albumId' in args:target=owned(args['albumId']);kind='album';path_part='/albums/'+target['id']+'/assets'
            else:
                target=next((r for r in tags() if r['id']==args['tagId']),None)
                if not target:raise OperationError('conflict')
                kind='tag';path_part='/tags/'+target['id']+'/assets'
            version(target);present=op in ('add_album_asset','tag_asset');reply=write(path_part,{'ids':[args['assetId']]},'PUT' if present else 'DELETE')
            if not isinstance(reply,list) or len(reply)!=1 or reply[0].get('id')!=args['assetId'] or reply[0].get('success') is not True and not(present and reply[0].get('error')=='duplicate'):raise OperationError('uncertain')
            # Read back the exact relationship; HTTP200 alone is not successful organization evidence.
            if kind=='album':
                membership=read('/albums?assetId='+args['assetId']);actual=any(r.get('id')==target['id'] for r in membership)
            else:actual=any(r['id']==target['id'] for r in asset(read('/assets/'+args['assetId']))['tags'])
            if actual!=present:raise OperationError('uncertain')
            output={'assetId':args['assetId'],'targetId':target['id'],'relationship':kind,'present':present,'reference':'immich-asset:'+args['assetId']}
        result={'operationId':operation_id,'status':'succeeded','output':output}
    except Exception as e:
        state=getattr(e,'state','unavailable');state=state if state in ('authorization-required','permission-required','conflict','uncertain') else 'uncertain' if touched else 'unavailable';result={'operationId':operation_id,'status':state}
    if saved is not None:saved['receipts'][operation_id]['result']=result;atomic(path,saved)
    return result
