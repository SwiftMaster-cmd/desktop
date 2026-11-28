import test from 'node:test';
import assert from 'node:assert/strict';
import {assembleBriefing} from '../src/briefing.mjs';
import {briefingModes} from '../src/briefing-modes.mjs';
import {incrementalBriefing} from '../src/incremental-briefing.mjs';
import {emptyHeartbeat,appendEvent} from '../src/intelligence-heartbeat.mjs';
import {callConnector,connectorTools} from '../worker/connector.mjs';
import {handleDesktop} from '../worker/desktop.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';

const now='2026-11-28T00:00:00Z';
const row=(module,id,record)=>({module,reference:module+':'+id,version:record.version??2,record:{updatedAt:now,...record}});
const sources=[{module:'livingContext',records:[row('livingContext','current',{title:'Current work circumstances',summary:'A saved statement.',status:'active',category:'circumstances',importance:'high',knowledgeType:'user-statement'}),row('livingContext','project',{title:'A chosen project',status:'active',category:'projects',knowledgeType:'user-statement'}),row('livingContext','past',{title:'An earlier experience',status:'resolved',timeframe:'past',knowledgeType:'user-statement'})]},{module:'foundations',records:[row('foundations','principle',{title:'An enduring principle',text:'A personally stated realization.',status:'current',version:3})]},{module:'calendar',records:[row('calendar','commitment',{title:'A known commitment',startAt:'2026-11-28T01:00:00Z',endAt:'2026-11-28T02:00:00Z'})]}];
const idea=(id,extra={})=>({id,title:'Synthetic '+id,summary:'An optional perspective.',version:4,priority:'medium',knowledge_type:'recommendation',source_record_ids:['foundations:principle'],first_step:'Try this only if desired.',...extra});
const intelligence={needsRefresh:false,lastSuccessfulRefresh:now,sections:[{id:'opportunities',insights:[idea('career')]},{id:'discovery',insights:[idea('game'),idea('other-mode',{interaction_mode:'develop'})]},{id:'connections',insights:[idea('connection')]},{id:'personal_evolution',insights:[idea('evolution')]},{id:'available_now',insights:[idea('relax')]}]};
async function fixture(t){const f=await heartbeatFixture(),old=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);f.brief=args=>callConnector('get_context',args,f.token,f.env,'test');return f;}

