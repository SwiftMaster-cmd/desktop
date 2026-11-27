import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyFinance,applyFinance,financeStatus,cleanProviderData,onepaySources} from '../src/onepay.mjs';
import {fingerprint} from '../src/intelligence-heartbeat.mjs';
import {callOnePay,handleOnePay} from '../worker/onepay.mjs';
import {tools} from '../worker/desktop.mjs';
import {getUIRegistry} from '../src/ui-registry.mjs';
const batch=()=>Object.keys(onepaySources).map(id=>({id,status:'available',data:id==='accounts'?{accounts:[{title:'Synthetic pocket',balance:1234,type:'deposit'}]}:{records:[]}}));
const args=(version=0)=>({expectedVersion:version,requestId:crypto.randomUUID(),sources:batch()});
const apply=(root,name,a,extra={})=>applyFinance(root,name,a,{hash:JSON.stringify({name,a}),hashData:fingerprint,...extra});
test('snapshots preserve provider units and last good data; duplicate publication replays without another version',async()=>{
 const a=args(),first=await apply(emptyFinance(),'publish_onepay_snapshot',a),status=financeStatus(first.root,'scope');assert.equal(status.version,1);assert.equal(status.sources.accounts.status,'available');assert.equal(JSON.parse(first.root.payload).sources.accounts.data.accounts[0].balance,1234);
 const replay=await apply(first.root,'publish_onepay_snapshot',a);assert.equal(replay.changed,false);assert.equal(replay.result.version,1);assert.equal(replay.result.replayed,true);
 await assert.rejects(apply(first.root,'publish_onepay_snapshot',{...a,sources:[]}),e=>e.status===409);
 const failed=args(1);failed.sources=Object.keys(onepaySources).map(id=>({id,status:'unavailable'}));const second=await apply(first.root,'publish_onepay_snapshot',failed);const stored=JSON.parse(second.root.payload).sources.accounts;assert.equal(stored.status,'unavailable');assert.deepEqual(stored.data,JSON.parse(first.root.payload).sources.accounts.data);assert.equal(stored.lastSuccessAt,JSON.parse(first.root.payload).sources.accounts.lastSuccessAt);
});
test('pause is owner-only; stale versions, malformed batches and hidden credentials are rejected',async()=>{
 const root=emptyFinance();await assert.rejects(apply(root,'configure_onepay_sync',{requestId:crypto.randomUUID(),expectedVersion:0,enabled:false}),e=>e.status===403);
 const paused=(await apply(root,'configure_onepay_sync',{requestId:crypto.randomUUID(),expectedVersion:0,enabled:false},{actor:'user'})).root;await assert.rejects(apply(paused,'publish_onepay_snapshot',args(1)),e=>e.status===403);
 await assert.rejects(apply(root,'publish_onepay_snapshot',args(3)),e=>e.status===409);await assert.rejects(apply(root,'publish_onepay_snapshot',{...args(),sources:[...batch().slice(1),batch()[1]]}),e=>e.status===400);
 for(const value of [{access_token:'no'}, {nested:{card_number:'not saved'}},{CVV:'000'},{value:'1234 5678 9012 3456'},{value:'Bearer abcdefghijklmnopqrstuvwxyz'}])assert.throws(()=>cleanProviderData(value),e=>e.status===400);
 assert.deepEqual(cleanProviderData({amount:1234567890,currency:'USD',last4:'1234'}),{amount:1234567890,currency:'USD',last4:'1234'});
});
test('Firebase writer enforces fixed account binding, etag concurrency and honest failed reads',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);const token={user_id:'synthetic-onepay-owner',id_token:'synthetic'};let root=null,etag='"0"',writes=0;const scope=await fingerprint({purpose:'onepay-sync-account',uid:token.user_id});
 globalThis.fetch=async(url,options={})=>{assert.match(new URL(url).pathname,/user-finances\/synthetic-onepay-owner\/onepay.json/);if(options.method==='PUT'){writes++;assert.equal(options.headers['if-match'],etag);root=JSON.parse(options.body);etag='"'+root.version+'"';return Response.json(root);}return Response.json(root,{headers:{etag}});};
 await assert.rejects(callOnePay('publish_onepay_snapshot',{...args(),accountScope:'0'.repeat(64)},token),e=>e.status===403);assert.equal(writes,0);
 const a={...args(),accountScope:scope};await callOnePay('publish_onepay_snapshot',a,token);assert.equal(writes,1);await callOnePay('publish_onepay_snapshot',a,token);assert.equal(writes,1);
 const snap=await callOnePay('get_onepay_snapshot',{source:'accounts'},token);assert.equal(Object.keys(snap.snapshots).length,1);assert.equal(snap.snapshots.accounts.data.accounts.length,1);
 globalThis.fetch=async()=>new Response('permission denied',{status:403});await assert.rejects(callOnePay('get_onepay_status',{},token),e=>e.status===503&&e.message.includes('do not assume'));
});
test('website rejects cross-site writes and anonymous reads; live schemas and page registry expose finance',async()=>{
 const cross=await handleOnePay(new Request('https://example.test/api/onepay',{method:'POST',headers:{origin:'https://evil.test'},body:'{}'}));assert.equal(cross.status,403);
 assert.equal((await handleOnePay(new Request('https://example.test/api/onepay'))).status,401);
 for(const name of ['get_onepay_status','get_onepay_snapshot','publish_onepay_snapshot','request_onepay_refresh'])assert.ok(tools.some(t=>t.name===name));assert.equal(getUIRegistry(tools,{pageId:'ui.page.finance'}).pages[0].actions.length,4);
});
