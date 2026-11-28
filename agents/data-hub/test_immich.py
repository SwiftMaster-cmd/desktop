import copy,json,os,pathlib,tempfile,unittest
from immich import ImmichError,verify_key,store_key,load_key,query_body,search,collect
KEY='synthetic-key-not-a-real-credential';SCOPE='synthetic-owner'
ASSET={'id':'abcd1234-1234-4234-8234-123456789abc','originalFileName':'sample.jpg','type':'IMAGE','fileCreatedAt':'2026-11-28T06:00:00Z','updatedAt':'2026-11-28T06:01:00Z','visibility':'timeline','isTrashed':False,'isFavorite':True,'exifInfo':{'latitude':10},'originalPath':'private/path','people':[{'name':'private'}]}
def call(path,key,body=None):
    if path=='/api-keys/me':return {'permissions':['asset.read','apiKey.read']}
    return {'assets':{'items':[copy.deepcopy(ASSET)],'nextCursor':None}}
class Tests(unittest.TestCase):
    def test_capabilities_follow_the_key_and_unused_scopes_do_not_expand_the_fixed_adapter(self):
        for permissions in [[],['album.read']]:
            with self.assertRaises(ImmichError):verify_key(KEY,lambda *a:{'permissions':permissions})
        value=verify_key(KEY,lambda *a:{'permissions':['asset.read','asset.update','album.read']})
        self.assertTrue(value['capabilities']['update_asset']);self.assertFalse(value['capabilities']['create_album'])
        self.assertTrue(verify_key(KEY,lambda *a:{'permissions':['all']})['broadKey'])
    def test_private_storage_binding_permissions_and_no_symlinks(self):
        with tempfile.TemporaryDirectory() as d:
            path=pathlib.Path(d)/'immich-key.json';store_key(path,KEY,SCOPE,call);self.assertEqual(path.stat().st_mode&0o777,0o600);self.assertEqual(load_key(path,SCOPE),KEY)
            with self.assertRaises(ImmichError):load_key(path,'other-account')
            path.chmod(0o644)
            with self.assertRaises(ImmichError):load_key(path,SCOPE)
            link=pathlib.Path(d)/'link';link.symlink_to(path)
            with self.assertRaises(ImmichError):store_key(link,KEY,SCOPE,call)
    def test_fixed_query_excludes_hidden_trashed_faces_and_exif(self):
        body=query_body({'text':'name_%','favorite':True,'limit':2,'takenAfter':'2026-01-01T00:00:00Z','type':'IMAGE'})
        self.assertEqual(body['filter']['visibility'],{'eq':'timeline'});self.assertEqual(body['filter']['trashedAt'],{'eq':None});self.assertFalse(body['withExif']);self.assertFalse(body['withPeople']);self.assertIn('\\_',body['filter']['or'][0]['originalFileName']['like'])
        for query in [{'url':'https://evil.test'},{'limit':True},{'limit':21},{'favorite':'yes'},{'takenAfter':'yesterday'}]:
            with self.assertRaises(ImmichError):query_body(query)
    def test_sanitized_results_never_include_provider_paths_exif_or_people(self):
        result=search(KEY,{'limit':2},call);self.assertEqual(set(result['records'][0]),{'id','fileName','type','takenAt','updatedAt','favorite'});self.assertNotIn('private',json.dumps(result))
        bad=copy.deepcopy(ASSET);bad['visibility']='locked';self.assertEqual(search(KEY,{},lambda *a:{'assets':{'items':[bad]}})['records'],[])
        with self.assertRaises(ImmichError):search(KEY,{},lambda *a:{'error':'unexpected private provider body'})
    def test_missing_auth_is_failure_not_empty_success(self):
        request={'searchId':'synthetic-request','query':{}}
        result=collect('/nonexistent/new-immich-key',SCOPE,[request],call);self.assertEqual(result['status'],'authorization-required');self.assertEqual(result['results'][0]['status'],'authorization-required');self.assertNotIn('records',result['results'][0])
        with tempfile.TemporaryDirectory() as d:
            path=pathlib.Path(d)/'key';store_key(path,KEY,SCOPE,call);result=collect(path,SCOPE,[request],call);self.assertEqual(result['results'][0]['status'],'succeeded');self.assertEqual(len(result['results'][0]['records']),1)
if __name__=='__main__':unittest.main()
