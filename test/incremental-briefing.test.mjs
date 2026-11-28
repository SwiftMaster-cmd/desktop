import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyHeartbeat,appendEvent} from '../src/intelligence-heartbeat.mjs';
import {planBriefingChanges,incrementalBriefing} from '../src/incremental-briefing.mjs';
import {callConnector,connectorTools} from '../worker/connector.mjs';
import {handleDesktop} from '../worker/desktop.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';

const event=(root,references,extra={})=>appendEvent(root,{kind:'source-change',action:'record.changed',references,currentVersion:2,...extra},'2026-11-28T11:00:00.000Z');
async function fixture(t){
 const f=await heartbeatFixture(),old=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);
 f.archiveKey='user-intelligence-heartbeat/'+f.uid+'.json';f.save=async root=>f.env.BUCKET.put(f.archiveKey,JSON.stringify(root));
 f.brief=(args={})=>callConnector('get_context',{sinceCursor:'0',...args},f.token,f.env,'test');
 const notes={a:{kind:'note',title:'Corrected skin product preference',content:'I now prefer Example Sensitive moisturizer.',version:4,userLocked:true,updatedAt:'2026-11-28T10:00:00Z'},b:{kind:'note',title:'Ordinary note',content:'An unrelated example.',version:1},archived:{kind:'note',title:'Skin product preference',content:'Old choice.',archived:true,version:1}};
 f.db.set('user-desktops/'+f.uid+'/items',{value:notes,etag:'notes'});return f;
}
test('incremental briefings read only changed identities and return current corrected versions with freshness',async t=>{
 const f=await fixture(t),root=emptyHeartbeat();event(root,['notes:a']);await f.save(root);const before=JSON.stringify([...f.db]),archive=JSON.stringify([...f.env.BUCKET.objects]);
 const b=await f.brief({focus:'product preferences'});assert.deepEqual(b.records.map(r=>r.reference),['notes:a']);assert.equal(b.records[0].version,4);assert.match(b.records[0].summary,/Example Sensitive/);assert.ok(b.records[0].freshness);assert.equal(b.sourceVersions['notes:a'],4);assert.equal(b.incremental.changes[0].observedVersion,2);assert.equal(b.incremental.changes[0].currentVersion,4);assert.equal(b.incremental.nextCursor,'1');assert.equal(b.hasMore,false);
 assert.deepEqual(f.calls.map(c=>c.path),['user-desktops/'+f.uid+'/items/a']);assert.equal(b.coverage.find(c=>c.source==='livingContext').status,'not-requested');assert.equal(b.coverage.find(c=>c.source==='notes').scope,'incremental-selected-records');assert.equal(JSON.stringify([...f.db]),before);assert.equal(JSON.stringify([...f.env.BUCKET.objects]),archive);assert.equal(f.providerCalls,0);
});
test('split-event cursors preserve every identity, deduplicate aliases and continue after ignored events',async t=>{
 const f=await fixture(t),root=emptyHeartbeat();event(root,['notes:b','notes:a','contacts:person','harvest:person','notes:a']);event(root,['notes:a']);event(root,[],{kind:'interaction'});await f.save(root);
 let b=await f.brief({maxRecords:2});assert.deepEqual(b.incremental.changes.map(c=>c.reference),['contacts:person','notes:a']);assert.equal(b.incremental.nextCursor,'1.2');assert.equal(b.hasMore,true);
 b=await f.brief({maxRecords:2,sinceCursor:b.incremental.nextCursor});assert.deepEqual(b.incremental.changes.map(c=>c.reference),['notes:b','notes:a']);assert.equal(b.incremental.nextCursor,'3');assert.equal(b.hasMore,false);assert.equal(b.incremental.ignoredEvents,1);
 const last=await f.brief({sinceCursor:b.incremental.nextCursor});assert.equal(last.records.length,0);assert.equal(last.incremental.nextCursor,'3');assert.equal(last.hasMore,false);
});
test('change planning bounds ignored event scans and does not read references from baselines or controls',()=>{
 const root=emptyHeartbeat();for(let i=0;i<201;i++)event(root,['notes:ignored'],{kind:'baseline'});event(root,['notes:a']);const first=planBriefingChanges(root,{sinceCursor:'0'});assert.equal(first.scannedEvents,200);assert.equal(first.changes.length,0);assert.equal(first.nextCursor,'200');assert.equal(first.hasMore,true);const second=planBriefingChanges(root,{sinceCursor:first.nextCursor});assert.deepEqual(second.changes.map(c=>c.reference),['notes:a']);assert.equal(second.nextCursor,'202');assert.equal(second.hasMore,false);
});
test('invalid input and impossible cursors fail before private record reads',async t=>{
 const f=await fixture(t),root=emptyHeartbeat();event(root,['notes:a']);await f.save(root);let reads=0;const get=f.env.BUCKET.get.bind(f.env.BUCKET);f.env.BUCKET.get=async key=>{reads++;return get(key);};
 for(const args of [{sinceCursor:''},{sinceCursor:'-1'},{sinceCursor:'1.10000'},{maxRecords:0},{windowDays:31},{focus:12},{timezone:'invalid-zone'}])await assert.rejects(f.brief(args),e=>e.status===400);assert.equal(reads,0);
 for(const cursor of ['2','1.1','0.1'])await assert.rejects(f.brief({sinceCursor:cursor}),e=>[400,409].includes(e.status));assert.equal(f.calls.length,0);
});
test('missing, archived, disputed and topic-filtered changes remain explicit without resurrecting records',async t=>{
 const f=await fixture(t),root=emptyHeartbeat();f.db.get('user-context/'+f.uid).value.records.priority.reviewStatus='disputed';event(root,['notes:missing','notes:archived','notes:b','livingContext:priority']);await f.save(root);const b=await f.brief({focus:'product preferences'});assert.equal(b.records.length,0);assert.equal(b.incremental.changes.find(c=>c.reference==='notes:missing').status,'missing');assert.ok(b.incremental.changes.filter(c=>c.reference!=='notes:missing').every(c=>c.status==='not-in-current-briefing'));assert.equal(b.coverage.find(c=>c.source==='notes').status,'available');assert.equal(b.incremental.nextCursor,'1');
});
test('unavailable changed sources preserve the input cursor for retry and disclose exact affected identities',async t=>{
 const f=await fixture(t),root=emptyHeartbeat();event(root,['livingContext:priority','notes:a']);await f.save(root);f.unavailable.add('user-context/');const partial=await f.brief();assert.equal(partial.incremental.status,'partial');assert.equal(partial.incremental.nextCursor,'0');assert.equal(partial.hasMore,true);assert.deepEqual(partial.records.map(r=>r.reference),['notes:a']);assert.equal(partial.incremental.changes.find(c=>c.reference==='livingContext:priority').status,'unavailable');assert.equal(partial.coverage.find(c=>c.source==='livingContext').status,'unavailable');f.unavailable.clear();const retried=await f.brief({sinceCursor:partial.incremental.nextCursor});assert.equal(retried.incremental.nextCursor,'1');assert.equal(retried.incremental.status,'available');assert.equal(retried.records.length,2);
});
test('unreadable event archives preserve checkpoints and never imply empty source collections',async()=>{
 let reads=0;const b=await incrementalBriefing({sinceCursor:'7'},{readArchive:async()=>{throw Error('unavailable');},readRecord:async()=>{reads++;}});assert.equal(reads,0);assert.equal(b.incremental.status,'unavailable');assert.equal(b.incremental.nextCursor,'7');assert.equal(b.incremental.hasMore,null);assert.equal(b.hasMore,true);assert.ok(b.coverage.every(c=>c.status==='not-requested'));
});
test('no changes means no source reads or acknowledgements; accounts have independent event archives',async t=>{
 const f=await fixture(t),root=emptyHeartbeat();event(root,['notes:a']);root.reviewCursor=0;await f.save(root);const before=JSON.stringify([...f.env.BUCKET.objects]);const b=await f.brief({sinceCursor:'1'});assert.equal(b.records.length,0);assert.ok(b.coverage.every(c=>c.status==='not-requested'));assert.equal(f.calls.length,0);
 const other=await callConnector('get_context',{sinceCursor:'0'},{user_id:'other-owner',id_token:'synthetic-other'},f.env,'test');assert.equal(other.records.length,0);assert.equal(f.calls.length,0);assert.equal(JSON.stringify([...f.env.BUCKET.objects]),before);assert.equal(f.providerCalls,0);
});
test('authenticated MCP exposes the optional cursor on the existing action and applies authorization and validation',async t=>{
 const f=await fixture(t),root=emptyHeartbeat();event(root,['notes:a']);await f.save(root);assert.ok(connectorTools.find(t=>t.name==='get_context').inputSchema.properties.sinceCursor);
 await f.env.BUCKET.put('chatgpt-links/briefing-test.json',JSON.stringify({uid:f.uid,refreshToken:'synthetic-refresh'}));
 const request=(linked,args)=>new Request('https://site.test/mcp',{method:'POST',headers:{...(linked?{'oai-authenticated-user-id':'briefing-test'}:{}),'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'manage_desktop',arguments:{action:'get_context',arguments:args}}})});
 const response=await handleDesktop(request(true,{sinceCursor:'0'}),f.env),value=await response.json();assert.equal(value.result?.isError,undefined);assert.equal(JSON.parse(value.result.content[0].text).records[0].reference,'notes:a');
 const invalid=await (await handleDesktop(request(true,{sinceCursor:'bad-cursor'}),f.env)).json();assert.equal(invalid.result.isError,true);assert.match(invalid.result.content[0].text,/cursor/);const anonymous=await handleDesktop(request(false,{sinceCursor:'0'}),f.env);assert.equal(anonymous.status,401);assert.equal(f.providerCalls,0);assert.ok(f.calls.filter(c=>c.path.startsWith('user-')).every(c=>c.method==='GET'));
});