test('omitting mode preserves default briefing shape, priority and suggested steps',()=>{
 const a=assembleBriefing(sources,{now,intelligence}),b=assembleBriefing(sources,{now,intelligence,mode:undefined});assert.deepEqual(a,b);assert.equal(a.interaction,undefined);assert.equal(a.records[0].reference,'calendar:commitment');assert.ok(a.sections.opportunities.some(r=>r.firstStep));
});
test('explicit purpose changes existing section emphasis without dropping authoritative facts or provenance',()=>{
 const reflect=assembleBriefing(sources,{now,mode:'reflect',maxRecords:1});assert.equal(reflect.records[0].reference,'foundations:principle');assert.equal(reflect.sourceVersions['foundations:principle'],3);
 const develop=assembleBriefing(sources.filter(s=>s.module!=='calendar'),{now,mode:'develop',maxRecords:1});assert.equal(develop.records[0].reference,'livingContext:project');
 for(const mode of ['vent','rest']){const b=assembleBriefing(sources,{now,mode});assert.equal(b.records[0].reference,'livingContext:current');assert.ok(b.records.some(r=>r.reference==='calendar:commitment'));assert.equal(b.interaction.createTasks,false);assert.equal(b.interaction.persistent,false);assert.equal(b.records.find(r=>r.reference==='livingContext:current').knowledgeType,'user-statement');assert.ok(b.records.every(r=>r.freshness));}
});
test('vent and rest suppress unsolicited insight recommendations and steps, preserving recovery guidance',()=>{
 for(const mode of ['vent','rest']){const b=assembleBriefing(sources,{now,intelligence,mode});assert.equal(b.sections.opportunities.length,0);assert.ok(!b.records.some(r=>r.reference.startsWith('insight:')||'firstStep' in r));assert.equal(b.interaction.allowSuggestedActions,false);assert.match(b.interactionContract,mode==='vent'?/Listen and acknowledge/:/Protect recovery/);}
});
test('reflection limits derived insights to sourced connections/evolution without prescribing next steps',()=>{
 const b=assembleBriefing([],{now,intelligence,mode:'reflect'});assert.deepEqual(b.records.map(r=>r.reference).sort(),['insight:connection','insight:evolution']);assert.ok(b.records.every(r=>!('firstStep' in r)));assert.ok(b.records.every(r=>r.version===4&&r.sourceReferences[0]==='foundations:principle'));assert.equal(b.interaction.allowSuggestedActions,false);
});
test('entertainment excludes productivity and mismatched-mode insights while keeping enjoyable options optional',()=>{
 const b=assembleBriefing(sources,{now,intelligence,mode:'entertain'});assert.deepEqual(b.sections.opportunities.map(r=>r.reference).sort(),['insight:game','insight:relax']);assert.equal(b.records[0].reference,'insight:game');assert.equal(b.interaction.requireCommitment,false);assert.match(b.interaction.guidance,/enjoyment/);assert.ok(b.records.some(r=>r.reference==='calendar:commitment'));
});
test('develop/explore permit optional steps and topical matching remains mandatory before ranking',()=>{
 for(const mode of ['develop','explore']){const b=assembleBriefing([],{now,intelligence,mode});assert.ok(b.records.some(r=>r.firstStep));assert.equal(b.interaction.createTasks,false);assert.equal(b.interaction.requireCommitment,false);}
 const matching=[...sources,{module:'notes',records:[row('notes','grooming',{title:'Morning grooming routine',content:'I prefer Example Sensitive moisturizer.',userLocked:true,version:8})]}];for(const mode of briefingModes){const b=assembleBriefing(matching,{now,focus:'grooming routines',maxRecords:1,mode});assert.equal(b.records[0].reference,'notes:grooming');assert.equal(b.records[0].version,8);assert.match(b.records[0].summary,/Example Sensitive/);assert.ok(b.records[0].relevance);}
});
test('invalid modes fail before any source or archive reads; automatic mood detection is not added',async t=>{
 const f=await fixture(t);let reads=0;f.env.BUCKET.get=async()=>{reads++;throw Error('must not read');};for(const mode of ['auto','work','',null,12,{},['vent']])for(const extra of [{},{sinceCursor:'0'}])await assert.rejects(f.brief({...extra,mode}),e=>e.status===400&&e.message.includes('briefing mode'));assert.equal(f.calls.length,0);assert.equal(reads,0);
});
test('connector passes explicit mode to existing dashboard without changing saved mode, sources or receipts',async t=>{
 const f=await fixture(t),root=f.db.get('user-intelligence/'+f.uid).value;root.mode='rest';const before=JSON.stringify([...f.db]),bucket=JSON.stringify([...f.env.BUCKET.objects]);const normal=await f.brief({});assert.equal(normal.sections.opportunities.length,0);
 const explore=await f.brief({mode:'explore'});assert.ok(explore.sections.opportunities.some(r=>r.reference==='insight:fixture-radar'));assert.equal(explore.interaction.mode,'explore');const rest=await f.brief({mode:'rest'});assert.equal(rest.sections.opportunities.length,0);assert.equal(JSON.stringify([...f.db]),before);assert.equal(JSON.stringify([...f.env.BUCKET.objects]),bucket);assert.ok(f.calls.every(c=>c.method==='GET'));assert.equal(f.providerCalls,0);
});
test('incremental mode preserves changed identities, pagination, current versions and retry semantics',async t=>{
 const f=await fixture(t),root=emptyHeartbeat();appendEvent(root,{kind:'source-change',action:'record.changed',references:['livingContext:priority','livingContext:work']});const key='user-intelligence-heartbeat/'+f.uid+'.json';await f.env.BUCKET.put(key,JSON.stringify(root));const before=JSON.stringify([...f.env.BUCKET.objects]);
 const first=await f.brief({sinceCursor:'0',mode:'rest',maxRecords:1});assert.equal(first.interaction.mode,'rest');assert.equal(first.incremental.nextCursor,'1.1');assert.equal(first.incremental.changes.length,1);assert.equal(first.hasMore,true);assert.equal(first.records[0].version,1);
 f.unavailable.add('user-context/');const failure=await f.brief({sinceCursor:first.incremental.nextCursor,mode:'rest',maxRecords:1});assert.equal(failure.incremental.nextCursor,'1.1');assert.equal(failure.incremental.changes[0].reference,'livingContext:work');assert.equal(failure.incremental.changes[0].status,'unavailable');assert.equal(failure.interaction.createTasks,false);f.unavailable.clear();const retry=await f.brief({sinceCursor:failure.incremental.nextCursor,mode:'rest',maxRecords:1});assert.equal(retry.incremental.nextCursor,'1');assert.equal(retry.records[0].reference,'livingContext:work');assert.equal(JSON.stringify([...f.env.BUCKET.objects]),before);assert.equal(f.providerCalls,0);
 const unavailable=await incrementalBriefing({sinceCursor:'9',mode:'vent'},{readArchive:async()=>{throw Error('synthetic unavailable');},readRecord:async()=>assert.fail('no source reads')});assert.equal(unavailable.incremental.status,'unavailable');assert.equal(unavailable.incremental.nextCursor,'9');assert.equal(unavailable.interaction.mode,'vent');
});
test('authenticated MCP exposes six modes on existing get_context, rejects invalid modes and denies anonymous access',async t=>{
 const f=await fixture(t);assert.deepEqual(connectorTools.find(t=>t.name==='get_context').inputSchema.properties.mode.enum,briefingModes);await f.env.BUCKET.put('chatgpt-links/mode-test.json',JSON.stringify({uid:f.uid,refreshToken:'synthetic-refresh'}));
 const request=(linked,mode)=>new Request('https://site.test/mcp',{method:'POST',headers:{...(linked?{'oai-authenticated-user-id':'mode-test'}:{}),'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'manage_desktop',arguments:{action:'get_context',arguments:{mode}}}})});
 const value=await (await handleDesktop(request(true,'vent'),f.env)).json();assert.equal(value.result.isError,undefined);const b=JSON.parse(value.result.content[0].text);assert.equal(b.interaction.mode,'vent');assert.equal(b.sections.opportunities.length,0);const invalid=await (await handleDesktop(request(true,'invalid-mode'),f.env)).json();assert.equal(invalid.result.isError,true);assert.match(invalid.result.content[0].text,/briefing mode/);assert.equal((await handleDesktop(request(false,'vent'),f.env)).status,401);assert.ok(f.calls.filter(c=>c.path.startsWith('user-')).every(c=>c.method==='GET'));assert.equal(f.providerCalls,0);
});
