import test from 'node:test';import assert from 'node:assert/strict';
import {mutateContext,contextQuery} from '../src/living-context.mjs';
import {callContext,handleContext,contextTools} from '../worker/living-context.mjs';
const uid='account-a',token={user_id:uid,id_token:'test-id-token'};
const fact={category:'priorities',title:'Test priority',summary:'Focus on one project',knowledgeType:'user-statement',source:{type:'conversation',reference:'conversation:test',excerpt:'I am focusing on one project.'}};
const opts={uid,now:'2026-11-24T12:00:00.000Z'};
const create=(id,record=fact)=>({type:'create',id,record});
function fixture(t){const original=globalThis.fetch;const data=new Map();let seq=0,conflict=false;globalThis.fetch=async (url,options={})=>{const u=new URL(url),path=decodeURIComponent(u.pathname);if(u.hostname==='identitytoolkit.googleapis.com')return Response.json({users:[{localId:uid}]});if(path==='/user-people/account-a/contacts.json')return Response.json({'contact-sample':{id:'contact-sample',displayName:'Sample colleague'}});if(path==='/user-people/account-a/contacts/contact-sample.json')return Response.json({id:'contact-sample',displayName:'Sample colleague'});if(path.startsWith('/user-context/')){const parts=path.replace(/\.json$/,'').split('/').slice(2),account=parts.shift(),key=account;let root=data.get(key)?.value??null,value=root;for(const k of parts)value=value?.[k]??null;if(options.method==='PUT'){if(conflict||options.headers['if-match']!==(data.get(key)?.etag??'null-etag')){conflict=false;return Response.json({error:'conflict'},{status:412});}root=JSON.parse(options.body);data.set(key,{value:root,etag:'v'+ ++seq});return Response.json(root);}return Response.json(value,{headers:{etag:data.get(key)?.etag??'null-etag'}});}return Response.json(null);};t.after(()=>globalThis.fetch=original);return {data,conflict(){conflict=true;}};}
test('facts, interpretations, correction locks and lifecycle are enforced',()=>{
 let root=mutateContext({},create('fact'),opts).root;
 assert.equal(root.records.fact.reviewStatus,'not-required');assert.equal(root.records.fact.reviewAfter,'2026-12-08T12:00:00.000Z');
 root=mutateContext(root,create('idea',{...fact,knowledgeType:'inference'}),opts).root;
 assert.equal(root.records.idea.reviewStatus,'needs-review');assert.deepEqual(contextQuery(root,{},'snapshot',opts.now).records.map(r=>r.id),['fact']);
 assert.throws(()=>mutateContext(root,{type:'update',recordId:'idea',expectedVersion:1,changes:{reviewStatus:'reviewed'}},opts),/Unsupported/);
 root=mutateContext(root,{type:'update',recordId:'idea',expectedVersion:1,changes:{summary:'User correction',reviewStatus:'reviewed'}},{...opts,actor:'user'}).root;
 assert.equal(root.records.idea.userLocked,true);assert.equal(root.records.idea.lastConfirmedAt,opts.now);
 assert.throws(()=>mutateContext(root,{type:'update',recordId:'idea',expectedVersion:2,changes:{summary:'Assistant overwrite'}},opts),/user-locked/);
 assert.throws(()=>mutateContext(root,{type:'update',recordId:'fact',expectedVersion:99,changes:{status:'archived'}},opts),e=>e.status===409);
 assert.throws(()=>mutateContext({},create('no-evidence',{...fact,source:{type:'assistant-analysis'}}),opts),/explicit excerpt/);
 assert.throws(()=>mutateContext(root,{type:'delete',recordId:'fact',expectedVersion:1},opts),/Only the user/);
 const archived=mutateContext(root,{type:'archive',recordId:'fact',expectedVersion:1,reason:'Outdated'},opts).root;assert.equal(archived.records.fact.status,'archived');assert.equal(Object.keys(archived.revisions.fact).length,2);
 assert.equal(contextQuery(archived,{},'snapshot',opts.now).records.length,1);
});
test('atomic batch failures and merges preserve original records and sources',()=>{
 let root=mutateContext({},[create('a'),create('b',{...fact,title:'Duplicate',source:{...fact.source,reference:'second source'}})],opts).root;
 const before=structuredClone(root);
 assert.throws(()=>mutateContext(root,[{type:'archive',recordId:'a',expectedVersion:1,reason:'Batch'},{type:'update',recordId:'b',expectedVersion:50,changes:{title:'Wrong'}}],opts),/latest version/);assert.deepEqual(root,before);
 root=mutateContext(root,{type:'merge',primaryRecordId:'a',secondaryRecordIds:['b'],expectedVersions:{a:1,b:1},mergedContent:{summary:'Consolidated'},reason:'Duplicate'},opts).root;
 assert.equal(root.records.b.status,'superseded');assert.equal(root.records.b.supersededBy,'a');assert.equal(root.records.b.source.reference,'second source');assert.equal(root.revisions.a[1].summary,fact.summary);
 const a=contextQuery(root,{limit:1},'changes');assert.equal(a.hasMore,true);const b=contextQuery(root,{cursor:a.nextCursor,limit:100},'changes');assert.equal(b.changes.length,3);
});
test('Firebase CAS, retries, cross-account isolation, links, histories and limits',async t=>{
 const f=fixture(t);const env={};const args={record:fact,requestId:'context-create-request-001'};
 const created=await callContext('create_context_record',args,token,env);const id=created.record.id;
 assert.equal((await callContext('create_context_record',args,token,env)).alreadyApplied,true);
 await assert.rejects(callContext('create_context_record',{...args,record:{...fact,title:'Different'}},token,env),e=>e.status===409);
 assert.equal((await callContext('get_living_context',{}, {...token,user_id:'account-b'},env)).records.length,0);
 assert.equal((await callContext('get_context_record',{recordId:id},token,env)).record.title,fact.title);
 f.conflict();await assert.rejects(callContext('update_context_record',{recordId:id,expectedVersion:1,changes:{status:'resolved'},changeReason:'Done',requestId:'context-update-request-001'},token,env),e=>e.status===409);
 assert.equal((await callContext('get_context_record',{recordId:id},token,env)).record.version,1);
 await assert.rejects(callContext('link_context_records',{recordId:id,expectedVersion:1,targetModule:'contacts',targetRecordId:'foreign',relationship:'Knows',requestId:'context-link-request-001'},token,env),e=>e.status===400);
 assert.equal((await callContext('get_context_history',{recordId:id},token,env)).revisions.length,1);
 await assert.rejects(callContext('get_living_context',{maxRecords:100000},token,env),e=>e.status===400);
 await assert.rejects(callContext('update_context_record',{recordId:id,expectedVersion:1,changes:{userLocked:false},changeReason:'Bypass',requestId:'context-update-request-002'},token,env),/Unsupported/);
 const saved=await callContext('update_context_record',{recordId:id,expectedVersion:1,changes:{summary:'Owner correction',reviewStatus:'reviewed'},changeReason:'Corrected',requestId:'context-user-request-001'},token,env,{actor:'user'});assert.equal(saved.record.userLocked,true);
 await assert.rejects(callContext('archive_context_record',{recordId:id,expectedVersion:2,reason:'Old',requestId:'context-archive-request-001'},token,env),e=>e.status===403);
 const deleted=await callContext('delete_context_record',{recordId:id,expectedVersion:2,requestId:'context-delete-request-001'},token,env,{actor:'user'});assert.equal(deleted.record.deleted,true);assert.equal(Object.keys(f.data.get(uid).value.revisions).length,0);
});
test('website authentication and origin checks; all twelve tools are discoverable',async t=>{
 fixture(t);assert.equal(contextTools.length,25);const {tools}=await import('../worker/desktop.mjs');for(const tool of contextTools)assert.ok(tools.some(t=>t.name===tool.name));assert.ok(!tools.some(t=>t.name==='delete_context_record'));
 assert.equal((await handleContext(new Request('https://site.test/api/context'),{})).status,401);
 assert.equal((await handleContext(new Request('https://site.test/api/context',{method:'POST',headers:{Origin:'https://wrong.test'},body:'{}'}),{})).status,403);
});

