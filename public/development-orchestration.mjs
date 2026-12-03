const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text ?? '');
  if (cls) node.className = cls;
  return node;
};
const rows = value => Array.isArray(value) ? value : Object.values(value || {});
const pretty = value => String(value || 'unknown').replaceAll('_', ' ').replaceAll('-', ' ').replace(/^./, c => c.toUpperCase());
const agentName = value => value === 'codex' ? 'Codex' : value === 'claude' ? 'Claude' : pretty(value);
const stageName = value => ({ P: 'Plan', E: 'Execute', R: 'Review' }[value] || pretty(value));
const date = value => value ? new Date(value).toLocaleString() : 'Not recorded';
const lines = value => String(value || '').split('\n').map(line => line.trim()).filter(Boolean);
const stringList = value => Array.isArray(value) ? value.join('\n') : value || '';
const defaultSequence = [{ type: 'P', agent: 'codex' }, { type: 'E', agent: 'claude' }, { type: 'R', agent: 'codex' }];
const runPaused = run => ['paused', 'interrupted', 'exhausted'].includes(run.status);
const runActive = run => ['queued', 'running', 'starting', 'pausing', 'paused', 'interrupted', 'waiting', 'awaiting-review', 'awaiting_review'].includes(run.status);

export function parseOrchestrationSequence(value) {
  const sequence = String(value || '').split(/\n|,|→|->/).map(part => part.trim()).filter(Boolean).map(part => {
    const match = part.match(/^([PER])\d*\s*:\s*(codex|claude)$/i);
    if (!match) throw Error('Use one stage per line, such as P:codex, E:claude, or R:codex.');
    return { type: match[1].toUpperCase(), agent: match[2].toLowerCase() };
  });
  if (!sequence.length || sequence.length > 60 || !sequence.some(stage => stage.type === 'E')) throw Error('Include an Execute stage in a sequence of at most 60 stages.');
  return sequence;
}

