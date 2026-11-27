import test from 'node:test';
import assert from 'node:assert/strict';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {callCompositions} from '../worker/compositions.mjs';
import {tools,handleDesktop} from '../worker/desktop.mjs';
import {callHeartbeat,handleHeartbeat,scanHeartbeatSources} from '../worker/intelligence-heartbeat.mjs';
import {emptyHeartbeat,appendEvent,reconcileSnapshots,queueWork,claimWork,recoverWork,reserveAutomatic,assertClaim,chicagoDay,fingerprint} from '../src/intelligence-heartbeat.mjs';
const request=()=>crypto.randomUUID();
async function fixture(t){const f=await heartbeatFixture(),old=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);const accountScope=await fingerprint({purpose:'heartbeat-account',uid:f.uid});f.call=(name,args={},actor='assistant')=>callHeartbeat(name,name==='run_intelligence_heartbeat'?{accountScope,...args}:args,f.token,f.env,tools,{actor,caller:'synthetic-caller'});f.accountScope=accountScope;f.enable=async(changes={})=>{const summary=await f.call('get_heartbeat_summary');return f.call('configure_intelligence_heartbeat',{expectedVersion:summary.config.version,changes:{enabled:true,...changes},requestId:request()},'user');};f.tick=()=>f.call('run_intelligence_heartbeat',{requestId:request()});return f;}
test('universal observed events keep stable cursors, explicit baselines, exact identities and unavailable checkpoints',()=>{
 const root=emptyHeartbeat(),now='2026-11-27T07:00:00Z';reconcileSnapshots(root,{snapshots:{notes:{'notes:a':{version:1,digest:'one'}}},coverage:[{module:'notes',status:'available'}]},now);
 assert.equal(root.events[0].kind,'baseline');assert.equal(root.events[0].occurredAt,null);
 const changed=reconcileSnapshots(root,{snapshots:{notes:{'notes:a':{version:2,digest:'two'},'notes:b':{version:1,digest:'new'}}},coverage:[{module:'notes',status:'available'}]},now);assert.deepEqual(changed,['notes:a','notes:b']);
 reconcileSnapshots(root,{snapshots:{},coverage:[{module:'notes',status:'unavailable'}]},now);assert.ok(root.snapshots.notes['notes:a']);assert.equal(root.sequence,3);
});
test('cross-module scans detect direct source changes without copying content or secrets',async t=>{
 const f=await fixture(t);await f.enable();await f.tick();const before=f.root().sequence;f.db.get('user-context/'+f.uid).value.records.priority.summary='A changed private synthetic statement';f.db.get('user-people/'+f.uid+'/contacts').value.person.qualities.Peace.notes='A changed private reflection';f.db.set('user-organizer/'+f.uid+'/events',{value:{event:{id:'event',title:'Private fixture event',version:1}},etag:'events-1'});
 await f.tick();const changes=await f.call('get_changes_since_review',{cursor:String(before),limit:100});assert.ok(changes.records.some(e=>e.references.includes('livingContext:priority')));assert.ok(changes.records.some(e=>e.references.includes('contacts:person')));assert.ok(changes.records.some(e=>e.references.includes('calendar:event')));assert.ok(!JSON.stringify(f.root()).includes('A changed private'));assert.ok(!JSON.stringify(changes).includes('Private fixture event'));
 const all=await f.call('get_activity_stream',{cursor:'0',limit:2});assert.equal(all.records.length,2);assert.equal(all.hasMore,true);assert.equal(Number(all.nextCursor),all.records[1].sequence);
});
test('paused ticks do not scan sources, call models or create work',async t=>{const f=await fixture(t);const result=await f.tick();assert.equal(result.paused,true);assert.equal(f.calls.length,0);assert.equal(f.providerCalls,0);});
test('only owner controls can change permissions, and budget limits cannot exceed authorization',async t=>{const f=await fixture(t),args={expectedVersion:0,changes:{enabled:true},requestId:request()};await assert.rejects(f.call('configure_intelligence_heartbeat',args),e=>e.status===403);await assert.rejects(f.enable({dailyLimitCents:51}),e=>e.status===400);await assert.rejects(f.enable({aiModules:['contacts'],trackedModules:['livingContext']}),e=>e.status===400);assert.equal((await f.call('get_heartbeat_summary')).config.enabled,false);});
test('interaction events are idempotent registered metadata and reject form data/URLs',async t=>{const f=await fixture(t);const args={events:[{pageId:'ui.page.heartbeat',action:'button.activate',controlId:'heartbeat.run'}],requestId:request()};await f.call('record_desktop_interactions',args,'user');assert.equal((await f.call('record_desktop_interactions',args,'user')).replayed,true);const events=await f.call('get_activity_stream');assert.equal(events.records.length,1);assert.equal(events.records[0].operationId,args.requestId);await assert.rejects(f.call('record_desktop_interactions',{events:[{...args.events[0],value:'never log this'}],requestId:request()},'user'),e=>e.status===400);await assert.rejects(f.call('record_desktop_interactions',{events:[{pageId:'https://external.test',action:'button.activate'}],requestId:request()},'user'),e=>e.status===400);});
test('configured automatic writer publishes sourced results, records usage and never replays a tick',async t=>{const f=await fixture(t);await f.saveAI();await f.enable();const args={requestId:request()},run=await f.call('run_intelligence_heartbeat',args);assert.equal(run.receipt.status,'complete');assert.equal(f.providerCalls,1);assert.equal(f.root().budgets[chicagoDay(new Date().toISOString())].reservedCents,5);assert.equal(f.root().runs.at(-1).outputIds[0],'ai-dashboard-fixture-dashboard');assert.equal((await f.call('run_intelligence_heartbeat',args)).replayed,true);assert.equal(f.providerCalls,1);assert.ok(f.providerRequests[0].store===false);assert.equal(f.providerRequests[0].service_tier,'default');assert.ok(JSON.parse(f.providerRequests[0].input).context.every(r=>r.reference.startsWith('livingContext:')||r.reference.startsWith('foundations:')));assert.ok(!JSON.stringify(run).includes('sk-synthetic'));});
test('simultaneous ticks cannot submit two model calls, and owner pause prevents publication after an in-flight call',async t=>{const f=await fixture(t);await f.saveAI();await f.enable();let release;const waiting=new Promise(resolve=>release=resolve);f.beforeProviderResponse=()=>waiting;const first=f.tick();while(!f.providerCalls)await new Promise(resolve=>setTimeout(resolve,1));const second=await f.tick();assert.equal(second.busy,true);await f.enable({enabled:false});release();const result=await first;assert.ok(result.error.includes('changed'));assert.equal(f.providerCalls,1);assert.equal(f.root().runs.at(-1).status,'uncertain');assert.ok(!f.db.get('user-intelligence/'+f.uid).value.insights['ai-dashboard-fixture-dashboard']);});
test('daily budget and execution reservations are atomic and reset on Chicago dates',()=>{const root=emptyHeartbeat();root.config.enabled=true;root.config.maxRunsPerDay=10;const job={};for(let i=0;i<10;i++)reserveAutomatic(root,job,'2026-11-27T07:00:00Z');assert.equal(root.budgets['2026-11-27'].reservedCents,50);assert.throws(()=>reserveAutomatic(root,job,'2026-11-27T07:00:00Z'),e=>e.status===429);reserveAutomatic(root,job,'2026-11-28T07:00:00Z');assert.equal(root.budgets['2026-11-28'].reservedCents,5);assert.equal(chicagoDay('2026-11-27T05:59:00Z'),'2026-11-26');});
test('expired claims recover before submission; uncertain provider submission never retries automatically',()=>{const root=emptyHeartbeat();root.config.enabled=true;queueWork(root,{id:'safe',type:'dashboard',reason:'Changed sources'},'2026-11-27T00:00:00Z');claimWork(root,{jobId:'safe',workerId:'worker'},'2026-11-27T00:00:00Z');recoverWork(root,'2026-11-27T00:06:00Z');assert.equal(root.jobs.safe.state,'retry');claimWork(root,{jobId:'safe',workerId:'worker'},'2026-11-27T00:22:00Z');root.jobs.safe.providerStarted=true;recoverWork(root,'2026-11-27T00:30:00Z');assert.equal(root.jobs.safe.state,'uncertain');});
test('unavailable sources preserve known record IDs and defer new automatic source synthesis',async t=>{const f=await fixture(t);await f.enable();await f.tick();f.unavailable.add('user-context/'+f.uid);await f.tick();const summary=await f.call('get_heartbeat_summary');assert.ok(summary.dependencies.unavailableReferences.includes('livingContext:priority'));assert.ok(summary.lastScan.coverage.some(c=>c.module==='livingContext'&&c.status==='unavailable'));assert.ok(f.root().snapshots.livingContext['livingContext:priority']);});
test('sharing off and exhausted budget defer without calling the provider',async t=>{const f=await fixture(t);await f.saveAI(false);await f.enable();assert.equal((await f.tick()).deferred,true);assert.equal(f.providerCalls,0);await f.saveAI(true);await f.enable({dailyLimitCents:0});assert.equal((await f.tick()).deferred,true);assert.equal(f.providerCalls,0);});
test('source version changes during model execution prevent publishing old content with new provenance',async t=>{const f=await fixture(t);await f.saveAI();await f.enable();f.beforeProviderResponse=()=>{f.db.get('user-context/'+f.uid).value.records.priority.version++;};const result=await f.tick();assert.ok(result.error.includes('source changed')||result.error.includes('Source changed'));assert.equal(f.root().runs.at(-1).status,'uncertain');assert.ok(!f.db.get('user-intelligence/'+f.uid).value.insights['ai-dashboard-fixture-dashboard']);});
test('history capacity fails visibly instead of deleting events; claim policy version rejects self-expansion',()=>{const root=emptyHeartbeat();root.events=Array(4000).fill({});assert.throws(()=>appendEvent(root,{kind:'interaction'}),e=>e.status===413);assert.equal(root.events.length,4000);root.config.enabled=true;queueWork(root,{id:'work',type:'dashboard',reason:'A source changed'},'2026-11-27T00:00:00Z');const job=claimWork(root,{jobId:'work',workerId:'worker'},'2026-11-27T00:00:00Z');root.config.version++;assert.throws(()=>assertClaim(root,{jobId:'work',workerId:'worker',expectedVersion:job.version},'2026-11-27T00:01:00Z'),e=>e.status===409);});
test('website endpoints reject anonymous/cross-site requests and isolate accounts',async t=>{const f=await fixture(t);assert.equal((await handleHeartbeat(new Request('https://site.test/api/intelligence-heartbeat'),f.env,tools)).status,401);assert.equal((await handleHeartbeat(new Request('https://site.test/api/intelligence-heartbeat',{method:'POST',headers:{origin:'https://bad.test'},body:'{}'}),f.env,tools)).status,403);await f.enable();const other=await callHeartbeat('get_heartbeat_summary',{}, {...f.token,user_id:'another-account'},f.env,tools);assert.equal(other.config.enabled,false);assert.equal(other.eventCount,0);});
test('real MCP writer dispatch reuses the linked Firebase account and exposes live schemas',async t=>{const f=await fixture(t);await f.enable({dailyLimitCents:0});await f.env.BUCKET.put('chatgpt-links/synthetic-caller.json',JSON.stringify({uid:f.uid,refreshToken:'synthetic-refresh'}));const response=await handleDesktop(new Request('https://site.test/mcp',{method:'POST',headers:{'oai-authenticated-user-id':'synthetic-caller','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'run_intelligence_heartbeat',arguments:{requestId:request(),accountScope:f.accountScope}}})}),f.env);const value=await response.json();assert.equal(value.result.isError,undefined);assert.ok(JSON.parse(value.result.content[0].text).coverage);assert.ok(tools.some(t=>t.name==='get_changes_since_review'));});

test('a scheduled writer is bound to the intended Firebase account before any source read',async t=>{const f=await fixture(t);await f.enable();await assert.rejects(f.call('run_intelligence_heartbeat',{requestId:request(),accountScope:'b'.repeat(64)}),e=>e.status===403);assert.equal(f.calls.length,0);assert.equal(f.providerCalls,0);});

test('review cursors persist only after explicit acknowledgment and cannot skip future events',async t=>{
 const f=await fixture(t);await f.enable();const first=await f.call('get_changes_since_review');assert.ok(first.records.length);
 assert.equal((await f.call('get_changes_since_review')).records.length,first.records.length);
 await f.call('acknowledge_intelligence_review',{cursor:first.nextCursor,requestId:request()});
 assert.equal((await f.call('get_changes_since_review')).records.length,0);
 await assert.rejects(f.call('acknowledge_intelligence_review',{cursor:'999999',requestId:request()}),e=>e.status===400);
});
test('assistant claims publish sourced results and immutable receipts without model calls or fabricated success',async t=>{
 const f=await fixture(t);await f.enable();const created=await f.call('request_intelligence_work',{type:'dashboard',requestId:request()});
 const {job}=await f.call('claim_intelligence_work',{jobId:created.job.id,workerId:'assistant',requestId:request()});
 const claim={jobId:job.id,workerId:'assistant',expectedVersion:job.version};
 await assert.rejects(f.call('record_intelligence_execution',{...claim,status:'complete',requestId:request()}),e=>e.status===409);
 const publication={...claim,requestId:request(),expectedSourceVersions:{'livingContext:priority':1},insights:[{id:'assistant-perspective',expectedVersion:0,insight:{category:'current_state',title:'An explicitly sourced perspective',summary:'Based on the supplied priority, without a new obligation.',knowledge_type:'recommendation',source_record_ids:['livingContext:priority']}}]};
 const published=await f.call('publish_intelligence_work_results',publication);assert.equal(published.jobVersion,job.version+1);
 assert.equal((await f.call('publish_intelligence_work_results',publication)).replayed,true);
 const finished=await f.call('record_intelligence_execution',{...claim,expectedVersion:published.jobVersion,status:'complete',requestId:request()});
 assert.deepEqual(finished.receipt.outputIds,['assistant-perspective']);assert.equal(finished.receipt.sourceVersions['livingContext:priority'],1);assert.equal(f.providerCalls,0);
});
test('mode changed to rest during generation prevents automatic publication',async t=>{
 const f=await fixture(t);await f.saveAI();await f.enable();f.beforeProviderResponse=()=>{f.db.get('user-intelligence/'+f.uid).value.mode='rest';};
 const result=await f.tick();assert.ok(result.error.includes('mode changed'));assert.equal(f.providerCalls,1);assert.ok(!f.db.get('user-intelligence/'+f.uid).value.insights['ai-dashboard-fixture-dashboard']);
});
test('disabled source permissions prevent implicit contact reads during freshness and generation',async t=>{
 const f=await fixture(t);await f.saveAI();const tracked=['livingContext','foundations','notes','shortcuts','calendar','reminders','intelligence','compositions','development'];await f.enable({trackedModules:tracked});
 await f.tick();assert.ok(f.calls.every(call=>!call.path.startsWith('user-people/')));assert.ok(f.providerRequests.every(body=>JSON.parse(body.input).context.every(row=>!row.reference.startsWith('contacts:'))));
});
test('known source publication recovers a failed final receipt without another provider request',async t=>{
 const f=await fixture(t);await f.saveAI();await f.enable();const put=f.env.BUCKET.put.bind(f.env.BUCKET);let interrupted=false;
 f.env.BUCKET.put=async(key,value,options)=>{if(!interrupted&&key.startsWith('ai-runs/')&&JSON.parse(value).state==='complete'){interrupted=true;throw new Error('Synthetic final-receipt interruption');}return put(key,value,options);};
 const first=await f.tick();assert.ok(first.error.includes('receipt'));assert.equal(f.providerCalls,1);assert.equal(f.root().runs.at(-1).status,'uncertain');
 assert.ok(f.db.get('user-intelligence/'+f.uid).value.insights['ai-dashboard-fixture-dashboard']);
 await f.enable({dailyLimitCents:0});await f.tick();
 assert.equal(f.providerCalls,1);assert.ok(f.root().runs.some(run=>run.recovered&&run.status==='complete'));
 assert.equal(f.db.get('user-intelligence/'+f.uid).value.insights['ai-dashboard-fixture-dashboard'].version,1);
});
test('unsupported pricing blocks spending and a permitted model setting change can recover work',async t=>{
 const f=await fixture(t);await f.saveAI(true,'unpriced-model');await f.enable();const blocked=await f.tick();assert.ok(blocked.error.includes('pricing'));assert.equal(f.providerCalls,0);
 await f.saveAI(true,'gpt-5-mini');await f.tick();assert.equal(f.providerCalls,1);assert.ok(f.root().runs.some(run=>run.status==='complete'));
});
test('malformed source versions do not copy record payloads into metadata history',async t=>{
 const f=await fixture(t);f.db.get('user-context/'+f.uid).value.records.priority.version={private:'Do not copy this version payload'};
 const scanned=await scanHeartbeatSources(['livingContext'],f.token,f.env);
 assert.equal(scanned.snapshots.livingContext['livingContext:priority'].version,null);assert.ok(!JSON.stringify(scanned).includes('Do not copy'));
 const contract=await f.call('get_event_schema');assert.ok(contract.eventSchema.required.includes('observedAt'));assert.ok(contract.eventSchema.required.includes('operationId'));
});

test('first baseline detects stale composition sources and preserves owner corrections during reconciliation',async t=>{
 const f=await fixture(t);const compose=(name,args,actor='assistant')=>callCompositions(name,args,f.token,f.env,tools,{actor});
 await compose('execute_composition',{compositionId:'engagement',expectedVersion:1,requestId:request()});
 const before=await compose('get_composition',{compositionId:'engagement'}),footing=before.outputs.find(o=>o.id==='your-footing');
 await compose('record_composition_feedback',{compositionId:'engagement',outputId:footing.id,expectedVersion:footing.version,value:'correction',correction:'Owner wording stays.',requestId:request()},'user');
 f.db.get('user-context/'+f.uid).value.records.priority.version++;
 await f.enable({dailyLimitCents:0});await f.tick();
 assert.ok(f.root().dependencies.affectedCompositions.some(c=>c.compositionId==='engagement'));
 assert.ok(f.root().runs.some(r=>r.status==='reconciliation'&&r.compositions.some(c=>c.compositionId==='engagement')));
 const after=await compose('get_composition',{compositionId:'engagement'});assert.equal(after.outputs.find(o=>o.id==='your-footing').summary,'Owner wording stays.');assert.equal(f.providerCalls,0);
});

test('an unavailable allowed AI source blocks queued synthesis rather than treating it as empty',async t=>{
 const f=await fixture(t);await f.saveAI();await f.enable();await f.tick();const count=f.providerCalls;f.unavailable.add('user-context/'+f.uid);const result=await f.tick();assert.equal(result.deferred,true);assert.ok(result.notice.includes('unavailable'));assert.equal(f.providerCalls,count);
});
