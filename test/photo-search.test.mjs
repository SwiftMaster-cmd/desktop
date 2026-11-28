import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {applyHub,emptyHub,hubStatus} from '../src/data-hub.mjs';
import {photoSearchResult,validatePhotoQuery} from '../src/photo-search.mjs';
import {callDataHub} from '../worker/data-hub.mjs';import {fingerprint} from '../src/intelligence-heartbeat.mjs';
const now='2026-11-28T06:00:00.000Z',id=()=>crypto.randomUUID();
const args=(v,extra={})=>({requestId:id(),expectedVersion:v,hubId:'synthetic-photo-hub-12345678',runtimeState:'running',localPort:41820,reports:[],acknowledgeRefresh:{},...extra});
const apply=(root,action,input,time=now)=>applyHub(root,action,input,{now:time,hash:JSON.stringify({action,input})});
const initial=()=>apply(emptyHub(),'publish_data_hub_report',args(0)).root;
const asset={id:'abcd1234-1234-4234-8234-123456789abc',fileName:'sample.jpg',type:'IMAGE',takenAt:now,updatedAt:now,favorite:false};
test('photo requests deduplicate, enforce bounded queries and survive concurrent source publication',()=>{
 let root=initial();const request=args(1,{query:{text:'sample',limit:2}}),queued=apply(root,'search_photo_metadata',request);root=queued.root;
 assert.deepEqual(validatePhotoQuery({limit:2,text:'sample'}),validatePhotoQuery({text:'sample',limit:2}));assert.equal(queued.result.status,'pending');assert.equal(apply(root,'search_photo_metadata',request).result.replayed,true);
 const reused=apply(root,'search_photo_metadata',args(2,{query:{text:'sample',limit:2}}));assert.equal(reused.result.searchId,request.requestId);root=reused.root;
 assert.throws(()=>apply(root,'search_photo_metadata',args(2,{query:{}})),e=>e.status===409);
 const s=hubStatus(root,'scope','finance','owner',{now:Date.parse(now)});assert.equal(s.photoSearchRequests.length,1);assert.match(s.sources.find(s=>s.id==='immich').canonicalReference,/#photoSearches$/);
 for(const q of [{limit:21},{text:'a'.repeat(161)},{arbitraryUrl:'https://evil.test'},{favorite:'true'},{takenAfter:'yesterday'},{takenAfter:'2026-12-01T00:00:00Z',takenBefore:now}])assert.throws(()=>validatePhotoQuery(q));
 root=apply(root,'publish_data_hub_report',args(3,{reports:[{id:'immich',status:'available',results:[{searchId:request.requestId,status:'succeeded',records:[asset],nextCursor:'next'}]}]})).root;
 const result=photoSearchResult(JSON.parse(root.payload),request.requestId,now);assert.equal(result.status,'succeeded');assert.equal(result.result.records[0].version,now);assert.equal(result.result.records[0].reference,'immich:'+asset.id);assert.match(result.result.records[0].url,/^https:\/\/pop-os\.tail9425a0\.ts\.net\/photos\//);assert.equal(result.stale,false);
 const duplicate=apply(root,'publish_data_hub_report',args(4,{reports:[{id:'immich',status:'unavailable',results:[{searchId:request.requestId,status:'unavailable'}]}]})).root;assert.equal(photoSearchResult(JSON.parse(duplicate.payload),request.requestId,now).status,'succeeded');
});
test('expired, failed and unavailable searches never become empty successful searches; retention and queue remain bounded',()=>{
 let root=initial();const request=args(1,{query:{}});root=apply(root,'search_photo_metadata',request).root;
 root=apply(root,'publish_data_hub_report',args(2,{reports:[{id:'immich',status:'authorization-required',results:[{searchId:request.requestId,status:'authorization-required'}]}]})).root;
 assert.equal(photoSearchResult(JSON.parse(root.payload),request.requestId,now).status,'authorization-required');assert.equal(photoSearchResult(JSON.parse(root.payload),request.requestId,now).result,undefined);const legacy=JSON.parse(root.payload);legacy.photoSearches[request.requestId].result={records:[],returned:0};assert.equal(photoSearchResult(legacy,request.requestId,now).result,undefined);assert.equal(hubStatus(root,'s','f','u',{now:Date.parse(now)}).sources.find(s=>s.id==='immich').lastSuccessAt,null);
 const late=args(3,{query:{text:'late'}});root=apply(root,'search_photo_metadata',late).root;const after='2026-11-28T06:06:00.000Z';
 root=apply(root,'publish_data_hub_report',args(4,{reports:[{id:'immich',status:'available',results:[{searchId:late.requestId,status:'succeeded',records:[asset]}]}]}),after).root;assert.equal(photoSearchResult(JSON.parse(root.payload),late.requestId,after).status,'expired');
 const expired=photoSearchResult(JSON.parse(root.payload),request.requestId,'2026-11-30T00:00:00Z');assert.equal(expired.status,'expired');assert.equal(expired.result,undefined);
 let full=initial();for(let i=0;i<4;i++)full=apply(full,'search_photo_metadata',args(i+1,{query:{text:'query'+i}})).root;assert.throws(()=>apply(full,'search_photo_metadata',args(5,{query:{text:'extra'}})),e=>e.status===429);
});
test('photo publication rejects credential leakage, unrequested IDs, duplicate assets and hidden fields',()=>{
 let root=initial();const request=args(1,{query:{}});root=apply(root,'search_photo_metadata',request).root;
 for(const result of [{searchId:id(),status:'succeeded',records:[asset]},{searchId:request.requestId,status:'succeeded',records:[{...asset,apiKey:'secret'}]},{searchId:request.requestId,status:'succeeded',records:[{...asset,gps:[0,0]}]},{searchId:request.requestId,status:'succeeded',records:[asset,asset]},{searchId:request.requestId,status:'unavailable',records:[asset]}])assert.throws(()=>apply(root,'publish_data_hub_report',args(2,{reports:[{id:'immich',status:'available',results:[result]}]})));
 assert.throws(()=>apply(root,'publish_data_hub_report',args(2,{runtimeState:'paused',reports:[{id:'immich',status:'available',results:[]}]})));
});
test('photo connector uses owner-scoped Firebase, ETag and live schema validation',async t=>{
 const old=globalThis.fetch;t.after(()=>globalThis.fetch=old);const token={user_id:'synthetic-photo-owner',id_token:'test'},accountScope=await fingerprint({purpose:'data-hub-account',uid:token.user_id});let root=initial(),writes=0;
 globalThis.fetch=async(url,options={})=>{assert.equal(new URL(url).pathname,'/user-connections/synthetic-photo-owner/hub.json');if(options.method==='PUT'){assert.equal(options.headers['if-match'],'"photos"');root=JSON.parse(options.body);writes++;}return Response.json(root,{headers:{etag:'"photos"'}});};
 const input={requestId:id(),expectedVersion:1,accountScope,query:{text:'sample'}};
 await assert.rejects(callDataHub('search_photo_metadata',{...input,accountScope:'b'.repeat(64)},token),e=>e.status===403);assert.equal(writes,0);
 const queued=await callDataHub('search_photo_metadata',input,token);assert.equal(writes,1);
 assert.equal((await callDataHub('get_photo_search',{searchId:queued.searchId},token)).status,'pending');
 assert.equal((await callDataHub('get_connection_source_snapshot',{providerId:'immich'},token)).providerId,'immich');
 await assert.rejects(callDataHub('get_photo_search',{searchId:'invalid'},token),e=>e.status===400);
 await assert.rejects(callDataHub('search_photo_metadata',{...input,query:{gps:true}},token),e=>e.status===400);
});
test('local Immich permission, request and metadata boundary tests',()=>{const r=spawnSync('python3',['agents/data-hub/test_immich.py'],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);});
