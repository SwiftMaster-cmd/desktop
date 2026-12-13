import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createKalshiTools } from '../local-host/kalshi-tools.mjs';

function fixture(connection = {}) {
  const calls = [];
  const status = { provider:'kalshi', mode:'live', state:'connected', configured:true, connected:true, readOnly:true, version:'v1', checkedAt:'2026-12-13T05:00:00Z', permissions:{providerReadOnly:false,scopesVerified:true,scopes:['read','write']}, account:{balanceUSD:null, portfolioValueUSD:0, providerUpdatedAt:null} };
  const handler = createKalshiTools({TAILSCALE_OWNER:'owner@example.test'}, {connection:{
    status:async mode=>{calls.push(['status',mode]);return {...status,mode};},
    snapshot:async mode=>{calls.push(['snapshot',mode]);return {...status,mode,positions:{rows:[],complete:true,pages:1},fills:null,settlements:null,orders:null};},
    save:async input=>{calls.push(['save',input]);return {...status,mode:input.mode,version:'v2',keyId:input.keyId,privateKeyPem:input.privateKeyPem};},
    ...connection,
  }});
  const request = async (url, {method='GET',headers={},remoteAddress='127.0.0.1',body,rawBody}={}) => {
    const req=Readable.from([Buffer.from(rawBody??(body===undefined?'':JSON.stringify(body)))]);
    Object.assign(req,{url,method,headers:{host:'localhost:3000',...(method!=='GET'?{origin:'http://localhost:3000'}:{}),...(body===undefined?{}:{'content-type':'application/json'}),...headers},socket:{remoteAddress}});
    const res={writeHead(status,headers){this.status=status;this.headers=headers;},end(raw){this.raw=raw;}};
    const handled=await handler(req,res);return {...res,handled};
  };
  return {request,calls,status};
}

test('Kalshi account routes are private mode-specific reads with no execution endpoints',async()=>{
  const f=fixture();
  const status=await f.request('/local/kalshi/api/status?mode=demo');
  assert.equal(status.status,200);assert.equal(JSON.parse(status.raw).mode,'demo');
  assert.deepEqual(JSON.parse(status.raw).permissions.scopes,['read','write'],'provider write permission does not add app controls');
  const snapshot=await f.request('/local/kalshi/api/snapshot');
  assert.equal(snapshot.status,200);assert.equal(JSON.parse(snapshot.raw).account.balanceUSD,null);assert.equal(JSON.parse(snapshot.raw).fills,null);
  assert.deepEqual(f.calls,[['status','demo'],['snapshot','live']]);
  assert.match(snapshot.headers['cache-control'],/private.*no-store/);
  for(const action of ['buy','sell','orders','cancel','fund','transfer','enable','trade'])assert.equal((await f.request('/local/kalshi/api/'+action,{method:'POST'})).status,404);
  assert.equal((await f.request('/local/kalshi/api/snapshot',{method:'POST'})).status,405);
  assert.equal((await f.request('/unrelated')).handled,false);
});

test('public guest forged hosts and cross-site requests never reach the connection',async()=>{
  const f=fixture();
  for(const options of [
    {headers:{'cf-ray':'public'}},{headers:{'cf-connecting-ip':'192.0.2.1'}},{remoteAddress:'192.0.2.2'},
    {headers:{host:'evil.test'}},{headers:{'x-forwarded-for':'100.1.1.1','x-forwarded-host':'laptop.ts.net','tailscale-user-login':'guest@example.test'}},
    {headers:{origin:'https://evil.test'}},{headers:{'sec-fetch-site':'cross-site'}},
    {method:'POST',headers:{origin:''},body:{}},{method:'POST',headers:{origin:'https://localhost:3000'},body:{}},
  ])assert.equal((await f.request('/local/kalshi/api/setup',options)).status,403);
  assert.deepEqual(f.calls,[]);
  const owner=await f.request('/local/kalshi/api/status',{headers:{'x-forwarded-for':'100.1.1.1','x-forwarded-host':'laptop.ts.net','tailscale-user-login':'owner@example.test'}});
  assert.equal(owner.status,200);
});

