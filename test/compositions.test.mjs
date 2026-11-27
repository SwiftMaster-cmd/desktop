import test from 'node:test';
import assert from 'node:assert/strict';
import {compositionFixture} from '../scripts/qa/composition-fixture.mjs';
import {tools,handleDesktop} from '../worker/desktop.mjs';
import {callCompositions,handleCompositions,compositionTools} from '../worker/compositions.mjs';
import {emptyCompositionArchive,applyCompositionDefinition,compositionGraph,engagementCards} from '../src/compositions.mjs';
import {developmentGraph} from '../src/development.mjs';
import {callDevelopment} from '../worker/development.mjs';
import {intelligenceDashboard} from '../src/intelligence.mjs';
const request=()=>crypto.randomUUID();
function fixture(t){const f=compositionFixture(),old=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);f.call=(name,args={},options={})=>callCompositions(name,args,f.token,f.env,tools,{caller:'synthetic-caller',...options});return f;}
const run=f=>f.call('execute_composition',{compositionId:'engagement',expectedVersion:1,requestId:request()});

test('templates span levels, share tools and preserve hierarchy and explicit planned runners',async t=>{
 const f=fixture(t),catalogue=await f.call('list_compositions');assert.equal(catalogue.compositions.length,4);assert.equal(catalogue.compositions.find(item=>item.id==='daily-life').engine,'planned');
 const graph=await f.call('get_composition_dependencies',{compositionId:'engagement'}),original=developmentGraph(tools);
 for(const id of ['radar','livingContext','contacts'])assert.equal(graph.nodes.find(node=>node.id===id).parentId,original.nodes.find(node=>node.id===id).parentId);
 assert.equal(graph.nodes.find(node=>node.id==='radar').depth,4);assert.ok(graph.edges.some(edge=>edge.kind==='membership'));assert.ok(graph.edges.some(edge=>edge.direction==='write'));
 assert.equal(new Set(graph.edges.map(edge=>edge.id)).size,graph.edges.length);
 const full=await callDevelopment('get_development_graph',{},f.token,f.env,tools);assert.ok(full.nodes.some(node=>node.id==='composition:engagement'));assert.ok(full.edges.some(edge=>edge.kind==='composition-membership'));
 await assert.rejects(f.call('execute_composition',{compositionId:'daily-life',expectedVersion:1,requestId:request()}),error=>error.status===501);
});

test('versioned definitions reject invalid nodes/actions, cycles, unsupported adapters and permission widening',()=>{
 const root=emptyCompositionArchive(),base=root.definitions.engagement;
 for(const changes of [{members:[{nodeId:'unknown',actions:[]}]},{members:[{nodeId:'contacts',actions:['get_living_context']}]},{permissions:{readModules:['system'],writeActions:[]}},{permissions:{readModules:[],writeActions:['delete_everything']}},{freshness:{maxAgeMinutes:0,checkOnRead:true}},{engine:'engagement'}])assert.throws(()=>applyCompositionDefinition(root,{id:'engagement',expectedVersion:1,changes},tools));
 assert.throws(()=>applyCompositionDefinition(root,{id:'engagement',expectedVersion:0,changes:{name:'Wrong version'}},tools),error=>error.status===409);
 let next=applyCompositionDefinition(root,{id:'engagement',expectedVersion:1,changes:{dependsOn:['daily-life']}},tools).root;
 assert.throws(()=>applyCompositionDefinition(next,{id:'daily-life',expectedVersion:1,changes:{dependsOn:['engagement']}},tools),/cycle/);
 assert.equal(base.members[0].nodeId,'radar');assert.equal(root.definitions.engagement.version,1);
});

