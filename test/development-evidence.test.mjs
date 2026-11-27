import test from 'node:test';
import assert from 'node:assert/strict';
import {developmentEvidence,formatRecordedSpan,safeDeploymentURL} from '../src/development-evidence.mjs';
import {reviewSnapshot} from '../src/development-review.mjs';
import {applyUpgradeMutation} from '../src/development-upgrade.mjs';
const origin='https://bossmans-desktop-v2-swift.violetpetal2.chatgpt.site';
const required=['npm test','npm run build','npm run validate:site'];
const run={id:'upgrade_fixture',proposalId:'dev_fixture',proposalVersion:2,title:'Fixture upgrade',taskSummary:'Acceptance: a synthetic feature works.',outcome:'published',stage:'publishing',startedAt:'2026-11-26T23:00:00Z',finishedAt:'2026-11-26T23:07:45Z',baseCommit:'a'.repeat(40),commitSha:'b'.repeat(40),branch:'codex/fixture',deploymentId:'appgdep_fixture',deploymentUrl:origin,checks:required.map(command=>({command,passed:true})),evidence:'Synthetic receipt only.'};
const review=()=>({config:{enabled:true,mode:'upgrade',automationId:'fixture'},checkedAt:'2026-11-26T23:10:00Z',upgrade:{policy:{requiredChecks:required,maxStartsPerDay:3,taskMinutes:30,leaseMinutes:40},startsToday:2,runs:[structuredClone(run)]}});

test('reported release details stay traceable without implying independent verification',()=>{
 const input=review(),copy=structuredClone(input),model=developmentEvidence(input),saved=model.runs[0];
 assert.equal(saved.id,run.id);assert.equal(saved.proposalId,run.proposalId);assert.equal(saved.commitSha,run.commitSha);assert.equal(saved.branch,run.branch);
 assert.equal(saved.elapsedMs,465000);assert.equal(saved.evidenceStatus,'Receipt fields present');assert.deepEqual(saved.missingEvidence,[]);
 assert.match(model.disclosure,/not independent deployment verification/);assert.match(model.disclosure,/not measured CPU runtime or cost/);
 assert.deepEqual(input,copy);
});

test('a published label cannot hide a missing or conflicting required check',()=>{
 const input=review();input.upgrade.runs[0].checks=[{command:'npm test',passed:true},{command:'npm test',passed:false}];
 const result=developmentEvidence(input).runs[0];
 assert.deepEqual(result.requiredChecks.map(check=>check.status),['failed','not-reported','not-reported']);
 assert.equal(result.evidenceStatus,'Incomplete receipt');assert.ok(result.missingEvidence.some(value=>value.includes('npm test')));
 input.upgrade.runs[0].checks=required.map(command=>({command,passed:true}));input.upgrade.runs[0].checks.push({command:'extra QA',passed:false});
 assert.ok(developmentEvidence(input).runs[0].missingEvidence.includes('Additional failed check'));
});

test('missing publication/source fields remain visible and no release is invented',()=>{
 const input=review();Object.assign(input.upgrade.runs[0],{commitSha:'short',branch:'',deploymentId:'wrong',deploymentUrl:'https://example.com'});
 const result=developmentEvidence(input).runs[0];assert.equal(result.commitSha,null);assert.equal(result.deploymentUrl,null);assert.equal(result.outcome,'published');
 for(const field of ['Source commit','Source branch','Deployment ID','Published Site URL'])assert.ok(result.missingEvidence.includes(field));
 delete input.upgrade.policy.requiredChecks;assert.ok(developmentEvidence(input).runs[0].missingEvidence.includes('Required-check definition'));
});