test('Firebase numbered arrays do not break record history or incremental changes',async t=>{
 const f=fixture(t),created=await callContext('create_context_record',{record:fact,requestId:'firebase-array-capture-001'},token,{}),id=created.record.id;
 const root=f.data.get(uid).value;root.revisions[id]=[null,root.revisions[id][1]];root.changes=[null,root.changes[1]];
 assert.equal((await callContext('get_context_history',{recordId:id},token,{})).revisions.length,1);
 assert.equal((await callContext('get_context_changes',{},token,{})).changes.length,1);
});
test('capture tools preserve temporal meaning, provenance and atomicity',async t=>{
 fixture(t);const env={};const past=await callContext('record_experience',{record:{...fact,dateLabel:'Last autumn'},requestId:'capture-past-record-001'},token,env);assert.equal(past.record.timeframe,'past');assert.equal(past.record.status,'dormant');assert.equal(past.record.occurredAt,undefined);
 const future=await callContext('record_future_intention',{record:{...fact,title:'A possibility',commitment:'idea'},requestId:'capture-future-record-001'},token,env);assert.equal(future.record.timeframe,'future');assert.equal(future.record.commitment,'idea');
 const current=await callContext('record_current_context',{record:{...fact,title:'Current circumstance'},requestId:'capture-present-record-001'},token,env);assert.equal(current.record.timeframe,'present');
 const snapshot=await callContext('get_living_context',{},token,env);assert.deepEqual(snapshot.records.map(r=>r.id),[current.record.id]);
 const timeline=await callContext('get_life_timeline',{timeframe:'past'},token,env);assert.equal(timeline.records[0].id,past.record.id);
 const batch={reference:'conversation:sample',excerpt:'I want to try something different.',summary:'A conversation summary',entries:[{category:'ambitions',title:'Try something different',timeframe:'future',recordType:'idea',knowledgeType:'user-statement'}],requestId:'capture-conversation-001'};
 const capture=await callContext('capture_conversation',batch,token,env);assert.equal(capture.records.length,2);assert.equal(capture.records[0].timeframe,'past');assert.equal(capture.records[0].reviewStatus,'needs-review');assert.equal(capture.records[1].source.reference,'conversation:sample');
 assert.equal((await callContext('capture_conversation',batch,token,env)).alreadyApplied,true);
 const structured=await callContext('capture_structured_data',{record:fact,data:{status:'peace_established',boundaries:{force_communication:false}},requestId:'capture-structured-001'},token,env);assert.equal(JSON.parse(structured.record.details).boundaries.force_communication,false);
 const before=(await callContext('search_living_context',{query:''},token,env)).total;await assert.rejects(callContext('import_context_records',{records:[fact,{title:'Invalid missing source'}],requestId:'capture-invalid-import-001'},token,env));assert.equal((await callContext('search_living_context',{query:''},token,env)).total,before);
});
test('writing new named records after Firebase numeric-key serialization does not lose data',()=>{
 const original={records:[null,{id:'1',category:'priorities',title:'Numeric record',source:fact.source,version:1,createdAt:opts.now,updatedAt:opts.now,status:'active'}],revisions:{1:[null,{id:'1',version:1}]},changes:[null,{cursor:'1'}],sequence:1};
 const result=mutateContext(original,{type:'create',id:'named-record',record:fact},opts).root;const serialized=JSON.parse(JSON.stringify(result));assert.ok(serialized.records['1']);assert.ok(serialized.records['named-record']);assert.equal(serialized.revisions['1']['1'].version,1);
});

