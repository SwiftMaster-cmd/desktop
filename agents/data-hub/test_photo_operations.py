import copy,json,pathlib,tempfile,unittest
from photo_operations import execute,OperationError,DEFINITIONS
from immich import verify_key,api,ImmichError,collect
A='abcd1234-1234-4234-8234-123456789abc';B='abcd1234-1234-4234-8234-123456789abd';T='abcd1234-1234-4234-8234-123456789abe';NOW='2026-11-28T06:00:00Z';NEXT='2026-11-28T06:01:00Z'
class Provider:
    def __init__(self):
        self.calls=[];self.mutations=0;self.fail_after=False;self.fail_before=False;self.member=False;self.tagged=False
        self.album={'id':B,'albumName':'Example','description':'','assetCount':0,'updatedAt':NOW};self.tag={'id':T,'name':'Example tag','updatedAt':NOW}
        self.asset={'id':A,'originalFileName':'example.jpg','type':'IMAGE','visibility':'timeline','fileCreatedAt':NOW,'updatedAt':NOW,'isFavorite':False,'exifInfo':{'description':'','latitude':20},'people':[{'name':'private'}]}
    def __call__(self,path,key,body=None,method=None):
        method=method or ('POST' if body is not None else 'GET');self.calls.append((method,path,body))
        if method=='GET':
            if path=='/albums?isOwned=true':return [copy.deepcopy(self.album)]
            if path.startswith('/albums?assetId='):return [copy.deepcopy(self.album)] if self.member else []
            if path=='/albums/'+B:return copy.deepcopy(self.album)
            if path=='/assets/'+A:return {**copy.deepcopy(self.asset),'tags':[self.tag] if self.tagged else []}
            if path=='/tags':return [copy.deepcopy(self.tag)]
        if self.fail_before:raise ImmichError('permission-required')
        self.mutations+=1
        if path=='/assets/'+A:self.asset.update({'isFavorite':body.get('isFavorite',self.asset['isFavorite']),'updatedAt':NEXT});self.asset['exifInfo']['description']=body.get('description',self.asset['exifInfo']['description']);value=self.asset
        elif path=='/albums/'+B:self.album.update({'albumName':body.get('albumName',self.album['albumName']),'description':body.get('description',self.album['description']) or '', 'updatedAt':NEXT});value=self.album
        elif path=='/albums':self.album.update({'albumName':body['albumName']});value=self.album
        elif path=='/tags':self.tag.update({'name':body['name']});value=self.tag
        elif path=='/albums/'+B+'/assets':self.member=method=='PUT';value=[{'id':A,'success':True}]
        elif path=='/tags/'+T+'/assets':self.tagged=method=='PUT';value=[{'id':A,'success':True}]
        else:raise Exception('Forbidden test path')
        if self.fail_after:raise TimeoutError('private upstream error')
        return copy.deepcopy(value)