test('modes are validated and setup requires an exact bounded versioned JSON object',async()=>{
  const f=fixture(),input={mode:'demo',keyId:'synthetic-id',privateKeyPem:'synthetic-private-key',version:'v1'};
  for(const query of ['?mode=oops','?mode=live&mode=live','?mode=demo&mode=live','?keyId=secret'])assert.equal((await f.request('/local/kalshi/api/status'+query)).status,400);
  assert.equal((await f.request('/local/kalshi/api/setup')).status,405);
  assert.equal((await f.request('/local/kalshi/api/setup',{method:'POST',rawBody:'{}'})).status,415);
  assert.equal((await f.request('/local/kalshi/api/setup',{method:'POST',headers:{'content-type':'application/json'},rawBody:'{bad'})).status,400);
  for(const body of [[],null,{}, {...input,mode:'paper'},{...input,mode:['live']},{...input,approved:true},{...input,version:null},{...input,keyId:''}])assert.equal((await f.request('/local/kalshi/api/setup',{method:'POST',body})).status,400);
  assert.equal((await f.request('/local/kalshi/api/setup?mode=demo',{method:'POST',body:input})).status,400);
  assert.equal((await f.request('/local/kalshi/api/setup',{method:'POST',body:{...input,privateKeyPem:'x'.repeat(34000)}})).status,413);
  assert.deepEqual(f.calls,[]);
  const saved=await f.request('/local/kalshi/api/setup',{method:'POST',body:input});
  assert.equal(saved.status,200);assert.deepEqual(f.calls,[['save',input]]);assert.equal(JSON.parse(saved.raw).version,'v2');assert.doesNotMatch(saved.raw,/synthetic-id|synthetic-private-key|privateKeyPem|keyId/);
});

test('stale saves and provider failures return safe fixed text with no secret reflection',async()=>{
  const input={mode:'live',keyId:'secret-id',privateKeyPem:'secret-pem',version:'old'};
  for(const error of [Object.assign(Error('secret-pem upstream'),{status:409}),Object.assign(Error('secret-pem'),{code:'version_conflict'}),Object.assign(Error('secret-pem'),{status:422}),Error('secret-pem')]){
    const f=fixture({save:async()=>{throw error;}}),response=await f.request('/local/kalshi/api/setup',{method:'POST',body:input});
    assert.equal(response.status,error.status===409||error.code==='version_conflict'?409:error.status===422?422:502);
    assert.doesNotMatch(response.raw,/secret-pem|secret-id|upstream/);
  }
});

test('private page has CSP and no credential names while browser rendering uses textContent',async()=>{
  const f=fixture(),page=await f.request('/local/kalshi'),script=await f.request('/local/kalshi/app.js');
  assert.equal(page.status,200);assert.match(page.headers['content-security-policy'],/script-src 'self'/);assert.match(page.headers['content-security-policy'],/frame-ancestors 'none'/);assert.doesNotMatch(page.headers['content-security-policy'],/unsafe-inline|https:/);
  assert.match(page.raw,/id="setup" method="post" action="\/local\/kalshi\/api\/setup" autocomplete="off"/);
  assert.match(page.raw,/id="key-id" type="password"/);assert.match(page.raw,/<textarea id="pem"/);
  assert.doesNotMatch(page.raw,/(?:input|textarea)[^>]*(?:name=|value=)/);
  assert.doesNotThrow(()=>new Function(script.raw));
  assert.doesNotMatch(script.raw,/innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|console\./);
  assert.match(script.raw,/textContent=JSON\.stringify/);
  assert.ok(script.raw.indexOf('clearKeys();busy=true')<script.raw.indexOf("fetch('/local/kalshi/api/setup'"),'credentials clear before network');
  assert.match(script.raw,/response\.status===409\)version=null/,'conflict requires an explicit status check');
});

test('status strips secret fields and provider HTML remains data only',async()=>{
  const malicious='<img src=x onerror=alert(1)>',f=fixture({status:async()=>({provider:'kalshi',mode:'live',state:'connected',version:'v1',keyId:'do-not-show',privateKeyPem:'do-not-show',account:{balanceUSD:null,secretKey:'do-not-show'}}),snapshot:async()=>({mode:'live',positions:{rows:[{ticker:malicious,privateKeyPem:'do-not-show'}],pages:1,complete:true}})});
  assert.doesNotMatch((await f.request('/local/kalshi/api/status')).raw,/do-not-show|secretKey|privateKeyPem|keyId/);
  const snapshot=await f.request('/local/kalshi/api/snapshot');assert.equal(JSON.parse(snapshot.raw).positions.rows[0].ticker,malicious);assert.doesNotMatch(snapshot.raw,/do-not-show/);assert.match(snapshot.headers['content-type'],/application\/json/);
  assert.doesNotMatch((await f.request('/local/kalshi')).raw,/<img src=x/);
});