test('definition mutations are atomic, idempotent, scoped and retain immutable revisions',async t=>{
 const f=fixture(t),input={compositionId:'custom-purpose',changes:{name:'A custom purpose',purpose:'A synthetic test purpose.',members:[{nodeId:'notes',actions:['list_notes']}],permissions:{readModules:['notes'],writeActions:[]}},requestId:request()};
 const first=await f.call('create_composition',input);assert.equal(first.composition.engine,'briefing');assert.equal((await f.call('create_composition',input)).replayed,true);
 await assert.rejects(f.call('create_composition',{...input,changes:{...input.changes,name:'Different'}}),error=>error.status===409);
 const other=await callCompositions('list_compositions',{}, {...f.token,user_id:'other-owner'},f.env,tools);assert.ok(!other.compositions.some(item=>item.id==='custom-purpose'));
 f.env.BUCKET.conflictOnce=true;await assert.rejects(f.call('update_composition',{compositionId:'custom-purpose',expectedVersion:1,changes:{name:'Lost update'},requestId:request()}),error=>error.status===409);
 assert.equal((await f.call('get_composition_history',{compositionId:'custom-purpose'})).records.length,1);
 await f.call('update_composition',{compositionId:'custom-purpose',expectedVersion:1,changes:{name:'New title'},requestId:request()});assert.deepEqual((await f.call('get_composition_history',{compositionId:'custom-purpose'})).records.map(item=>item.version),[2,1]);
});

test('Engagement refresh is source-backed, deduplicates contacts/Harvest and never creates tasks',async t=>{
 const f=fixture(t),input={compositionId:'engagement',expectedVersion:1,requestId:request()};const result=await f.call('execute_composition',input);assert.equal(result.execution.status,'succeeded');assert.equal((await f.call('execute_composition',input)).replayed,true);
 const current=await f.call('get_composition',{compositionId:'engagement'});assert.ok(current.outputs.some(output=>output.id==='topic_fixture-radar'&&output.visible));assert.ok(current.outputs.some(output=>output.id==='your-footing'));
 const context=await f.call('get_composition_context',{compositionId:'engagement',inputs:{environmentId:'work',contactId:'person'},limit:20});assert.equal(new Set(context.records.map(row=>row.reference)).size,context.records.length);assert.equal(context.records.filter(row=>row.reference==='contacts:person').length,1);
 assert.ok(f.calls.every(call=>call.method==='GET'));const archive=JSON.parse(f.env.BUCKET.objects.get('user-compositions/'+f.uid+'.json').body);assert.equal(archive.operations[input.requestId].result.context,undefined);
 assert.equal(engagementCards(context,{mode:'rest'}).length,1);assert.match(engagementCards(context,{mode:'vent'})[0].summary,/without turning it into a task/);
});

test('source changes expose exact dependent identities, hide stale output, and reconcile without overwriting feedback',async t=>{
 const f=fixture(t);await run(f);let current=await f.call('get_composition',{compositionId:'engagement'});const footing=current.outputs.find(output=>output.id==='your-footing');
 await f.call('record_composition_feedback',{compositionId:'engagement',outputId:footing.id,expectedVersion:footing.version,value:'correction',correction:'Owner correction stays put.',requestId:request()},{actor:'user'});
 const priority=f.db.get('user-context/'+f.uid).value.records.priority;priority.version=2;priority.summary='A meaningful newer priority.';
 const freshness=await f.call('get_composition_freshness',{compositionId:'engagement'});assert.equal(freshness.status,'stale');assert.ok(freshness.affectedRecords.some(item=>item.reference==='livingContext:priority'));
 const affected=await f.call('get_affected_compositions',{references:['livingContext:priority']});assert.ok(affected.affected[0].outputs.some(output=>output.id===footing.id));
 await f.call('request_composition_reconciliation',{compositionId:'engagement',expectedVersion:1,requestId:request()});current=await f.call('get_composition',{compositionId:'engagement'});assert.equal(current.outputs.find(output=>output.id===footing.id).summary,'Owner correction stays put.');assert.equal(current.outputs.find(output=>output.id===footing.id).userLocked,true);assert.equal(current.outputs.find(output=>output.id==='topic_fixture-radar').status,'superseded');
 await assert.rejects(f.call('record_composition_feedback',{compositionId:'engagement',outputId:footing.id,expectedVersion:2,value:'correction',correction:'Assistant overwrite',requestId:request()}),error=>error.status===403);
});

test('unavailable required sources record failure and retain old outputs with affected identities',async t=>{
 const f=fixture(t);await run(f);f.unavailable.add('user-context/'+f.uid);const failed=await run(f);assert.equal(failed.execution.status,'failed');assert.ok(failed.execution.affectedRecords.some(item=>item.reference==='livingContext:priority'));
 const current=await f.call('get_composition',{compositionId:'engagement'});assert.ok(current.outputs.length);assert.equal(current.outputs.find(output=>output.id==='your-footing').visible,false);assert.equal(current.lastExecution.status,'failed');assert.ok(current.freshness.affectedRecords.some(item=>item.status==='unavailable'));
});