test('environment tools verify owned people and connect histories without inferred memberships',async t=>{
 fixture(t);const env={},source=fact.source;
 const work=await callContext('create_environment',{title:'Work',kind:'work',source,requestId:'environment-create-work-001'},token,env);
 const home=await callContext('create_environment',{title:'Home',kind:'home',source,requestId:'environment-create-home-001'},token,env);
 const workId=work.record.id;await callContext('add_person_to_environment',{environmentId:workId,contactId:'contact-sample',role:'Colleague',source,requestId:'environment-member-work-001'},token,env);
 await callContext('add_person_to_environment',{environmentId:home.record.id,contactId:'contact-sample',role:'Friend',source,requestId:'environment-member-home-001'},token,env);
 await assert.rejects(callContext('add_person_to_environment',{environmentId:workId,contactId:'foreign-contact',source,requestId:'environment-member-foreign-001'},token,env),e=>e.status===400);
 await assert.rejects(callContext('add_person_to_environment',{environmentId:workId,contactId:'contact-sample',source,requestId:'environment-member-duplicate-001'},token,env),e=>e.status===409);
 const event=await callContext('record_environment_event',{environmentId:workId,record:{title:'A reported interaction',source,knowledgeType:'user-statement'},contactIds:['contact-sample'],requestId:'environment-event-work-001'},token,env);
 assert.equal(event.record.timeframe,'past');const wall=await callContext('get_environment_wall',{environmentId:workId},token,env);assert.equal(wall.people[0].displayName,'Sample colleague');assert.deepEqual(wall.people[0].roles,['Colleague']);assert.equal(wall.records[0].id,event.record.id);assert.equal((await callContext('list_environments',{},token,env)).environments.length,2);
 await assert.rejects(callContext('record_environment_event',{environmentId:'foreign-environment',record:{title:'Invalid',source},requestId:'environment-event-foreign-001'},token,env),e=>e.status===404);
});
