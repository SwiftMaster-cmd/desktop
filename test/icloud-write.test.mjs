import test from 'node:test';import assert from 'node:assert/strict';import ICAL from 'ical.js';
import {newSource,changeSource,sourceInfo} from '../src/icloud-write.mjs';
import {handleDavOperation,appleTransport} from '../worker/icloud.mjs';
const contact='BEGIN:VCARD\r\nVERSION:3.0\r\nUID:contact-one\r\nFN:Example Person\r\nN:Person;Example;Middle;Dr;Jr\r\nEMAIL;TYPE=HOME:first@example.com\r\nEMAIL;TYPE=WORK:second@example.com\r\nTEL;TYPE=CELL:+10000000000\r\nNOTE:Preserve my private note\r\nX-CUSTOM:Keep this too\r\nEND:VCARD\r\n';
const calendar=(extra='')=>'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:Test\r\nBEGIN:VEVENT\r\nUID:event-one\r\nDTSTART:20261201T120000Z\r\nDTEND:20261201T130000Z\r\nSUMMARY:Original\r\nSEQUENCE:3\r\n'+extra+'BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
const hash=async x=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x))).toString('hex');
function bucket(){const records=new Map();return {records,async get(k){return records.has(k)?{json:async()=>JSON.parse(records.get(k))}:null;},async put(k,v){records.set(k,v);}};}
const ref='a'.repeat(64),prefix='scope-a/',credentials={username:'sample@example.com',password:'not-a-real-password'};
const req=body=>new Request('https://site.example/api/icloud/mutate',{method:'POST',body:JSON.stringify(body)});
test('Contact edits preserve extra emails, structured names, notes and provider-specific fields',()=>{
 const changed=changeSource('contact',contact,'contact-one',{displayName:'New display',phone:'+12222222222'}),c=new ICAL.Component(ICAL.parse(changed));
 assert.equal(c.getFirstPropertyValue('uid'),'contact-one');assert.deepEqual(c.getFirstPropertyValue('n'),['Person','Example','Middle','Dr','Jr']);
 assert.equal(c.getFirstPropertyValue('fn'),'New display');assert.equal(c.getAllProperties('email').length,2);assert.equal(c.getFirstProperty('email').getParameter('type'),'HOME');assert.equal(c.getFirstPropertyValue('x-custom'),'Keep this too');assert.equal(c.getFirstPropertyValue('note'),'Preserve my private note');
 const names=changeSource('contact',contact,'contact-one',{givenName:'Changed'});const n=new ICAL.Component(ICAL.parse(names));assert.deepEqual(n.getFirstPropertyValue('n'),['Person','Changed','Middle','Dr','Jr']);
 assert.throws(()=>changeSource('contact',contact,'contact-one',{phone:'+1\r\nFN:Injection'}));
});
test('Calendar edits retain alarms and recurrence rules, prevent invitation side effects, and handle inclusive all-day dates',()=>{
 const source=calendar('RRULE:FREQ=WEEKLY;BYDAY=TU\r\n');const changed=changeSource('event',source,'event-one',{title:'Revised title',details:'A new paragraph\nAnother line'});const c=new ICAL.Component(ICAL.parse(changed)).getFirstSubcomponent('vevent');
 assert.equal(c.getFirstPropertyValue('uid'),'event-one');assert.equal(c.getFirstPropertyValue('sequence'),4);assert.ok(c.hasProperty('rrule'));assert.equal(c.getAllSubcomponents('valarm').length,1);assert.equal(c.getFirstPropertyValue('dtstart').toString(),'2026-12-01T12:00:00Z');
 assert.throws(()=>changeSource('event',source,'event-one',{allDay:false,startAt:'2026-12-01T14:00:00Z',endAt:'2026-12-01T15:00:00Z'}));
 const invited=calendar('ATTENDEE:mailto:guest@example.com\r\n');assert.equal(sourceInfo('event',invited,'event-one').canEdit,false);assert.throws(()=>changeSource('event',invited,'event-one',{title:'Cannot send invitations'}));
 const allDay=newSource('event','new-event',{title:'Three day event',allDay:true,startDate:'2026-12-01',lastDate:'2026-12-03'});const info=sourceInfo('event',allDay,'new-event');assert.equal(info.values.lastDate,'2026-12-03');assert.equal(new ICAL.Component(ICAL.parse(allDay)).getFirstSubcomponent('vevent').getFirstPropertyValue('dtend').toString(),'2026-12-04');
 assert.throws(()=>newSource('event','new-event',{title:'Invalid',allDay:true,startDate:'2026-02-30',lastDate:'2026-03-01'}));
});
test('Provider updates use If-Match, are idempotent, reject stale versions and never accept another scope’s references',async t=>{
 const original=globalThis.fetch;const env={BUCKET:bucket()};env.BUCKET.records.set(prefix+'resources.json',JSON.stringify({[ref]:{type:'contact',url:'https://p01-contacts.icloud.com/user/addressbooks/test.vcf'}}));let raw=contact,etag='"one"',puts=0,deletes=0;
 globalThis.fetch=async(url,options)=>{
  assert.match(String(url),/^https:\/\/p01-contacts\.icloud\.com\//);assert.match(options.headers.Authorization,/^Basic /);
  if(options.method==='GET')return new Response(raw,{headers:{etag}});
  assert.equal(options.headers['If-Match'],etag);
  if(options.method==='PUT'){puts++;raw=options.body;etag='"two"';return new Response(null,{status:204,headers:{etag}});}
  if(options.method==='DELETE'){deletes++;return new Response(null,{status:204});}
  throw new Error('Unexpected method');
 };t.after(()=>globalThis.fetch=original);
 const context={credentials,prefix,hash};
 const info=await (await handleDavOperation(req({ref}),env,context,'/api/icloud/edit-info')).json();assert.equal(info.etag,'"one"');assert.equal(info.canEdit,true);
 const body={ref,etag:'"one"',operation:'update',requestId:'request-identifier-0001',changes:{phone:'+13333333333'}};
 assert.equal((await (await handleDavOperation(req(body),env,context,'/api/icloud/mutate')).json()).saved,true);assert.equal(puts,1);
 await handleDavOperation(req(body),env,context,'/api/icloud/mutate');assert.equal(puts,1,'same operation is never replayed');
 await assert.rejects(handleDavOperation(req({...body,changes:{phone:'+14444444444'}}),env,context,'/api/icloud/mutate'),e=>e.status===409);
 await assert.rejects(handleDavOperation(req({...body,requestId:'request-identifier-0002'}),env,context,'/api/icloud/mutate'),e=>e.status===409);assert.equal(puts,1);
 await assert.rejects(handleDavOperation(req(body),env,{...context,prefix:'another-account/'},'/api/icloud/mutate'),e=>e.status===409);
 await handleDavOperation(req({ref,etag:'"two"',operation:'delete',requestId:'request-identifier-0003'}),env,context,'/api/icloud/mutate');assert.equal(deletes,1);
});
test('Creates use deterministic resource IDs and If-None-Match; write redirects and unsupported targets are rejected',async t=>{
 const original=globalThis.fetch;const env={BUCKET:bucket()};env.BUCKET.records.set(prefix+'resources.json',JSON.stringify({[ref]:{type:'calendar',url:'https://p01-caldav.icloud.com/user/calendar/'}}));let writes=0;
 globalThis.fetch=async(url,options)=>{assert.equal(String(url),'https://p01-caldav.icloud.com/user/calendar/request-identifier-create.ics');assert.equal(options.headers['If-None-Match'],'*');assert.equal(options.method,'PUT');assert.equal(sourceInfo('event',options.body,'request-identifier-create').values.title,'New event');writes++;return new Response(null,{status:201});};t.after(()=>globalThis.fetch=original);
 const body={ref,operation:'create',requestId:'request-identifier-create',changes:{title:'New event',allDay:false,startAt:'2026-12-01T12:00:00Z',endAt:'2026-12-01T13:00:00Z'}};
 await handleDavOperation(req(body),env,{credentials,prefix,hash},'/api/icloud/mutate');await handleDavOperation(req(body),env,{credentials,prefix,hash},'/api/icloud/mutate');assert.equal(writes,1);
 let calls=0;globalThis.fetch=async()=>{calls++;return new Response(null,{status:307,headers:{location:'https://evil.example/steal'}});};
 await assert.rejects(appleTransport({writeTarget:'https://caldav.icloud.com/resource'})('https://caldav.icloud.com/resource',{method:'PUT'}),e=>e.status===503);assert.equal(calls,1);
 await assert.rejects(appleTransport({writeTarget:'https://caldav.icloud.com/resource'})('https://caldav.icloud.com/different',{method:'DELETE'}),e=>e.status===403);assert.equal(calls,1);
});
