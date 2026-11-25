import test from 'node:test';import assert from 'node:assert/strict';
import {applyIntelligence,feedbackIntelligence,intelligenceDashboard} from '../src/intelligence.mjs';
import {callIntelligence,handleIntelligence,intelligenceTools} from '../worker/intelligence.mjs';
const now='2026-11-25T12:00:00.000Z';const sample={category:'opportunities',title:'Try a tiny experiment',summary:'A possibility rather than an obligation.',knowledge_type:'recommendation',source_record_ids:['livingContext:sample'],reasoning:'A source supports exploring this.'};
const op={id:'experiment',expectedVersion:0,insight:sample};
function fixture(t){const old=globalThis.fetch;const db=new Map();let count=0,conflict=false;globalThis.fetch=async(url,options={})=>{const path=decodeURIComponent(new URL(url).pathname).replace(/^\//,'').replace(/\.json$/,'');if(options.method==='PUT'){const prior=db.get(path);if(conflict||options.headers['if-match']!==(prior?.etag??'null-etag')){conflict=false;return Response.json({}, {status:412});}const value=JSON.parse(options.body);db.set(path,{value,etag:'v'+ ++count});return Response.json(value);}const exact=db.get(path);if(exact)return Response.json(exact.value,{headers:{etag:exact.etag}});const parts=path.split('/');let value=db.get(parts.slice(0,2).join('/'))?.value;for(const part of parts.slice(2))value=value?.[part];return Response.json(value??null,{headers:{etag:'null-etag'}});};t.after(()=>globalThis.fetch=old);return {db,conflict:()=>conflict=true};}
const token={user_id:'owner-a',id_token:'test-token'};
function seed(f){f.db.set('user-context/owner-a',{value:{sequence:1,records:{sample:{id:'sample',version:1,title:'A test priority',knowledgeType:'user-statement',reviewStatus:'not-required',source:{type:'conversation'}}}},etag:'context1'});}
test('source requirements, atomic validation, duplicate prevention, versions and uncertainty',()=>{
 assert.throws(()=>applyIntelligence({},[{...op,insight:{...sample,knowledge_type:'inference',source_record_ids:[]}}]),/require at least one source/);
 const root=applyIntelligence({},[op],{now}).root;assert.equal(root.insights.experiment.review_status,'unconfirmed');assert.equal(root.revisions.experiment[1].summary,sample.summary);
 assert.throws(()=>applyIntelligence(root,[{...op,id:'duplicate'}]),/matching active insight/);
 assert.throws(()=>applyIntelligence(root,[{...op,expectedVersion:0}]),e=>e.status===409);
 assert.throws(()=>applyIntelligence(root,[{...op,expectedVersion:1,insight:{summary:'Changed'}},{id:'bad',insight:{title:'No category'}}]),/requires category/);assert.equal(root.insights.experiment.summary,sample.summary);
 assert.throws(()=>applyIntelligence(root,[{...op,expectedVersion:1,insight:{review_status:'reviewed'}}]),/Unsupported/);
});
test('user feedback protects corrections, preserves inference types and stops repeated ideas',()=>{
 let root=applyIntelligence({},[{...op,insight:{...sample,knowledge_type:'inference'}}],{now}).root;
 root=feedbackIntelligence(root,{id:'experiment',expectedVersion:1,feedback:'confirm'},{now}).root;assert.equal(root.insights.experiment.knowledge_type,'inference');assert.equal(root.insights.experiment.review_status,'reviewed');
 root=feedbackIntelligence(root,{id:'experiment',expectedVersion:2,feedback:'correction',correction:'User correction'},{now}).root;
 assert.throws(()=>applyIntelligence(root,[{...op,expectedVersion:3,insight:{summary:'Assistant overwrite'}}]),e=>e.status===403);
 assert.equal(root.revisions.experiment[3].summary,'User correction');
 const dismissed=feedbackIntelligence(applyIntelligence({},[op],{now}).root,{id:'experiment',expectedVersion:1,feedback:'not_useful'},{now}).root;
 assert.throws(()=>applyIntelligence(dismissed,[{...op,expectedVersion:2,insight:{status:'active'}}]),/dismissed/);
 assert.throws(()=>applyIntelligence(dismissed,[{...op,id:'new-id'}]),/matching active insight/);
});
test('dashboard freshness and modes do not fabricate or display stale recommendations',()=>{
 let root=applyIntelligence({},[op],{now}).root;root.context_sequence=3;root.insights.experiment.source_versions={'livingContext:sample':1};
 const fresh=intelligenceDashboard(root,{contextSequence:3,sourceVersions:{'livingContext:sample':1},now});assert.equal(fresh.needsRefresh,false);assert.equal(fresh.sections.flatMap(s=>s.insights).length,1);
 const stale=intelligenceDashboard(root,{contextSequence:4,sourceVersions:{'livingContext:sample':2},now});assert.equal(stale.needsRefresh,true);assert.equal(stale.outdatedCount,1);assert.equal(stale.sections.flatMap(s=>s.insights).length,0);
 const rest=intelligenceDashboard(root,{contextSequence:3,sourceVersions:{'livingContext:sample':1},now,mode:'rest'});assert.equal(rest.sections.flatMap(s=>s.insights).length,0);assert.equal(rest.backgroundRefreshConfigured,false);
 assert.equal(intelligenceDashboard({}, {now}).lastSuccessfulRefresh,null);
});
test('Firebase CAS, account isolation, idempotency, source ownership and history share the live tool contracts',async t=>{
 const f=fixture(t);seed(f);const args={insights:[op],requestId:'insight-request-create-001'};
 const saved=await callIntelligence('publish_living_context_insights',args,token,{});assert.equal(saved.insights[0].source_versions['livingContext:sample'],1);
 assert.equal((await callIntelligence('publish_living_context_insights',args,token,{})).alreadyApplied,true);
 await assert.rejects(callIntelligence('publish_living_context_insights',{...args,insights:[{...op,id:'new-id'}]},token,{}),e=>e.status===409);
 assert.equal((await callIntelligence('get_living_context_dashboard',{}, {...token,user_id:'owner-b'},{})).lastSuccessfulRefresh,null);
 await assert.rejects(callIntelligence('publish_living_context_insights',{insights:[{id:'foreign',insight:{...sample,title:'Foreign',source_record_ids:['livingContext:foreign']}}],requestId:'insight-request-foreign-001'},token,{}),e=>e.status===400);
 f.conflict();await assert.rejects(callIntelligence('update_living_context_insight',{id:'experiment',expectedVersion:1,changes:{summary:'Lost update'},reason:'Test',requestId:'insight-request-update-001'},token,{}),e=>e.status===409);
 assert.equal((await callIntelligence('get_insight_history',{id:'experiment'},token,{})).revisions.length,1);
 await callIntelligence('submit_intelligence_feedback',{id:'experiment',expectedVersion:1,feedback:'incorrect',requestId:'insight-request-feedback-001'},token,{}, {actor:'user'});
 await assert.rejects(callIntelligence('update_living_context_insight',{id:'experiment',expectedVersion:2,changes:{summary:'Ignore feedback'},reason:'Test',requestId:'insight-request-update-002'},token,{}),e=>e.status===403);
 assert.equal((await callIntelligence('get_insight_feedback',{},token,{})).feedback[0].feedback.value,'incorrect');
 assert.equal((await callIntelligence('get_cross_module_context',{modules:['livingContext'],limit:1,includeHistory:true},token,{})).records[0].reference,'livingContext:sample');
 assert.equal((await callIntelligence('get_intelligence_refresh_status',{},token,{})).backgroundRefreshConfigured,false);
});
test('all ten tools are advertised and web APIs reject anonymous and cross-site writes',async()=>{
 const {tools}=await import('../worker/desktop.mjs');assert.equal(intelligenceTools.length,12);for(const tool of intelligenceTools)assert.ok(tools.find(t=>t.name===tool.name));
 assert.equal((await handleIntelligence(new Request('https://site.test/api/intelligence'),{})).status,401);
 assert.equal((await handleIntelligence(new Request('https://site.test/api/intelligence',{method:'POST',headers:{Origin:'https://other.test'},body:'{}'}),{})).status,403);
});

test('Radar publishing validates novelty and surfaces only recommendations',async t=>{
 const f=fixture(t);seed(f);
 await assert.rejects(callIntelligence('publish_discovery_radar',{insights:[op],requestId:'radar-publish-request-001'},token,{}),e=>e.status===400);
 const insight={...sample,category:'opportunities',knowledge_type:'fact',novelty_reason:'An unfamiliar direction; prior exposure is unknown.',first_step:'Try a small sample.',radar_domain:'skill'};
 await callIntelligence('publish_discovery_radar',{insights:[{id:'new-direction',insight}],requestId:'radar-publish-request-002'},token,{});
 const radar=await callIntelligence('get_discovery_radar',{},token,{});assert.equal(radar.sections.length,1);assert.equal(radar.sections[0].id,'discovery');assert.equal(radar.sections[0].insights[0].knowledge_type,'recommendation');
});

test('cross-module context and insight history handle Firebase array serialization',async t=>{
 const f=fixture(t);seed(f);f.db.get('user-context/owner-a').value.revisions={sample:[null,{id:'sample',version:1}]};
 const context=await callIntelligence('get_cross_module_context',{modules:['livingContext'],includeHistory:true},token,{});assert.equal(context.records[0].recentRevisions.length,1);
 f.db.set('user-intelligence/owner-a',{value:{insights:{example:{id:'example',version:2}},revisions:{example:[null,{id:'example',version:1},{id:'example',version:2}]}},etag:'insights-etag'});
 assert.deepEqual((await callIntelligence('get_insight_history',{id:'example'},token,{})).revisions.map(r=>r.version),[2,1]);
});
