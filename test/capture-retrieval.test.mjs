import test from 'node:test';
import assert from 'node:assert/strict';
import {timelineFilters,contextOperationReceipt} from '../src/capture-retrieval.mjs';
import {mutateContext,contextQuery} from '../src/living-context.mjs';
import {callContext,handleContext,contextTools} from '../worker/living-context.mjs';
import {handleDesktop,tools} from '../worker/desktop.mjs';
import {integrationSnapshot} from '../src/integration.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';

const now='2026-11-28T17:00:00.000Z',requestId='capture-source-retrieval-001';
const source=(reference,observedAt)=>({type:'conversation',reference,excerpt:'An explicitly supplied synthetic statement.',observedAt});
const record=(id,reference='conversation:one',observedAt='2026-11-27T12:00:00Z',extra={})=>({id,title:id,summary:'Synthetic source material',category:'preferences',version:1,status:'active',knowledgeType:'user-statement',source:source(reference,observedAt),createdAt:now,updatedAt:now,...extra});
const query=(root,args={})=>contextQuery(root,args,'timeline',now);
const batch={reference:'conversation:one',excerpt:'I prefer a brief routine.',observedAt:'2026-11-27T12:00:00Z',summary:'A synthetic conversation summary',entries:[{category:'preferences',title:'A brief routine',knowledgeType:'user-statement'}],requestId};
async function fixture(t){const f=await heartbeatFixture(),old=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);f.context=()=>f.db.get('user-context/'+f.uid).value;return f;}

