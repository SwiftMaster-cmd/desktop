import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewSnapshot,applyReviewMutation} from '../src/development-review.mjs';
import {callDevelopment} from '../worker/development.mjs';
import {tools} from '../worker/desktop.mjs';
const empty=()=>({format:'desktop-development',schemaVersion:1,items:{dev_existing:{id:'dev_existing',title:'Existing proposal'}},revisions:{},operations:{}});
const config=()=>({expectedVersion:0,enabled:true,automationId:'hourly-review-test',requestId:crypto.randomUUID()});
const report=()=>({outcome:'no-change',summary:'Reviewed source and existing proposals; no new work required.',evidence:'Source commit and live schemas checked.',observedCommit:'a'.repeat(40),proposalIds:[],requestId:crypto.randomUUID()});
test('review defaults do not claim a running scheduler; pause gates writes and stale configuration loses no data',async()=>{
 let root=empty();assert.equal(reviewSnapshot(root).state,'not-linked');await assert.rejects(applyReviewMutation(root,'record_development_review',report()),/paused or not configured/);await assert.rejects(applyReviewMutation(root,'configure_development_review',{...config(),automationId:null}),/Link a saved/);
 root=(await applyReviewMutation(root,'configure_development_review',config(),{now:'2026-11-26T18:00:00Z'})).root;assert.equal(reviewSnapshot(root,{now:'2026-11-26T18:01:00Z'}).state,'waiting');
 await assert.rejects(applyReviewMutation(root,'configure_development_review',config()),/settings changed/);
 root=(await applyReviewMutation(root,'configure_development_review',{expectedVersion:1,enabled:false,requestId:crypto.randomUUID()})).root;assert.equal(reviewSnapshot(root).state,'paused');await assert.rejects(applyReviewMutation(root,'record_development_review',report()),/paused/);assert.deepEqual(root.items,empty().items);
});
test('idempotent report retries preserve original evidence and cannot unpause after a newer correction',async()=>{
 const args=config();let root=(await applyReviewMutation(empty(),'configure_development_review',args)).root;const input=report();const first=await applyReviewMutation(root,'record_development_review',input,{now:'2026-11-26T18:00:00Z'});root=first.root;const reordered=Object.fromEntries(Object.entries(input).reverse());assert.equal((await applyReviewMutation(root,'record_development_review',reordered)).replayed,true);await assert.rejects(applyReviewMutation(root,'record_development_review',{...input,summary:'different'}),/different data/);
 root=(await applyReviewMutation(root,'configure_development_review',{expectedVersion:1,enabled:false,requestId:crypto.randomUUID()})).root;const retry=await applyReviewMutation(root,'configure_development_review',args);assert.equal(retry.replayed,true);assert.equal(retry.root.reviewConfig.enabled,false);assert.equal(root.reviewRuns.length,1);
});
test('reports validate owned proposal links and label overdue evidence without inventing live worker status',async()=>{
 let root=(await applyReviewMutation(empty(),'configure_development_review',config(),{now:'2026-11-26T18:00:00Z'})).root;
 await assert.rejects(applyReviewMutation(root,'record_development_review',{...report(),outcome:'updated',proposalIds:['another-account-record']}),/this account/);
 await assert.rejects(applyReviewMutation(root,'record_development_review',{...report(),proposalIds:['dev_existing']}),/no-change/);
 root=(await applyReviewMutation(root,'record_development_review',{...report(),outcome:'updated',proposalIds:['dev_existing']},{now:'2026-11-26T18:05:00Z'})).root;assert.equal(reviewSnapshot(root,{now:'2026-11-26T18:10:00Z'}).state,'scheduled');assert.equal(reviewSnapshot(root,{now:'2026-11-26T20:16:00Z'}).state,'overdue');assert.deepEqual(root.items,empty().items);
});
class Bucket {objects=new Map();sequence=0;conflict=false;async get(k){const o=this.objects.get(k);return o?{etag:o.etag,json:async()=>JSON.parse(o.body)}:null;}async put(k,body,options){const old=this.objects.get(k);if(this.conflict||old&&options.onlyIf.etagMatches!==old.etag)return null;this.objects.set(k,{body,etag:String(++this.sequence)});return {};}}
test('review API uses existing account-scoped archive and atomic writes, preserving proposal history',async()=>{
 const env={BUCKET:new Bucket()},owner={user_id:'a'},other={user_id:'b'};const args=config();await callDevelopment('configure_development_review',args,owner,env,tools);const r=await callDevelopment('record_development_review',report(),owner,env,tools);assert.equal(r.lastRun.outcome,'no-change');assert.equal((await callDevelopment('get_development_review',{},other,env,tools)).config.enabled,false);env.BUCKET.conflict=true;await assert.rejects(callDevelopment('record_development_review',report(),owner,env,tools),/another chat/);assert.equal((await callDevelopment('get_development_review',{},owner,env,tools)).totalRetained,1);
 assert.ok(tools.some(t=>t.name==='record_development_review'));assert.ok(tools.some(t=>t.name==='get_development_review'));
});
