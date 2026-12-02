import test from 'node:test';
import assert from 'node:assert/strict';
import { recommendStrategy, reassessStrategy, futureIntegrationContracts } from '../src/development-strategy.mjs';

const objective = changes => ({ complexity: 2, uncertainty: 2, risk: 2, urgency: 2, dependencies: [], config: { sequence: [{ type: 'P', agent: 'codex' }, { type: 'E', agent: 'claude' }, { type: 'R', agent: 'codex' }], maxCycles: 2, maxStages: 6, maxDurationMs: 3_600_000, providerCallLimits: { codex: 4, claude: 4 }, maxReportedCostCents: null }, ...changes });
const reported = { codex: { available: true, remainingCalls: 10 }, claude: { available: true, remainingCalls: 10 } };

test('default strategy preserves quality and resource preferences without inventing quotas, tokens or cost', () => {
  const plan = recommendStrategy(objective());
  assert.deepEqual(plan.sequence.map(stage => stage.type), ['P','E','R']);
  assert.equal(plan.maxCycles, 1); assert.equal(plan.parallel, false);
  assert.equal(plan.resourceState.status, 'unknown');
  assert.equal(plan.estimates.classification, 'estimate');
  assert.equal(plan.estimates.estimatedTokens, null); assert.equal(plan.estimates.estimatedCostCents, null);
  assert.equal(plan.resourceState.providers[0].remainingCalls, null);
  assert.ok(plan.verificationRequirements.some(value => value.includes('every owner-approved acceptance')));
});

test('agents are selected by role suitability and verified history, rather than permanent roles', () => {
  const target = objective({ agentSuitability: { codex: { P: 1, E: 5, R: 1 }, claude: { P: 5, E: 1, R: 5 } } });
  const plan = recommendStrategy(target, { allowances: reported });
  assert.deepEqual(plan.sequence, [{type:'P',agent:'claude'},{type:'E',agent:'codex'},{type:'R',agent:'claude'}]);
  const unavailable = recommendStrategy(target, { allowances: { codex: { available: false }, claude: { available: true } } });
  assert.ok(unavailable.sequence.every(stage => stage.agent === 'claude'));
});

test('uncertain risky work receives more planning, retained review and bounded cycles', () => {
  const plan = recommendStrategy(objective({ complexity: 5, uncertainty: 5, risk: 5 }));
  assert.deepEqual(plan.sequence.map(stage => stage.type), ['P','P','E','E','R']);
  assert.equal(plan.maxCycles, 2); assert.equal(plan.parallel, false);
  assert.ok(plan.verificationRequirements.some(value => value.includes('security')));
  assert.deepEqual(recommendStrategy(objective({ complexity:5,uncertainty:5,risk:5, config:{maxStages:2,maxCycles:1} })).resourceState.status, 'allocation-insufficient');
});

test('parallel recommendation requires satisfied prerequisites and suitable urgency/risk', () => {
  assert.equal(recommendStrategy(objective({ urgency:5 })).parallel, true);
  assert.equal(recommendStrategy(objective({ urgency:5,dependencies:['prerequisite'] })).parallel, false);
  assert.equal(recommendStrategy(objective({ urgency:5,dependencies:['prerequisite'],dependenciesSatisfied:true })).parallel, true);
  const blocked = recommendStrategy(objective({ dependencies:[{id:'a',status:'proposed'}] }));
  assert.equal(blocked.resourceState.dependencies, 'blocked');
});

test('historical timing/tokens inform estimates, while unreported monetary cost remains unknown', () => {
  const history = [{type:'P',agent:'codex',status:'completed',measured:{elapsedMs:5000,inputTokens:20,outputTokens:10}},{type:'E',agent:'codex',status:'completed',measured:{elapsedMs:7000,inputTokens:30,outputTokens:10}}];
  const plan = recommendStrategy(objective(), {history});
  assert.equal(plan.estimates.estimatedDurationMs, 18000); assert.equal(plan.estimates.estimatedTokens,105);
  assert.equal(plan.estimates.estimatedCostCents,null);
  assert.equal(history[0].measured.elapsedMs,5000);
});

