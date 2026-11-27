import test from 'node:test';
import assert from 'node:assert/strict';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {handleDesktop} from '../worker/desktop.mjs';
import {handleConnectedHeartbeat,callHeartbeat} from '../worker/intelligence-heartbeat.mjs';
import {fingerprint} from '../src/intelligence-heartbeat.mjs';
import {tools} from '../worker/desktop.mjs';
test('Site-only verification reuses persisted MCP identity without a browser Firebase token and restricts the operation',async t=>{
 const f=await heartbeatFixture(),previous=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=previous);
 await f.env.BUCKET.put('chatgpt-links/synthetic-caller.json',JSON.stringify({uid:f.uid,refreshToken:'synthetic-refresh'}));
 await callHeartbeat('configure_intelligence_heartbeat',{expectedVersion:0,changes:{enabled:true,dailyLimitCents:0},requestId:crypto.randomUUID()},f.token,f.env,tools,{actor:'user'});
 const args={requestId:crypto.randomUUID(),accountScope:await fingerprint({purpose:'heartbeat-account',uid:f.uid})};
 const req=(body=args,headers={})=>new Request('https://site.test/api/intelligence-heartbeat/verify',{method:'POST',headers:{origin:'https://site.test','oai-authenticated-user-id':'synthetic-caller',...headers},body:JSON.stringify(body)});
 const response=await handleConnectedHeartbeat(req(),f.env,handleDesktop);const value=await response.json();assert.equal(value.result.isError,undefined);assert.ok(JSON.parse(value.result.content[0].text).coverage);
 assert.ok(f.root().verifiedWriterAt);assert.equal(f.providerCalls,0);
 assert.equal((await handleConnectedHeartbeat(req({...args,method:'another-operation'}),f.env,handleDesktop)).status,400);
 assert.equal((await handleConnectedHeartbeat(req(args,{origin:'https://other.test'}),f.env,handleDesktop)).status,403);
 assert.equal((await handleConnectedHeartbeat(req(args,{'oai-authenticated-user-id':''}),f.env,handleDesktop)).status,401);
});
