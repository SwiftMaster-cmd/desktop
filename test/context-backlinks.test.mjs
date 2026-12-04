import test from 'node:test';
import assert from 'node:assert/strict';
import {callContext,handleContext,contextTools} from '../worker/living-context.mjs';
import {handleDesktop} from '../worker/desktop.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {integrationSnapshot} from '../src/integration.mjs';

const link=(id='target',relationship='Explicit saved label',module='livingContext')=>({module,recordId:id,relationship});
const record=(id,links=[],extra={})=>({id,title:'Saved source '+id,summary:'Raw source content must not be copied into backlinks',status:'active',knowledgeType:'inference',reviewStatus:'needs-review',userLocked:true,version:2,relatedRecords:links,sourcePayload:{secret:'must-not-project'},...extra});
async function setup(t,n=3){
 const f=await heartbeatFixture(),old=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);
 const root=f.db.get('user-context/'+f.uid).value;root.records={target:record('target')};
 for(let i=0;i<n;i++){const id='source'+String(i).padStart(3,'0');root.records[id]=record(id,[link()]);}
 f.context=root;f.call=(args={},token=f.token)=>callContext('get_context_record',{recordId:'target',...args},token,f.env);
 f.backlinks=args=>f.call({includeBacklinks:true,...args});
 f.reads=()=>f.calls.filter(c=>c.path.startsWith('user-context/'));
 return f;
}

test('ordinary and explicit false reads keep the original point-read response and cost',async t=>{
 const f=await setup(t);for(const args of [{},{includeBacklinks:false}]){f.calls.length=0;const result=await f.call(args);assert.deepEqual(result,{record:f.context.records.target});assert.deepEqual(f.reads().map(c=>c.path),['user-context/'+f.uid+'/records/target']);}
});

test('explicit backlinks reuse one current archive read and project only saved evidence with authoritative source keys',async t=>{
 const f=await setup(t);f.context.records.source000.id='forged-payload-identity';const before=structuredClone([...f.db]);
 const result=await f.backlinks();assert.ok(result.backlinks);assert.deepEqual(result.record,f.context.records.target);assert.equal(result.backlinks.records.length,3);
 const row=result.backlinks.records[0];assert.equal(row.reference,'livingContext:source000');assert.equal(row.recordId,'source000');assert.equal(row.sourceVersion,2);assert.equal(row.userLocked,true);
 assert.deepEqual(row.readAction,{name:'get_context_record',arguments:{recordId:'source000'}});assert.deepEqual(row.relationships,['Explicit saved label']);assert.equal(result.backlinks.total,3);assert.equal(result.backlinks.coverage.status,'complete');
 const text=JSON.stringify(result.backlinks);for(const v of ['forged-payload-identity','must-not-project','Raw source content'])assert.ok(!text.includes(v));assert.match(result.backlinks.notice,/not.*semantic truth/i);
 assert.deepEqual(f.reads().map(c=>c.path),['user-context/'+f.uid]);assert.equal(f.providerCalls,0);assert.ok(f.calls.every(c=>c.method==='GET'));
 assert.deepEqual([...f.db],before);
});

test('module collisions, duplicate labels, distinct literal labels, cycles and self-links remain exact nonrecursive observations',async t=>{
 const f=await setup(t,0),r=f.context.records;r.target.relatedRecords=[link('target','Self link')];r.a=record('wrong',[link(),link(),link('target','<script>literal source label</script>'),link('b','Cycle')]);r.b=record('b',[link('a','Cycle')]);r.c=record('c',[link('target','Different module','contacts')]);
 const result=(await f.backlinks()).backlinks;assert.deepEqual(result.records.map(r=>r.recordId),['a','target']);assert.deepEqual(result.records[0].relationships,['<script>literal source label</script>','Explicit saved label']);assert.deepEqual(result.records[1].relationships,['Self link']);assert.equal(result.total,2);
});

test('archived/disputed/deleted and unknown-version sources stay labeled; malformed evidence never proves complete coverage',async t=>{
 const f=await setup(t,0),r=f.context.records;r.old=record('old',[link()],{status:'archived',reviewStatus:'disputed',version:null,deleted:true});r.bad=record('bad');r.bad.relatedRecords={bad:'unavailable links'};r.broken=record('broken',[{module:'livingContext',recordId:'target',relationship:42}]);r.invalid=42;
 const b=(await f.backlinks()).backlinks;assert.equal(b.records.length,1);assert.equal(b.records[0].status,'archived');assert.equal(b.records[0].reviewStatus,'disputed');assert.equal(b.records[0].deleted,true);assert.equal(b.records[0].sourceVersion,null);assert.equal(b.total,null);assert.equal(b.knownMatches,1);assert.equal(b.coverage.status,'partial');assert.equal(b.coverage.unknownVersions,1);assert.equal(b.coverage.invalidRecords,2);assert.equal(b.coverage.invalidLinks,1);
});