test('comparable measured consumption can break suitability ties without inventing missing provider telemetry', () => {
  const history = [
    {type:'P',agent:'codex',status:'completed',measured:{elapsedMs:1000,inputTokens:100,outputTokens:50,costCents:4}},
    {type:'P',agent:'claude',status:'completed',measured:{elapsedMs:2000,inputTokens:50,outputTokens:25,costCents:1}},
  ];
  assert.equal(recommendStrategy(objective(),{history,allowances:reported}).sequence[0].agent,'claude');
  // One missing observation provides no evidence that an unknown provider is cheaper.
  assert.equal(recommendStrategy(objective(),{history:history.slice(0,1),allowances:reported}).sequence[0].agent,'codex');
});

test('verified acceptance stops immediately before consuming unused cycles; self-report cannot complete', () => {
  const config = objective();
  assert.equal(reassessStrategy(config,{acceptance:{status:'passed',verified:true},run:{stages:[]}}).action,'complete');
  assert.equal(reassessStrategy(config,{acceptance:{status:'passed'}}).action,'continue');
  assert.notEqual(reassessStrategy(config,{acceptance:{status:'passed',verified:true,checks:[{passed:false,source:'engine'}]}}).action,'complete');
  assert.equal(reassessStrategy(config,{acceptance:{status:'passed',checks:[{passed:true,source:'engine'}]}}).action,'complete');
});

test('stage, cycle and elapsed allocations stop without approval expansion', () => {
  for (const run of [{stages:Array(6).fill({status:'completed'})},{completedCycles:2},{consumption:{elapsedMs:3_600_000}},{cycle:3}]) {
    const result = reassessStrategy(objective(),{run}); assert.equal(result.action,'stop');assert.equal(result.expandsAllocation,false);
  }
  // Being in cycle 1 is not the same as completing the only allocated cycle.
  assert.equal(reassessStrategy(objective({config:{...objective().config,maxCycles:1}}),{run:{cycle:1,stages:[]}}).action,'continue');
});

test('measured provider limits and unexposed cost telemetry pause instead of fabricating remaining budget', () => {
  assert.equal(reassessStrategy(objective(),{run:{nextStageIndex:1,consumption:{providerCalls:{claude:4}}}}).action,'pause-resources');
  assert.equal(reassessStrategy(objective(),{run:{nextStageIndex:0},allowances:{codex:{remainingCalls:0}}}).action,'pause-resources');
  assert.equal(reassessStrategy(objective({config:{...objective().config,maxReportedCostCents:50}}),{run:{stages:[{}],consumption:{measuredCostCents:null}}}).action,'pause-resources');
  assert.equal(reassessStrategy(objective({config:{...objective().config,maxReportedCostCents:50}}),{run:{consumption:{measuredCostCents:50}}}).action,'pause-resources');
});

test('review can request planning, decomposition or another participant without silently reassigning work', () => {
  const failed = reassessStrategy(objective(),{stage:{type:'E',agent:'claude',status:'failed'},run:{nextStageIndex:2},allowances:reported});
  assert.equal(failed.action,'change-agent');assert.equal(failed.recommendedAgent,'codex');assert.equal(failed.expandsAllocation,false);
  const plan = reassessStrategy(objective(),{stage:{result:{recommendedNextAction:'return to planning'}},run:{nextStageIndex:1}});
  assert.equal(plan.action,'plan');assert.equal(plan.requiresApproval,true);
  assert.equal(reassessStrategy(objective({complexity:5,uncertainty:5}),{stage:{result:{unresolvedIssues:['unknown migration']}}}).action,'decompose');
  const block = reassessStrategy(objective(),{stage:{result:{unresolvedIssues:[{kind:'security',blocking:true}]}}});
  assert.equal(block.action,'plan');
});

test('no-progress and owner cancellation stop, while failing checks never imply success', () => {
  assert.equal(reassessStrategy(objective(),{run:{stages:[{status:'completed',progress:false},{status:'completed',progress:false}]}}).action,'stop');
  assert.equal(reassessStrategy(objective(),{run:{status:'cancelled'},acceptance:{status:'passed',verified:true}}).action,'stop');
  assert.equal(reassessStrategy(objective(),{acceptance:{status:'failed',verified:true}}).action,'continue');
});

test('future integration contracts retain provenance and separate resource estimates from measurements', () => {
  assert.equal(futureIntegrationContracts.version,1);
  for (const key of ['resourceTracking','resourceManagement','overnightLearning','developmentDiscernment','optimization']) assert.ok(futureIntegrationContracts[key]);
  assert.ok(futureIntegrationContracts.eventEnvelope.includes('configurationDigest'));
  assert.match(futureIntegrationContracts.resourceTracking.rule,/Unknown values are null/);
});
