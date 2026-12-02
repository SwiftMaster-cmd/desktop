// Versioned, provider-neutral development contracts. This module never executes work.
import { AppError } from './item.mjs';

const fail = (status, message) => { throw new AppError(status, message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,139}$/;
const REQUEST = /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);
const STATUSES = new Set(['proposed','approved','running','paused','verified','cancelled','blocked','completed','failed','interrupted','exhausted','pending']);
const SCOPE_FIELDS = ['projectId','title','description','intendedOutcome','currentCapabilities','requiredChanges','affectedSystems','dependencies','priority','complexity','risk','uncertainty','urgency','estimates','acceptanceCriteria','repoPath','sourceProposalId','sourceRoomId','config'];
const UPDATE_FIELDS = new Set(SCOPE_FIELDS.filter(key => key !== 'config' && key !== 'projectId'));
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const fingerprint = value => JSON.stringify(canonical(value));
const id = (value, label = 'ID') => { if (typeof value !== 'string' || !ID.test(value) || RESERVED.has(value)) fail(400, `Use a valid ${label}.`); return value; };
const text = (value, label, max = 4000, required = false) => { if (typeof value !== 'string' || value.length > max || value.includes('\0') || required && !value.trim()) fail(400, `${label} must be ${required ? 'nonempty ' : ''}text up to ${max} characters.`); return value.trim(); };
const integer = (value, label, min, max) => { if (!Number.isInteger(value) || value < min || value > max) fail(400, `${label} must be an integer from ${min} to ${max}.`); return value; };
const strings = (value, label, maxItems = 100) => { if (!Array.isArray(value) || value.length > maxItems) fail(400, `${label} must contain at most ${maxItems} entries.`); return value.map(v => text(v, label, 2000, true)); };
const absolute = value => typeof value === 'string' && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) && !/[\0\r\n]/.test(value);
const timestamp = value => { if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail(400, 'Use a valid timestamp.'); return new Date(value).toISOString(); };

function boundedJson(value, label, maxBytes = 150000) {
  let seen = new Set();
  const check = (v, depth) => {
    if (depth > 16) fail(400, `${label} is nested too deeply.`);
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return;
    if (typeof v === 'number') { if (!Number.isFinite(v)) fail(400, `${label} contains a nonfinite number.`); return; }
    if (!object(v) && !Array.isArray(v)) fail(400, `${label} must contain JSON values.`);
    if (seen.has(v)) fail(400, `${label} must not contain cycles.`);
    seen.add(v);
    if (Array.isArray(v) && v.length > 20000 || object(v) && Object.keys(v).length > 20000) fail(400, `${label} is too large.`);
    for (const [key, entry] of Object.entries(v)) { if (RESERVED.has(key)) fail(400, `${label} contains a reserved key.`); check(entry, depth + 1); }
    seen.delete(v);
  };
  check(value, 0);
  if (new TextEncoder().encode(JSON.stringify(value)).length > maxBytes) fail(413, `${label} exceeds its storage bound. No history was removed.`);
  return value;
}

export function emptyOrchestration() {
  return { schema: 1, version: 0, preferences: { speed: 2, quality: 5, resourceEfficiency: 5 }, visions: [], projects: [], objectives: [], runs: [], events: [], operations: {} };
}

function preferences(value) {
  if (!object(value) || Object.keys(value).some(key => !['speed','quality','resourceEfficiency'].includes(key))) fail(400, 'Unsupported strategy preferences.');
  return Object.fromEntries(['speed','quality','resourceEfficiency'].map(key => [key, integer(value[key], key, 1, 5)]));
}

