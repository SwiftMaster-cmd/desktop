// Deterministic recommendations. This module never starts work, grants approval,
// changes the configured allocation, or substitutes model claims for verification.
export const strategyVersion = 1;
export const defaultStrategyPreferences = Object.freeze({ speed: 2, quality: 5, resourceEfficiency: 5 });
const AGENTS = ['codex', 'claude'];
const score = (value, fallback = 3) => Number.isInteger(value) && value >= 1 && value <= 5 ? value : fallback;
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const positive = (value, fallback) => number(value) !== null && value > 0 ? value : fallback;
const median = values => { const sorted = values.filter(value => number(value) !== null).sort((a, b) => a - b); if (!sorted.length) return null; const mid = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2; };
const preferencesOf = value => Object.fromEntries(Object.entries(defaultStrategyPreferences).map(([key, fallback]) => [key, score(value?.[key], fallback)]));
const resultOf = stage => stage?.result ?? stage ?? {};
const typeOf = stage => stage?.type ?? stage?.stage?.type;
const agentOf = stage => stage?.agent ?? stage?.stage?.agent;
const measuredOf = stage => stage?.measured ?? stage?.usage ?? resultOf(stage).resources?.measured ?? {};

function allowanceFor(allowances, agent) {
  const input = allowances?.[agent] ?? {};
  return {
    agent,
    available: typeof input.available === 'boolean' ? input.available : null,
    remainingCalls: number(input.remainingCalls),
    remainingTokens: number(input.remainingTokens),
    remainingCostCents: number(input.remainingCostCents ?? input.costRemainingCents),
    resetAt: typeof input.resetAt === 'string' ? input.resetAt : null,
    source: typeof input.source === 'string' ? input.source : 'not-exposed',
  };
}
const usable = allowance => allowance.available !== false && allowance.remainingCalls !== 0 && allowance.remainingTokens !== 0 && allowance.remainingCostCents !== 0;
function dependenciesOf(objective) {
  if (objective.dependenciesSatisfied === false) return 'blocked';
  if (objective.dependenciesSatisfied === true || !(objective.dependencies?.length)) return 'satisfied';
  const detailed = objective.dependencies.filter(value => value && typeof value === 'object');
  if (detailed.some(value => !['completed', 'verified', 'done'].includes(value.status))) return 'blocked';
  return detailed.length === objective.dependencies.length ? 'satisfied' : 'unknown';
}
function verifiedStage(stage) {
  return stage?.verification?.status === 'passed' && stage.verification.verified === true;
}
function suitability(objective, agent, type, history) {
  const configured = objective.agentSuitability?.[agent]?.[type] ?? objective.agentSuitability?.[type]?.[agent];
  let total = score(configured, 3);
  // Historical correctness is included only when an independent check produced it.
  for (const stage of history.filter(item => agentOf(item) === agent && typeOf(item) === type).slice(-10)) {
    if (verifiedStage(stage)) total += 0.2;
    else if (stage?.verification?.verified === true && stage.verification.status === 'failed') total -= 0.3;
  }
  return total;
}
function chooseAgent(objective, type, providers, history, previousAgent, preferences) {
  const options = providers.filter(usable);
  if (!options.length) return AGENTS.includes(previousAgent) ? previousAgent : 'codex';
  const consumption = agent => {
    const matching = history.filter(item => agentOf(item) === agent && typeOf(item) === type && item.status === 'completed');
    return {
      cost: median(matching.map(item => measuredOf(item).costCents)),
      tokens: median(matching.map(item => { const m = measuredOf(item); return number(m.inputTokens) === null || number(m.outputTokens) === null ? null : m.inputTokens + m.outputTokens; })),
      duration: median(matching.map(item => measuredOf(item).elapsedMs ?? measuredOf(item).durationMs)),
    };
  };
  const observed = Object.fromEntries(options.map(option => [option.agent, consumption(option.agent)]));
  const comparable = field => options.length > 1 && options.every(option => observed[option.agent][field] !== null);
  const consumptionField = comparable('cost') ? 'cost' : comparable('tokens') ? 'tokens' : null;
  const saving = (agent, field) => {
    if (!field) return 0;
    const values = options.map(option => observed[option.agent][field]), high = Math.max(...values), low = Math.min(...values);
    return high === low ? 0 : (high - observed[agent][field]) / (high - low);
  };
  return options.map(provider => ({
    agent: provider.agent,
    score: suitability(objective, provider.agent, type, history) + (type === 'R' && provider.agent !== previousAgent ? 0.5 : 0)
      + saving(provider.agent, consumptionField) * preferences.resourceEfficiency * 0.07
      + saving(provider.agent, comparable('duration') ? 'duration' : null) * preferences.speed * 0.03,
  })).sort((a, b) => b.score - a.score || AGENTS.indexOf(a.agent) - AGENTS.indexOf(b.agent))[0].agent;
}
function estimate(objective, sequence, history) {
  const supplied = objective.estimates ?? {};
  const known = history.filter(stage => stage.status === 'completed' && sequence.some(entry => entry.type === typeOf(stage) && entry.agent === agentOf(stage)));
  const durations = known.map(stage => measuredOf(stage).elapsedMs ?? measuredOf(stage).durationMs);
  const tokenHistory = known.map(stage => {
    const measured = measuredOf(stage), input = number(measured.inputTokens), output = number(measured.outputTokens);
    return input === null || output === null ? null : input + output;
  });
  const duration = number(supplied.estimatedDurationMs ?? supplied.durationMs);
  const tokens = number(supplied.estimatedTokens);
  const cents = number(supplied.estimatedCostCents);
  const priorDuration = median(durations), priorTokens = median(tokenHistory);
  return {
    estimatedDurationMs: duration ?? (priorDuration === null ? sequence.length * (2 + score(objective.complexity)) * 60_000 : Math.round(priorDuration * sequence.length)),
    estimatedTokens: tokens ?? (priorTokens === null ? null : Math.ceil(priorTokens * sequence.length)),
    // A subscription allowance is not an API price. Unexposed cost stays unknown.
    estimatedCostCents: cents,
    basis: duration !== null || tokens !== null || cents !== null ? 'owner-supplied estimates; unspecified fields use measured history or a duration heuristic' : priorDuration !== null || priorTokens !== null ? 'observed native stage history; future consumption remains an estimate' : 'complexity-based duration heuristic; token and cost estimates are unavailable',
    classification: 'estimate',
  };
}