test('deterministic pages bind target/account/size and projected evidence; replay is read-only and changed pages require restart',async t=>{
 const f=await setup(t,5),first=(await f.backlinks({backlinkLimit:2})).backlinks;assert.deepEqual(first.records.map(r=>r.recordId),['source000','source001']);assert.equal(first.total,5);assert.equal(first.hasMore,true);assert.ok(first.nextCursor.length<=240);
 const args={backlinkLimit:2,backlinkCursor:first.nextCursor},second=(await f.backlinks(args)).backlinks;assert.deepEqual(second.records.map(r=>r.recordId),['source002','source003']);assert.deepEqual((await f.backlinks(args)).backlinks,second);
 const last=(await f.backlinks({...args,backlinkCursor:second.nextCursor})).backlinks;assert.deepEqual(last.records.map(r=>r.recordId),['source004']);assert.equal(last.hasMore,false);assert.equal(last.nextCursor,null);
 const before=f.reads().length;for(const change of [{backlinkLimit:1},{recordId:'other'}])await assert.rejects(f.backlinks({...args,...change}),e=>e.status===409);await assert.rejects(f.call({...args,includeBacklinks:true},{user_id:'other-owner',id_token:'synthetic-other'}),e=>e.status===409);assert.equal(f.reads().length,before);
 f.context.records.source004.version++;await assert.rejects(f.backlinks(args),e=>e.status===409&&/restart/i.test(e.message));assert.ok(f.calls.every(c=>c.method==='GET'));assert.equal(f.providerCalls,0);
});

test('empty backlinks, missing targets, malformed archives and unavailable reads remain distinct',async t=>{
 const f=await setup(t,0);assert.equal((await f.backlinks()).backlinks.total,0);delete f.context.records.target;await assert.rejects(f.backlinks(),e=>e.status===404);
 f.db.get('user-context/'+f.uid).value={records:'malformed'};await assert.rejects(f.backlinks(),e=>e.status===503);
 f.unavailable.add('user-context/'+f.uid);await assert.rejects(f.backlinks(),e=>[403,503].includes(e.status));
});

test('bad options and cursor shapes reject before private source reads, including options on unsupported actions',async t=>{
 const f=await setup(t),encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 const bad=[{includeBacklinks:'yes'},{backlinkLimit:1},{includeBacklinks:false,backlinkCursor:'bad'},{includeBacklinks:true,backlinkLimit:0},{includeBacklinks:true,backlinkLimit:101},{includeBacklinks:true,backlinkCursor:3},{includeBacklinks:true,backlinkCursor:'not-json'},{includeBacklinks:true,backlinkCursor:encode({s:'a'.repeat(64),h:'b'.repeat(64),o:-1})},{includeBacklinks:true,recordId:'../foreign'}];
 for(const args of bad)await assert.rejects(f.call(args),e=>e.status===400);await assert.rejects(callContext('get_context_history',{recordId:'target',includeBacklinks:true},f.token,f.env),e=>e.status===400);assert.equal(f.reads().length,0);
});

test('installed record/link bounds fail without truncated success; Firebase numeric-keyed records retain canonical identities',async t=>{
 const f=await setup(t,1000);await assert.rejects(f.backlinks(),e=>e.status===413);f.context.records={target:record('target'),a:record('a',Array.from({length:31},()=>link()))};await assert.rejects(f.backlinks(),e=>e.status===413);
 f.context.records=[record('0'),null,record('wrong',[link('0')])];const b=(await f.call({recordId:'0',includeBacklinks:true})).backlinks;assert.equal(b.records[0].reference,'livingContext:2');assert.equal(b.records[0].recordId,'2');assert.equal(b.coverage.status,'complete');
});

