import test from 'node:test';import assert from 'node:assert/strict';
import {handleSystemReport,validateReport} from '../worker/system-report.mjs';
import {handleICloud,allowedAppleUrl,seal,unseal} from '../worker/icloud.mjs';
import {parseCalendarData} from '../src/icloud-events.mjs';
const report={cpuPercent:20,memoryUsed:300,memoryTotal:1000,diskUsed:3000,diskTotal:10000,uptimeSeconds:22,batteryPercent:null,charging:false};
function bucket(){const records=new Map();return {records,async get(k){return records.has(k)?{json:async()=>JSON.parse(records.get(k))}:null;},async put(k,v){records.set(k,v);},async delete(k){records.delete(k);}};}
test('Device reports require the separate device token, retain only bounded aggregate samples, and require read identity',async()=>{
 const env={BUCKET:bucket(),TELEMETRY_WRITE_TOKEN:'device-secret'};
 const req=(method,headers={},body)=>new Request('https://site.example/api/system-report',{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
 assert.equal((await handleSystemReport(req('GET'),env)).status,401);
 assert.equal((await handleSystemReport(req('POST',{'Content-Type':'application/json'},report),env)).status,401);
 for(let i=0;i<65;i++)assert.equal((await handleSystemReport(req('POST',{'Content-Type':'application/json','x-device-token':'device-secret'},{...report,secret:'must not persist'}),env)).status,200);
 const saved=await (await handleSystemReport(req('GET',{'oai-authenticated-user-id':'owner'}),env)).json();
 assert.equal(saved.history.length,60);assert.equal(saved.latest.cpuPercent,20);assert.equal(saved.latest.secret,undefined);
 assert.equal((await handleSystemReport(req('GET',{'x-device-token':'device-secret'}),env)).status,200);
 for(const patch of [{cpuPercent:101},{memoryUsed:1001},{diskTotal:0},{uptimeSeconds:-1},{batteryPercent:'55'}])assert.throws(()=>validateReport({...report,...patch}));
});
test('iCloud credentials encrypt with an authenticated server key and reject alternate hosts',async()=>{
 const secret='12'.repeat(32),value={username:'sample@example.com',password:'aaaa-bbbb-cccc-dddd'};
 const encrypted=await seal(value,secret);assert.ok(!JSON.stringify(encrypted).includes(value.password));assert.deepEqual(await unseal(encrypted,secret),value);
 await assert.rejects(unseal(encrypted,'13'.repeat(32)));
 for(const url of ['http://caldav.icloud.com','https://evil.example','https://caldav.icloud.com.evil.example','https://user:pass@caldav.icloud.com','https://caldav.icloud.com:444'])assert.equal(allowedAppleUrl(url),false);
 assert.equal(allowedAppleUrl('https://p123-caldav.icloud.com/123/calendars'),true);
});
test('iCloud never stores rejected credentials, isolates Firebase profiles, and rejects cross-site changes',async t=>{
 const original=globalThis.fetch;const env={BUCKET:bucket(),ICLOUD_ENCRYPTION_KEY:'12'.repeat(32)};let uid='profile-a';const visited=[];const keys=[];const get=env.BUCKET.get.bind(env.BUCKET);env.BUCKET.get=async k=>{keys.push(k);return get(k);};
 const token='header.'+Buffer.from(JSON.stringify({aud:'desktop-6562f',iss:'https://securetoken.google.com/desktop-6562f'})).toString('base64url')+'.signature';
 globalThis.fetch=async(url)=>{visited.push(String(url));if(String(url).startsWith('https://identitytoolkit.googleapis.com/'))return Response.json({users:[{localId:uid}]});return new Response('Denied',{status:401});};t.after(()=>globalThis.fetch=original);
 const request=(method,body,origin='https://site.example')=>new Request('https://site.example/api/icloud',{method,headers:{'oai-authenticated-user-id':'site-owner','Authorization':'Bearer '+token,'Origin':origin},...(body?{body:JSON.stringify(body)}:{})});
 assert.equal((await handleICloud(request('POST',{},'https://evil.example'),env)).status,403);
 assert.equal((await handleICloud(new Request('https://site.example/api/icloud'),env)).status,401);
 const denied=await handleICloud(request('POST',{username:'sample@example.com',password:'aaaa-bbbb-cccc-dddd'}),env);assert.equal(denied.status,422);assert.ok(!(await denied.text()).includes('aaaa-bbbb'));assert.equal(env.BUCKET.records.size,0);
 assert.deepEqual(await (await handleICloud(request('GET'),env)).json(),{connected:false});
 const aKey=keys.at(-1);env.BUCKET.records.set(aKey,JSON.stringify({credentials:{encrypted:'secret'},verifiedAt:'2026-11-24T00:00:00Z',calendarCount:2,addressBookCount:1}));
 uid='profile-b';assert.deepEqual(await (await handleICloud(request('GET'),env)).json(),{connected:false});assert.notEqual(keys.at(-1),aKey);
 uid='profile-a';const existing=await (await handleICloud(request('GET'),env)).json();assert.equal(existing.connected,true);assert.equal(existing.credentials,undefined);
 assert.ok(visited.some(url=>url.includes('caldav.icloud.com')));
});
test('Calendar previews preserve timezone conversion, all-day dates, and treat unresolved series as view-only',()=>{
 const event=(data)=>'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'+data+'\r\nEND:VCALENDAR';
 const utc=parseCalendarData(event('BEGIN:VEVENT\r\nUID:one\r\nDTSTART:20261125T120000Z\r\nDTEND:20261125T130000Z\r\nSUMMARY:Lunch\r\nEND:VEVENT'))[0];assert.equal(utc.startAt,'2026-11-25T12:00:00.000Z');assert.equal(utc.importable,true);
 const floating=parseCalendarData(event('BEGIN:VEVENT\r\nUID:two\r\nDTSTART:20261125T120000\r\nDTEND:20261125T130000\r\nSUMMARY:Floating\r\nEND:VEVENT'))[0];assert.equal(floating.importable,false);
 const allDay=parseCalendarData(event('BEGIN:VEVENT\r\nUID:three\r\nDTSTART;VALUE=DATE:20261125\r\nDTEND;VALUE=DATE:20261126\r\nSUMMARY:Day\r\nEND:VEVENT'))[0];assert.equal(allDay.allDay,true);assert.equal(allDay.startText,'2026-11-25');assert.equal(allDay.importable,false);
 const series=parseCalendarData(event('BEGIN:VEVENT\r\nUID:four\r\nDTSTART:20261125T120000Z\r\nDTEND:20261125T130000Z\r\nRRULE:FREQ=DAILY\r\nSUMMARY:Series\r\nEND:VEVENT'))[0];assert.equal(series.importable,false);
});