function criteria(value) {
  if (!Array.isArray(value) || value.length > 50) fail(400, 'Use at most 50 acceptance criteria.');
  const seen = new Set();
  return value.map(criterion => {
    if (!object(criterion) || Object.keys(criterion).some(key => !['id','description','kind','command','path'].includes(key))) fail(400, 'Unsupported acceptance criterion.');
    const out = { id: id(criterion.id, 'acceptance criterion ID'), description: text(criterion.description, 'Acceptance description', 2000, true), kind: criterion.kind };
    if (seen.has(out.id)) fail(400, 'Acceptance criterion IDs must be unique.'); seen.add(out.id);
    if (!['command','file','manual'].includes(out.kind)) fail(400, 'Choose command, file or manual acceptance.');
    if (out.kind === 'command') {
      if (!Array.isArray(criterion.command) || !criterion.command.length || criterion.command.length > 40) fail(400, 'A command check needs a bounded argument array.');
      out.command = criterion.command.map(part => text(part, 'Command argument', 2000));
      if (!out.command[0]) fail(400, 'A command check needs an executable.');
      if (criterion.path !== undefined) fail(400, 'Command criteria cannot include a file path.');
    } else if (out.kind === 'file') {
      out.path = text(criterion.path, 'Acceptance file path', 2000, true);
      if (absolute(out.path) || out.path.split(/[\\/]/).some(part => part === '..') || /[\r\n]/.test(out.path)) fail(400, 'Acceptance files must stay relative to the isolated workspace.');
      if (criterion.command !== undefined) fail(400, 'File criteria cannot include a command.');
    } else if (criterion.path !== undefined || criterion.command !== undefined) fail(400, 'Manual criteria cannot execute a command or inspect a file automatically.');
    return out;
  });
}

function config(value) {
  const fields = ['sequence','maxCycles','maxStages','maxDurationMs','stageTimeoutMs','maxParallelObjectives','providerCallLimits','maxReportedCostCents'];
  if (!object(value) || Object.keys(value).some(key => !fields.includes(key))) fail(400, 'Unsupported objective configuration.');
  if (!Array.isArray(value.sequence) || value.sequence.length < 1 || value.sequence.length > 30) fail(400, 'Configure between 1 and 30 stages.');
  const sequence = value.sequence.map(stage => {
    if (!object(stage) || Object.keys(stage).some(key => !['type','agent'].includes(key)) || !['P','E','R'].includes(stage.type) || !['codex','claude'].includes(stage.agent)) fail(400, 'Every stage needs a P, E or R type and a Codex or Claude assignment.');
    return { type: stage.type, agent: stage.agent };
  });
  if (!object(value.providerCallLimits) || Object.keys(value.providerCallLimits).some(key => !['codex','claude'].includes(key))) fail(400, 'Configure separate provider call limits.');
  const out = {
    sequence,
    maxCycles: integer(value.maxCycles, 'Maximum cycles', 1, 10),
    maxStages: integer(value.maxStages, 'Maximum stages', 1, 60),
    maxDurationMs: integer(value.maxDurationMs, 'Run duration', 1000, 86400000),
    stageTimeoutMs: integer(value.stageTimeoutMs, 'Stage duration', 1000, 3600000),
    maxParallelObjectives: integer(value.maxParallelObjectives ?? 1, 'Parallel objectives', 1, 4),
    providerCallLimits: Object.fromEntries(['codex','claude'].map(agent => [agent, integer(value.providerCallLimits[agent], `${agent} call limit`, 0, 60)])),
    maxReportedCostCents: value.maxReportedCostCents ?? null,
  };
  if (out.maxReportedCostCents !== null && (typeof out.maxReportedCostCents !== 'number' || !Number.isFinite(out.maxReportedCostCents) || out.maxReportedCostCents < 0 || out.maxReportedCostCents > 1000000)) fail(400, 'Use a nonnegative reported-cost cap or null for unavailable cost telemetry.');
  if (out.stageTimeoutMs > out.maxDurationMs) fail(400, 'Stage duration cannot exceed the run allocation.');
  if (out.sequence.length > out.maxStages) fail(400, 'The sequence exceeds the stage allocation.');
  for (const agent of ['codex','claude']) if (sequence.some(stage => stage.agent === agent) && !out.providerCallLimits[agent]) fail(400, `Assign an authorized call allocation for ${agent}.`);
  return out;
}

