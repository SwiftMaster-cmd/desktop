import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {selectPresenceInsight,presenceAgenda,presenceLibrary,presenceHost,presenceSource,presenceFeedback} from '../src/presence.mjs';
import {integrationSnapshot} from '../src/integration.mjs';
import {getUIRegistry} from '../src/ui-registry.mjs';
const now=Date.parse('2026-11-28T12:00:00Z'),record={id:'synthetic-perspective',version:2,title:'A little perspective',summary:'Optional',status:'active',knowledge_type:'inference',review_status:'unconfirmed',source_record_ids:['livingContext:fixture'],source_versions:{'livingContext:fixture':3}},dashboard=rows=>({effectiveMode:'reflect',sections:[{id:'current_state',insights:rows}]});
test('Presence selects one sourced perspective without modifying authoritative records or uncertainty',()=>{
 const data=dashboard([record]),before=JSON.stringify(data),r=selectPresenceInsight(data,null,{now});assert.equal(r.record.id,record.id);assert.equal(r.record.knowledge_type,'inference');assert.equal(r.record.source_versions['livingContext:fixture'],3);assert.equal(JSON.stringify(data),before);assert.equal(selectPresenceInsight(data,null,{skipped:[record.id],now}),null);assert.equal(selectPresenceInsight(data,null,{quiet:true,now}),null);for(const mode of ['rest','vent'])assert.equal(selectPresenceInsight({...data,effectiveMode:mode},data,{now}),null);
});
test('expired, review-due, disputed, snoozed, retired and dismissed perspectives stay withheld',()=>{
 for(const patch of [{expires_at:'2026-11-28T11:00:00Z'},{review_after:'2026-11-28T11:00:00Z'},{expires_at:'invalid-date'},{review_status:'disputed'},{status:'archived'},{status:'dismissed'},{snooze_until:'2026-11-29T00:00:00Z'},{user_feedback:{value:'incorrect'}},{user_feedback:{value:'already_familiar'}}])assert.equal(selectPresenceInsight(dashboard([{...record,...patch}]),null,{now}),null,JSON.stringify(patch));
 const starter={...record,id:'radar-starter-fixture',knowledge_type:'recommendation',starter:true,source_record_ids:[],source_versions:{}};const result=selectPresenceInsight(dashboard([]),{sections:[{id:'discovery',insights:[starter]}]},{now});assert.equal(result.origin,'radar');assert.equal(result.record.starter,true);
});
test('agenda preserves commitments and distinguishes absent due dates from upcoming timestamps',()=>{
 const data={events:[{id:'past',startAt:'2026-11-27T12:00:00Z',endAt:'2026-11-27T13:00:00Z'},{id:'later',startAt:'2026-11-29T12:00:00Z',endAt:'2026-11-29T13:00:00Z'},{id:'ongoing',startAt:'2026-11-28T11:00:00Z',endAt:'2026-11-28T13:00:00Z'},{id:'bad',startAt:'broken',endAt:'2026-11-29T13:00:00Z'}],reminders:[{id:'no-date'},{id:'done',completed:true},{id:'due',dueAt:'2026-11-28T13:00:00Z'},{id:'archived',archived:true}]},before=JSON.stringify(data),r=presenceAgenda(data,{now});assert.deepEqual(r.events.map(r=>r.id),['ongoing','later']);assert.deepEqual(r.reminders.map(r=>r.id),['due','no-date']);assert.equal(JSON.stringify(data),before);
});
test('saved note search excludes archives and shortcuts and uses all query terms before limits',()=>{
 const notes=Array.from({length:25},(_,i)=>({id:String(i),kind:'note',title:'Unrelated',content:'x',updatedAt:i}));notes.push({id:'relevant',kind:'note',title:'Grooming ritual',content:'Moisturizer preferences',updatedAt:100},{id:'archived',kind:'note',title:'Grooming',content:'Moisturizer',archived:true},{id:'link',kind:'link',title:'Grooming moisturizer'});assert.deepEqual(presenceLibrary(notes,'grooming moisturizer').map(r=>r.id),['relevant']);assert.equal(presenceLibrary(notes).length,20);
});
test('host availability and source freshness do not imply each other or authorization',()=>{
 assert.equal(presenceHost({runtimeState:'running',lastSeenAt:'2026-11-28T11:58:00Z'},now).online,false);assert.equal(presenceHost({runtimeState:'paused',lastSeenAt:'2026-11-28T11:59:50Z'},now).label,'Laptop paused');assert.equal(presenceHost(null,now).label,'Laptop not linked');assert.equal(presenceSource({status:'reauthorization-required',lastSuccessAt:'2026-11-28T11:59:59Z'},now).label,'Reconnect needed');assert.equal(presenceSource({status:'available',lastSuccessAt:'2026-11-27T11:59:59Z'},now).fresh,false);assert.equal(presenceSource({status:'available',lastSuccessAt:'not-a-date'},now).fresh,false);
});
test('bounded feedback uses original version and stable retry key, never confirms an interpretation',()=>{
 const key='presence-feedback-synthetic-001',r=presenceFeedback(record,'revisit_later',key,now);assert.equal(r.expectedVersion,2);assert.equal(r.requestId,key);assert.equal(r.snoozeUntil,'2026-11-29T12:00:00.000Z');assert.deepEqual(presenceFeedback(record,'revisit_later',key,now),r);assert.throws(()=>presenceFeedback(record,'confirm',key,now));assert.throws(()=>presenceFeedback({...record,version:null},'useful',key,now));
});
test('Presence service worker intercepts only exact public shell paths, never APIs, Auth or query-bearing URLs',async()=>{
 const events={},fetches=[],writes=[],source=await readFile(new URL('../public/presence/sw.mjs',import.meta.url),'utf8');const context={self:{location:{origin:'https://private.test'},addEventListener:(name,handler)=>events[name]=handler,skipWaiting:async()=>{},clients:{claim:async()=>{}}},URL,Request,Response,fetch:async r=>{fetches.push(r.url??r);return Response.json({});},caches:{open:async()=>({put:async(...args)=>writes.push(args),match:async()=>new Response('shell')}),keys:async()=>[]}};vm.runInNewContext(source,context);let intercepted=0;
 for(const url of ['/api/intelligence','/api/data-hub','/api/context','/presence/?code=secret','/presence/app.mjs?token=secret','https://firebase.example/data.json','/auth/callback','/'])events.fetch({request:new Request(new URL(url,'https://private.test')),respondWith:()=>intercepted++});assert.equal(intercepted,0);events.fetch({request:new Request('https://private.test/presence/'),respondWith:promise=>{intercepted++;return promise;}});assert.equal(intercepted,1);assert.equal(writes.length,0);
});
test('Presence manifest has independent app identity and confines offline scope to its own shell',async()=>{
 const manifest=JSON.parse(await readFile(new URL('../public/presence/app.webmanifest',import.meta.url),'utf8'));assert.equal(manifest.id,'/presence/');assert.equal(manifest.start_url,'/presence/');assert.equal(manifest.scope,'/presence/');assert.equal(manifest.display,'standalone');const bootstrap=await readFile(new URL('../public/presence/app.mjs',import.meta.url),'utf8');assert.ok(bootstrap.includes('subscribeToIdentity'));assert.ok(!bootstrap.includes('getUserMedia'));assert.ok(!bootstrap.includes('wakeLock'));assert.ok(!bootstrap.includes('geolocation'));
});
test('connector discovery advertises the actual independent interface without implying model or device access',()=>{
 const p=integrationSnapshot([]).interfaces.presence;assert.equal(p.route,'/presence/');assert.equal(p.modelExecution,false);assert.equal(p.deviceTelemetry,false);const interfaces=getUIRegistry([]).alternateInterfaces;assert.equal(interfaces[0].id,'ui.interface.presence');assert.equal(interfaces[0].route,p.route);assert.deepEqual(interfaces[0].actions,[]);
});
