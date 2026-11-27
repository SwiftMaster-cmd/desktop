import test from 'node:test';
import assert from 'node:assert/strict';
import {activityPage,activityFilters} from '../src/activity-stream.mjs';
import {emptyHeartbeat,appendEvent} from '../src/intelligence-heartbeat.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {callHeartbeat,handleHeartbeat} from '../worker/intelligence-heartbeat.mjs';
import {tools,handleDesktop} from '../worker/desktop.mjs';
const events=[
 {sequence:1,kind:'baseline',module:'notes',observedAt:'2026-11-27T10:00:00.000Z',references:[]},
 {sequence:2,kind:'source-change',module:'notes',observedAt:'2026-11-27T10:01:00.000Z',references:['notes:first']},
 {sequence:3,kind:'source-change',module:'contacts',observedAt:'2026-11-27T10:02:00.000Z',references:['contacts:person']},
 {sequence:4,kind:'source-change',module:'notes',observedAt:'2026-11-27T10:03:00.000Z',references:['notes:second']},
 {sequence:5,kind:'execution',observedAt:'2026-11-27T10:04:00.000Z',references:['insight:result']},
 {sequence:6,kind:'interaction',source:'ui.page.notes',observedAt:'2026-11-27T10:05:00.000Z',references:[]},
 {sequence:7,kind:'action',source:'mcp',observedAt:'2026-11-27T10:06:00.000Z',references:[]},
 {sequence:8,kind:'source-change',module:'notes',observedAt:'2026-11-27T10:07:00.000Z',references:['notes:first']}
];
test('event filters combine with AND and use inclusive observation time with timezone normalization',()=>{
 const page=activityPage(events,{module:'notes',kind:'source-change',reference:'notes:first',since:'2026-11-27T04:07:00-06:00'});assert.deepEqual(page.records.map(e=>e.sequence),[8]);assert.equal(page.filters.since,'2026-11-27T10:07:00.000Z');
 assert.deepEqual(activityPage(events,{module:'intelligence'}).records.map(e=>e.sequence),[5]);assert.deepEqual(activityPage(events,{module:'notes',kind:'interaction'}).records.map(e=>e.sequence),[6]);assert.deepEqual(activityPage(events,{module:'notes',kind:'action'}).records,[]);
});
test('sparse filtered cursor pages return every matching event once and tolerate empty/future windows',()=>{
 const args={module:'notes',kind:'source-change',limit:1},seen=[];let cursor='0';for(let i=0;i<5;i++){const result=activityPage(events,{...args,cursor});seen.push(...result.records.map(e=>e.sequence));cursor=result.nextCursor;if(!result.hasMore)break;}assert.deepEqual(seen,[2,4,8]);assert.equal(cursor,'8');assert.equal(activityPage(events,{...args,cursor}).nextCursor,'8');
 assert.equal(activityPage(events,{since:'2099-01-01T00:00:00Z',cursor:'2'}).nextCursor,'2');assert.deepEqual(activityPage(events,{limit:2}).records.map(e=>e.sequence),[1,2]);
});
test('malformed, unknown and injection-like filter values fail before querying metadata',()=>{
 for(const args of [{module:'other-account'},{module:[]},{kind:'invented'},{reference:'notes:../../private'},{reference:'notes:a?auth=secret'},{reference:'other:record'},{since:'tomorrow'},{since:'2026-02-30T00:00:00Z'},{since:'2026-11-27T10:00:00'},{since:{}},{limit:0},{cursor:'bad'}])assert.throws(()=>activityPage(events,args),e=>e.status===400);
});
test('authenticated activity reads filter the account archive without acknowledging review, source requests or model execution',async t=>{
 const f=await heartbeatFixture(),old=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);const root=emptyHeartbeat();for(const event of events)appendEvent(root,event,event.observedAt);await f.env.BUCKET.put('user-intelligence-heartbeat/'+f.uid+'.json',JSON.stringify(root));
 const before=f.env.BUCKET.objects.get('user-intelligence-heartbeat/'+f.uid+'.json').body;
 const result=await callHeartbeat('get_activity_stream',{module:'notes',kind:'source-change',limit:2},f.token,f.env,tools);assert.deepEqual(result.records.map(e=>e.sequence),[2,4]);assert.equal(result.hasMore,true);
 const review=await callHeartbeat('get_changes_since_review',{},f.token,f.env,tools,{caller:'assistant'});assert.equal(review.records.length,8);
 assert.equal(f.env.BUCKET.objects.get('user-intelligence-heartbeat/'+f.uid+'.json').body,before);assert.equal(f.calls.length,0);assert.equal(f.providerCalls,0);
 const other=await callHeartbeat('get_activity_stream',{module:'notes'},{...f.token,user_id:'other-owner'},f.env,tools);assert.deepEqual(other.records,[]);
 await assert.rejects(callHeartbeat('get_changes_since_review',{module:'notes'},f.token,f.env,tools),e=>e.status===400);
 const schema=tools.find(tool=>tool.name==='get_activity_stream').inputSchema;for(const key of ['module','kind','reference','since'])assert.ok(schema.properties[key]);
});
test('website and actual MCP dispatch expose the same filtered read with strict query validation',async t=>{
 const f=await heartbeatFixture(),old=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);const root=emptyHeartbeat();for(const event of events)appendEvent(root,event,event.observedAt);await f.env.BUCKET.put('user-intelligence-heartbeat/'+f.uid+'.json',JSON.stringify(root));await f.env.BUCKET.put('chatgpt-links/synthetic-caller.json',JSON.stringify({uid:f.uid,refreshToken:'synthetic-refresh'}));
 const jwt='header.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.signature';
 const args={module:'notes',reference:'notes:first'},url='https://site.test/api/intelligence-heartbeat?action=get_activity_stream&args='+encodeURIComponent(JSON.stringify(args));const response=await handleHeartbeat(new Request(url,{headers:{'oai-authenticated-user-id':'synthetic-caller',Authorization:'Bearer '+jwt}}),f.env,tools);assert.equal(response.status,200);assert.deepEqual((await response.json()).records.map(e=>e.sequence),[2,8]);
 const bad=await handleHeartbeat(new Request(url.replace(encodeURIComponent(JSON.stringify(args)),encodeURIComponent(JSON.stringify({since:'not-a-date'}))),{headers:{'oai-authenticated-user-id':'synthetic-caller',Authorization:'Bearer '+jwt}}),f.env,tools);assert.equal(bad.status,400);
 const mcp=await handleDesktop(new Request('https://site.test/mcp',{method:'POST',headers:{'oai-authenticated-user-id':'synthetic-caller','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_activity_stream',arguments:args}})}),f.env);const value=await mcp.json();assert.deepEqual(JSON.parse(value.result.content[0].text).records.map(e=>e.sequence),[2,8]);assert.equal(f.providerCalls,0);
});