test('only the exact published Site origin is linkable, with no credential or arbitrary-route links',()=>{
 assert.equal(safeDeploymentURL(origin),origin+'/');assert.equal(safeDeploymentURL(origin+'/'),origin+'/');
 for(const url of ['javascript:alert(1)','https://example.com',origin+'.example.com','http://'+origin.slice(8),origin+'/?token=secret',origin+'/private',origin+'/#secret','https://name:secret@'+origin.slice(8),null])assert.equal(safeDeploymentURL(url),null);
});

test('active elapsed time and lease status use the checked snapshot, not a fake live heartbeat',()=>{
 const input=review();input.upgrade.active={...run,finishedAt:undefined,leaseExpiresAt:'2026-11-26T23:09:00Z'};
 const active=developmentEvidence(input).active;assert.equal(active.elapsedMs,600000);assert.equal(active.leaseExpired,true);assert.equal(active.outcome,'active');
 input.checkedAt='invalid';assert.equal(developmentEvidence(input).active.elapsedMs,null);assert.equal(developmentEvidence(input).active.leaseExpired,null);
 input.upgrade.runs[0].finishedAt='2026-11-26T22:59:00Z';assert.equal(developmentEvidence(input).runs[0].elapsedMs,null);
});

test('empty or incomplete snapshots retain unknown values and configured gate distinctions',()=>{
 const empty=developmentEvidence();assert.equal(empty.gate,'Not linked');assert.equal(empty.startsToday,null);assert.equal(empty.maxStartsPerDay,null);assert.deepEqual(empty.runs,[]);
 const input=review();input.config.enabled=false;assert.equal(developmentEvidence(input).gate,'Paused');input.config.enabled=true;input.config.mode='review';assert.equal(developmentEvidence(input).gate,'Review mode');
 assert.equal(formatRecordedSpan(null),'Not available');assert.equal(formatRecordedSpan(-10),'Not available');assert.equal(formatRecordedSpan(0),'0s');assert.equal(formatRecordedSpan(3722000),'1h 2m');
});

test('unpublished results remain unpublished and absent checks are not converted to passes',()=>{
 const input=review();input.upgrade.runs[0]={...run,outcome:'ready',deploymentId:'',deploymentUrl:'',checks:[]};
 const result=developmentEvidence(input).runs[0];assert.equal(result.outcome,'ready');assert.equal(result.deploymentUrl,null);assert.equal(result.requiredChecks.every(check=>check.status==='not-reported'),true);
});

test('evidence view consumes the real upgrade lifecycle receipt without changing it',async()=>{
 const now='2026-11-26T23:00:00Z';let root={format:'desktop-development',schemaVersion:1,items:{dev_fixture:{id:'dev_fixture',title:'Fixture upgrade',summary:'Acceptance: synthetic.',kind:'feature',status:'planned',version:2}},reviewConfig:{enabled:true,mode:'upgrade',version:3,automationId:'fixture'}};
 root=(await applyUpgradeMutation(root,'begin_development_upgrade',{proposalId:'dev_fixture',expectedProposalVersion:2,baseCommit:'a'.repeat(40),requestId:crypto.randomUUID()},{now})).root;
 const active=root.activeUpgrade;root=(await applyUpgradeMutation(root,'finish_development_upgrade',{upgradeId:active.id,expectedVersion:1,outcome:'published',summary:'Synthetic release',evidence:'Synthetic test receipt',commitSha:'b'.repeat(40),branch:'codex/fixture',deploymentId:'appgdep_fixture',deploymentUrl:origin,checks:required.map(command=>({command,passed:true})),requestId:crypto.randomUUID()},{now:'2026-11-26T23:05:00Z'})).root;
 const model=developmentEvidence(reviewSnapshot(root,{now:'2026-11-26T23:10:00Z'}));
 assert.equal(model.active,null);assert.equal(model.runs[0].id,active.id);assert.equal(model.runs[0].policyVersion,3);assert.equal(model.runs[0].elapsedMs,300000);assert.equal(model.runs[0].evidenceStatus,'Receipt fields present');assert.equal(root.items.dev_fixture.status,'planned');
});
