import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initResources } from '../local-host/resources.mjs';

async function fixture(t,quota={}) {
  const dir=await mkdtemp(join(tmpdir(),'resource-unknown-'));
  await mkdir(join(dir,'resources'));await writeFile(join(dir,'resources','latest.json'),JSON.stringify({quota}));
  let clock=Date.parse('2026-12-02T11:00:00Z');
  const tracker=initResources({DATA_DIR:dir},{now:()=>clock,fetchImpl:async()=>{throw Error('No local model.');},spawnProcess:()=>{throw Error('No provider probe in this test.');}});
  await tracker.setPolicy({pacing:false,localCpuLoadMax:100,localMinFreeMemPercent:0,backgroundHours:{from:0,to:0}});
  t.after(async()=>{tracker.close();await rm(dir,{recursive:true,force:true});});return{dir,tracker,advance:ms=>{clock+=ms;}};
}
const event=(five,week,omitWeek=false)=>({type:'rate_limit_event',written_at:'2026-12-02T10:59:00Z',rate_limit_info:{status:'allowed',unifiedWindows:{five_hour:{utilization:five,resetsAt:1796224800},...(!omitWeek?{seven_day:{utilization:week,resetsAt:1796385600}}:{})}}});

test('null, omitted, blank and boolean usage stay unknown; real zero is usable and exhaustion stays blocked',async t=>{
  for(const value of [null,undefined,'', '  ',false,true]){
    const {tracker}=await fixture(t);await tracker.claudeRateLimit(event(value,0));
    const decision=await tracker.decide({kind:'development',providers:['claude']});
    assert.equal(decision.choice,null,String(value));assert.match(decision.options[0].reasons.join(' '),/usage is unknown/);assert.equal(tracker.allowances().claude.available,null);
  }
  const {tracker}=await fixture(t);await tracker.claudeRateLimit(event(0,0));
  assert.equal((await tracker.decide({kind:'development',providers:['claude']})).choice,'claude');
  await tracker.claudeRateLimit(event(1,0));assert.equal((await tracker.decide({kind:'development',providers:['claude']})).choice,null);
});
test('single-window providers are usable without pretending an unreported weekly window is zero',async t=>{
  const {tracker}=await fixture(t);await tracker.claudeRateLimit(event(0.1,undefined,true));
  const decision=await tracker.decide({kind:'development',providers:['claude']});
  assert.equal(decision.choice,'claude');assert.equal(decision.options[0].weekly,null);assert.deepEqual(decision.options[0].windowCoverage.required,['primary']);
});
test('a previously exposed weekly window remains required if a later partial event omits it',async t=>{
  const {tracker}=await fixture(t);await tracker.claudeRateLimit(event(0.1,0.2));await tracker.claudeRateLimit(event(0.1,undefined,true));
  const decision=await tracker.decide({kind:'development',providers:['claude']});assert.equal(decision.choice,null);assert.deepEqual(decision.options[0].windowCoverage.missing,['secondary']);
});
test('null Claude cost and absent token telemetry are recorded as unavailable instead of free work',async t=>{
  const {tracker,dir}=await fixture(t);
  await tracker.claudeUsage({type:'result',total_cost_usd:null,usage:{input_tokens:null,output_tokens:null},duration_ms:0},{runId:'unknown-cost',surface:'development'});
  const row=JSON.parse((await readFile(join(dir,'resources','ledger.jsonl'),'utf8')).trim());
  assert.equal(row.costCents,null);assert.equal(row.tokens.input,null);assert.equal(row.tokens.output,null);assert.equal(row.contextTokens,null);assert.equal(row.elapsedMs,0);assert.equal(row.evidenceKind,'unavailable');
});

test('fresh and stale roomy readings both require complete usage and reset evidence',async t=>{
  for(const provider of ['claude','codex'])for(const malformed of ['missing usage','missing reset','expired reset']){
    const future='2026-12-02T14:00:00Z';
    const secondary={usedPercent:20,windowMins:10080,resetsAt:future};
    if(malformed==='missing usage')secondary.usedPercent=null;
    if(malformed==='missing reset')secondary.resetsAt=null;
    if(malformed==='expired reset')secondary.resetsAt='2026-12-02T10:00:00Z';
    const f=await fixture(t,{[provider]:{observedAt:'2026-12-02T11:00:00Z',source:'fixture',status:'allowed',primary:{usedPercent:10,windowMins:300,resetsAt:future},secondary}});
    for(const age of ['fresh','stale']){
      if(age==='stale')f.advance(30*60e3);
      const result=await f.tracker.decide({kind:'development',providers:[provider]});
      assert.equal(result.choice,null,`${provider}: ${age} ${malformed}`);
      assert.equal(result.options[0].windowCoverage.complete,false);
    }
  }
});

test('complete stale evidence keeps its fallback until a required window resets',async t=>{
  for(const provider of ['claude','codex']){
    const f=await fixture(t,{[provider]:{observedAt:'2026-12-02T11:00:00Z',source:'fixture',status:'allowed',primary:{usedPercent:10,windowMins:300,resetsAt:'2026-12-02T12:00:00Z'},secondary:{usedPercent:20,windowMins:10080,resetsAt:'2026-12-03T11:00:00Z'}}});
    f.advance(30*60e3);
    assert.equal((await f.tracker.decide({kind:'development',providers:[provider]})).choice,provider);
    f.advance(30*60e3);
    const expired=await f.tracker.decide({kind:'development',providers:[provider]});
    assert.equal(expired.choice,null,provider+' must defer at the reset boundary');
    assert.match(expired.options[0].reasons.join(' '),/updated .*quota evidence/);
  }
});

test('stale partial snapshots retain known required windows, while single-window and interactive use stay supported',async t=>{
  const f=await fixture(t);await f.tracker.claudeRateLimit(event(0.1,0.2));await f.tracker.claudeRateLimit(event(0.1,undefined,true));f.advance(30*60e3);
  assert.equal((await f.tracker.decide({kind:'development',providers:['claude']})).choice,null);
  for(const kind of ['interactive','together'])assert.equal((await f.tracker.decide({kind,providers:['claude']})).choice,'claude');
  const single=await fixture(t);await single.tracker.claudeRateLimit(event(0.1,undefined,true));single.advance(30*60e3);
  assert.equal((await single.tracker.decide({kind:'development',providers:['claude']})).choice,'claude');
});