function objectiveScope(objective) {
  return Object.fromEntries(SCOPE_FIELDS.filter(key => objective[key] !== undefined).map(key => [key, objective[key]]));
}
export function isApprovalCurrent(objective) {
  return !!objective?.approval && objective.approval.approvedBy === 'owner' && /^sha256:[a-f0-9]{64}$/.test(objective.approval.scopeHash ?? '') && Number.isFinite(Date.parse(objective.approval.approvedAt)) && objective.approval.planVersion === objective.planVersion && objective.approval.scopeSnapshot === fingerprint(objectiveScope(objective));
}
async function sha256(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return 'sha256:' + [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function validateObjective(value) {
  if (!object(value)) fail(400, 'An objective must be an object.');
  if (!Array.isArray(value.dependencies ?? [])) fail(400, 'Objective dependencies must be an array.');
  const out = {
    projectId: id(value.projectId, 'project ID'), title: text(value.title, 'Objective title', 160, true),
    description: text(value.description ?? '', 'Objective description', 8000),
    intendedOutcome: text(value.intendedOutcome ?? value.description ?? '', 'Intended outcome', 8000, true),
    currentCapabilities: strings(value.currentCapabilities ?? [], 'Current capabilities'),
    requiredChanges: strings(value.requiredChanges ?? [], 'Required changes'),
    affectedSystems: strings(value.affectedSystems ?? [], 'Affected systems'),
    dependencies: (value.dependencies ?? []).map(dependency => id(dependency, 'dependency ID')),
    ...Object.fromEntries(['priority','complexity','risk','uncertainty','urgency'].map(key => [key, integer(value[key] ?? 3, key, 1, 5)])),
    estimates: boundedJson(value.estimates ?? { estimatedTokens: null, estimatedDurationMs: null, estimatedCostCents: null, basis: 'Not estimated yet.' }, 'Objective estimates', 12000),
    acceptanceCriteria: criteria(value.acceptanceCriteria ?? []), repoPath: text(value.repoPath ?? '', 'Repository path', 2000),
    config: value.config === null || value.config === undefined ? null : config(value.config),
  };
  if (!Array.isArray(value.dependencies ?? []) || out.dependencies.length > 100 || new Set(out.dependencies).size !== out.dependencies.length) fail(400, 'Use at most 100 distinct dependencies.');
  if (out.repoPath && !absolute(out.repoPath)) fail(400, 'Use an absolute repository path.');
  for (const key of ['sourceProposalId','sourceRoomId']) if (value[key] !== undefined && value[key] !== null) out[key] = id(value[key], key);
  return out;
}

function graph(state) {
  const visions = new Set(state.visions.map(vision => id(vision.id, 'vision ID'))), projects = new Set(state.projects.map(project => id(project.id, 'project ID'))), objectives = new Map(state.objectives.map(objective => [id(objective.id, 'objective ID'), objective]));
  if (visions.size !== state.visions.length || projects.size !== state.projects.length || objectives.size !== state.objectives.length) fail(400, 'Hierarchy IDs must be unique.');
  const allIds = [...visions, ...projects, ...objectives.keys()];
  if (new Set(allIds).size !== allIds.length) fail(400, 'Hierarchy IDs cannot overlap across entity types.');
  for (const project of state.projects) if (!visions.has(project.visionId)) fail(400, 'Choose an existing parent vision.');
  for (const objective of state.objectives) {
    if (!projects.has(objective.projectId)) fail(400, 'Choose an existing parent project.');
    for (const dependency of objective.dependencies ?? []) if (!objectives.has(dependency)) fail(400, 'Choose an existing dependency objective.');
  }
  const visiting = new Set(), visited = new Set();
  function visit(key) {
    if (visiting.has(key)) fail(400, 'Objective dependencies cannot form a cycle.');
    if (visited.has(key)) return;
    visiting.add(key); for (const dependency of objectives.get(key).dependencies ?? []) visit(dependency); visiting.delete(key); visited.add(key);
  }
  for (const key of objectives.keys()) visit(key);
  return state;
}

export function validateStageResult(result) {
  const fields = ['workPerformed','discoveries','decisions','changes','tests','unresolvedIssues','resources','recommendedNextAction'];
  if (!object(result) || Object.keys(result).some(key => !fields.includes(key)) || fields.some(key => !own(result, key))) fail(400, 'A stage must return all structured result fields.');
  text(result.workPerformed, 'Work performed', 16000, true); text(result.recommendedNextAction, 'Recommended next action', 4000, true);
  for (const key of ['discoveries','decisions','changes','tests','unresolvedIssues']) {
    if (!Array.isArray(result[key]) || result[key].length > 100) fail(400, `Stage ${key} must be a bounded list.`);
    boundedJson(result[key], `Stage ${key}`, 30000);
  }
  if (!object(result.resources) || Object.keys(result.resources).some(key => !['measured','estimated'].includes(key)) || !own(result.resources, 'measured') || !own(result.resources, 'estimated')) fail(400, 'Stage resources must distinguish measured and estimated consumption.');
  for (const key of ['measured','estimated']) {
    const value = result.resources[key];
    if (value !== null && !object(value)) fail(400, `Stage ${key} resources must be an object or null.`);
    if (value !== null) {
      boundedJson(value, `Stage ${key} resources`, 12000);
      for (const entry of Object.values(value)) if (typeof entry === 'number' && entry < 0) fail(400, 'Resource measurements and estimates cannot be negative.');
    }
  }
  boundedJson(result, 'Stage result');
  return result;
}

export function validateOrchestrationSnapshot(state) {
  if (!object(state) || state.schema !== 1 || !Number.isInteger(state.version) || state.version < 0) fail(400, 'Unsupported orchestration snapshot.');
  for (const key of ['visions','projects','objectives','runs','events']) if (!Array.isArray(state[key])) fail(400, `Orchestration ${key} must be an array.`);
  if (!object(state.operations)) fail(400, 'Orchestration operation receipts must be an object.');
  if (state.visions.length > 100 || state.projects.length > 500 || state.objectives.length > 1000 || state.runs.length > 1000 || state.events.length > 20000 || Object.keys(state.operations).length > 10000) fail(413, 'Orchestration archive capacity reached. No history was removed.');
  preferences(state.preferences);
  for (const vision of state.visions) { if (!object(vision)) fail(400, 'A vision must be an object.'); id(vision.id); text(vision.title, 'Vision title', 160, true); text(vision.description ?? '', 'Vision description', 8000); }
  for (const project of state.projects) { if (!object(project)) fail(400, 'A project must be an object.'); id(project.id); id(project.visionId); text(project.title, 'Project title', 160, true); text(project.description ?? '', 'Project description', 8000); }
  for (const objective of state.objectives) {
    validateObjective(objective); integer(objective.planVersion, 'Objective plan version', 1, Number.MAX_SAFE_INTEGER);
    if (!STATUSES.has(objective.status)) fail(400, 'Unsupported objective status.');
    if (objective.approval !== null && objective.approval !== undefined && (!object(objective.approval) || !isApprovalCurrent(objective))) fail(400, 'Objective approval does not match its current scope.');
  }
  const objectives = new Set(state.objectives.map(item => item.id)), runIds = new Set();
  for (const run of state.runs) { if (!object(run)) fail(400, 'Run evidence must be an object.'); id(run.id, 'run ID'); if (runIds.has(run.id)) fail(400, 'Run IDs must be unique.'); runIds.add(run.id); if (!objectives.has(run.objectiveId)) fail(400, 'Run evidence needs an existing objective.'); boundedJson(run, 'Run evidence', 500000); }
  graph(state); boundedJson(state, 'Orchestration archive', 6000000);
  return state;
}

function changed(objective, values, at) {
  Object.assign(objective, values, { planVersion: objective.planVersion + 1, approval: null, status: 'proposed', implementationStatus: 'pending', verificationStatus: 'pending', updatedAt: at });
}

/** Owner proposals/approvals and worker evidence have distinct authorities. No action launches code. */
export async function mutateOrchestration(state, command, { actor = 'owner', now = new Date().toISOString() } = {}) {
  validateOrchestrationSnapshot(state);
  if (!object(command) || typeof command.action !== 'string' || !REQUEST.test(command.requestId ?? '') || RESERVED.has(command.requestId)) fail(400, 'Supply a stable request ID and an orchestration action.');
  const requestFingerprint = fingerprint({ command, actor });
  const prior = own(state.operations, command.requestId) ? state.operations[command.requestId] : null;
  if (prior) { if (prior.fingerprint !== requestFingerprint) fail(409, 'This request ID was used for different work.'); return { state, result: structuredClone(prior.result), replayed: true }; }
  if (command.expectedVersion !== state.version) fail(409, 'The project changed. Read its latest version before updating.');
  if (!['owner','worker'].includes(actor)) fail(403, 'Unknown orchestration actor.');
  if (command.action === 'recordRun' ? actor !== 'worker' : actor !== 'owner') fail(403, 'Only the owner can propose, configure or approve objectives; workers can only record run evidence.');
  const schemas = {
    createVision: ['title','description'], createProject: ['visionId','title','description'],
    proposeObjective: SCOPE_FIELDS.filter(key => key !== 'config'), updateObjective: ['id','changes'], configureObjective: ['id','config'],
    setPreferences: ['preferences'], approveObjective: ['id'], recordRun: ['run'],
  };
  const allowed = schemas[command.action];
  if (!allowed) fail(404, 'Unknown orchestration action.');
  if (Object.keys(command).some(key => !['action','expectedVersion','requestId',...allowed].includes(key))) fail(400, 'Unsupported orchestration command fields.');
  const next = structuredClone(state), at = timestamp(now);
  const objectiveFor = key => { id(key, 'objective ID'); const objective = next.objectives.find(item => item.id === key); if (!objective) fail(404, 'Objective not found.'); return objective; };
  let result;
  if (command.action === 'createVision') {
    result = { id: 'vision_' + crypto.randomUUID(), title: text(command.title, 'Vision title', 160, true), description: text(command.description ?? '', 'Vision description', 8000), status: 'discussion', createdAt: at, updatedAt: at };
    next.visions.push(result);
  } else if (command.action === 'createProject') {
    id(command.visionId, 'vision ID'); if (!next.visions.some(item => item.id === command.visionId)) fail(404, 'Vision not found.');
    result = { id: 'project_' + crypto.randomUUID(), visionId: command.visionId, title: text(command.title, 'Project title', 160, true), description: text(command.description ?? '', 'Project description', 8000), status: 'proposed', createdAt: at, updatedAt: at };
    next.projects.push(result);
  } else if (command.action === 'proposeObjective') {
    result = { id: 'objective_' + crypto.randomUUID(), ...validateObjective(command), planVersion: 1, status: 'proposed', implementationStatus: 'pending', verificationStatus: 'pending', approval: null, createdAt: at, updatedAt: at };
    next.objectives.push(result);
  } else if (command.action === 'updateObjective') {
    result = objectiveFor(command.id);
    if (!object(command.changes) || !Object.keys(command.changes).length || Object.keys(command.changes).some(key => !UPDATE_FIELDS.has(key))) fail(400, 'Unsupported objective edits.');
    const values = validateObjective({ ...result, ...command.changes });
    changed(result, values, at);
  } else if (command.action === 'configureObjective') {
    result = objectiveFor(command.id); changed(result, { config: config(command.config) }, at);
  } else if (command.action === 'setPreferences') {
    next.preferences = preferences(command.preferences); result = next.preferences;
    // Preferences affect future strategy; they never enlarge an already approved allocation.
  } else if (command.action === 'approveObjective') {
    result = objectiveFor(command.id);
    if (!result.config || !result.acceptanceCriteria.length || !absolute(result.repoPath)) fail(400, 'Configure a repository, explicit acceptance criteria and bounded stages before approving.');
    const scopeSnapshot = fingerprint(objectiveScope(result));
    result.approval = { planVersion: result.planVersion, scopeHash: await sha256(scopeSnapshot), scopeSnapshot, approvedAt: at, approvedBy: 'owner' };
    result.status = 'approved'; result.updatedAt = at;
  } else if (command.action === 'recordRun') {
    const run = structuredClone(command.run); boundedJson(run, 'Run evidence', 500000);
    if (!object(run)) fail(400, 'Run evidence must be an object.'); id(run.id, 'run ID'); objectiveFor(run.objectiveId);
    if (own(run, 'approval') || own(run, 'preferences')) fail(400, 'Run evidence cannot change approval or strategy policy.');
    const index = next.runs.findIndex(item => item.id === run.id);
    if (index >= 0 && next.runs[index].objectiveId !== run.objectiveId) fail(409, 'A run cannot move to another objective.');
    if (index >= 0) next.runs[index] = run; else next.runs.push(run);
    result = run;
  }
  next.version++;
  next.events.push({ sequence: next.events.length + 1, id: crypto.randomUUID(), at, type: command.action, actor, stateVersion: next.version, entityId: result?.id ?? null, requestId: command.requestId });
  next.operations[command.requestId] = { fingerprint: requestFingerprint, stateVersion: next.version, result: structuredClone(result) };
  validateOrchestrationSnapshot(next);
  return { state: next, result: structuredClone(result), replayed: false };
}
