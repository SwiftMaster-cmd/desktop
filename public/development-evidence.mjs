import {developmentEvidence,formatRecordedSpan} from '../src/development-evidence.mjs';
const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
const date=value=>value?new Date(value).toLocaleString():'Not reported';
const pretty=value=>value.replaceAll('-',' ').replace(/^./,letter=>letter.toUpperCase());

export function mountDevelopmentEvidence(root,{review,loadReview,onReview,isCurrent=()=>true,inspectProposal,hasProposal=()=>false}){
 let snapshot=review,filter='all',loading=false,refreshError=null;
 const heading=el('header',undefined,'dev-evidence-heading');heading.append(el('h2','Upgrade evidence'),el('p','Inspect what each run changed, which checks were reported and where it was published.'));
 const refresh=el('button','Refresh run evidence','button secondary');refresh.type='button';
 const status=el('p','','muted');status.setAttribute('role','status');
 const body=el('div');root.append(heading,refresh,status,body);
 function fact(list,label,value){list.append(el('dt',label),el('dd',value??'Not reported'));}
 function group(parent,title,children){const details=el('details',undefined,'dev-evidence-detail');details.append(el('summary',title),...children);parent.append(details);}
 function card(run,active=false){
  const article=el('article',undefined,'dev-panel dev-run-card');
  article.append(el('span',active?'Active · '+pretty(run.stage||'unreported'):pretty(run.outcome),'dev-badge'),el('h3',run.title),el('p',run.summary||'No summary reported.'));
  const overview=el('dl',undefined,'dev-receipt-facts');
  fact(overview,active?'Elapsed at last refresh':'Recorded span',formatRecordedSpan(run.elapsedMs));
  fact(overview,'Started',date(run.startedAt));fact(overview,active?'Lease expires':'Finished',date(active?run.leaseExpiresAt:run.finishedAt));
  if(active&&run.leaseExpired===true)article.append(el('p','The reported lease has expired. This view does not renew or change it.','form-error'));
  if(!active){const passed=run.requiredChecks.filter(check=>check.status==='passed').length;fact(overview,'Checks in current policy',`${passed} of ${run.requiredChecks.length} reported passed`);fact(overview,'Receipt',run.evidenceStatus);}
  article.append(overview);
  if(run.outcome==='published'&&run.missingEvidence.length)article.append(el('p','Reported published, with incomplete evidence: '+run.missingEvidence.join(', '),'form-error'));
  if(run.deploymentUrl){const link=el('a','Open published Site','button secondary');link.href=run.deploymentUrl;link.target='_blank';link.rel='noopener';article.append(link);}
  const task=el('dl',undefined,'dev-receipt-facts');fact(task,'Proposal ID',run.proposalId||null);fact(task,'Proposal version at start',run.proposalVersion===null?null:String(run.proposalVersion));fact(task,'Run ID',run.id||null);fact(task,'Policy version at start',run.policyVersion===null?null:String(run.policyVersion));fact(task,'Reported by',run.reportedBy);const scope=el('p',run.taskSummary||'No task scope was recorded.');
  const taskParts=[scope,task];if(hasProposal(run.proposalId)){const inspect=el('button','Inspect linked proposal','button secondary');inspect.type='button';inspect.onclick=()=>inspectProposal(run.proposalId);taskParts.push(inspect);}group(article,'Task & source references',taskParts);
  const source=el('dl',undefined,'dev-receipt-facts');fact(source,'Validated commit reported',run.commitSha);fact(source,'Base commit',run.baseCommit);fact(source,'Isolated branch',run.branch||null);fact(source,'Deployment ID',run.deploymentId);group(article,'Source & publication receipt',[source]);
  const checks=el('ul',undefined,'dev-check-list');for(const check of run.requiredChecks)checks.append(el('li',`${pretty(check.status)}: ${check.command}`));for(const check of run.checks.filter(check=>!run.requiredChecks.some(required=>required.command===check.command)))checks.append(el('li',`${check.passed?'Passed':'Failed'}: ${check.command}`));if(!checks.children.length)checks.append(el('li','No checks have been reported.'));
  group(article,'Reported checks',[el('p','Required commands below come from the current server policy. The policy version recorded at the start of this run is listed with its task references.','muted'),checks]);
  group(article,'Evidence & verification limits',[el('p',run.evidence||'No final evidence has been reported.'),el('p','These are saved reports. A publication label or complete receipt does not independently verify the deployment. Screenshots mentioned in text are references, not images delivered by this view.','muted')]);
  return article;
 }
 function render(){
  const data=developmentEvidence(snapshot);body.replaceChildren();status.textContent=refreshError?`Could not refresh: ${refreshError}. Last loaded evidence is still shown (refreshed ${date(data.checkedAt)}).`:'Evidence refreshed '+date(data.checkedAt)+'.';
  const gate=el('section',undefined,'dev-panel');gate.append(el('h3',data.gate));const facts=el('dl',undefined,'dev-receipt-facts');
  fact(facts,'Starts today',data.startsToday===null||data.maxStartsPerDay===null?'Not reported':`${data.startsToday} of ${data.maxStartsPerDay}`);
  fact(facts,'Configured task budget',data.taskMinutes===null?'Not reported':`${data.taskMinutes} minutes`);fact(facts,'Configured lease',data.leaseMinutes===null?'Not reported':`${data.leaseMinutes} minutes`);gate.append(facts,el('p','Pause and owner controls are in Codex upgrades above. This view reads reports and does not change policy or run work.','muted'));body.append(gate);
  if(data.active){body.append(el('h3','Current run'),card(data.active,true));}
  const label=el('label','Show saved runs');const select=el('select');select.setAttribute('aria-label','Saved upgrade runs');for(const [value,title] of [['all','All runs'],['published','Published'],['attention','Failed or blocked'],['unpublished','Ready but unpublished']]){const option=el('option',title);option.value=value;select.append(option);}select.value=filter;select.onchange=()=>{filter=select.value;render();};label.append(select);body.append(label);
  const shown=data.runs.filter(run=>filter==='all'||filter==='attention'&&['failed','blocked'].includes(run.outcome)||filter==='unpublished'&&run.outcome==='ready'||filter==='published'&&run.outcome==='published');
  body.append(el('p',`${shown.length} of ${data.runs.length} retained runs shown. The server returns at most 20 recent runs; this is not a lifetime total.`,'muted'));
  if(!shown.length)body.append(el('p',filter==='all'?'No completed upgrade runs have been reported yet.':'No saved runs match this filter.','intelligence-empty'));
  for(const run of shown)body.append(card(run));body.append(el('p',data.disclosure,'muted'));
 }
 refresh.onclick=async()=>{if(loading)return;loading=true;refresh.disabled=true;status.textContent='Refreshing run evidence…';try{const next=await loadReview();if(!root.isConnected||!isCurrent())return;snapshot=next;refreshError=null;onReview(next);render();}catch(error){if(root.isConnected&&isCurrent()){refreshError=error.message;render();}}finally{loading=false;refresh.disabled=false;}};
 render();
}