export function recommendStrategy(objective = {}, { preferences, allowances = {}, history = [] } = {}) {
  const prefs = preferencesOf(preferences), complexity = score(objective.complexity), uncertainty = score(objective.uncertainty), risk = score(objective.risk), urgency = score(objective.urgency, 2);
  const providers = AGENTS.map(agent => allowanceFor(allowances, agent)), dependencies = dependenciesOf(objective);
  const rationale = ['Reuse inspected capabilities and deterministic checks before another model call.'];
  let planning = uncertainty >= 4 ? 2 : uncertainty >= 2 || complexity >= 3 || risk >= 3 ? 1 : 0;
  if (uncertainty === 5 && complexity === 5 && prefs.resourceEfficiency < 4) planning = 3;
  const executing = complexity >= 4 ? 2 : 1;
  const reviewing = prefs.quality >= 4 || risk >= 3 || objective.independentReviewRequired === true ? 1 : 0;
  if (prefs.resourceEfficiency >= 4) rationale.push('Prefer a small bounded allocation; add work only when stage evidence justifies it.');
  rationale.push(planning ? `${planning} planning stage${planning === 1 ? '' : 's'} address uncertainty ${uncertainty}/5 and complexity ${complexity}/5.` : 'The solution is sufficiently understood to begin with execution.');
  rationale.push(reviewing ? 'Independent review is retained for the quality preference or consequence level.' : 'Owner-approved acceptance checks remain mandatory even without an extra model review.');
  const sequence = [];
  for (const type of [...Array(planning).fill('P'), ...Array(executing).fill('E'), ...Array(reviewing).fill('R')]) {
    sequence.push({ type, agent: chooseAgent(objective, type, providers, history, sequence.at(-1)?.agent, prefs) });
  }
  const available = providers.filter(usable);
  const calls = Object.fromEntries(AGENTS.map(agent => [agent, sequence.filter(stage => stage.agent === agent).length]));
  const insufficient = providers.some(provider => provider.remainingCalls !== null && calls[provider.agent] > provider.remainingCalls);
  const config = objective.config ?? {}, maxCycles = Math.min(positive(config.maxCycles, 10), risk >= 4 || uncertainty >= 4 || complexity >= 4 ? 2 : 1);
  const allocationInsufficient = number(config.maxStages) !== null && config.maxStages < sequence.length;
  const dependencyReason = dependencies === 'blocked' ? 'Prerequisites are not verified; execution must wait.' : dependencies === 'unknown' ? 'Dependency completion must be checked before scheduling.' : null;
  if (dependencyReason) rationale.push(dependencyReason);
  if (!available.length) rationale.push('No participating provider currently has a usable reported allowance.');
  if (providers.some(provider => provider.available === null || provider.remainingCalls === null)) rationale.push('Unexposed provider availability and allowances remain unknown; the local approved call allocation is a separate limit.');
  if (allocationInsufficient) rationale.push('The current allocation cannot hold the recommended correctness and review stages. Request a revised approval; do not remove mandatory checks.');
  return {
    version: strategyVersion,
    sequence,
    maxCycles,
    parallel: dependencies === 'satisfied' && risk <= 3 && (urgency >= 4 || prefs.speed >= 4) && config.maxParallelObjectives !== 1,
    estimates: estimate(objective, sequence, history),
    verificationRequirements: [
      'Run every owner-approved acceptance criterion against the resulting worktree.',
      'Keep failed, unavailable and manual checks distinct from verified passes.',
      ...(reviewing ? ['Use a fresh independent review session; include implementation evidence and unresolved issues.'] : []),
      ...(risk >= 4 ? ['Review security, authorization, privacy and rollback behavior before reconciliation.'] : []),
    ],
    stopConditions: ['All acceptance criteria independently verified', 'Approved stage/cycle/time/provider allocation exhausted', 'Provider allowance unavailable or required cost telemetry missing', 'No material progress or an unresolved correctness/security blocker', 'Owner pause or cancellation'],
    rationale,
    resourceState: {
      status: !available.length ? 'paused' : insufficient ? 'insufficient' : allocationInsufficient ? 'allocation-insufficient' : providers.every(provider => provider.available === true && provider.remainingCalls !== null) ? 'reported' : 'unknown',
      dependencies, providers,
      localCallLimits: { codex: number(config.providerCallLimits?.codex), claude: number(config.providerCallLimits?.claude) },
      estimatesAreMeasured: false,
    },
  };
}