test('real authenticated website handler preserves private caching, account isolation and source archives',async t=>{
 const f=await setup(t),before=JSON.stringify([...f.db]),bucket=JSON.stringify([...f.env.BUCKET.objects]),jwt='h.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.s';
 const request=(args,linked=true)=>new Request('https://site.test/api/context?action=get_context_record&args='+encodeURIComponent(JSON.stringify(args)),{headers:linked?{Authorization:'Bearer '+jwt,'oai-authenticated-user-id':'synthetic-caller'}:{}});
 const response=await handleContext(request({recordId:'target',includeBacklinks:true,backlinkLimit:1}),f.env);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');assert.equal((await response.json()).backlinks.records.length,1);assert.equal((await handleContext(request({recordId:'target',includeBacklinks:true},false),f.env)).status,401);
 await assert.rejects(f.call({includeBacklinks:true},{user_id:'other-owner',id_token:'synthetic-other'}),e=>e.status===404);assert.equal(JSON.stringify([...f.db]),before);assert.equal(JSON.stringify([...f.env.BUCKET.objects]),bucket);assert.equal(f.providerCalls,0);assert.ok(f.reads().every(c=>c.method==='GET'));
});

test('native MCP wrapper discovers the extended existing action without adding a runner or copying records',async t=>{
 const f=await setup(t);await f.env.BUCKET.put('chatgpt-links/backlink-test.json',JSON.stringify({uid:f.uid,refreshToken:'synthetic-refresh'}));const before=JSON.stringify([...f.db]);
 const request=(linked,args)=>new Request('https://site.test/mcp',{method:'POST',headers:{...(linked?{'oai-authenticated-user-id':'backlink-test'}:{}),'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'manage_desktop',arguments:{action:'get_context_record',arguments:args}}})});
 const response=await (await handleDesktop(request(true,{recordId:'target',includeBacklinks:true,backlinkLimit:2}),f.env)).json();assert.equal(response.result.isError,undefined);assert.equal(JSON.parse(response.result.content[0].text).backlinks.records.length,2);assert.equal((await handleDesktop(request(false,{recordId:'target',includeBacklinks:true}),f.env)).status,401);
 const definition=contextTools.find(t=>t.name==='get_context_record');assert.equal(definition.inputSchema.properties.includeBacklinks.type,'boolean');assert.equal(definition.annotations.readOnlyHint,true);assert.equal(contextTools.length,25);assert.equal(integrationSnapshot(contextTools).contextBacklinks.sourceModule,'livingContext');assert.equal(JSON.stringify([...f.db]),before);assert.equal(f.providerCalls,0);
});

test('the exact installed source bound pages every matching identity once at the maximum page size',async t=>{
 const f=await setup(t,999),ids=[];let cursor;
 do{const b=(await f.backlinks({backlinkLimit:100,...(cursor?{backlinkCursor:cursor}:{})})).backlinks;assert.equal(b.total,999);assert.ok(b.records.length<=100);ids.push(...b.records.map(r=>r.recordId));cursor=b.nextCursor;}while(cursor);
 assert.equal(ids.length,999);assert.equal(new Set(ids).size,999);assert.deepEqual(ids,[...ids].sort());assert.equal(f.providerCalls,0);
});

test('source label, status and title changes invalidate projected pages even if a legacy version did not change',async t=>{
 for(const field of ['title','status','relationship'])await t.test(field,async t=>{const f=await setup(t),b=(await f.backlinks({backlinkLimit:1})).backlinks,source=f.context.records.source002;if(field==='relationship')source.relatedRecords[0].relationship='Changed literal label';else source[field]=field==='status'?'archived':'Changed source title';await assert.rejects(f.backlinks({backlinkLimit:1,backlinkCursor:b.nextCursor}),e=>e.status===409);});
});

test('oversized archives, malformed targets and empty accounts fail without claiming empty backlink coverage',async t=>{
 const f=await setup(t);f.context.revisions={large:'x'.repeat(8_000_001)};await assert.rejects(f.backlinks(),e=>e.status===413);delete f.context.revisions.large;f.context.records.target=42;await assert.rejects(f.backlinks(),e=>e.status===503);f.db.get('user-context/'+f.uid).value=null;await assert.rejects(f.backlinks(),e=>e.status===404);
});

test('another account with the same target ID sees only its own sources',async t=>{
 const f=await setup(t),other={records:{target:record('target'),other_only:record('other_only',[link()])}};f.db.set('user-context/other-owner',{value:other,etag:'other-1'});
 const result=await f.call({includeBacklinks:true},{user_id:'other-owner',id_token:'synthetic-other'});assert.deepEqual(result.backlinks.records.map(r=>r.recordId),['other_only']);assert.ok(!(await f.backlinks()).backlinks.records.some(r=>r.recordId==='other_only'));assert.equal(f.providerCalls,0);assert.ok(f.reads().every(c=>c.method==='GET'));
});