test('changed sources during refresh are not labeled as a successfully reconciled snapshot',async t=>{
 const f=fixture(t);f.bumpDuringRead();const result=await run(f);assert.equal(result.execution.status,'failed');assert.ok(result.execution.affectedRecords.some(item=>item.status==='changed-during-refresh'));
});

test('dismissal, locked corrections and expected source versions protect assistant publication',async t=>{
 const f=fixture(t);await run(f);const publish={compositionId:'engagement',expectedVersion:1,expectedOutputVersion:0,expectedSourceVersions:{'contacts:person':'2026-11-27T00:00:00.000Z'},output:{id:'contact-note',title:'A sourced observation',summary:'Explicitly supplied context, not inferred closeness.',knowledgeType:'observation',sourceReferences:['contacts:person']},requestId:request()};
 const saved=await f.call('publish_composition_output',publish);assert.equal(saved.output.version,1);
 await assert.rejects(f.call('publish_composition_output',{...publish,output:{...publish.output,id:'wrong-version'},expectedSourceVersions:{'contacts:person':0},requestId:request()}),error=>error.status===409);
 const current=await f.call('get_composition',{compositionId:'engagement'});const topic=current.outputs.find(output=>output.id==='topic_fixture-radar');await f.call('record_composition_feedback',{compositionId:'engagement',outputId:topic.id,expectedVersion:topic.version,value:'dismiss',requestId:request()});await run(f);assert.equal((await f.call('get_composition',{compositionId:'engagement'})).outputs.find(output=>output.id===topic.id).status,'dismissed');
});

test('removed source permissions stop even freshness checks from reading that module',async t=>{
 const f=fixture(t);await f.call('publish_composition_output',{compositionId:'engagement',expectedVersion:1,expectedOutputVersion:0,expectedSourceVersions:{'contacts:person':'2026-11-27T00:00:00.000Z'},output:{id:'source-check',title:'Explicit record',summary:'A fixture record.',knowledgeType:'observation',sourceReferences:['contacts:person']},requestId:request()});
 await f.call('update_composition',{compositionId:'engagement',expectedVersion:1,changes:{permissions:{readModules:['livingContext','insight'],writeActions:['record_experience']}},requestId:request()});f.calls.length=0;
 const status=await f.call('get_composition_freshness',{compositionId:'engagement'});assert.ok(status.affectedRecords.some(item=>item.reference==='contacts:person'&&item.status==='permission-removed'));assert.ok(!f.calls.some(call=>call.path.startsWith('user-people/')));
});

test('supplied experiences use existing context provenance and recover receipt conflicts without duplicates',async t=>{
 const f=fixture(t),input={compositionId:'engagement',expectedVersion:1,record:{category:'circumstances',title:'A meaningful ordinary exchange',summary:'We exchanged a brief friendly greeting.',knowledgeType:'user-statement',environmentId:'work',source:{type:'user-entry',reference:'composition:engagement',excerpt:'We exchanged a brief friendly greeting.'}},requestId:request()};
 f.env.BUCKET.conflictOnce=true;await assert.rejects(f.call('record_composition_experience',input,{actor:'user'}),/experience was saved/);const recovered=await f.call('record_composition_experience',input,{actor:'user'});assert.match(recovered.reference,/^livingContext:ctx_/);assert.equal((await f.call('record_composition_experience',input,{actor:'user'})).replayed,true);
 const records=Object.values(f.db.get('user-context/'+f.uid).value.records).filter(record=>record.title===input.record.title);assert.equal(records.length,1);assert.equal(records[0].timeframe,'past');assert.equal(records[0].source.excerpt,input.record.summary);assert.ok(!f.calls.some(call=>call.method==='PUT'&&call.path.includes('user-organizer')));
});

