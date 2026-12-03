import test from 'node:test';
import assert from 'node:assert/strict';
import {intelligenceDashboard} from '../src/intelligence.mjs';
import {callIntelligence} from '../worker/intelligence.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';

const now='2026-12-03T09:50:00.000Z',ref='livingContext:priority';
const insight=(patch={})=>({id:'version-fixture',version:3,title:'Synthetic optional perspective',summary:'A stored inference, not a new obligation.',category:'discovery',knowledge_type:'inference',review_status:'unconfirmed',status:'active',priority:'medium',source_record_ids:[ref],source_versions:{},created_at:now,updated_at:now,synthesized_at:now,review_after:'2026-12-10T09:50:00.000Z',...patch});
const archive=row=>({insights:{[row.id]:row},revisions:{[row.id]:{3:structuredClone(row)}},last_successful_refresh:now,context_sequence:1,mode:'reflect'});
const visible=data=>data.sections.flatMap(section=>section.insights).map(row=>row.id);
const read=(row,sourceVersions={})=>intelligenceDashboard(archive(row),{sourceVersions,contextSequence:1,now});

test('equal unusable source versions are unknown rather than fresh',async t=>{
  for(const [label,value] of [['absent',undefined],['null',null],['negative',-1],['fraction',1.25],['unsafe',Number.MAX_SAFE_INTEGER+1],['NaN',NaN],['Infinity',Infinity],['empty',''],['malformed','not-a-version'],['boolean',false]]){
    await t.test(label,()=>{
      const row=insight({source_versions:value===undefined?{}:{[ref]:value}}),sources=value===undefined?{}:{[ref]:value};
      const before=structuredClone({row,sources}),data=read(row,sources);
      assert.deepEqual(visible(data),[],'unverifiable versions must not enter presentation');
      assert.equal(data.outdatedCount,1);assert.equal(data.needsRefresh,true);
      assert.deepEqual(data.outdatedInsights[0].affectedRecords.map(r=>({reference:r.reference,status:r.status})),[{reference:ref,status:value===undefined?'missing-or-unavailable':'unknown'}]);
      assert.deepEqual({row,sources},before);
    });
  }
});

test('valid source versions retain exact comparison and unsourced recommendations remain optional',()=>{
  for(const version of [0,1,'3','2026-12-02T12:00:00.000Z']){
    const row=insight({source_versions:{[ref]:version}}),data=read(row,{[ref]:version});
    assert.deepEqual(visible(data),[row.id]);assert.equal(data.outdatedCount,0);assert.equal(data.needsRefresh,false);
  }
  const row=insight({source_versions:{[ref]:3}});
  assert.deepEqual(visible(read(row,{[ref]:'3'})),[]);
  assert.equal(read(row,{[ref]:'3'}).outdatedInsights[0].affectedRecords[0].status,'changed');
  assert.deepEqual(visible(read(insight({knowledge_type:'recommendation',source_record_ids:[]}))),[row.id]);
});

test('missing or unrecorded versions stay unresolved until both original and current evidence match',()=>{
  const original=insight(),root=archive(original),before=structuredClone(root);
  for(const current of [null,1,2]){
    const data=intelligenceDashboard(root,{sourceVersions:{[ref]:current},contextSequence:1,now});
    assert.deepEqual(visible(data),[]);assert.equal(data.outdatedInsights[0].affectedRecords[0].status,'unknown');
  }
  assert.deepEqual(root,before,'a newer source read must not rewrite the stored insight evidence');
  const mixed=insight({source_record_ids:[ref,'notes:other'],source_versions:{[ref]:1,'notes:other':null}});
  const data=read(mixed,{[ref]:1,'notes:other':null});
  assert.deepEqual(visible(data),[]);assert.deepEqual(data.outdatedInsights[0].affectedRecords.map(r=>r.reference),['notes:other']);
  assert.equal(read(insight({source_versions:{[ref]:1}})).outdatedInsights[0].affectedRecords[0].status,'missing-or-unavailable');
});

test('read-only freshness disposition still honors corrections, modes, snooze and original history',()=>{
  const locked=insight({userLocked:true,review_status:'reviewed',user_feedback:{value:'correction',correction:'Owner correction',at:now},source_versions:{[ref]:null}}),root=archive(locked),before=structuredClone(root);
  const data=intelligenceDashboard(root,{sourceVersions:{[ref]:null},contextSequence:1,now});
  assert.deepEqual(visible(data),[]);assert.equal(data.outdatedCount,1);assert.deepEqual(root,before);
  for(const patch of [{review_status:'disputed'},{snooze_until:'2026-12-04T00:00:00Z'},{status:'dismissed'}])assert.deepEqual(visible(read(insight({...patch,source_versions:{[ref]:1}}),{[ref]:1})),[]);
  assert.deepEqual(visible(intelligenceDashboard(archive(insight({source_versions:{[ref]:1}})),{sourceVersions:{[ref]:1},contextSequence:1,now,mode:'rest'})),[]);
});

test('actual dashboard, Radar, active-insight and refresh reads withhold unknown versions without writes or provider calls',async t=>{
  const f=await heartbeatFixture(),old=globalThis.fetch;globalThis.fetch=f.fetch;t.after(()=>globalThis.fetch=old);
  const source=f.db.get('user-context/'+f.uid).value.records.priority;delete source.version;delete source.updatedAt;
  const row=insight({source_versions:{[ref]:null},userLocked:true,review_status:'reviewed',user_feedback:{value:'correction',correction:'Synthetic owner correction',at:now}});
  f.db.get('user-intelligence/'+f.uid).value=archive(row);const before=structuredClone([...f.db]);
  for(const action of ['get_living_context_dashboard','get_discovery_radar','get_active_insights','get_intelligence_refresh_status']){
    const data=await callIntelligence(action,{},f.token,f.env);
    assert.ok(!(data.sections?visible(data):data.insights?.map(r=>r.id)??[]).includes(row.id),action);
    if(action!=='get_active_insights'){assert.equal(data.outdatedCount,1);assert.equal(data.outdatedInsights[0].affectedRecords[0].status,'unknown');}
    assert.equal(data.needsRefresh,true);
  }
  const history=await callIntelligence('get_insight_history',{id:row.id},f.token,f.env);
  assert.deepEqual(history.insight,row);assert.deepEqual(history.revisions,[row]);
  const other=await callIntelligence('get_living_context_dashboard',{}, {...f.token,user_id:'synthetic-other-account'},f.env);
  assert.ok(!visible(other).includes(row.id));assert.equal(other.outdatedCount,0);
  assert.deepEqual([...f.db],before);assert.equal(f.providerCalls,0);
  assert.ok(f.calls.every(c=>c.method==='GET'));
  source.version=1;
  assert.ok(!visible(await callIntelligence('get_living_context_dashboard',{},f.token,f.env)).includes(row.id),'current source alone cannot repair missing synthesis evidence');
});
