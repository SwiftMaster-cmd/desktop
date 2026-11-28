import test from 'node:test';
import assert from 'node:assert/strict';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {callHeartbeat,handleHeartbeat} from '../worker/intelligence-heartbeat.mjs';
import {tools,handleDesktop} from '../worker/desktop.mjs';
import {emptyHeartbeat,heartbeatSummary} from '../src/intelligence-heartbeat.mjs';
import {cognitiveIds,cognitiveSeeds,readCognitive,mutateCognitive} from '../src/cognitive-operations.mjs';
import {developmentGraph} from '../src/development.mjs';
import {getUIRegistry} from '../src/ui-registry.mjs';
import {discoverSchema,integrationSnapshot} from '../src/integration.mjs';
const request=()=>crypto.randomUUID();
const receipts=()=>[{id:'receipt_synthetic_1',status:'complete',startedAt:'2026-11-27T10:00:00Z',finishedAt:'2026-11-27T10:01:00Z',sourceReferences:['livingContext:source-a'],sourceVersions:{'livingContext:source-a':2},outputIds:['insight-a'],usage:{input_tokens:120,output_tokens:20},reservedCents:5},{id:'receipt_synthetic_2',status:'failed',finishedAt:'2026-11-27T10:02:00Z',sourceReferences:['notes:source-b'],outputIds:[]}];
async function fixture(t){const f=await heartbeatFixture(),original=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=original);const root=emptyHeartbeat();root.runs=receipts();root.config.enabled=true;root.config.version=3;root.budgets.synthetic={reservedCents:10};await f.env.BUCKET.put('user-intelligence-heartbeat/'+f.uid+'.json',JSON.stringify(root));f.call=(name,args={},actor='assistant')=>callHeartbeat(name,args,f.token,f.env,tools,{actor,caller:'synthetic-caller'});return f;}
const update=(extra={})=>({operationId:'recall',expectedVersion:1,changes:{priority:'low'},requestId:request(),...extra});
const link=(extra={})=>({operationId:'recall',expectedVersion:1,receiptId:'receipt_synthetic_1',sourceReferences:['livingContext:source-a'],outputIds:['insight-a'],validationStatus:'passed',checks:[{id:'traceability',passed:true},{id:'contract',passed:true}],requestId:request(),...extra});
test('nine stable contracts expose descriptive methods and costs without inventing execution or legacy history',()=>{
 const root=emptyHeartbeat();root.runs=receipts();const before=JSON.stringify(root),r=readCognitive(root,'get_cognitive_operation_registry',{},tools);assert.deepEqual(cognitiveIds,['recall','connect','discover','verify','reconcile','compress','prioritize','consolidate','reflect']);assert.equal(r.registeredCount,9);assert.deepEqual(r.methods,['algorithm','local-llm','external-ai']);
 for(const id of cognitiveIds){const o=readCognitive(root,'get_cognitive_operation',{operationId:id},tools).operation;assert.equal(o.id,id);assert.equal(o.version,1);assert.ok(o.purpose.length>20);assert.ok(r.methods.includes(o.executionMethod));assert.ok(o.inputContract.required.length);assert.ok(o.outputContract.required.length);assert.ok(o.validationRequirements.length>=2);assert.equal(o.runner.enabled,id==='recall');assert.equal(o.executionStatus.status,'not-recorded');assert.equal(o.executionStatus.linkedReceiptCount,0);assert.equal(o.estimatedResourceCost.estimatedCostCents,null);assert.ok(o.existingActions.every(a=>a.available),'unresolved existing action for '+id);}
 assert.equal(JSON.stringify(root),before);assert.equal(readCognitive(root,'get_cognitive_operation_registry',{method:'local-llm'},tools).operations.length,0);assert.throws(()=>readCognitive(root,'get_cognitive_operation',{operationId:'constructor'}),e=>e.status===400);
});
test('registry reads use only the existing account archive; no model/source request, new job or setting change',async t=>{
 const f=await fixture(t),before=JSON.stringify(f.root());globalThis.fetch=async()=>{throw Error('Registry must not call providers or source APIs');};
 for(const [name,args]of [['get_cognitive_operation_registry',{}],['get_cognitive_operation',{operationId:'reflect'}],['get_cognitive_operation_history',{operationId:'recall'}]])await f.call(name,args);
 assert.equal(JSON.stringify(f.root()),before);assert.equal(f.providerCalls,0);assert.equal(heartbeatSummary(f.root()).cognitiveRegistry,undefined);
});
test('metadata updates are atomic, idempotent, versioned and cannot change runners, contracts, budgets or worker policy',async t=>{
 const f=await fixture(t),before=f.root(),a=update();f.env.BUCKET.conflicts=1;const first=await f.call('update_cognitive_operation',a);assert.equal(first.operation.version,2);assert.equal(first.metadataOnly,true);assert.equal((await f.call('update_cognitive_operation',a)).replayed,true);const after=f.root();assert.equal(after.cognitiveRegistry.revisions.recall.length,2);assert.equal(after.events.length,1);for(const k of ['jobs','runs','config','budgets'])assert.deepEqual(after[k],before[k]);
 await assert.rejects(f.call('update_cognitive_operation',update()),e=>e.status===409);await assert.rejects(f.call('update_cognitive_operation',{...a,changes:{priority:'high'}}),e=>e.status===409);
 for(const changes of [{executionMethod:'local-llm'},{runner:{enabled:true}},{priority:'critical'},{inputContract:{}},{},null])await assert.rejects(f.call('update_cognitive_operation',update({expectedVersion:2,changes})),e=>e.status===400);
});
test('descriptive estimates require a basis and honest unknown quantities; limits and types are checked server-side',async t=>{
 const f=await fixture(t),cost=cognitiveSeeds.recall.estimatedResourceCost;
 for(const bad of [{...cost,basis:''},{...cost,estimatedTokens:'100'},{...cost,estimatedDurationMs:-1},{...cost,estimatedCostCents:Infinity},{...cost,currency:'unknown'},{...cost,secret:'forbidden'}])await assert.rejects(f.call('update_cognitive_operation',update({changes:{estimatedResourceCost:bad}})),e=>e.status===400);
 const r=await f.call('update_cognitive_operation',update({changes:{estimatedResourceCost:{...cost,estimatedTokens:500,basis:'Explicit synthetic estimate, not a measurement.'}}}));assert.equal(r.operation.estimatedResourceCost.estimatedTokens,500);assert.deepEqual(f.root().config, {...emptyHeartbeat().config,enabled:true,version:3});
});
test('receipt association reuses original executions, validates traceability and never duplicates or rewrites them',async t=>{
 const f=await fixture(t),before=f.root().runs,a=link();const saved=await f.call('link_cognitive_operation_receipt',a);assert.equal(saved.metadataOnly,true);assert.equal(saved.link.validationKind,'provider-reported');assert.equal(saved.link.receipt.id,a.receiptId);assert.deepEqual(f.root().runs,before);assert.equal((await f.call('link_cognitive_operation_receipt',a)).replayed,true);assert.equal(f.root().cognitiveRegistry.links.length,1);
 await assert.rejects(f.call('link_cognitive_operation_receipt',link()),e=>e.status===409);
 const h=await f.call('get_cognitive_operation_history',{operationId:'recall'});assert.equal(h.records.length,1);assert.deepEqual(h.records[0].sourceReferences,a.sourceReferences);assert.equal(h.records[0].receipt.sourceVersions['livingContext:source-a'],2);assert.equal(h.executionStatus.status,'reported-validated');
});
test('foreign/missing receipts, unsupported citations and false successful validations are rejected',async t=>{
 const f=await fixture(t);
 for(const a of [link({receiptId:'another-account-receipt'}),link({sourceReferences:['notes:not-in-receipt']}),link({outputIds:['unowned-output']}),link({sourceReferences:[],outputIds:[]}),link({checks:[{id:'traceability',passed:true}]}),link({checks:[{id:'traceability',passed:true},{id:'traceability',passed:true}]}),link({checks:[{id:'traceability',passed:true},{id:'contract',passed:false}]}),link({receiptId:'receipt_synthetic_2',sourceReferences:['notes:source-b'],outputIds:[]})])await assert.rejects(f.call('link_cognitive_operation_receipt',a),e=>[400,404].includes(e.status));
 assert.equal(f.root().cognitiveRegistry,undefined);
 const failed=await f.call('link_cognitive_operation_receipt',link({receiptId:'receipt_synthetic_2',sourceReferences:['notes:source-b'],outputIds:[],validationStatus:'failed',checks:[{id:'traceability',passed:true},{id:'contract',passed:false}]}));assert.equal(failed.link.receipt.status,'failed');assert.equal((await f.call('get_cognitive_operation',{operationId:'recall'})).operation.executionStatus.status,'reported-failure');
});
test('cross-account archives, missing authentication and extra ownership/scheduling arguments cannot leak or broaden access',async t=>{
 const f=await fixture(t);await f.call('link_cognitive_operation_receipt',link());const other={user_id:'different-owner',id_token:'synthetic-other'};
 const own=await callHeartbeat('get_cognitive_operation_history',{operationId:'recall'},other,f.env,tools);assert.equal(own.records.length,0);
 await assert.rejects(callHeartbeat('link_cognitive_operation_receipt',link(),other,f.env,tools),e=>e.status===404);await assert.rejects(callHeartbeat('get_cognitive_operation_registry',{},null,f.env,tools),e=>e.status===401);
 for(const a of [{uid:f.uid},{run:true},{provider:'new-provider'},{scheduleId:'new-schedule'}])await assert.rejects(f.call('get_cognitive_operation_registry',a),e=>e.status===400);
});
test('sparse history cursors preserve versions and expose missing original receipts as unavailable',async t=>{
 const f=await fixture(t);await f.call('update_cognitive_operation',update());await f.call('link_cognitive_operation_receipt',link({expectedVersion:2}));await f.call('update_cognitive_operation',update({expectedVersion:2,changes:{priority:'high'}}));await f.call('link_cognitive_operation_receipt',link({expectedVersion:3,receiptId:'receipt_synthetic_2',sourceReferences:['notes:source-b'],outputIds:[],validationStatus:'unreviewed',checks:[]}));
 const first=await f.call('get_cognitive_operation_history',{operationId:'recall',limit:1});assert.equal(first.records.length,1);assert.equal(first.hasMore,true);assert.equal(first.definitionHistory.length,3);const second=await f.call('get_cognitive_operation_history',{operationId:'recall',limit:1,cursor:first.nextCursor});assert.equal(second.records.length,1);assert.notEqual(first.records[0].id,second.records[0].id);assert.equal(second.hasMore,false);
 const root=f.root();root.runs=root.runs.filter(r=>r.id!=='receipt_synthetic_2');await f.env.BUCKET.put('user-intelligence-heartbeat/'+f.uid+'.json',JSON.stringify(root));const history=await f.call('get_cognitive_operation_history',{operationId:'recall'});assert.equal(history.records[1].receiptAvailability,'unavailable');assert.equal(history.records[1].receipt,null);assert.equal(history.executionStatus.status,'receipt-unavailable');
});
test('unknown archive versions fail visibly, and export reuses the existing owner-only history path',async t=>{
 const f=await fixture(t);await f.call('update_cognitive_operation',update());const exported=await f.call('get_heartbeat_export',{},'user');assert.equal(exported.archive.cognitiveRegistry.revisions.recall.length,2);await assert.rejects(f.call('get_heartbeat_export'),e=>e.status===403);assert.equal(heartbeatSummary(f.root()).cognitiveRegistry,undefined);
 const root=f.root();root.cognitiveRegistry.schemaVersion=99;await f.env.BUCKET.put('user-intelligence-heartbeat/'+f.uid+'.json',JSON.stringify(root));await assert.rejects(f.call('get_cognitive_operation_registry'),e=>e.status===503);
});
test('Desktop HTTP and MCP share authenticated live contracts with no provider execution',async t=>{
 const f=await fixture(t);await f.env.BUCKET.put('chatgpt-links/synthetic-caller.json',JSON.stringify({uid:f.uid,refreshToken:'synthetic-refresh'}));
 const token='h.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.s';
 const req=(method,body,origin='https://site.test')=>new Request('https://site.test/api/intelligence-heartbeat'+(method==='GET'?'?action=get_cognitive_operation_registry':''),{method,headers:{origin,Authorization:'Bearer '+token,'oai-authenticated-user-id':'synthetic-caller','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 assert.equal((await (await handleHeartbeat(req('GET'),f.env,tools)).json()).registeredCount,9);assert.equal((await handleHeartbeat(req('POST',{action:'update_cognitive_operation',args:update()}),f.env,tools)).status,200);assert.equal((await handleHeartbeat(req('POST',{action:'update_cognitive_operation',args:update()},'https://evil.test'),f.env,tools)).status,403);
 assert.equal((await handleHeartbeat(new Request('https://site.test/api/intelligence-heartbeat?action=get_cognitive_operation_registry'),f.env,tools)).status,401);
 const invoke=(name,args)=>handleDesktop(new Request('https://site.test/mcp',{method:'POST',headers:{'Content-Type':'application/json','oai-authenticated-user-id':'synthetic-caller'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),f.env);
 const response=await invoke('manage_desktop',{action:'get_cognitive_operation',arguments:{operationId:'recall'}}),result=(await response.json()).result;assert.ok(!result.isError);assert.equal(JSON.parse(result.content[0].text).operation.version,2);
 const denied=await (await invoke('manage_desktop',{action:'execute_cognitive_operation',arguments:{}})).json();assert.ok(denied.result?.isError||denied.error);assert.ok(!tools.some(t=>t.name==='execute_cognitive_operation'));assert.equal(f.providerCalls,0);assert.deepEqual(f.root().jobs,{});
});
test('capability, schema, UI and graph discovery expose the registry and only the explicit Recall runner',()=>{
 const c=integrationSnapshot(tools).cognitiveOperationRegistry;assert.equal(c.available,true);assert.equal(c.executionEnabled,true);assert.deepEqual(c.enabledOperations,['recall']);assert.equal(c.modelRouting,false);assert.equal(c.scheduling,false);assert.equal(c.operationIds.length,9);const schemas=discoverSchema(tools).tools.filter(t=>/cognitive_operation/.test(t.name));assert.equal(schemas.length,5);assert.equal(getUIRegistry(tools,{pageId:'ui.page.cognitive'}).pages[0].actions.length,6);const graph=developmentGraph(tools);assert.equal(graph.nodes.find(n=>n.id==='cognitive').parentId,'intelligence');for(const tool of schemas)assert.equal(graph.nodes.find(n=>n.id==='action:'+tool.name).parentId,'cognitive');
});
test('current definitions do not inherit validation from an earlier version, and uncertain source status remains explicit',async t=>{
 const f=await fixture(t);await f.call('link_cognitive_operation_receipt',link());await f.call('update_cognitive_operation',update());const o=(await f.call('get_cognitive_operation',{operationId:'recall'})).operation;assert.equal(o.executionStatus.status,'previous-version-evidence');assert.equal(o.executionStatus.currentDefinitionVersion,2);assert.equal(o.executionStatus.lastDefinitionVersion,1);
 const root=f.root();root.runs[0].status='uncertain';await f.env.BUCKET.put('user-intelligence-heartbeat/'+f.uid+'.json',JSON.stringify(root));assert.equal((await f.call('get_cognitive_operation',{operationId:'recall'})).operation.executionStatus.status,'previous-version-evidence');
 await f.call('link_cognitive_operation_receipt',link({operationId:'connect',validationStatus:'unreviewed',checks:[]}));assert.equal((await f.call('get_cognitive_operation',{operationId:'connect'})).operation.executionStatus.status,'source-uncertain');
});
test('reconciliation evidence uses the existing aggregate receipt and its exact affected identities, without new execution records',async t=>{
 const f=await fixture(t),r=f.root();r.runs.push({id:'composition_synthetic',status:'reconciliation',finishedAt:'2026-11-27T12:00:00Z',compositions:[{compositionId:'engagement',status:'succeeded',affectedRecords:[{reference:'notes:changed-note',status:'outdated'}]}]});await f.env.BUCKET.put('user-intelligence-heartbeat/'+f.uid+'.json',JSON.stringify(r));
 const a=link({operationId:'reconcile',receiptId:'composition_synthetic',sourceReferences:['notes:changed-note'],outputIds:[],checks:[{id:'traceability',passed:true},{id:'contract',passed:true},{id:'preservation',passed:true}]});const saved=await f.call('link_cognitive_operation_receipt',a);assert.equal(saved.link.receipt.status,'reconciliation');assert.deepEqual(saved.link.receipt.sourceReferences,['notes:changed-note']);assert.deepEqual(f.root().runs,r.runs);const partial=f.root();partial.runs.push({...r.runs.at(-1),id:'composition_partial',compositions:[{compositionId:'engagement',status:'partial',affectedRecords:[{reference:'notes:changed-note',status:'outdated'}]}]});await f.env.BUCKET.put('user-intelligence-heartbeat/'+f.uid+'.json',JSON.stringify(partial));await assert.rejects(f.call('link_cognitive_operation_receipt',{...a,receiptId:'composition_partial',requestId:request()}),e=>e.status===400);
});
test('malformed registry state is unavailable rather than silently treated as empty',()=>{
 for(const saved of [null,{schemaVersion:1},{schemaVersion:1,sequence:0,definitions:[],revisions:{},links:[]},{schemaVersion:1,sequence:-1,definitions:{},revisions:{},links:[]}]){const root=emptyHeartbeat();root.cognitiveRegistry=saved;assert.throws(()=>readCognitive(root,'get_cognitive_operation_registry'),e=>e.status===503);}
});
