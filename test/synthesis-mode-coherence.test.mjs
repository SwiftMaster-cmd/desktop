import test from 'node:test';
import assert from 'node:assert/strict';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {generateAI} from '../worker/ai.mjs';
import {callHeartbeat} from '../worker/intelligence-heartbeat.mjs';
import {fingerprint} from '../src/intelligence-heartbeat.mjs';
import {tools} from '../worker/desktop.mjs';

async function setup(t){
  const f=await heartbeatFixture(),previous=globalThis.fetch;
  f.archive=()=>f.db.get('user-intelligence/'+f.uid).value;
  f.setMode=(mode,detected)=>{const saved=f.db.get('user-intelligence/'+f.uid);saved.value.mode=mode;if(detected!==undefined)saved.value.detected_mode=detected;saved.etag='synthetic-mode-'+crypto.randomUUID();};
  f.setMode('reflect');await f.saveAI();
  f.configObject=await f.env.BUCKET.get('private-ai/'+f.uid+'.json');f.config=await f.configObject.json();
  f.reviewCalls=0;f.reviewHook=null;f.intercept=null;
  globalThis.fetch=async(url,options={})=>{
    if(f.intercept){const response=await f.intercept(url,options);if(response)return response;}
    if(String(url)==='https://api.openai.com/v1/responses'){
      const body=JSON.parse(options.body);
      if(body.text?.format?.name==='radar_relevance'){
        f.providerCalls++;f.reviewCalls++;f.providerRequests.push(body);await f.reviewHook?.();
        const input=JSON.parse(body.input),decisions=input.candidates.map(row=>({id:row.id,disposition:'present',basis:'new_subject_or_experience',reason:'Synthetic optional subject.',sourceReferences:input.context.map(r=>r.reference).slice(0,1)}));
        return Response.json({status:'completed',usage:{input_tokens:20,output_tokens:10},output:[{content:[{type:'output_text',text:JSON.stringify({decisions})}]}]});
      }
    }
    return f.fetch(url,options);
  };
  t.after(()=>globalThis.fetch=previous);
  f.args=scope=>({scope,requestId:'mode-coherence-'+crypto.randomUUID()});
  f.generate=(args,options={})=>generateAI(f.env,f.token,f.config,f.configObject,args,options);
  f.run=args=>JSON.parse(f.env.BUCKET.objects.get('ai-runs/'+f.uid+'/'+args.requestId+'.json').body);
  f.assertUnpublished=()=>{assert.equal(f.archive().insights['ai-dashboard-fixture-dashboard'],undefined);assert.equal(f.archive().insights['ai-radar-fixture-radar'],undefined);assert.equal(f.calls.filter(c=>c.method==='PUT'&&c.path==='user-intelligence/'+f.uid).length,0);};
  return f;
}
const changed=e=>e.status===409&&/Interaction mode/.test(e.message);

test('a non-rest mode change during generation cannot publish an old-mode result or resubmit its request',async t=>{
  for(const scope of ['dashboard','radar'])await t.test(scope,async t=>{
    const f=await setup(t),args=f.args(scope),history=structuredClone(f.archive().revisions);
    f.beforeProviderResponse=()=>f.setMode('entertain');
    await assert.rejects(f.generate(args),changed);f.assertUnpublished();
    assert.equal(f.providerCalls,1);assert.equal(f.archive().mode,'entertain');assert.deepEqual(f.archive().revisions,history);
    assert.equal(f.run(args).state,'failed');assert.equal(f.run(args).interactionMode,'reflect');
    await assert.rejects(f.generate(args),e=>e.status===409);assert.equal(f.providerCalls,1);
  });
});

test('mode is rechecked after the existing pre-provider callback before any request is sent',async t=>{
  const f=await setup(t),args=f.args('dashboard');
  await assert.rejects(f.generate(args,{beforeProvider:async()=>f.setMode('explore')}),changed);
  assert.equal(f.providerCalls,0);f.assertUnpublished();assert.equal(f.run(args).state,'failed');
});

test('auto-detected mode changes are blocked while an explicit override keeps the effective mode stable',async t=>{
  await t.test('auto changed',async t=>{const f=await setup(t),args=f.args('dashboard');f.setMode('auto','reflect');f.beforeProviderResponse=()=>f.setMode('auto','entertain');await assert.rejects(f.generate(args),changed);f.assertUnpublished();});
  await t.test('same effective mode',async t=>{const f=await setup(t),args=f.args('dashboard');f.setMode('auto','reflect');f.beforeProviderResponse=()=>f.setMode('reflect','entertain');const result=await f.generate(args);assert.equal(result.count,1);assert.equal(result.interactionMode,'reflect');assert.equal(f.providerCalls,1);});
});

test('invalid or unavailable modes stop before provider submission',async t=>{
  for(const scenario of ['invalid selected','invalid detected','unavailable'])await t.test(scenario,async t=>{
    const f=await setup(t),args=f.args('dashboard');
    if(scenario==='invalid selected')f.setMode('unsupported-mode');
    else if(scenario==='invalid detected')f.setMode('auto','unsupported-mode');
    else f.unavailable.add('user-intelligence/'+f.uid);
    await assert.rejects(f.generate(args),e=>[403,409,503].includes(e.status));
    assert.equal(f.providerCalls,0);f.assertUnpublished();assert.equal(f.run(args).state,'failed');
  });
});

