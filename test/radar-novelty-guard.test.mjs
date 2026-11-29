import test from 'node:test';
import assert from 'node:assert/strict';
import {guardRadarNovelty} from '../worker/radar-relevance.mjs';
import {heartbeatFixture} from '../scripts/qa/heartbeat-fixture.mjs';
import {callHeartbeat} from '../worker/intelligence-heartbeat.mjs';
import {fingerprint} from '../src/intelligence-heartbeat.mjs';
const proposed=id=>({id,disposition:'present',basis:'new_subject_or_experience',reason:'A new social format.',sourceReferences:[]});
test('explicit existing-interest reframing cannot pass a contradictory model novelty decision',()=>{
 const candidates=[{id:'social-format',novelty_reason:'Focuses on reframing the existing ritual as a playful curiosity rather than a private practice.'},{id:'mini-games',novelty_reason:'Combines the existing private ritual with compact, playful interactions.'},{id:'new-subject',novelty_reason:'Explore cyanotype printing and the chemistry of blue images. Familiarity remains unknown.'}];
 const decisions=candidates.map(r=>proposed(r.id)),before=JSON.stringify({candidates,decisions}),guarded=guardRadarNovelty(candidates,decisions);
 assert.deepEqual(guarded.map(r=>r.disposition),['retain','retain','present']);
 for(const row of guarded.slice(0,2)){assert.equal(row.basis,'insufficient_evidence');assert.equal(row.presentationGuard,'explicit-known-interest-reframe-v1');assert.deepEqual(row.modelDecision,decisions.find(r=>r.id===row.id));}
 assert.equal(JSON.stringify({candidates,decisions}),before);
 const retained={...proposed('social-format'),disposition:'retain',basis:'not_meaningful_now'};assert.deepEqual(guardRadarNovelty(candidates,[retained]),[retained]);
});
test('a false-positive model review is retained end-to-end in its original receipt without publishing or extra calls',async t=>{
 const f=await heartbeatFixture(),original=globalThis.fetch,sourceFetch=f.fetch;t.after(()=>globalThis.fetch=original);globalThis.fetch=f.fetch;await f.saveAI();
 const call=(name,args={},actor='assistant')=>callHeartbeat(name,args,f.token,f.env,[],{actor});
 await call('configure_intelligence_heartbeat',{expectedVersion:0,changes:{enabled:true,reviewRadar:true},requestId:crypto.randomUUID()},'user');
 const {job}=await call('request_intelligence_work',{type:'radar',requestId:crypto.randomUUID()});let calls=0;
 globalThis.fetch=async(url,options={})=>{if(String(url)!=='https://api.openai.com/v1/responses')return sourceFetch(url,options);calls++;const body=JSON.parse(options.body),input=JSON.parse(body.input);const result=body.text.format.name==='radar_relevance'?{decisions:input.candidates.map(r=>({...proposed(r.id),sourceReferences:input.context.map(s=>s.reference).slice(0,1)}))}:{insights:[{id:'familiar-format',category:'discovery',knowledge_type:'recommendation',title:'Another format for a known practice',summary:'A social extension.',why_now:'Optional entertainment.',novelty_reason:'Combines an existing private ritual with compact playful interactions.',first_step:'Try a new format.',radar_domain:'activity',source_record_ids:input.context.map(s=>s.reference).slice(0,1)}]};return Response.json({status:'completed',usage:{input_tokens:100,output_tokens:20},output:[{content:[{type:'output_text',text:JSON.stringify(result)}]}]});};
 const args={accountScope:await fingerprint({purpose:'heartbeat-account',uid:f.uid}),requestId:crypto.randomUUID()},tick=await call('run_intelligence_heartbeat',args);
 assert.equal(tick.receipt.status,'unchanged');assert.deepEqual(tick.receipt.outputIds,[]);assert.equal(tick.receipt.reservedCents,10);assert.equal(tick.receipt.relevanceReview.decisions[0].presentationGuard,'explicit-known-interest-reframe-v1');assert.equal(tick.receipt.relevanceReview.decisions[0].modelDecision.disposition,'present');
 assert.equal(f.db.get('user-intelligence/'+f.uid).value.insights['ai-radar-familiar-format'],undefined);const root=f.root(),run=JSON.parse(f.env.BUCKET.objects.get('ai-runs/'+f.uid+'/'+root.jobs[job.id].aiRequestId+'.json').body);assert.equal(run.relevanceReview.retainedDrafts[0].id,'familiar-format');assert.equal(Object.values(root.budgets)[0].count,2);
 await call('run_intelligence_heartbeat',args);assert.equal(calls,2);
});