function verifiedAcceptance(acceptance) {
  if (acceptance?.status !== 'passed') return false;
  if (acceptance.verified === true) return true;
  return Array.isArray(acceptance.checks) && acceptance.checks.length > 0 && acceptance.checks.every(check =>
    (check.passed === true || check.status === 'passed') && (check.verified === true || ['engine', 'owner', 'command', 'filesystem'].includes(check.source) || Number.isInteger(check.exitCode) && check.exitCode === 0));
}
function failedAcceptance(acceptance) {
  return acceptance?.status === 'failed' || acceptance?.checks?.some(check => check.passed === false || check.status === 'failed');
}
function nextStage(objective, run) {
  const sequence = objective.config?.sequence ?? [];
  const index = number(run.nextStageIndex ?? run.stageIndex);
  return index === null ? null : sequence[index % Math.max(1, sequence.length)] ?? null;
}
const decision = (action, reason, extra = {}) => ({ version: strategyVersion, action, reason, expandsAllocation: false, ...extra });

export function reassessStrategy(objective = {}, { stage, run = {}, acceptance = {}, allowances = {}, history = [], preferences } = {}) {
  const config = objective.config ?? {}, stages = run.stages ?? history, consumption = run.consumption ?? run.usage ?? {};
  if (run.status === 'cancelled' || run.controlRequested === 'cancel') return decision('stop', 'The owner cancelled this allocation.');
  if (verifiedAcceptance(acceptance) && !failedAcceptance(acceptance)) return decision('complete', 'Every acceptance criterion has independent verification evidence; unused cycles are not required.');
  if (run.controlRequested === 'pause' || run.status === 'paused') return decision('stop', 'The owner paused this allocation; resume requires an explicit owner action.');
  if (dependenciesOf(objective) === 'blocked') return decision('stop', 'A required dependency is not verified.');
  const elapsed = number(consumption.elapsedMs ?? run.elapsedMs), totalCost = number(consumption.measuredCostCents ?? consumption.costCents);
  const finishedCycles = Array.isArray(run.cycles) ? run.cycles.filter(cycle => ['completed', 'exhausted'].includes(cycle.status)).length : number(run.completedCycles) ?? 0;
  const exhausted = run.allocationExhausted === true || number(config.maxStages) !== null && stages.length >= config.maxStages || number(config.maxDurationMs) !== null && elapsed !== null && elapsed >= config.maxDurationMs || number(config.maxCycles) !== null && (finishedCycles >= config.maxCycles || number(run.cycle) !== null && run.cycle > config.maxCycles);
  if (exhausted) return decision('stop', 'The approved stage, cycle or time allocation is exhausted; unfinished criteria require a new allocation.', { acceptanceComplete: false });
  if (number(config.maxReportedCostCents) !== null) {
    if (totalCost !== null && totalCost >= config.maxReportedCostCents) return decision('pause-resources', 'The approved reported-cost limit has been reached.');
    if (stages.length && totalCost === null) return decision('pause-resources', 'The configured cost limit cannot be assessed because the provider did not expose cost telemetry.');
  }
  const next = nextStage(objective, run), providers = AGENTS.map(agent => allowanceFor(allowances, agent));
  const limited = agent => {
    const provider = providers.find(entry => entry.agent === agent), localLimit = number(config.providerCallLimits?.[agent]);
    const calls = number(consumption.providerCalls?.[agent]) ?? stages.filter(entry => agentOf(entry) === agent && entry.status !== 'queued').length;
    return !usable(provider) || localLimit !== null && calls >= localLimit;
  };
  if (next && limited(next.agent)) return decision('pause-resources', `The next ${next.agent} stage has no remaining reported or owner-approved call allocation.`);
  if (!providers.some(usable)) return decision('pause-resources', 'Neither provider has a usable reported allowance.');
  const recent = stages.filter(entry => ['completed', 'failed'].includes(entry.status)).slice(-2);
  if (recent.length === 2 && recent.every(entry => entry.progress === false)) return decision('stop', 'Two completed assessments reported no material progress; repeating the allocation has low expected value.');
  const result = resultOf(stage), issues = result.unresolvedIssues ?? [];
  if (issues.some(issue => typeof issue === 'object' && ['security', 'authorization', 'privacy', 'correctness'].includes(issue.kind) && issue.blocking === true)) return decision('plan', 'A mandatory correctness or security blocker needs investigation before further execution.', { requiresApproval: !config.sequence?.some(entry => entry.type === 'P') });
  if (stage?.status === 'failed') {
    const alternative = providers.find(provider => provider.agent !== agentOf(stage) && usable(provider));
    return alternative ? decision('change-agent', 'The stage failed; a fresh participant may resolve it without repeating the same approach.', { recommendedAgent: alternative.agent, requiresApproval: next?.agent !== alternative.agent }) : decision('plan', 'The stage failed and needs a revised plan before another attempt.', { requiresApproval: next?.type !== 'P' });
  }
  const emptyExecutions = recent.length === 2 && recent.every(entry => typeOf(entry) === 'E' && !(resultOf(entry).changes?.length));
  if (emptyExecutions && failedAcceptance(acceptance)) return decision(score(objective.complexity) >= 4 ? 'decompose' : 'plan', 'Two execution stages produced no changes while acceptance still fails; further repetition is unlikely to help.', { requiresApproval: true });
  if (issues.length && score(objective.uncertainty) >= 4 && score(objective.complexity) >= 4) return decision('decompose', 'High uncertainty and unresolved implementation issues justify smaller independently verifiable objectives.', { requiresApproval: true });
  if (/\b(decompose)\b/i.test(result.recommendedNextAction ?? '')) return decision('decompose', 'The stage evidence recommends decomposition; creating or approving smaller objectives remains an owner decision.', { requiresApproval: true });
  if (/\b(plan|planning)\b/i.test(result.recommendedNextAction ?? '') && next?.type !== 'P') return decision('plan', 'The stage identified missing design information; a planning stage is recommended before more edits.', { requiresApproval: true });
  if (acceptance.status === 'passed' && !verifiedAcceptance(acceptance)) return decision('continue', 'Acceptance was reported passed without independent verification; execute the approved checks before completion.');
  const recommendation = recommendStrategy(objective, { preferences, allowances, history });
  return decision('continue', failedAcceptance(acceptance) ? 'Acceptance checks still fail; continue only with the next stage inside the approved allocation.' : 'Acceptance is not yet verified; the next configured stage may add useful evidence.', { estimates: recommendation.estimates });
}