test('a changed mode stops optional relevance review before its second model-call reservation',async t=>{
  const f=await setup(t),args=f.args('radar');f.beforeProviderResponse=()=>f.setMode('entertain');
  await assert.rejects(f.generate(args,{automatic:true,reviewRadar:true,modules:['livingContext']}),changed);
  assert.equal(f.providerCalls,1);assert.equal(f.reviewCalls,0);f.assertUnpublished();
  const usage=[...f.env.BUCKET.objects].filter(([key])=>key.startsWith('ai-usage/')).map(([,r])=>JSON.parse(r.body));assert.equal(usage[0].count,1);
});

test('mode changes at the second provider or after review cannot publish stale relevance decisions',async t=>{
  for(const boundary of ['second callback','review response'])await t.test(boundary,async t=>{
    const f=await setup(t),args=f.args('radar');let callbacks=0;
    if(boundary==='review response')f.reviewHook=()=>f.setMode('develop');
    await assert.rejects(f.generate(args,{automatic:true,reviewRadar:true,modules:['livingContext'],beforeProvider:async()=>{callbacks++;if(boundary==='second callback'&&callbacks===2)f.setMode('develop');}}),changed);
    assert.equal(f.providerCalls,boundary==='second callback'?1:2);f.assertUnpublished();
  });
});

test('both existing publisher boundaries recheck mode after caller hooks and preserve owner changes',async t=>{
  for(const at of [1,2])await t.test('publication callback '+at,async t=>{
    const f=await setup(t),args=f.args('dashboard');let callbacks=0;
    await assert.rejects(f.generate(args,{beforePublish:async()=>{callbacks++;if(callbacks===at)f.setMode('entertain');}}),changed);
    assert.equal(callbacks,at);assert.equal(f.archive().mode,'entertain');assert.equal(f.providerCalls,1);f.assertUnpublished();
  });
});

test('unavailable mode after generation withholds output and foreign-account changes do not affect this account',async t=>{
  await t.test('unavailable',async t=>{const f=await setup(t),args=f.args('dashboard');f.beforeProviderResponse=()=>f.unavailable.add('user-intelligence/'+f.uid);await assert.rejects(f.generate(args),e=>[403,409,503].includes(e.status));f.assertUnpublished();assert.equal(f.providerCalls,1);});
  await t.test('foreign account',async t=>{const f=await setup(t),args=f.args('dashboard');f.beforeProviderResponse=()=>f.db.set('user-intelligence/synthetic-foreign',{value:{mode:'rest'},etag:'foreign'});const result=await f.generate(args);assert.equal(result.count,1);assert.equal(f.providerCalls,1);assert.equal(f.db.get('user-intelligence/synthetic-foreign').value.mode,'rest');});
});

test('unchanged success and completed or publication-pending replay keep original receipts without new requests',async t=>{
  await t.test('complete',async t=>{const f=await setup(t),args=f.args('dashboard'),result=await f.generate(args);assert.equal(result.count,1);assert.equal(result.interactionMode,'reflect');const before=structuredClone(f.archive());f.setMode('entertain');const replay=await f.generate(args);assert.equal(replay.alreadyApplied,true);assert.equal(replay.interactionMode,'reflect');assert.deepEqual(replay.outputIds,result.outputIds);assert.equal(f.providerCalls,1);assert.deepEqual(f.archive().insights,before.insights);});
  await t.test('publication-pending',async t=>{const f=await setup(t),args=f.args('dashboard'),put=f.env.BUCKET.put.bind(f.env.BUCKET);let fail=true;f.env.BUCKET.put=async(key,body,options)=>{if(fail&&key==='ai-runs/'+f.uid+'/'+args.requestId+'.json'&&JSON.parse(body).state==='complete'){fail=false;throw Error('Synthetic final receipt write failure');}return put(key,body,options);};await assert.rejects(f.generate(args),e=>e.status===503);assert.equal(f.run(args).state,'publication-pending');const original=structuredClone(f.archive());f.setMode('entertain');const recovered=await f.generate(args);assert.equal(recovered.alreadyApplied,true);assert.equal(recovered.count,1);assert.equal(recovered.interactionMode,'reflect');assert.equal(f.run(args).state,'complete');assert.equal(f.providerCalls,1);assert.deepEqual(f.archive().insights,original.insights);});
});

test('actual heartbeat keeps a submitted old-mode attempt uncertain, reserved and unretried',async t=>{
  const f=await setup(t);await callHeartbeat('configure_intelligence_heartbeat',{expectedVersion:0,changes:{enabled:true},requestId:crypto.randomUUID()},f.token,f.env,tools,{actor:'user'});
  const args={requestId:crypto.randomUUID(),accountScope:await fingerprint({purpose:'heartbeat-account',uid:f.uid})};
  f.beforeProviderResponse=()=>f.setMode('entertain');const result=await callHeartbeat('run_intelligence_heartbeat',args,f.token,f.env,tools);
  assert.match(result.error,/Interaction mode/);assert.equal(result.receipt.status,'uncertain');assert.equal(Object.values(f.root().budgets)[0].reservedCents,5);assert.equal(f.providerCalls,1);f.assertUnpublished();
  const state=f.root(),job=state.jobs[result.receipt.jobId];assert.equal(job.state,'uncertain');assert.equal(job.reservedCents,5);assert.equal(job.providerStarted,true);assert.equal(job.attempts,1);
  await callHeartbeat('run_intelligence_heartbeat',args,f.token,f.env,tools);assert.equal(f.providerCalls,1);
  await callHeartbeat('run_intelligence_heartbeat',{...args,requestId:crypto.randomUUID(),deterministicOnly:true},f.token,f.env,tools);assert.equal(f.providerCalls,1);assert.equal(f.root().jobs[job.id].state,'uncertain');assert.equal(Object.values(f.root().budgets)[0].count,1);
});