class Tests(unittest.TestCase):
    def setUp(self):self.temp=tempfile.TemporaryDirectory();self.path=pathlib.Path(self.temp.name)/'immich-operations.json';self.provider=Provider()
    def tearDown(self):self.temp.cleanup()
    def run_op(self,op,input,id='synthetic-operation-identity-1234',permissions=['all']):return execute('synthetic-key',{'operationId':id,'operation':op,'input':input},permissions,self.path,'scope',self.provider)
    def test_capabilities_match_scopes_and_allow_extra_key_permissions_without_arbitrary_operations(self):
        access=verify_key('synthetic-key-not-a-real-key',lambda *a:{'permissions':['asset.read','asset.update','person.read']})
        self.assertTrue(access['capabilities']['update_asset']);self.assertFalse(access['capabilities']['create_album']);self.assertEqual(access['unusedPermissionCount'],1)
        self.assertTrue(all(verify_key('synthetic-key-not-a-real-key',lambda *a:{'permissions':['all']})['capabilities'].values()))
        for path,method in [('/assets/'+A,'DELETE'),('/admin/users','GET'),('/assets','POST'),('/shared-links','POST'),('https://evil.test','GET')]:
            with self.assertRaises(ImmichError):api(path,'synthetic-key',method=method)
    def test_missing_scopes_and_stale_versions_never_write(self):
        args={'assetId':A,'expectedSourceVersion':NOW,'changes':{'favorite':True}}
        self.assertEqual(self.run_op('update_asset',args,permissions=['asset.read'])['status'],'permission-required');self.assertEqual(self.provider.calls,[])
        self.assertEqual(self.run_op('update_asset',{**args,'expectedSourceVersion':NEXT})['status'],'conflict');self.assertEqual(self.provider.mutations,0)
    def test_bounded_reads_and_sanitized_asset_details(self):
        self.assertEqual(self.run_op('list_albums',{})['output']['albums'][0]['name'],'Example')
        out=self.run_op('get_asset',{'assetId':A})['output']['asset'];self.assertEqual(out['reference'],'immich-asset:'+A);self.assertNotIn('latitude',json.dumps(out));self.assertNotIn('people',out)
    def test_updates_read_back_source_and_replays_do_not_overwrite_later_corrections(self):
        args={'assetId':A,'expectedSourceVersion':NOW,'changes':{'favorite':True,'description':'New caption'}}
        first=self.run_op('update_asset',args);self.assertEqual(first['status'],'succeeded');self.assertEqual(first['output']['asset']['version'],NEXT)
        self.provider.asset['isFavorite']=False;second=self.run_op('update_asset',args);self.assertEqual(second,first);self.assertEqual(self.provider.mutations,1);self.assertFalse(self.provider.asset['isFavorite']);noop=self.run_op('update_asset',{'assetId':A,'expectedSourceVersion':NEXT,'changes':{'favorite':False}},id='synthetic-noop-update-identity');self.assertEqual(noop['status'],'succeeded');self.assertEqual(self.provider.mutations,1)
        self.assertEqual(self.path.stat().st_mode&0o777,0o600)
    def test_unknown_write_outcome_is_reserved_and_never_reexecuted(self):
        self.provider.fail_after=True;args={'name':'New private album'};first=self.run_op('create_album',args);self.assertEqual(first['status'],'uncertain');self.assertEqual(self.provider.mutations,1)
        self.provider.fail_after=False;self.assertEqual(self.run_op('create_album',args)['status'],'uncertain');self.assertEqual(self.provider.mutations,1)
        with self.assertRaises(OperationError):self.run_op('create_album',{'name':'Different album'})
    def test_album_and_tag_relationships_are_verified_without_media_deletion(self):
        for op,input in [('add_album_asset',{'albumId':B,'assetId':A,'expectedSourceVersion':NOW}),('remove_album_asset',{'albumId':B,'assetId':A,'expectedSourceVersion':NOW}),('tag_asset',{'tagId':T,'assetId':A,'expectedSourceVersion':NOW}),('untag_asset',{'tagId':T,'assetId':A,'expectedSourceVersion':NOW})]:
            result=self.run_op(op,input,id='synthetic-operation-'+op);self.assertEqual(result['status'],'succeeded');self.assertEqual(result['output']['present'],op in ('add_album_asset','tag_asset'))
        self.assertFalse(any(method=='DELETE' and path=='/assets/'+A for method,path,_ in self.provider.calls))
    def test_successful_receipt_recovers_after_expiry_and_key_removal_without_another_provider_call(self):
        result=self.run_op('create_album',{'name':'Example recovery album'})
        before=len(self.provider.calls)
        recovered=collect(self.path.with_name('immich-key.json'),'scope',[],operations=[{'operationId':'synthetic-operation-identity-1234','operation':'create_album','input':{'name':'Example recovery album'}}],receipt_ids=['synthetic-operation-identity-1234'])
        self.assertEqual(recovered['status'],'authorization-required');self.assertEqual(recovered['operationResults'][0],result);self.assertEqual(len(self.provider.calls),before)
        self.provider.asset['exifInfo']['description']='x'*2100
        self.assertTrue(self.run_op('get_asset',{'assetId':A})['output']['asset']['descriptionTruncated'])
    def test_unknown_fields_shared_album_and_changed_account_are_rejected(self):
        with self.assertRaises(OperationError):self.run_op('update_asset',{'assetId':A,'expectedSourceVersion':NOW,'changes':{'latitude':20}})
        result=self.run_op('update_album',{'albumId':A,'expectedSourceVersion':NOW,'changes':{'name':'No'}});self.assertEqual(result['status'],'permission-required');self.assertEqual(self.provider.mutations,0)
        with self.assertRaises(OperationError):execute('key',{'operationId':'synthetic-operation-identity-1234','operation':'update_album','input':{'albumId':A,'expectedSourceVersion':NOW,'changes':{'name':'No'}}},['all'],self.path,'another-account',self.provider)
if __name__=='__main__':unittest.main()
