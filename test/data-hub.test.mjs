import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {emptyHub,applyHub,hubStatus,onepayHubObservation} from '../src/data-hub.mjs';
import {callDataHub,handleDataHub,dataHubTools} from '../worker/data-hub.mjs';import {fingerprint} from '../src/intelligence-heartbeat.mjs';import {tools} from '../worker/desktop.mjs';
const now='2026-11-28T02:00:00.000Z',sample={cpuPercent:12,memoryUsed:100,memoryTotal:1000,diskUsed:100,diskTotal:2000,uptimeSeconds:10,batteryPercent:50,charging:false,powerOnline:false};
const publish=(v=0)=>({expectedVersion:v,requestId:crypto.randomUUID(),accountScope:'a'.repeat(64),hubId:'synthetic-hub-identity-123456',runtimeState:'running',localPort:41820,reports:[{id:'system',collectedAt:now,report:sample}],acknowledgeRefresh:{}});
const apply=(root,name,args,extra={})=>applyHub(root,name,args,{now,hash:JSON.stringify({name,args}),...extra});
test('source intake preserves one canonical snapshot, deduplicates retries and rejects changed identity, versions and payloads',()=>{
 const a=publish(),first=apply(emptyHub(),'publish_data_hub_report',a);assert.equal(first.root.version,1);assert.equal(JSON.parse(first.root.payload).system.latest.cpuPercent,12);
 assert.equal(apply(first.root,'publish_data_hub_report',a).result.replayed,true);assert.throws(()=>apply(first.root,'publish_data_hub_report',{...a,runtimeState:'paused'}),e=>e.status===409);
 assert.throws(()=>apply(first.root,'publish_data_hub_report',publish()),e=>e.status===409);
 assert.throws(()=>apply(first.root,'publish_data_hub_report',{...publish(1),hubId:'other-device-identity-123456'}),e=>e.status===409);
 for(const row of [{id:'arbitrary-provider'},{id:'onepay',data:{balance:20}},{id:'system',collectedAt:now,report:{...sample,accessToken:'forbidden'}},{id:'system',collectedAt:'2020-01-01',report:sample},{id:'system',collectedAt:now,report:{...sample,memoryUsed:2000}},{id:'system',collectedAt:now,report:{...sample,cpuPercent:Infinity}}])assert.throws(()=>apply(emptyHub(),'publish_data_hub_report',{...publish(),reports:[row]}));
});
test('refresh acknowledgements preserve newer requests and pausing retains saved data without pretending to refresh',()=>{
 const initial=apply(emptyHub(),'publish_data_hub_report',publish()).root;
 const req={providerId:'system',requestId:crypto.randomUUID(),expectedVersion:1};const pending=apply(initial,'request_connection_source_refresh',req).root;
 const newer=apply(pending,'request_connection_source_refresh',{...req,expectedVersion:2,requestId:crypto.randomUUID()}).root;
 const saved=apply(newer,'publish_data_hub_report',{...publish(3),acknowledgeRefresh:{system:req.requestId}}).root;assert.ok(JSON.parse(saved.payload).refreshRequests.system);
 const paused=apply(saved,'publish_data_hub_report',{...publish(4),runtimeState:'paused',reports:[]}).root;assert.deepEqual(JSON.parse(paused.payload).system,JSON.parse(saved.payload).system);
 assert.throws(()=>apply(saved,'publish_data_hub_report',{...publish(4),runtimeState:'paused'}),e=>e.status===400);
 const ack=apply(saved,'publish_data_hub_report',{...publish(4),acknowledgeRefresh:{system:JSON.parse(saved.payload).refreshRequests.system.requestId}}).root;assert.equal(JSON.parse(ack.payload).refreshRequests.system,undefined);
});
test('hub health, failed OnePay auth and source freshness are separate; archives remain bounded',()=>{
 const observation=onepayHubObservation({enabled:true,version:2,sources:{accounts:{status:'unavailable',failureReason:'reauthorize',lastSuccessAt:'2026-11-01T00:00:00Z'}}},now);assert.equal(observation.status,'reauthorization-required');assert.ok(observation.lastSuccessAt);
 let root=emptyHub();for(let i=0;i<270;i++)root=apply(root,'publish_data_hub_report',publish(i)).root;const p=JSON.parse(root.payload);assert.equal(p.system.history.length,60);assert.equal(p.receipts.length,64);assert.equal(Object.keys(p.operations).length,256);
 const status=hubStatus(root,'hub-scope','finance-scope','owner',{includeSystemReport:true,now:Date.parse(now)+100000});assert.equal(status.hub.online,false);assert.equal(status.sources[0].stale,true);assert.equal(status.sources[1].status,'not-reported');assert.equal(status.systemReport.latest.cpuPercent,12);
});
test('Firebase adapter enforces fixed account, ETag, idempotency and canonical OnePay reuse',async t=>{
 const fetch=globalThis.fetch;t.after(()=>globalThis.fetch=fetch);const token={user_id:'hub-test-owner',id_token:'test'},scope=await fingerprint({purpose:'data-hub-account',uid:token.user_id});let root=null,writes=0,financeReads=0,conflict=false;
 globalThis.fetch=async(url,options={})=>{const path=new URL(url).pathname;if(path.includes('user-finances')){financeReads++;return Response.json(null,{headers:{etag:'"finance"'}});}assert.equal(path,'/user-connections/hub-test-owner/hub.json');if(options.method==='PUT'){if(conflict)return new Response('',{status:412});assert.equal(options.headers['if-match'],'"hub"');root=JSON.parse(options.body);writes++;return Response.json(root);}return Response.json(root,{headers:{etag:'"hub"'}});};
 const a={...publish(),reports:[{...publish().reports[0],collectedAt:new Date().toISOString()},{id:'onepay'}],accountScope:scope};await assert.rejects(callDataHub('publish_data_hub_report',{...a,accountScope:'b'.repeat(64)},token),e=>e.status===403);assert.equal(writes,0);
 await callDataHub('publish_data_hub_report',a,token);assert.equal(writes,1);assert.ok(financeReads);assert.equal(JSON.parse(root.payload).sources.onepay.status,'unavailable');assert.equal(JSON.parse(root.payload).sources.onepay.data,undefined);
 await callDataHub('publish_data_hub_report',a,token);assert.equal(writes,1);
 const snapshot=await callDataHub('get_connection_source_snapshot',{providerId:'onepay'},token);assert.match(snapshot.canonicalReference,/user-finances/);assert.equal(snapshot.snapshot.version,0);
 conflict=true;await assert.rejects(callDataHub('publish_data_hub_report',{...a,expectedVersion:1,requestId:crypto.randomUUID()},token),e=>e.status===409);assert.equal(writes,1);
 globalThis.fetch=async()=>new Response('denied',{status:403});await assert.rejects(callDataHub('get_data_hub_status',{},token),e=>e.status===503&&e.message.includes('do not assume'));
});
test('site and connector expose bounded installed adapters and reject cross-origin / anonymous access',async()=>{
 assert.equal((await handleDataHub(new Request('https://site.test/api/data-hub'))).status,401);assert.equal((await handleDataHub(new Request('https://site.test/api/data-hub',{method:'POST',headers:{origin:'https://evil.test'},body:'{}'}))).status,403);
 for(const t of dataHubTools)assert.ok(tools.some(v=>v.name===t.name));assert.equal(dataHubTools.length,10);
});
test('local hub security and worker lifecycle contracts',()=>{const r=spawnSync('python3',['agents/data-hub/test_hub.py'],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.match(r.stderr,/Ran \d+ tests/);});