export async function orchestrationRequest(path, { body, signal } = {}) {
  const response = await fetch('/local/orchestration' + path, {
    method: body ? 'POST' : 'GET', cache: 'no-store', signal,
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  let value;
  try { value = await response.json(); } catch { throw Error('Open Development through your laptop’s private address to use coordinated runs.'); }
  if (!response.ok) throw Object.assign(Error(typeof value.error === 'string' ? value.error : value.error?.message || 'The laptop could not complete this request.'), { status: response.status });
  return value;
}

export function mountDevelopmentOrchestration({ root, api, toast = () => {}, request = orchestrationRequest, pollMs = 5000 }) {
  let active = false, epoch = 0, snapshot = null, selected = null, busy = false, loading = false, timer = null, editOpen = false;
  let dialogEpoch = 0, historySequence = 0, jumpToInspector = false;
  const sourceId = 'local-desktop';
  let archiveSubmission = null, archiveBusy = false;
  const pending = new Map();
  const head = el('header', undefined, 'dev-review-heading'), heading = el('div');
  heading.append(el('h2', 'Coordinated development'), el('p', 'Plan, execute, and review with Codex and Claude.', 'muted'));
  const refresh = button('Refresh run state', () => load()); head.append(heading, refresh);
  const status = el('p', 'Connect to your laptop to inspect coordinated work.', 'muted'); status.setAttribute('role', 'status');
  const body = el('div'), dialog = el('dialog', undefined, 'foundation-dialog dev-dialog');
  dialog.setAttribute('aria-label', 'Coordinated development settings');
  const style = el('style'); style.textContent = '.dev-orchestration .dev-receipt-facts{display:grid;grid-template-columns:minmax(7rem,1fr) minmax(0,2fr);gap:.5rem 1rem}.dev-orchestration dd{margin:0;overflow-wrap:anywhere}.dev-orchestration code,.dev-orchestration pre{white-space:pre-wrap;overflow-wrap:anywhere}.dev-orchestration .dev-dialog{max-width:min(48rem,calc(100vw - 2rem))}.dev-orchestration fieldset{border:1px solid var(--line,#6665);border-radius:.75rem;margin:1rem 0;padding:1rem}.dev-orchestration .organizer-field{display:grid;gap:.4rem;margin:.8rem 0}.dev-orchestration input,.dev-orchestration textarea,.dev-orchestration select{max-width:100%;min-width:0}.dev-orchestration .dev-branch{margin-block:.5rem}@media(max-width:600px){.dev-orchestration .dev-layout{grid-template-columns:1fr}.dev-orchestration .dev-actions{flex-wrap:wrap}.dev-orchestration .dev-receipt-facts{grid-template-columns:1fr}.dev-orchestration dd{margin-bottom:.5rem}}';
  root.classList.add('dev-panel', 'dev-orchestration'); root.append(style, head, status, body, dialog);

  function button(text, fn, primary = false) {
    const node = el('button', text, 'button ' + (primary ? 'primary' : 'secondary'));
    node.type = 'button'; node.onclick = fn; return node;
  }
  function actions(...children) { const node = el('div', undefined, 'dev-actions'); node.append(...children); return node; }
  function fact(parent, label, value) { parent.append(el('dt', label), el('dd', value ?? 'Unknown')); }
  function facts(values) { const node = el('dl', undefined, 'dev-receipt-facts'); for (const [label, value] of values) fact(node, label, value); return node; }
  function list(parent, title, values) {
    const entries = rows(values); if (!entries.length) return;
    parent.append(el('h4', title)); const node = el('ul', undefined, 'dev-check-list');
    for (const value of entries) node.append(el('li', typeof value === 'string' ? value : value.description || value.title || value.id));
    parent.append(node);
  }
  function detail(title, ...children) { const node = el('details', undefined, 'dev-evidence-detail'); node.append(el('summary', title), ...children); return node; }
  function textField(form, fields, name, label, value = '', { type = 'text', required = false, min, max, step } = {}) {
    const wrapper = el('label', label, 'organizer-field'), input = el(type === 'textarea' ? 'textarea' : 'input');
    if (type === 'textarea') input.rows = 3; else input.type = type;
    input.value = String(value ?? ''); input.required = required; input.setAttribute('aria-label', label);
    if (min !== undefined) input.min = String(min); if (max !== undefined) input.max = String(max); if (step !== undefined) input.step = String(step);
    if (type !== 'number') input.maxLength = name === 'title' ? 200 : 12000;
    wrapper.append(input); form.append(wrapper); fields[name] = input; return input;
  }
  function selectField(form, fields, name, label, values, value) {
    const wrapper = el('label', label, 'organizer-field'), input = el('select'); input.setAttribute('aria-label', label);
    for (const [id, title] of values) { const option = el('option', title); option.value = id; input.append(option); }
    input.value = value ?? values[0]?.[0] ?? ''; wrapper.append(input); form.append(wrapper); fields[name] = input; return input;
  }
  function openEditor(title, build, submit) {
    dialogEpoch++; const generation = epoch, editor = dialogEpoch;
    editOpen = true; dialog.replaceChildren();
    const header = el('div', undefined, 'dialog-header'); header.append(el('h2', title), button('Close', () => dialog.close()));
    const form = el('form'), fields = {}, error = el('p', '', 'form-error'); error.setAttribute('role', 'alert');
    build(form, fields);
    const save = el('button', 'Save', 'button primary'); save.type = 'submit'; form.append(error, save); dialog.append(header, form); dialog.showModal();
    form.onsubmit = async event => {
      event.preventDefault(); if (busy || generation !== epoch || editor !== dialogEpoch) return;
      save.disabled = true; error.textContent = '';
      try { await submit(fields); if (generation === epoch && editor === dialogEpoch) { dialog.close(); render(); } }
      catch (failure) { if (generation === epoch && editor === dialogEpoch) error.textContent = failure.message; }
      finally { save.disabled = false; }
    };
  }
  dialog.addEventListener('close', () => { editOpen = false; if (active && snapshot) render(); });

  async function load({ force = false } = {}) {
    if (loading || !active) return;
    loading = true; const generation = epoch;
    try {
      const value = await request('/state');
      if (generation !== epoch || !active) return;
      if (!value.state || value.state.schema !== 1) throw Error('The laptop returned an unsupported development state.');
      const changed = snapshot?.state.version !== value.state.version || JSON.stringify(snapshot?.runtime) !== JSON.stringify(value.runtime) || JSON.stringify(snapshot?.recommendations) !== JSON.stringify(value.recommendations);
      snapshot = value;
      if (!rows(value.state.objectives).some(objective => objective.id === selected)) selected = rows(value.state.objectives)[0]?.id ?? null;
      status.textContent = value.runtime?.available === false ? 'Coordinated execution is unavailable on this laptop.' : 'Laptop connected · state v' + value.state.version;
      if (!editOpen && !busy && (force || changed || !body.children.length)) render();
    } catch (failure) {
      if (generation !== epoch || !active) return;
      status.textContent = failure.message;
      if (!snapshot) body.replaceChildren(el('p', 'Coordinated runs require the laptop host. No run was started.', 'muted'));
    } finally { if (generation === epoch) loading = false; }
  }
  async function mutate(path, payload) {
    if (busy || !snapshot) throw Error('Wait for the current update to finish.');
    const generation = epoch, logical = JSON.stringify([path, payload]);
    const submission = pending.get(logical) || { ...payload, expectedVersion: snapshot.state.version, requestId: crypto.randomUUID() };
    pending.set(logical, submission); busy = true; root.setAttribute('aria-busy', 'true');
    const controls = [...root.querySelectorAll('button,input,select,textarea')].map(node => [node, node.disabled]);
    for (const [node] of controls) node.disabled = true;
    try {
      const result = await request(path, { body: submission }); pending.delete(logical);
      if (generation !== epoch) return result;
      if (result.state) snapshot = { ...snapshot, ...result, state: result.state };
      return result;
    } catch (failure) {
      if ([400, 403, 404, 409, 422].includes(failure.status)) pending.delete(logical);
      throw failure;
    } finally {
      if (generation === epoch) {
        busy = false; root.removeAttribute('aria-busy'); for (const [node, disabled] of controls) node.disabled = disabled;
        await load({ force: true });
      }
    }
  }
  const command = (action, payload = {}) => mutate('/command', { action, ...payload });
  async function perform(path, payload, message) {
    try { await mutate(path, payload); if (active) { status.textContent = message; toast(message); render(); } }
    catch (failure) { if (active) status.textContent = failure.message; }
  }
  function namedEditor(kind, parentId) {
    openEditor(kind === 'vision' ? 'New vision' : 'New project', (form, fields) => {
      textField(form, fields, 'title', 'Title', '', { required: true });
      textField(form, fields, 'description', 'Purpose and scope', '', { type: 'textarea', required: true });
      if (kind === 'project') selectField(form, fields, 'visionId', 'Vision', rows(snapshot.state.visions).map(vision => [vision.id, vision.title]), parentId);
    }, fields => command(kind === 'vision' ? 'createVision' : 'createProject', {
      title: fields.title.value.trim(), description: fields.description.value.trim(), ...(kind === 'project' ? { visionId: fields.visionId.value } : {}),
    }));
  }

  function objectiveEditor(objective = null, projectId, seed = {}) {
    const draft = objective || seed;
    const existingChecks = rows(draft.acceptanceCriteria);
    const checkRows = [];
    openEditor(objective ? 'Edit objective' : 'Propose an objective', (form, fields) => {
      if (!objective) selectField(form, fields, 'projectId', 'Project', rows(snapshot.state.projects).map(project => [project.id, project.title]), projectId);
      textField(form, fields, 'title', 'Objective title', draft.title, { required: true });
      textField(form, fields, 'description', 'Work to perform', draft.description, { type: 'textarea', required: true });
      textField(form, fields, 'intendedOutcome', 'Intended outcome', draft.intendedOutcome, { type: 'textarea', required: true });
      textField(form, fields, 'repoPath', 'Repository folder on laptop', draft.repoPath, { required: true });
      const scope = detail('Capabilities, changes, and affected systems');
      for (const [name, label] of [['currentCapabilities', 'Current capabilities — one per line'], ['requiredChanges', 'Required changes — one per line'], ['affectedSystems', 'Affected systems — one per line']]) textField(scope, fields, name, label, stringList(draft[name]), { type: 'textarea' });
      form.append(scope);
      const metadata = detail('Priority and uncertainty');
      for (const name of ['priority', 'complexity', 'risk', 'uncertainty', 'urgency']) textField(metadata, fields, name, pretty(name) + ' (1–5)', draft[name] ?? 3, { type: 'number', min: 1, max: 5, required: true });
      const dependency = selectField(metadata, fields, 'dependencies', 'Dependencies', rows(snapshot.state.objectives).filter(item => item.id !== objective?.id).map(item => [item.id, item.title]));
      dependency.multiple = true; dependency.size = 4;
      for (const option of dependency.children) option.selected = (objective?.dependencies || []).includes(option.value);
      form.append(metadata);
      const estimates = detail('Time and resource estimates');
      textField(estimates, fields, 'estimatedMinutes', 'Estimated duration (minutes)', draft.estimates?.estimatedDurationMs == null ? '' : draft.estimates.estimatedDurationMs / 60000, { type: 'number', min: 0 });
      textField(estimates, fields, 'estimatedTokens', 'Estimated tokens — blank if unknown', draft.estimates?.estimatedTokens ?? '', { type: 'number', min: 0 });
      textField(estimates, fields, 'estimatedCost', 'Estimated cost ($) — blank if unknown', draft.estimates?.estimatedCostCents == null ? '' : draft.estimates.estimatedCostCents / 100, { type: 'number', min: 0, step: .01 });
      form.append(estimates);
      const checks = detail('Acceptance checks'); checks.open = true;
      checks.append(el('p', 'Command checks use exact arguments, one per line. Manual checks remain explicit owner review.', 'muted'));
      const checkList = el('div'); checks.append(checkList);
      function addCheck(check = {}) {
        const group = el('fieldset'), checkFields = {}, data = { id: check.id || 'check-' + crypto.randomUUID().slice(0, 8), fields: checkFields, node: group };
        group.append(el('legend', 'Acceptance check'));
        textField(group, checkFields, 'description', 'Check description', check.description || '', { required: true });
        const kind = selectField(group, checkFields, 'kind', 'Check type', [['command', 'Command succeeds'], ['file', 'File exists'], ['manual', 'Owner review']], check.kind || 'manual');
        const args = textField(group, checkFields, 'command', 'Command arguments — one per line', stringList(check.command), { type: 'textarea' });
        const path = textField(group, checkFields, 'path', 'File path', check.path || '');
        const update = () => { args.parentElement.hidden = kind.value !== 'command'; path.parentElement.hidden = kind.value !== 'file'; args.required = kind.value === 'command'; path.required = kind.value === 'file'; };
        kind.onchange = update; update();
        group.append(button('Remove check', () => { checkRows.splice(checkRows.indexOf(data), 1); group.remove(); }));
        checkRows.push(data); checkList.append(group);
      }
      for (const check of existingChecks.length ? existingChecks : [{}]) addCheck(check);
      checks.append(button('Add acceptance check', () => addCheck())); form.append(checks);
    }, fields => {
      if (!checkRows.length) throw Error('Add at least one acceptance check.');
      const changes = {
        title: fields.title.value.trim(), description: fields.description.value.trim(), intendedOutcome: fields.intendedOutcome.value.trim(), repoPath: fields.repoPath.value.trim(),
        ...Object.fromEntries(['currentCapabilities', 'requiredChanges', 'affectedSystems'].map(name => [name, lines(fields[name].value)])),
        ...Object.fromEntries(['priority', 'complexity', 'risk', 'uncertainty', 'urgency'].map(name => [name, Number(fields[name].value)])),
        dependencies: [...fields.dependencies.children].filter(option => option.selected).map(option => option.value),
        estimates: { estimatedDurationMs: fields.estimatedMinutes.value === '' ? null : Number(fields.estimatedMinutes.value) * 60000, estimatedTokens: fields.estimatedTokens.value === '' ? null : Number(fields.estimatedTokens.value), estimatedCostCents: fields.estimatedCost.value === '' ? null : Math.round(Number(fields.estimatedCost.value) * 100), basis: 'Owner estimate; not measured usage' },
        acceptanceCriteria: checkRows.map(check => ({ id: check.id, description: check.fields.description.value.trim(), kind: check.fields.kind.value,
          ...(check.fields.kind.value === 'command' ? { command: lines(check.fields.command.value) } : {}),
          ...(check.fields.kind.value === 'file' ? { path: check.fields.path.value.trim() } : {}),
        })),
      };
      return objective ? command('updateObjective', { id: objective.id, changes }) : command('proposeObjective', { projectId: fields.projectId.value, ...changes, ...(seed.sourceProposalId ? { sourceProposalId: seed.sourceProposalId } : {}) });
    });
  }

  function configurationEditor(objective, proposed = {}) {
    const config = { ...objective.config, ...proposed }, limits = config.providerCallLimits || {};
    openEditor('Run sequence and limits', (form, fields) => {
      textField(form, fields, 'sequence', 'Stage sequence — P plan, E execute, R review', (config.sequence || defaultSequence).map(stage => stage.type + ':' + stage.agent).join('\n'), { type: 'textarea', required: true });
      for (const [name, label, value, min, max] of [
        ['maxCycles', 'Maximum cycles', config.maxCycles ?? 2, 1, 10], ['maxStages', 'Maximum stages', config.maxStages ?? 6, 1, 60],
        ['maxDurationMinutes', 'Total time limit (minutes)', (config.maxDurationMs ?? 3600000) / 60000, 1, 1440],
        ['stageTimeoutMinutes', 'Stage time limit (minutes)', (config.stageTimeoutMs ?? 900000) / 60000, 1, 120],
        ['maxParallelObjectives', 'Maximum parallel objectives', config.maxParallelObjectives ?? 1, 1, 4],
        ['codexCalls', 'Maximum Codex calls', limits.codex ?? 6, 0, 100], ['claudeCalls', 'Maximum Claude calls', limits.claude ?? 6, 0, 100],
      ]) textField(form, fields, name, label, value, { type: 'number', min, max, step: 1, required: true });
      textField(form, fields, 'cost', 'Reported cost stop ($) — leave blank when unknown', config.maxReportedCostCents == null ? '' : config.maxReportedCostCents / 100, { type: 'number', min: 0, step: 0.01 });
      form.append(el('p', 'Unreported provider cost stays unknown. Time, stage, and provider-call limits still apply. Saving limits does not approve or start work.', 'muted'));
    }, fields => command('configureObjective', { id: objective.id, config: {
      sequence: parseOrchestrationSequence(fields.sequence.value), maxCycles: Number(fields.maxCycles.value), maxStages: Number(fields.maxStages.value),
      maxDurationMs: Number(fields.maxDurationMinutes.value) * 60000, stageTimeoutMs: Number(fields.stageTimeoutMinutes.value) * 60000,
      maxParallelObjectives: Number(fields.maxParallelObjectives.value), providerCallLimits: { codex: Number(fields.codexCalls.value), claude: Number(fields.claudeCalls.value) },
      maxReportedCostCents: fields.cost.value === '' ? null : Math.round(Number(fields.cost.value) * 100),
    } }));
  }
  function preferencesEditor() {
    const preferences = snapshot.state.preferences || {};
    openEditor('Planning preferences', (form, fields) => {
      for (const [name, label, fallback] of [['speed', 'Speed', 2], ['quality', 'Quality', 5], ['resourceEfficiency', 'Resource efficiency', 5]]) textField(form, fields, name, label + ' (1–5)', preferences[name] ?? fallback, { type: 'number', min: 1, max: 5, required: true });
    }, fields => command('setPreferences', { preferences: Object.fromEntries(['speed', 'quality', 'resourceEfficiency'].map(name => [name, Number(fields[name].value)])) }));
  }
  async function importProposal() {
    if (!api || !snapshot) return;
    const generation = epoch;
    try {
      const graph = await api('/api/development?action=get_development_graph&args=%7B%7D');
      if (generation !== epoch || !active) return;
      const proposals = rows(graph.items).filter(item => !['done', 'archived'].includes(item.status));
      if (!proposals.length) { status.textContent = 'No open Development proposals to import.'; return; }
      openEditor('Import a Development proposal', (form, fields) => {
        selectField(form, fields, 'proposal', 'Development proposal', proposals.map(item => [item.id, item.title]));
        selectField(form, fields, 'projectId', 'Project', rows(snapshot.state.projects).map(project => [project.id, project.title]));
        form.append(el('p', 'The source proposal stays linked. Review scope and acceptance before approving execution.', 'muted'));
      }, fields => {
        const proposal = proposals.find(item => item.id === fields.proposal.value);
        objectiveEditor(null, fields.projectId.value, { title: proposal.title, description: proposal.summary || '', intendedOutcome: proposal.summary || '', sourceProposalId: proposal.id, requiredChanges: proposal.summary ? [proposal.summary] : [] });
      });
    } catch (failure) { if (generation === epoch && active) status.textContent = failure.message; }
  }

  // ---- Visual helpers (pipeline, status pills, stage tracks) ----
  const clean = value => String(value ?? '').replace(/`/g, '').replace(/\s+/g, ' ').trim();
  const STEP = { proposed: 'Proposed', configured: 'Planned', approved: 'Approved', running: 'Running', paused: 'Paused', verified: 'Verified', failed: 'Needs attention' };
  function phaseOf(objective) {
    const runs = rows(snapshot.state.runs).filter(run => run.objectiveId === objective.id);
    if (runs.some(r => runActive(r) && !runPaused(r))) return 'running';
    if (runs.some(runPaused)) return 'paused';
    if (objective.verificationStatus === 'verified' || runs.some(run => run.acceptance?.verified)) return 'verified';
    if (runs.some(run => ['failed', 'interrupted'].includes(run.status))) return 'failed';
    const approved = objective.status === 'approved' || Boolean(objective.approval && objective.approval.planVersion === objective.planVersion);
    if (approved) return 'approved';
    return objective.config ? 'configured' : 'proposed';
  }
  function pill(phase) { const node = el('span', STEP[phase] || pretty(phase), 'dev-pill'); node.setAttribute('data-phase', phase); return node; }
  function track(sequence, { live = null } = {}) {
    const node = el('span', undefined, 'dev-track');
    for (const [index, stage] of rows(sequence).entries()) {
      const chip = el('span', stage.type, 'dev-stage'); chip.setAttribute('data-agent', stage.agent); chip.setAttribute('title', stageName(stage.type) + ' · ' + agentName(stage.agent));
      if (live != null) chip.setAttribute('data-state', index < live ? 'done' : index === live ? 'live' : 'todo');
      node.append(chip);
    }
    return node;
  }
  function render() {
    if (!snapshot || editOpen) return;
    const state = snapshot.state, visions = rows(state.visions), projects = rows(state.projects), objectives = rows(state.objectives);
    const preferences = state.preferences || {};
    // Toolbar: pipeline counts, preferences, and one "New" menu instead of a row of equal buttons.
    const bar = el('div', undefined, 'dev-work-bar');
    const pipe = el('div', undefined, 'dev-pipe'); pipe.setAttribute('aria-label', 'Objective pipeline');
    const counts = Object.fromEntries(Object.keys(STEP).map(key => [key, 0])); for (const objective of objectives) counts[phaseOf(objective)]++;
    for (const key of ['proposed', 'configured', 'approved', 'running', 'paused', 'verified'].filter(k => k !== 'paused' || counts.paused)) { const step = el('span', undefined, 'dev-pipe-step'); step.setAttribute('data-phase', key); step.append(el('b', String(counts[key])), el('span', STEP[key])); pipe.append(step); }
    if (counts.failed) { const step = el('span', undefined, 'dev-pipe-step'); step.setAttribute('data-phase', 'failed'); step.append(el('b', String(counts.failed)), el('span', STEP.failed)); pipe.append(step); }
    const prefs = el('div', undefined, 'dev-prefs'); prefs.append(button('Planning preferences', preferencesEditor), el('span', 'Speed ' + (preferences.speed ?? 2) + ' · Quality ' + (preferences.quality ?? 5) + ' · Efficiency ' + (preferences.resourceEfficiency ?? 5), 'muted'));
    const menu = el('details', undefined, 'dev-new'), menuBody = el('div', undefined, 'dev-new-body'); menu.append(el('summary', '＋ New'), menuBody);
    menuBody.append(button('New vision', () => namedEditor('vision')));
    if (visions.length) menuBody.append(button('New project', () => namedEditor('project')));
    if (projects.length) menuBody.append(button('Propose objective', () => objectiveEditor()));
    if (projects.length && api) menuBody.append(button('Import Development proposal', importProposal));
    bar.append(pipe, prefs, menu);
    body.replaceChildren(bar);
    if (!visions.length) { body.append(el('p', 'Nothing planned yet. Send a plan from Together (“Send to Development”), or start with ＋ New → New vision.', 'intelligence-empty')); return; }
    const layout = el('div', undefined, 'dev-layout dev-work'), tree = el('section', undefined, 'dev-panel dev-tree'); tree.setAttribute('aria-label', 'Vision project objective hierarchy');
    for (const vision of visions) {
      const branch = el('details', undefined, 'dev-branch dev-vision'); branch.open = true;
      branch.append(el('summary', vision.title));
      const children = el('div', undefined, 'dev-children');
      for (const project of projects.filter(item => item.visionId === vision.id)) {
        const projectBranch = el('details', undefined, 'dev-branch dev-project'); projectBranch.open = true;
        const mine = objectives.filter(item => item.projectId === project.id);
        projectBranch.append(el('summary', project.title + (mine.length ? ' · ' + mine.length : '')));
        for (const objective of mine) {
          const phase = phaseOf(objective), node = el('button', undefined, 'dev-node dev-card'); node.type = 'button';
          node.onclick = () => { selected = objective.id; historySequence++; jumpToInspector = true; render(); };
          node.setAttribute('aria-pressed', String(selected === objective.id)); node.setAttribute('data-phase', phase);
          const seq = objective.config?.sequence || snapshot.recommendations?.[objective.id]?.sequence;
          const meta = el('span', undefined, 'dev-card-meta'); meta.append(pill(phase)); if (seq) meta.append(track(seq)); if (objective.sourceRoomId) meta.append(el('span', 'Together', 'dev-src'));
          node.append(el('span', clean(objective.title), 'dev-card-title'), meta);
          projectBranch.append(node);
        }
        projectBranch.append(button('Add objective', () => objectiveEditor(null, project.id))); children.append(projectBranch);
      }
      children.append(button('Add project', () => namedEditor('project', vision.id))); branch.append(children); tree.append(branch);
    }
    const inspector = el('section', undefined, 'dev-panel dev-inspector'); inspector.setAttribute('aria-label', 'Objective inspector');
    const objective = objectives.find(item => item.id === selected);
    if (objective) renderObjective(inspector, objective); else inspector.append(el('p', 'Select an objective to see its plan and next step.', 'muted'));
    layout.append(tree, inspector); body.append(layout);
    // Phones: the inspector sits below the list, so bring it into view after a tap.
    if (jumpToInspector && globalThis.matchMedia?.('(max-width: 760px)').matches) inspector.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    jumpToInspector = false;
  }
  function renderObjective(parent, objective) {
    const phase = phaseOf(objective), head = el('div', undefined, 'dev-obj-head');
    head.append(pill(phase), objective.sourceRoomId ? el('span', 'From Together', 'dev-src') : el('span'));
    parent.append(head, el('h3', clean(objective.title), 'dev-obj-title'), el('p', clean(objective.intendedOutcome || objective.description || ''), 'dev-obj-outcome'));
    const hero = el('div', undefined, 'dev-hero'); parent.append(hero);
    const metadata = facts(['priority', 'complexity', 'risk', 'uncertainty', 'urgency'].map(name => [pretty(name), objective[name] == null ? 'Not specified' : objective[name] + '/5']));
    const scope = detail('Scope and dependencies', el('p', objective.description || ''), metadata);
    fact(metadata, 'Repository', objective.repoPath || 'Not specified');
    list(scope, 'Current capabilities', objective.currentCapabilities); list(scope, 'Required changes', objective.requiredChanges); list(scope, 'Affected systems', objective.affectedSystems);
    const dependencies = (objective.dependencies || []).map(id => rows(snapshot.state.objectives).find(item => item.id === id)?.title || id);
    list(scope, 'Dependencies', dependencies); parent.append(scope);
    if (objective.sourceProposalId) parent.append(el('p', 'Development source: ' + objective.sourceProposalId, 'muted'));
    if (objective.estimates) parent.append(detail('Objective estimates', facts([
      ['Estimated duration', objective.estimates.estimatedDurationMs == null ? 'Unknown' : Math.round(objective.estimates.estimatedDurationMs / 60000) + ' minutes'],
      ['Estimated tokens', objective.estimates.estimatedTokens ?? 'Unknown'], ['Estimated cost', objective.estimates.estimatedCostCents == null ? 'Unknown' : '$' + (objective.estimates.estimatedCostCents / 100).toFixed(2)], ['Basis', objective.estimates.basis || 'Estimate; not measured usage'],
    ])));
    const checks = detail('Acceptance checks · ' + rows(objective.acceptanceCriteria).length);
    for (const check of rows(objective.acceptanceCriteria)) checks.append(el('p', check.description), el('code', check.kind === 'command' ? (check.command || []).join(' ') : check.kind === 'file' ? check.path : 'Owner review'));
    parent.append(checks);
    const recommendation = snapshot.recommendations?.[objective.id];
    if (recommendation) {
      const sequence = recommendation.sequence || recommendation.config?.sequence;
      const proposal = detail('Recommended strategy', el('p', typeof recommendation === 'string' ? recommendation : recommendation.reason || recommendation.summary || 'Review the proposed stage sequence and resource limits.'));
      if (Array.isArray(recommendation.rationale)) list(proposal, 'Why this approach', recommendation.rationale);
      else if (recommendation.rationale) proposal.append(el('p', recommendation.rationale));
      if (Array.isArray(sequence)) proposal.append(el('p', sequence.map(stage => stageName(stage.type) + ': ' + agentName(stage.agent)).join(' → ')));
      if (Array.isArray(sequence)) proposal.append(button('Use recommended sequence', () => configurationEditor(objective, { sequence, ...(recommendation.maxCycles ? { maxCycles: recommendation.maxCycles } : {}) })));
      parent.append(proposal);
    }
    const config = objective.config;
    const runConfig = detail('Approved sequence and resource limits');
    if (config) {
      runConfig.append(el('p', (config.sequence || []).map(stage => stageName(stage.type) + ': ' + agentName(stage.agent)).join(' → ')), facts([
        ['Maximum cycles / stages', (config.maxCycles ?? '?') + ' / ' + (config.maxStages ?? '?')],
        ['Total / stage time', Math.round((config.maxDurationMs || 0) / 60000) + ' / ' + Math.round((config.stageTimeoutMs || 0) / 60000) + ' minutes'],
        ['Parallel objectives', config.maxParallelObjectives ?? 'Unknown'], ['Codex / Claude call limits', (config.providerCallLimits?.codex ?? '?') + ' / ' + (config.providerCallLimits?.claude ?? '?')],
        ['Reported cost stop', config.maxReportedCostCents == null ? 'Unset · unreported cost is unknown' : '$' + (config.maxReportedCostCents / 100).toFixed(2)],
      ]));
    } else runConfig.append(el('p', 'Set a stage sequence and resource limits before approval.', 'muted'));
    runConfig.append(button('Edit sequence and limits', () => configurationEditor(objective))); parent.append(runConfig);
    const objectiveRuns = rows(snapshot.state.runs).filter(run => run.objectiveId === objective.id).sort((a, b) => String(b.createdAt || b.startedAt).localeCompare(String(a.createdAt || a.startedAt)));
    const currentRun = objectiveRuns.find(runActive), approved = objective.approvalCurrent === true || objective.status === 'approved' || Boolean(objective.approval && objective.approval.planVersion === objective.planVersion);
    const approve = button('Approve objective', () => perform('/command', { action: 'approveObjective', id: objective.id }, 'Objective approved. No run was started.'));
    approve.disabled = !config || Boolean(currentRun) || approved;
    const run = button('Run approved objective', () => perform('/run', { objectiveId: objective.id }, 'Run requested.'), true);
    run.disabled = !approved || !config || Boolean(currentRun) || snapshot.runtime?.available === false;
    const edit = button('Edit objective', () => objectiveEditor(objective)); edit.disabled = Boolean(currentRun);
    // The hero: the plan as a stage track, what happens next, and the one action that moves it forward.
    const rec = snapshot.recommendations?.[objective.id], plannedSeq = config?.sequence || rec?.sequence;
    const liveRun = currentRun, liveIndex = liveRun ? rows(liveRun.stages).length : null;
    if (plannedSeq) { const line = el('div', undefined, 'dev-hero-track'); line.append(track(plannedSeq, { live: liveIndex }), el('span', config ? 'Approved plan' : 'Recommended plan', 'muted')); hero.append(line); }
    const next = el('p', '', 'dev-next');
    if (currentRun) next.textContent = 'Running now. ' + clean(currentRun.recommendation?.reason || 'Watch progress below; you can pause or cancel.');
    else if (!config) next.textContent = 'Next: set the plan (stages, agents and limits). Nothing runs until you approve and start it.';
    else if (!approved) next.textContent = 'Next: approve this plan. Approving does not start any work.';
    else next.textContent = 'Ready. Start it when you want Claude and Codex to work on it.';
    hero.append(next);
    if (!config && plannedSeq) { const use = button('Use recommended plan', () => configurationEditor(objective, { sequence: plannedSeq, ...(rec?.maxCycles ? { maxCycles: rec.maxCycles } : {}) }), true); hero.append(actions(use, edit)); }
    else { if (config && !approved) approve.className = 'button primary'; hero.append(actions(edit, approve, run)); }
    if (!config && plannedSeq) { const later = actions(approve, run); later.className = 'dev-actions dev-later'; parent.append(later); }
    if (!objectiveRuns.length) parent.append(el('p', 'No execution receipt yet.', 'muted'));
    for (const saved of objectiveRuns.slice(0, 10)) renderRun(parent, saved);
    if (api) {
      const archive = button('Sync development archive', () => syncArchive());
      parent.append(detail('Development archive', el('p', 'Copy this coordinator’s saved objectives and run receipts to your existing Development archive.', 'muted'), archive));
    }
  }
  function renderRun(parent, run) {
    const panel = detail(pretty(run.status) + ' · ' + date(run.startedAt || run.createdAt)); panel.open = runActive(run);
    panel.append(facts([
      ['Run', run.id], ['Started / finished', date(run.startedAt) + ' / ' + date(run.finishedAt)],
      ['Reason', run.recommendation?.reason || run.reason || run.stopReason || run.error?.message || run.error || 'No stop reason recorded'],
      ['Cycles / stages', (run.cycle ?? run.cyclesCompleted ?? 0) + ' / ' + rows(run.stages).length],
      ['Isolated workspace', run.workspace || 'Not prepared'], ['Source repository', run.sourceRepo || run.repoPath || 'Not recorded'],
      ['Base / latest checkpoint', (run.baseCommit || 'Unknown') + ' / ' + (rows(run.checkpoints || run.checkpointCommits).at(-1)?.commit || rows(run.checkpoints || run.checkpointCommits).at(-1) || 'Not recorded')],
    ]));
    const usage = run.usage || run.consumption || {}, estimated = run.estimate || run.estimatedUsage || {};
    const measured = usage.reportedCostCents ?? usage.measuredCostCents ?? usage.costCents ?? (usage.unknownCostStages === 0 && rows(run.stages).length ? usage.knownReportedCostCents : null);
    const knownTokens = usage.knownInputTokens == null || usage.knownOutputTokens == null ? null : usage.knownInputTokens + usage.knownOutputTokens;
    const tokenTotal = usage.totalTokens ?? usage.measuredTokens ?? usage.tokens ?? (usage.unknownTokenStages === 0 && rows(run.stages).length ? knownTokens : null);
    panel.append(detail('Resource estimate and measured usage', facts([
      ['Estimated provider calls', estimated.providerCalls ?? estimated.calls ?? 'Not estimated'],
      ['Measured provider calls', typeof usage.providerCalls === 'object' ? Object.entries(usage.providerCalls).map(([agent, count]) => agentName(agent) + ': ' + count).join(' · ') : usage.providerCalls ?? usage.calls ?? 'Not reported'],
      ['Measured tokens', tokenTotal ?? (knownTokens ? 'Unknown total · ' + knownTokens + ' reported subtotal' : 'Not reported')],
      ['Estimated cost', (estimated.estimatedCostCents ?? estimated.costCents) == null ? 'Unknown' : '$' + ((estimated.estimatedCostCents ?? estimated.costCents) / 100).toFixed(2)],
      ['Reported cost', measured == null ? (usage.knownReportedCostCents ? 'Unknown total · $' + (usage.knownReportedCostCents / 100).toFixed(2) + ' reported subtotal' : 'Unknown · no provider amount reported') : '$' + (measured / 100).toFixed(2)],
    ])));
    for (const stage of rows(run.stages)) {
      const stagePanel = detail('Cycle ' + (stage.cycle ?? 1) + ' · ' + stageName(stage.type || stage.stage) + ' · ' + agentName(stage.agent) + ' · ' + pretty(stage.status),
        el('p', stage.result?.workPerformed || stage.summary || stage.outcome?.summary || stage.result?.summary || stage.error?.message || stage.error || 'No stage summary recorded.'));
      for (const [key, title] of [['discoveries', 'Discoveries'], ['decisions', 'Decisions'], ['changes', 'Changes'], ['unresolvedIssues', 'Unresolved issues']]) list(stagePanel, title, stage.result?.[key]);
      if (stage.result?.tests?.length) list(stagePanel, 'Agent-reported tests', stage.result.tests.map(check => typeof check === 'string' ? check : JSON.stringify(check)));
      if (stage.result?.recommendedNextAction) stagePanel.append(el('p', 'Recommended next action: ' + stage.result.recommendedNextAction));
      const telemetry = stage.measured || stage.result?.resources?.measured;
      if (telemetry) stagePanel.append(facts([['Measured elapsed', telemetry.elapsedMs == null ? 'Unknown' : Math.round(telemetry.elapsedMs / 1000) + ' seconds'], ['Provider input / output tokens', (telemetry.inputTokens ?? 'Unknown') + ' / ' + (telemetry.outputTokens ?? 'Unknown')], ['Provider reported cost', telemetry.costCents == null ? 'Unknown' : '$' + (telemetry.costCents / 100).toFixed(2)]]));
      if (stage.output || stage.result?.text) stagePanel.append(el('pre', typeof stage.output === 'string' ? stage.output : stage.result.text, 'dev-schema'));
      const checks = stage.checks || stage.acceptanceResults || stage.verification?.checks || stage.result?.checks;
      if (checks) list(stagePanel, 'Acceptance results', rows(checks).map(check => (check.description || check.id || 'Check') + ' · ' + pretty(check.status || (check.passed === true ? 'passed' : check.passed === false ? 'failed' : 'unreported'))));
      panel.append(stagePanel);
    }
    if (run.acceptance) {
      const verified = detail('Engine verification · ' + pretty(run.acceptance.status));
      const objective = rows(snapshot.state.objectives).find(item => item.id === run.objectiveId);
      for (const check of rows(run.acceptance.checks)) {
        const criterion = rows(objective?.acceptanceCriteria).find(item => item.id === check.id);
        verified.append(el('p', (check.description || criterion?.description || check.id || 'Check') + ' · ' + pretty(check.status || (check.passed === true ? 'passed' : check.passed === false ? 'failed' : 'unverified'))), ...(check.output ? [el('pre', check.output, 'dev-schema')] : []));
        if (check.source === 'owner-attestation') verified.append(el('p', 'Owner verification: ' + (check.evidence || 'Evidence recorded'), 'muted'));
        if (criterion?.kind === 'manual' && check.status !== 'passed' && !['running', 'queued', 'starting', 'pausing'].includes(run.status)) {
          verified.append(button('Verify: ' + criterion.description, () => {
            openEditor('Record owner verification', (form, fields) => {
              form.append(el('p', criterion.description), el('p', 'Use code paths, check output, or artifact references. Keep credentials and unrelated personal records out of evidence.', 'muted'));
              textField(form, fields, 'evidence', 'What you inspected and observed', '', { type: 'textarea', required: true }); fields.evidence.maxLength = 4000;
            }, fields => mutate('/control', { runId: run.id, action: 'attestAcceptance', criterionId: criterion.id, evidence: fields.evidence.value.trim() }));
            const confirmation = [...dialog.querySelectorAll('button')].find(node => node.type === 'submit');
            if (confirmation) confirmation.textContent = 'Record verification evidence';
          }));
        }
      }
      panel.append(verified);
    }
    const controls = actions();
    for (const action of ['paused', 'interrupted'].includes(run.status) ? ['resume', 'cancel'] : runActive(run) ? ['pause', 'cancel'] : ['reconcile', 'rollback']) {
      const control = button(pretty(action), () => {
        if (!['reconcile', 'rollback'].includes(action)) return perform('/control', { runId: run.id, action }, pretty(action) + ' requested.');
        openEditor(action === 'reconcile' ? 'Reconcile this run' : 'Roll back this isolated run', form => {
          form.append(facts([['Run', run.id], ['Workspace', run.workspace || 'Recorded isolated workspace'], ['Source repository', run.sourceRepo || run.repoPath || 'Recorded source']]));
          form.append(el('p', action === 'reconcile' ? 'Apply this run’s changes only after reconciliation and acceptance checks succeed. Publishing remains a separate action.' : 'Restore this run’s isolated workspace to its recorded checkpoint. The source repository stays unchanged.', 'muted'));
        }, () => mutate('/control', { runId: run.id, action }));
        const confirmation = [...dialog.querySelectorAll('button')].find(node => node.type === 'submit');
        if (confirmation) confirmation.textContent = action === 'reconcile' ? 'Reconcile changes' : 'Restore isolated checkpoint';
      });
      controls.append(control);
    }
    const events = el('div'); controls.append(button('Load event history', async () => {
      const generation = epoch, selection = ++historySequence;
      try {
        const result = await request('/history?runId=' + encodeURIComponent(run.id));
        if (generation !== epoch || selection !== historySequence || !active || !events.isConnected) return;
        events.replaceChildren();
        for (const event of rows(result.events)) events.append(el('p', date(event.at || event.createdAt) + ' · ' + pretty(event.type) + ' · ' + (event.message || event.reason || event.summary || 'Event recorded')));
        if (!rows(result.events).length) events.append(el('p', 'No events returned.', 'muted'));
      } catch (failure) { if (generation === epoch && active) events.textContent = failure.message; }
    }));
    panel.append(controls, events); parent.append(panel);
  }
  async function syncArchive() {
    if (!api || busy || archiveBusy || !snapshot) return;
    const generation = epoch;
    archiveBusy = true;
    try {
      const localVersion = snapshot.state.version;
      if (!archiveSubmission || archiveSubmission.snapshot.version !== localVersion) {
        const archive = await api('/api/development?action=get_orchestration_archive&args=' + encodeURIComponent(JSON.stringify({ sourceId })));
        if (generation !== epoch || !active) return;
        archiveSubmission = { sourceId, expectedVersion: archive.version ?? 0, snapshot: structuredClone(snapshot.state), requestId: crypto.randomUUID() };
      }
      await api('/api/development', { method: 'POST', body: { action: 'record_orchestration_snapshot', args: archiveSubmission } });
      archiveSubmission = null;
      if (generation === epoch && active) status.textContent = 'Saved coordinator snapshot to Development archive.';
    } catch (failure) { if (generation === epoch && active) { if (failure.status === 409) archiveSubmission = null; status.textContent = failure.message; } }
    finally { if (generation === epoch) archiveBusy = false; }
  }
  return {
    setView(view) {
      const next = view === 'development';
      if (next && !active) { active = true; load({ force: true }); if (pollMs > 0) timer = setInterval(() => load(), pollMs); }
      else if (!next && active) { active = false; clearInterval(timer); timer = null; dialog.close(); }
    },
    lock() {
      epoch++; dialogEpoch++; historySequence++; active = false; loading = false; busy = false; snapshot = null; selected = null;
      pending.clear(); clearInterval(timer); timer = null; dialog.close(); editOpen = false; dialog.replaceChildren(); body.replaceChildren();
      archiveSubmission = null; archiveBusy = false;
      root.removeAttribute('aria-busy'); status.textContent = 'Locked';
    },
    load,
  };
}