export const futureIntegrationContracts = Object.freeze({
  version: 1,
  eventEnvelope: ['eventId', 'sequence', 'objectiveId', 'runId', 'stageId', 'type', 'at', 'source', 'planVersion', 'configurationDigest', 'evidenceReferences'],
  resourceTracking: { consumes: ['stage-started', 'provider-usage', 'stage-finished'], measured: ['elapsedMs', 'inputTokens', 'outputTokens', 'costCents'], rule: 'Unknown values are null; retain provider/source and receipt provenance. Estimates never become measured consumption.' },
  resourceManagement: { beforeStage: 'reserveWithinApprovedAllocation', afterStage: 'settleMeasuredOrUnknown', rule: 'No automatic spending, allowance expansion, credential changes or permission elevation.' },
  overnightLearning: { consumes: ['verified-objective', 'reconciled-run', 'failed-stage', 'strategy-reassessment'], produces: 'versioned historical performance evidence', rule: 'Read-only learning cannot approve execution or alter canonical history.' },
  developmentDiscernment: { consumes: ['objective-proposed', 'stage-finished', 'acceptance-verified'], produces: 'versioned priority and expected-value recommendation', rule: 'Discussion, recommendation, proposal and execution authorization remain distinct.' },
  optimization: { consumes: ['strategy-reassessment', 'provider-usage', 'acceptance-verified'], produces: 'bounded strategy recommendation with rationale', rule: 'Mandatory correctness, security and verification requirements cannot be weakened.' },
});