test('connector discovery/dispatch and HTTP authentication share the live composition contracts',async t=>{
 const f=fixture(t);f.env.BUCKET.objects.set('chatgpt-links/synthetic-caller.json',{etag:'1',body:JSON.stringify({uid:f.uid,refreshToken:'synthetic-refresh'})});
 for(const tool of compositionTools)assert.ok(tools.some(candidate=>candidate.name===tool.name));
 const response=await handleDesktop(new Request('https://site.test/mcp',{method:'POST',headers:{'oai-authenticated-user-id':'synthetic-caller','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'list_compositions',arguments:{}}})}),f.env);const result=(await response.json()).result;assert.ok(!result.isError);assert.equal(JSON.parse(result.content[0].text).compositions.length,4);assert.ok(!JSON.stringify(result).includes('synthetic-refresh'));
 const rpc=async(name,args)=>{const response=await handleDesktop(new Request('https://site.test/mcp',{method:'POST',headers:{'oai-authenticated-user-id':'synthetic-caller','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args}})}),f.env);const result=(await response.json()).result;assert.ok(!result.isError,JSON.stringify(result));return JSON.parse(result.content[0].text);};
 assert.equal((await rpc('execute_composition',{compositionId:'engagement',expectedVersion:1,requestId:request()})).execution.status,'succeeded');
 const experience=await rpc('record_composition_experience',{compositionId:'engagement',expectedVersion:1,record:{category:'circumstances',title:'Supplied through ChatGPT',summary:'A brief ordinary conversation.',knowledgeType:'user-statement',source:{type:'conversation',reference:'synthetic-conversation',excerpt:'A brief ordinary conversation.'}},requestId:request()});assert.match(experience.reference,/^livingContext:ctx_/);
 assert.equal((await rpc('get_schema',{tool:'execute_composition'})).tools[0].inputSchema.properties.compositionId.type,'string');
 assert.equal((await handleCompositions(new Request('https://site.test/api/compositions'),f.env,tools)).status,401);
 assert.equal((await handleCompositions(new Request('https://site.test/api/compositions',{method:'POST',headers:{Origin:'https://other.test'},body:'{}'}),f.env,tools)).status,403);
 await assert.rejects(callCompositions('list_compositions',{userId:'other'},f.token,f.env,tools),error=>error.status===400);
});

test('a selected source disappearing records failed reconciliation with exact prior record identities',async t=>{
 const f=fixture(t);await f.call('execute_composition',{compositionId:'engagement',expectedVersion:1,inputs:{environmentId:'work',contactId:'person'},requestId:request()});f.unavailable.add('user-context/'+f.uid);
 const result=await f.call('request_composition_reconciliation',{compositionId:'engagement',expectedVersion:1,inputs:{environmentId:'work',contactId:'person'},requestId:request()});assert.equal(result.execution.status,'failed');assert.ok(result.execution.affectedRecords.some(item=>item.reference==='livingContext:work'||item.reference==='livingContext:member'));
});

test('intelligence diagnostics retain outdated source and insight identities',()=>{
 const root={insights:{idea:{id:'idea',status:'active',source_record_ids:['livingContext:priority'],source_versions:{'livingContext:priority':1}}}};const status=intelligenceDashboard(root,{sourceVersions:{'livingContext:priority':2}});assert.equal(status.outdatedCount,1);assert.equal(status.outdatedInsights[0].reference,'insight:idea');assert.equal(status.outdatedInsights[0].affectedRecords[0].reference,'livingContext:priority');
});

test('tools at action depth attach/remove without reparenting or automatically widening data access',async t=>{
 const f=fixture(t);const original=developmentGraph(tools).nodes.find(node=>node.id==='action:list_notes');
 const attached=await f.call('attach_composition_tool',{compositionId:'engagement',expectedVersion:1,member:{nodeId:'action:list_notes',actions:['list_notes']},requestId:request()});
 assert.equal(attached.composition.version,2);assert.ok(!attached.composition.permissions.readModules.includes('notes'));
 const graph=await f.call('get_composition_dependencies',{compositionId:'engagement'});assert.equal(graph.nodes.find(node=>node.id===original.id).parentId,original.parentId);
 const removed=await f.call('remove_composition_tool',{compositionId:'engagement',expectedVersion:2,nodeId:original.id,requestId:request()});assert.equal(removed.composition.version,3);assert.ok(!removed.composition.members.some(member=>member.nodeId===original.id));
 await assert.rejects(f.call('get_composition',{compositionId:'toString'}),error=>error.status===400);
});

test('rest execution requires no personal source reads and creates no obligations',async t=>{
 const f=fixture(t);f.unavailable.add('user-context/');const result=await f.call('execute_composition',{compositionId:'engagement',expectedVersion:1,inputs:{mode:'rest'},requestId:request()});
 assert.equal(result.execution.status,'succeeded');assert.deepEqual(result.sourceReferences,[]);assert.equal(f.calls.length,0);
 const current=await f.call('get_composition',{compositionId:'engagement'});assert.equal(current.outputs.length,1);assert.equal(current.outputs[0].id,'space');assert.match(current.outputs[0].summary,/rest/);
});

test('authenticated website reads and writes use verified account identity and reject unsupported methods',async t=>{
 const f=fixture(t);const claims=Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url');
 const headers={'oai-authenticated-user-id':'synthetic-caller',Authorization:'Bearer synthetic.'+claims+'.signature',Origin:'https://site.test','Content-Type':'application/json'};
 const read=await handleCompositions(new Request('https://site.test/api/compositions',{headers}),f.env,tools);assert.equal(read.status,200);assert.equal((await read.json()).compositions.length,4);
 const write=await handleCompositions(new Request('https://site.test/api/compositions',{method:'POST',headers,body:JSON.stringify({action:'update_composition',args:{compositionId:'engagement',expectedVersion:1,changes:{name:'Owner named engagement'},requestId:request()}})}),f.env,tools);assert.equal(write.status,200);assert.equal((await write.json()).composition.updatedBy,'user');
 assert.equal((await handleCompositions(new Request('https://site.test/api/compositions',{method:'DELETE',headers}),f.env,tools)).status,405);
 assert.equal((await handleCompositions(new Request('https://site.test/api/compositions',{headers:{...headers,Authorization:'Bearer malformed'}}),f.env,tools)).status,401);
});

test('Site-scoped telemetry is not exposed as another Firebase account composition source',async t=>{
 const f=fixture(t),read=f.env.BUCKET.get.bind(f.env.BUCKET),keys=[];f.env.BUCKET.get=async key=>{keys.push(key);return read(key);};
 const context=await f.call('get_composition_context',{compositionId:'continuous-development'});assert.equal(context.coverage.find(item=>item.module==='system').status,'unsupported');assert.ok(!keys.includes('system-reports/pop-os.json'));
});

test('composition storage failure does not break the independent Development graph or imply an empty source',async t=>{
 const f=fixture(t),read=f.env.BUCKET.get.bind(f.env.BUCKET);f.env.BUCKET.get=async key=>{if(key.startsWith('user-compositions/'))throw new Error('Synthetic storage outage');return read(key);};
 const graph=await callDevelopment('get_development_graph',{},f.token,f.env,tools);assert.equal(graph.compositionCoverage.status,'unavailable');assert.match(graph.compositionCoverage.notice,/Do not assume it is empty/);assert.ok(graph.nodes.some(node=>node.id==='livingContext'));
});

test('source capacity is enforced before saving an output that would make freshness unreadable',async t=>{
 const f=fixture(t),records=f.db.get('user-context/'+f.uid).value.records;
 for(let index=0;index<110;index++)records['capacity_'+index]={...records.priority,id:'capacity_'+index};
 for(let batch=0;batch<11;batch++){
  const refs=Array.from({length:10},(_,index)=>'livingContext:capacity_'+(batch*10+index));
  const input={compositionId:'engagement',expectedVersion:1,expectedOutputVersion:0,expectedSourceVersions:Object.fromEntries(refs.map(ref=>[ref,1])),output:{id:'capacity_card_'+batch,title:'Synthetic capacity card '+batch,summary:'A bounded source test.',knowledgeType:'observation',sourceReferences:refs},requestId:request()};
  if(batch===10)await assert.rejects(f.call('publish_composition_output',input),error=>error.status===413);else await f.call('publish_composition_output',input);
 }
 const current=await f.call('get_composition',{compositionId:'engagement'});assert.equal(current.outputs.length,10);assert.equal(current.freshness.status,'fresh');
});
