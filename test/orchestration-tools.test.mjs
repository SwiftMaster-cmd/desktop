import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createOrchestrationTools } from '../local-host/orchestration-tools.mjs';

function fixture() {
  const calls = [], engine = {
    recover: async () => { calls.push(['recover']); }, snapshot: () => ({ state:{version:0}, runtime:{available:true}, recommendations:{objective_one:{rationale:['Bounded work']}} }),
    command: async input => { calls.push(['command',input]); return {result:input}; }, start: async input => { calls.push(['start',input]); return {id:'run_one',objectiveId:input.objectiveId}; },
    control: async input => { calls.push(['control',input]); return {id:input.runId,status:input.action}; }, history: id => { calls.push(['history',id]); return {run:{id},events:[]}; }, close: () => { calls.push(['close']); },
  };
  const handler = createOrchestrationTools({ TAILSCALE_OWNER:'owner@example.test' },{engine});
  async function request(url='/local/orchestration/state',{method='GET',headers={},remoteAddress='127.0.0.1',body,chunks}={}) {
    const content = chunks ?? (body===undefined?[]:[Buffer.from(typeof body==='string'?body:JSON.stringify(body))]);
    const req = Readable.from(content);Object.assign(req,{url,method,headers:{host:'localhost:3000',...(method!=='GET'?{origin:'http://localhost:3000'}:{}),...headers},socket:{remoteAddress}});
    const res = {headersSent:false,writableEnded:false,writeHead(status,values){this.status=status;this.headers=values;this.headersSent=true;},end(text){this.raw=text??'';this.writableEnded=true;}};
    const handled=await handler(req,res);return {...res,handled,json:res.raw?JSON.parse(res.raw):null};
  }
  return {calls,engine,handler,request};
}

test('owner routes expose state, estimates, history and authorized mutations with private responses',async()=>{
  const f=fixture();const state=await f.request();assert.equal(state.status,200);assert.match(state.headers['cache-control'],/private.*no-store/);assert.equal(state.json.runtime.available,true);
  assert.equal((await f.request('/local/orchestration/estimate?objectiveId=objective_one')).json.strategy.rationale[0],'Bounded work');
  assert.equal((await f.request('/local/orchestration/history?runId=run_one')).json.run.id,'run_one');
  const command={action:'createVision',expectedVersion:0,requestId:'request_owner_0001',title:'Useful work'};
  assert.equal((await f.request('/local/orchestration/command',{method:'POST',body:command})).status,200);assert.deepEqual(f.calls.find(call=>call[0]==='command')[1],command);
  assert.equal((await f.request('/local/orchestration/run',{method:'POST',body:{objectiveId:'objective_one',expectedVersion:0,requestId:'request_owner_0002'}})).json.run.id,'run_one');
  assert.equal((await f.request('/local/orchestration/control',{method:'POST',body:{runId:'run_one',action:'pause',expectedVersion:0,requestId:'request_owner_0003'}})).json.run.status,'pause');
  assert.equal((await f.request('/local/orchestration/unknown')).status,404);assert.equal((await f.request('/unrelated')).handled,false);f.handler.close();assert.equal(f.calls.at(-1)[0],'close');
});

test('public tunnel, guest identity, remote address, DNS rebinding and CSRF requests are rejected before engine dispatch',async()=>{
  const f=fixture();
  for(const options of [
    {headers:{'cf-ray':'public'}},{headers:{'cf-connecting-ip':'203.0.113.5'}},{remoteAddress:'192.0.2.1'},
    {headers:{host:'rebind.example'}},{headers:{'x-forwarded-for':'100.1.1.1','tailscale-user-login':'guest@example.test','x-forwarded-host':'private.ts.net'}},
    {method:'POST',headers:{origin:'http://evil.example'},body:{}},{method:'POST',headers:{origin:''},body:{}},
  ]){const response=await f.request('/local/orchestration/command',options);assert.equal(response.status,403);}
  assert.deepEqual(f.calls,[['recover']]);
  const owner=await f.request('/local/orchestration/state',{headers:{'x-forwarded-for':'100.1.1.1','tailscale-user-login':'owner@example.test','x-forwarded-host':'laptop.private.ts.net'}});assert.equal(owner.status,200);
});

test('request parsing rejects malformed, nonobject and oversized payloads without dispatching a job',async()=>{
  const f=fixture();for(const body of ['not JSON','[]','null','"string"'])assert.equal((await f.request('/local/orchestration/run',{method:'POST',body})).status,400);
  assert.equal((await f.request('/local/orchestration/run',{method:'POST',body:'{"data":"'+'x'.repeat(300001)+'"}'})).status,413);assert.deepEqual(f.calls,[['recover']]);
});

test('run and control endpoints reject extra authority or settings keys',async()=>{
  const f=fixture();
  const run=await f.request('/local/orchestration/run',{method:'POST',body:{objectiveId:'objective_one',expectedVersion:0,requestId:'run_request_0001',permissions:'full-access'}});assert.equal(run.status,400);
  const control=await f.request('/local/orchestration/control',{method:'POST',body:{runId:'run_one',action:'resume',expectedVersion:0,requestId:'control_request_0001',config:{maxStages:999}}});assert.equal(control.status,400);
  assert.deepEqual(f.calls,[['recover']]);
});

test('chunked UTF-8 request values survive stream boundaries unchanged',async()=>{
  const f=fixture(),body={action:'createVision',title:'Build ✓ together',expectedVersion:0,requestId:'unicode_request_0001'},encoded=Buffer.from(JSON.stringify(body)),at=encoded.indexOf(Buffer.from('✓'))+1;
  const response=await f.request('/local/orchestration/command',{method:'POST',chunks:[encoded.subarray(0,at),encoded.subarray(at,at+1),encoded.subarray(at+1)]});
  assert.equal(response.status,200);assert.equal(f.calls.find(call=>call[0]==='command')[1].title,body.title);
});
