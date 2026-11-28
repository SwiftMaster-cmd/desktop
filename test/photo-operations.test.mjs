import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {photoSearchResult} from '../src/photo-search.mjs';
import {emptyHub,applyHub,hubStatus} from '../src/data-hub.mjs';import {photoOperations,photoOperationResult,validatePhotoOperation,photoCapabilityStatus} from '../src/photo-operations.mjs';import {callDataHub,dataHubTools,handleDataHub} from '../worker/data-hub.mjs';import {fingerprint} from '../src/intelligence-heartbeat.mjs';
const now='2026-11-28T07:00:00Z',aid='abcd1234-1234-4234-8234-123456789abc',id=()=>crypto.randomUUID();
const apply=(root,action,args,time=now)=>applyHub(root,action,args,{now:time,hash:JSON.stringify({action,args})});
const publish=(root,reports=[])=>apply(root,'publish_data_hub_report',{expectedVersion:root.version,requestId:id(),hubId:'synthetic-operation-hub-identity',runtimeState:'running',localPort:41820,reports,acknowledgeRefresh:{}}).root;
const initial=()=>publish(emptyHub());const request=(root,operation='get_asset',input={assetId:aid})=>({expectedVersion:root.version,requestId:id(),operation,input});
const output={asset:{id:aid,fileName:'Example.jpg',type:'IMAGE',takenAt:now,version:now,favorite:false,description:'Example',reference:'immich-asset:'+aid,url:'https://pop-os.tail9425a0.ts.net/photos/'+aid,tags:[]}};
test('installed photo contracts reject arbitrary operations, scope expansion, malformed source versions and extra fields',()=>{
 assert.equal(Object.keys(photoOperations).length,12);for(const [op,input]of [['constructor',{}],['delete_asset',{assetId:aid}],['update_asset',{assetId:aid,expectedSourceVersion:now,changes:{latitude:20}}],['update_asset',{assetId:aid,expectedSourceVersion:'yesterday',changes:{favorite:true}}],['create_album',{name:'',shared:true}],['get_asset',{assetId:'../secrets'}],['update_album',{albumId:aid,expectedSourceVersion:now,changes:{}}]])assert.throws(()=>validatePhotoOperation(op,input));
 assert.equal(photoCapabilityStatus({status:'available',capabilities:{get_asset:true}}).filter(d=>d.available).length,1);assert.equal(photoCapabilityStatus({status:'authorization-required',capabilities:{get_asset:true}}).some(d=>d.available),false);
});
test('queue and source receipts are versioned, idempotent, bounded and preserve late write outcomes',()=>{
 let root=initial();const args=request(root,'update_asset',{assetId:aid,expectedSourceVersion:now,changes:{favorite:true}});root=apply(root,'request_photo_operation',args).root;assert.equal(apply(root,'request_photo_operation',args).result.replayed,true);assert.equal(hubStatus(root,'scope','finance','owner',{now:Date.parse(now)}).photoOperationRequests.length,1);
 const later='2026-11-28T07:06:00Z',p=JSON.parse(root.payload);assert.equal(photoOperationResult(p,args.requestId,later).status,'expired');assert.equal(hubStatus(root,'scope','finance','owner',{now:Date.parse(later)}).photoOperationReceiptIds[0],args.requestId);
 const saved=apply(root,'publish_data_hub_report',{expectedVersion:root.version,requestId:id(),hubId:'synthetic-operation-hub-identity',runtimeState:'running',localPort:41820,reports:[{id:'immich',status:'available',results:[],capabilities:{update_asset:true},operationResults:[{operationId:args.requestId,status:'succeeded',output:{asset:{...output.asset,favorite:true}}}]}],acknowledgeRefresh:{}},later).root;
 assert.equal(photoOperationResult(JSON.parse(saved.payload),args.requestId,later).status,'succeeded');assert.equal(photoOperationResult(JSON.parse(saved.payload),args.requestId,'2026-11-30T00:00:00Z').output,undefined);
});
test('photo outcomes distinguish missing permissions, conflicts and uncertainty and reject untrusted output',()=>{
 for(const status of ['permission-required','conflict','uncertain','authorization-required']){let root=initial();const args=request(root);root=apply(root,'request_photo_operation',args).root;root=publish(root,[{id:'immich',status:'available',results:[],operationResults:[{operationId:args.requestId,status}]}]);const value=photoOperationResult(JSON.parse(root.payload),args.requestId,now);assert.equal(value.status,status);assert.equal(value.output,undefined);}
 let root=initial();const args=request(root);root=apply(root,'request_photo_operation',args).root;
 for(const row of [{operationId:id(),status:'succeeded',output},{operationId:args.requestId,status:'succeeded',output:{asset:{...output.asset,apiKey:'secret'}}},{operationId:args.requestId,status:'succeeded',output:{asset:{...output.asset,url:'https://evil.test'}}},{operationId:args.requestId,status:'uncertain',output}])assert.throws(()=>publish(root,[{id:'immich',status:'available',results:[],operationResults:[row]}]));
 assert.throws(()=>publish(root,[{id:'immich',status:'available',results:[],capabilities:{delete_everything:true}}]));
});
test('existing Firebase transport authenticates operations and exposes their exact discovery schema',async t=>{
 const old=globalThis.fetch;t.after(()=>globalThis.fetch=old);const token={user_id:'synthetic-operation-owner',id_token:'test'},scope=await fingerprint({purpose:'data-hub-account',uid:token.user_id});let root=initial();let writes=0;
 globalThis.fetch=async(url,options={})=>{assert.equal(new URL(url).pathname,'/user-connections/synthetic-operation-owner/hub.json');if(options.method==='PUT'){assert.equal(options.headers['if-match'],'"operation"');root=JSON.parse(options.body);writes++;}return Response.json(root,{headers:{etag:'"operation"'}});};
 const args={...request(root),accountScope:scope};await assert.rejects(callDataHub('request_photo_operation',{...args,accountScope:'b'.repeat(64)},token),e=>e.status===403);assert.equal(writes,0);
 const reply=await callDataHub('request_photo_operation',args,token);assert.equal(reply.status,'pending');assert.equal((await callDataHub('get_photo_operation',{operationId:reply.operationId},token)).operation,'get_asset');assert.equal((await callDataHub('get_photo_capabilities',{},token)).operations.length,12);
 assert.ok(dataHubTools.find(d=>d.name==='request_photo_operation').inputSchema.properties.input.anyOf.length===12);assert.equal((await handleDataHub(new Request('https://site.test/api/data-hub',{method:'POST',headers:{origin:'https://evil.test'},body:'{}'}))).status,403);
});
test('local adapter verifies scoped reads, source changes, relationship outcomes and at-most-once mutation recovery',()=>{const r=spawnSync('python3',['agents/data-hub/test_photo_operations.py'],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.match(r.stderr,/Ran 8 tests/);});

test('confirmed organization writes invalidate cached search snapshots without deleting their provenance',()=>{
 let root=initial();const searchId=id();root=apply(root,'search_photo_metadata',{expectedVersion:root.version,requestId:searchId,query:{favorite:false}}).root;
 root=publish(root,[{id:'immich',status:'available',results:[{searchId,status:'succeeded',records:[{id:aid,fileName:'Example.jpg',type:'IMAGE',takenAt:now,updatedAt:now,favorite:false}]}]}]);
 const args=request(root,'update_asset',{assetId:aid,expectedSourceVersion:now,changes:{favorite:true}});root=apply(root,'request_photo_operation',args).root;
 root=publish(root,[{id:'immich',status:'available',results:[],operationResults:[{operationId:args.requestId,status:'succeeded',output:{asset:{...output.asset,favorite:true}}}]}]);
 const saved=photoSearchResult(JSON.parse(root.payload),searchId,now);assert.equal(saved.stale,true);assert.equal(saved.result.records[0].favorite,false);assert.equal(saved.result.records[0].version,now);
 const next=apply(root,'search_photo_metadata',{expectedVersion:root.version,requestId:id(),query:{favorite:false}});assert.notEqual(next.result.searchId,searchId);
});