test('exact source filters precede pagination and combine with timeframe, type and literal text',()=>{
 const records={};for(let i=0;i<120;i++)records['noise'+i]=record('noise'+i,'conversation:other');
 records.a=record('a','conversation:one',undefined,{timeframe:'past',recordType:'experience',occurredAt:'2020-01-01T00:00:00Z'});
 records.b=record('b','conversation:one-extra',undefined,{timeframe:'past',recordType:'experience'});
 records.c=record('c','conversation:one',undefined,{timeframe:'past',recordType:'experience',occurredAt:'2021-01-01T00:00:00Z'});
 records.d=record('d','conversation:one',undefined,{timeframe:'future',recordType:'idea'});
 const args={sourceReference:' conversation:one ',timeframe:'past',recordTypes:['experience'],query:'Synthetic',limit:1};
 const first=query({records},args),second=query({records},{...args,cursor:first.nextCursor});assert.equal(first.total,2);assert.deepEqual(first.records.map(r=>r.id),['c']);assert.deepEqual(second.records.map(r=>r.id),['a']);assert.equal(second.hasMore,false);assert.equal(second.nextCursor,null);assert.equal(first.retrievalScope.sourceReference,'conversation:one');
});
test('observation ranges are inclusive, timezone-aware and do not fall back to occurrence or update dates',()=>{
 const root={records:{a:record('a','conversation:one','2026-11-27T06:00:00-06:00',{occurredAt:'1990-01-01T00:00:00Z'}),b:record('b','conversation:one','2026-11-27T13:00:00Z'),c:record('c','conversation:one',null),d:record('d','conversation:one','2026-11-27'),e:record('e','conversation:other','2026-11-27T12:00:00Z')}};
 assert.deepEqual(query(root,{sourceReference:'conversation:one',observedFrom:'2026-11-27T12:00:00Z',observedUntil:'2026-11-27T12:00:00Z'}).records.map(r=>r.id),['a']);
 assert.equal(query(root,{sourceReference:'conversation:one',observedUntil:'2026-11-27T13:00:00Z'}).total,2);assert.equal(query(root,{sourceReference:'conversation:one',observedFrom:'2026-11-28T00:00:00Z'}).total,0);
 assert.match(query(root,{observedFrom:'2026-11-27T12:00:00Z'}).retrievalScope.notice,/distinct from occurrence/);
});
test('legacy unfiltered ordering, archived inclusion and shape remain unchanged',()=>{
 const root={records:{old:record('old',undefined,undefined,{timeframe:'past',occurredAt:'2000-01-01T00:00:00Z'}),future:record('future',undefined,undefined,{timeframe:'future',targetAt:'2030-01-01T00:00:00Z'}),archived:record('archived',undefined,undefined,{status:'archived'})}};
 const result=query(root);assert.deepEqual(result.records.map(r=>r.id),['future','old']);assert.equal(result.operationReceipt,undefined);assert.equal(result.retrievalScope,undefined);assert.equal(query(root,{includeArchived:true}).total,3);assert.equal(query(root,{limit:30,query:'',categories:['preferences'],includeArchived:false}).total,2);assert.equal(query(root,{categories:['projects']}).total,0);
});
test('unknown request never falls back to unrelated records or claims the operation failed',()=>{
 const root={records:{unrelated:record('unrelated')},operations:{}};const before=JSON.stringify(root),result=query(root,{operationRequestId:requestId});assert.equal(result.total,0);assert.deepEqual(result.records,[]);assert.equal(result.operationReceipt.status,'not-found');assert.equal(result.operationReceipt.originatingAction,null);assert.match(result.operationReceipt.notice,/does not prove failure/);assert.equal(JSON.stringify(root),before);
});
test('existing capture receipts survive retries and distinguish committed versions from corrected current content',async t=>{
 const f=await fixture(t),saved=await callContext('capture_conversation',batch,f.token,f.env);assert.equal(saved.records.length,2);assert.equal((await callContext('capture_conversation',batch,f.token,f.env)).alreadyApplied,true);
 const id=saved.records[1].id;await callContext('update_context_record',{recordId:id,expectedVersion:1,changes:{summary:'Owner correction',source:source('conversation:corrected','2026-11-28T10:00:00Z')},changeReason:'Synthetic correction',requestId:'capture-owner-correction-001'},f.token,f.env,{actor:'user'});
 const before=JSON.stringify([...f.db]),start=f.calls.length,result=await callContext('get_life_timeline',{operationRequestId:requestId},f.token,f.env);assert.equal(result.operationReceipt.status,'recorded');assert.equal(result.operationReceipt.originatingAction,null);assert.equal(result.total,2);
 const receipt=result.operationReceipt.records.find(r=>r.reference==='livingContext:'+id);assert.equal(receipt.committedVersion,1);assert.equal(receipt.currentVersion,2);assert.equal(receipt.userLocked,true);assert.equal(receipt.committedSource.reference,'conversation:one');assert.equal(receipt.committedSource.observedAt,'2026-11-27T12:00:00.000Z');assert.equal(receipt.historyState,'available');assert.equal(receipt.readAction.name,'get_context_record');assert.equal(receipt.historyAction.name,'get_context_history');assert.equal(result.records.find(r=>r.id===id).summary,'Owner correction');
 assert.equal(JSON.stringify([...f.db]),before);assert.deepEqual(f.calls.slice(start).map(c=>c.method),['GET']);assert.equal(f.providerCalls,0);assert.equal((await callContext('get_life_timeline',{operationRequestId:requestId,sourceReference:'conversation:one'},f.token,f.env)).total,1);
});
test('receipt metadata remains inspectable when current records are archived, missing or malformed',()=>{
 const root={records:{a:record('incorrect-embedded-id',undefined,undefined,{status:'archived'}),b:'malformed'},revisions:{a:{1:{...record('a'),source:{...source('conversation:one',now),excerpt:'must-not-project'},details:'must-not-project'}}},operations:{[requestId]:{recordIds:['a','b','c'],versions:[1,2,0],fingerprint:'must-not-project',payload:'must-not-project'}}};
 const before=JSON.stringify(root),result=query(root,{operationRequestId:requestId});assert.equal(result.total,0);assert.deepEqual(result.operationReceipt.records.map(r=>r.currentState),['available','unavailable','missing']);assert.equal(result.operationReceipt.records[2].historyState,'unavailable');assert.equal(result.operationReceipt.records[2].committedAt,null);assert.equal(result.operationReceipt.records[2].currentVersion,null);assert.equal(query(root,{operationRequestId:requestId,includeArchived:true}).records[0].id,'a');assert.ok(!JSON.stringify(result.operationReceipt).includes('must-not-project'));assert.equal(JSON.stringify(root),before);
});
test('valid batches that update one record more than once preserve each committed result without duplicate current records',()=>{
 const root={records:{a:record('a',undefined,undefined,{version:3})},revisions:{a:{2:record('a',undefined,undefined,{version:2}),3:record('a',undefined,undefined,{version:3})}},operations:{[requestId]:{recordIds:['a','a'],versions:[2,3]}}};const result=query(root,{operationRequestId:requestId});assert.equal(result.records.length,1);assert.equal(result.total,1);assert.deepEqual(result.operationReceipt.records.map(r=>[r.operationIndex,r.committedVersion,r.currentVersion]),[[0,2,3],[1,3,3]]);
});
test('malformed receipts fail explicitly instead of fabricating empty successful captures',()=>{
 for(const receipt of ['invalid',{recordIds:[],versions:[]},{recordIds:['a'],versions:['1']},{recordIds:['../x'],versions:[1]},{recordIds:['a'],versions:[]},{recordIds:['a'],versions:[-1]},{recordIds:Array.from({length:21},(_,i)=>'a'+i),versions:Array(21).fill(1)}])assert.throws(()=>contextOperationReceipt({operations:{[requestId]:receipt}},requestId),e=>e.status===503&&/malformed/.test(e.message));
 assert.equal(contextOperationReceipt({operations:{}},'constructor').status,'not-found');
});
test('invalid filters and pagination fail before any private source reads',async t=>{
 const f=await fixture(t);for(const args of [{sourceReference:null},{sourceReference:''},{sourceReference:1},{sourceReference:'x'.repeat(1001)},{observedFrom:'yesterday'},{observedFrom:'2026-11-27'},{observedUntil:null},{observedFrom:now,observedUntil:'2020-01-01T00:00:00Z'},{operationRequestId:'../other'},{limit:0},{limit:null},{cursor:'bad'},{cursor:1},{userId:'another-owner'}])await assert.rejects(callContext('get_life_timeline',args,f.token,f.env),e=>e.status===400);
 assert.equal(f.calls.length,0);assert.throws(()=>timelineFilters({operationRequestId:null}),e=>e.status===400);
});
test('account scope, read failures and unknown request IDs are honest without any source writes',async t=>{
 const f=await fixture(t);await callContext('capture_conversation',batch,f.token,f.env);const before=JSON.stringify([...f.db]),start=f.calls.length;
 const other=await callContext('get_life_timeline',{operationRequestId:requestId},{user_id:'another-owner',id_token:'synthetic-other'},f.env);assert.equal(other.total,0);assert.equal(other.operationReceipt.status,'not-found');assert.equal(f.calls.at(-1).path,'user-context/another-owner');
 await assert.rejects(callContext('get_life_timeline',{operationRequestId:requestId},{},f.env),e=>e.status===401);f.unavailable.add('user-context/');await assert.rejects(callContext('get_life_timeline',{operationRequestId:requestId},f.token,f.env),e=>e.status===403);assert.equal(JSON.stringify([...f.db]),before);assert.ok(f.calls.slice(start).every(c=>c.method==='GET'));assert.equal(f.providerCalls,0);
});
test('live schema and capabilities extend the original Timeline action without another endpoint or tool',()=>{
 const timeline=contextTools.find(t=>t.name==='get_life_timeline');assert.equal(contextTools.length,25);assert.equal(timeline.annotations.readOnlyHint,true);for(const key of ['sourceReference','observedFrom','observedUntil','operationRequestId'])assert.ok(timeline.inputSchema.properties[key]);assert.equal(tools.filter(t=>t.name==='get_life_timeline').length,1);
 const capability=integrationSnapshot(tools).captureRetrieval;assert.equal(capability.available,true);assert.equal(capability.action,'get_life_timeline');assert.equal(capability.previewAvailable,false);assert.equal(capability.continuousIngestion,false);
});
test('authenticated website and MCP dispatch retrieve sourced captures; invalid and anonymous requests are rejected',async t=>{
 const f=await fixture(t);await callContext('capture_conversation',batch,f.token,f.env);await f.env.BUCKET.put('chatgpt-links/capture-test.json',JSON.stringify({uid:f.uid,refreshToken:'synthetic-refresh'}));const before=JSON.stringify([...f.db]),start=f.calls.length;
 const args={operationRequestId:requestId,sourceReference:'conversation:one'},url=new URL('https://site.test/api/context');url.searchParams.set('action','get_life_timeline');url.searchParams.set('args',JSON.stringify(args));const jwt='synthetic.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.signature';const response=await handleContext(new Request(url,{headers:{'oai-authenticated-user-id':'synthetic-caller',Authorization:'Bearer '+jwt}}),f.env);assert.equal(response.status,200);assert.equal((await response.json()).operationReceipt.status,'recorded');
 const request=(linked,arguments_)=>new Request('https://site.test/mcp',{method:'POST',headers:{...(linked?{'oai-authenticated-user-id':'capture-test'}:{}),'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'manage_desktop',arguments:{action:'get_life_timeline',arguments:arguments_}}})});
 const result=await (await handleDesktop(request(true,args),f.env)).json();assert.equal(JSON.parse(result.result.content[0].text).records.length,2);const invalid=await (await handleDesktop(request(true,{sourceReference:''}),f.env)).json();assert.equal(invalid.result.isError,true);assert.match(invalid.result.content[0].text,/sourceReference/);assert.equal((await handleDesktop(request(false,args),f.env)).status,401);assert.equal(JSON.stringify([...f.db]),before);assert.ok(f.calls.slice(start).filter(c=>c.path.startsWith('user-')).every(c=>c.method==='GET'));assert.equal(f.providerCalls,0);
});
