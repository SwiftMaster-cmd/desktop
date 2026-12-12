import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { codexAccessError } from './codex-tools.mjs';
import { createTradingRuntime } from './alpaca/runtime.mjs';
import { renderReportHtml, reportCsv } from './alpaca/reports.mjs';
import { createPaperSetup } from './alpaca/paper-setup.mjs';

export function createAlpacaTools(env, { runtimeFactory = createTradingRuntime, stateDir = join(homedir(), '.local/state/alpaca-bot'), paperSetup = createPaperSetup() } = {}) {
  let refreshing = false;
  const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' }); res.end(JSON.stringify(value)); return true; };
  const send = (res, type, text, name) => {
    res.writeHead(200, { 'content-type': type, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      ...(name ? { 'content-disposition': `attachment; filename="${name}"` } : {}) });
    res.end(text); return true;
  };
  const latest = async paper => {
    const directory = join(stateDir, ...(paper ? ['paper'] : []), 'reports');
    let report;
    try { report = JSON.parse(await readFile(join(directory, 'latest.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    let attempt = null;
    try { attempt = JSON.parse(await readFile(join(directory, 'last-attempt.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const generated = Date.parse(report.asOf), ageSeconds = Number.isFinite(generated) ? Math.max(0, Math.floor((Date.now() - generated) / 1000)) : null;
    const failedRefresh = Boolean(attempt && Date.parse(attempt.asOf) > generated);
    return { ...report, freshness: { ageSeconds, staleAfterSeconds: 36 * 3600, stale: ageSeconds === null || ageSeconds > 36 * 3600, failedRefresh },
      ...(failedRefresh ? { lastAttempt: { asOf: attempt.asOf, errors: attempt.errors, coverage: attempt.coverage } } : {}) };
  };
  return async (req, res) => {
    const u = new URL(req.url, 'http://localhost'), path = u.pathname;
    if (path !== '/local/alpaca' && !path.startsWith('/local/alpaca/')) return false;
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? '');
    if (denied) return json(res, 403, { error: denied });
    const paper = u.searchParams.get('mode') === 'paper';
    if (u.searchParams.getAll('mode').length > 1 || (u.searchParams.has('mode') && !['paper', 'live'].includes(u.searchParams.get('mode')))) return json(res, 400, { error: 'Choose paper or live mode.' });
    try {
      if (path === '/local/alpaca' && req.method === 'GET') return send(res, 'text/html; charset=utf-8', PAGE);
      if (path === '/local/alpaca/app.js' && req.method === 'GET') return send(res, 'text/javascript; charset=utf-8', APP);
      if (['/local/alpaca/api/paper-setup', '/local/alpaca/api/paper-rules'].includes(path)) {
        const rules = path.endsWith('/paper-rules');
        if (u.searchParams.has('mode') && !paper) return json(res, 400, { error: 'Paper setup only accepts the paper account.' });
        try {
          if (req.method === 'GET' && !rules) return json(res, 200, await paperSetup.status());
          if (req.method !== 'POST') return json(res, 405, { error: 'Use GET or POST for paper setup.' });
          if (!/^application\/json(?:;|$)/i.test(String(req.headers['content-type'] ?? ''))) return json(res, 415, { error: 'Send private setup as JSON.' });
          let text = '', size = 0;
          for await (const chunk of req) {
            size += Buffer.byteLength(chunk);
            if (size > 8192) return json(res, 413, { error: 'Paper setup request is too large.' });
            text += chunk;
          }
          let input;
          try { input = JSON.parse(text); } catch { return json(res, 400, { error: 'Send valid JSON for paper setup.' }); }
          const fields = rules ? ['version', 'allowedSymbols', 'maxOrderUSD', 'maxDayUSD', 'maxWeekUSD', 'allowSales'] : ['keyId', 'secretKey', 'version'];
          if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !fields.includes(key))) return json(res, 400, { error: 'Send only the selected paper setup fields and current version.' });
          if (rules) return json(res, 200, await paperSetup.saveRules(input));
          return json(res, 200, await paperSetup.save({ keyId: input.keyId, secretKey: input.secretKey, version: input.version }));
        } catch (error) {
          const status = [400, 409, 413, 422, 503].includes(error.status) ? error.status : 502;
          const message = status === 409 ? 'Paper setup changed. Reload the connection status before saving again.'
            : status === 400 || status === 422 ? rules ? 'Check the paper symbols, limits and selling choice, then try again.' : 'Check the paper key ID and secret, then try again.'
            : status === 413 ? 'Paper setup request is too large.'
            : 'Paper connection could not be verified. Check the paper keys in Alpaca and try again.';
          return json(res, status, { error: message });
        }
      }
      if (path === '/local/alpaca/api/report' && req.method === 'GET') {
        const report = await latest(paper);
        if (report && report.mode !== (paper ? 'paper' : 'live')) return json(res, 409, { error: 'The saved report does not match the selected account mode.' });
        return report ? json(res, 200, report) : json(res, 404, { error: 'No report has been generated for this account mode yet.' });
      }
      if (['/local/alpaca/report.html', '/local/alpaca/report.csv'].includes(path) && req.method === 'GET') {
        const report = await latest(paper);
        if (!report) return json(res, 404, { error: 'Generate a report first.' });
        if (report.mode !== (paper ? 'paper' : 'live')) return json(res, 409, { error: 'The saved report does not match the selected account mode.' });
        return path.endsWith('.csv') ? send(res, 'text/csv; charset=utf-8', reportCsv(report), 'alpaca-report.csv') : send(res, 'text/html; charset=utf-8', renderReportHtml(report));
      }
      if (path === '/local/alpaca/api/refresh' && req.method === 'POST') {
        if (refreshing) return json(res, 409, { error: 'A read-only report refresh is already running.' });
        refreshing = true;
        try {
          const runtime = await runtimeFactory({ paper });
          if (runtime.mode !== (paper ? 'paper' : 'live')) return json(res, 409, { error: 'The configured account does not match the selected report mode.' });
          return json(res, 200, await runtime.report({ days: 30, save: true }));
        }
        finally { refreshing = false; }
      }
      // This dashboard cannot enable automation, change policy or place/cancel orders.
      return json(res, 404, { error: 'Unknown Alpaca report action.' });
    } catch { return json(res, 502, { error: 'The report could not be refreshed. Existing saved reports remain available; check the private Alpaca connection.' }); }
  };
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><title>Trading reports</title><style>
body{font:16px/1.5 system-ui;background:#12161b;color:#eef2f7;margin:auto;padding:24px;max-width:850px}h1{font-size:1.6rem}h2{font-size:1.2rem}a{color:#a6d6ff}nav,.actions{display:flex;gap:14px;flex-wrap:wrap;align-items:center}button,select,input{box-sizing:border-box;font:inherit;border:1px solid #576b7d;background:#203246;color:inherit;padding:10px 14px;border-radius:10px;max-width:100%}button:disabled{opacity:.6}section{margin-top:20px;padding:18px;background:#1c242e;border-radius:14px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:12px}.card span,.card strong{display:block}.card strong{font-size:1.5rem}ul{padding-left:20px}#msg,#setup-msg{min-height:1.5em}.muted{color:#b9c4d0}form label{display:block;margin:14px 0}form input{display:block;width:100%;margin-top:5px}form .check{display:flex;gap:10px;align-items:center}form .check input{width:auto;margin:0}.paper-badge{display:inline-block;padding:3px 9px;border-radius:20px;background:#234c3b;color:#b6f5ce;font-size:.85rem}details{margin-top:14px}summary{cursor:pointer}#paper-ready{padding-left:20px}[hidden]{display:none!important}@media(max-width:440px){body{padding:14px}section{padding:14px}.cards{grid-template-columns:1fr 1fr}}</style></head><body>
<h1>Alpaca trading</h1><p class="muted">Balances, fills and reports. Refreshing only reads the selected account.</p>
<nav><label>Account <select id="mode"><option value="live">Live</option><option value="paper">Paper</option></select></label><button id="refresh">Refresh report</button><a id="html" href="/local/alpaca/report.html">Open full report</a><a id="csv" href="/local/alpaca/report.csv">Download CSV</a></nav>
<section id="paper-setup" hidden><span class="paper-badge">Paper · fake money</span><h2>Paper account connection</h2><ul id="paper-ready"><li>Checking paper setup…</li></ul><div class="actions"><a href="https://app.alpaca.markets/" target="_blank" rel="noopener noreferrer">Open Alpaca paper dashboard</a><button id="check-paper" type="button">Check connection status</button></div><details id="paper-credentials"><summary>Connect or replace paper keys</summary><p class="muted">In Alpaca, select your Paper account and generate its API keys. Enter them here privately.</p><form id="paper-form" method="post" action="/local/alpaca/api/paper-setup" autocomplete="off"><label>Paper API key ID<input id="paper-key" type="password" autocomplete="off" spellcheck="false" autocapitalize="off" required></label><label>Paper API secret<input id="paper-secret" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off" required></label><button id="connect-paper" type="submit" disabled>Verify and save paper connection</button></form><p class="muted">Connecting verifies the paper account. Trading limits and automation are approved separately.</p></details><details id="paper-policy"><summary>Paper trading limits</summary><form id="paper-rules" method="post" action="/local/alpaca/api/paper-rules" autocomplete="off"><label>Allowed stock and ETF symbols<input id="paper-symbols" type="text" placeholder="Comma-separated symbols" spellcheck="false" autocapitalize="characters" required></label><label>Maximum dollars per order<input id="paper-order" type="number" min="1" step="0.01" required></label><label>Maximum dollars per day<input id="paper-day" type="number" min="1" step="0.01" required></label><label>Maximum dollars per week<input id="paper-week" type="number" min="1" step="0.01" required></label><label class="check"><input id="paper-sales" type="checkbox">Allow paper sales within saved protections</label><p class="muted" id="paper-policy-hint">These limits apply only to fake-money trades. This form does not enable automatic strategies.</p><button id="approve-paper" type="submit" disabled>Approve paper trading limits</button></form></details><p id="setup-msg" role="status" aria-live="polite"></p></section>
<p id="msg" role="status" aria-live="polite"></p><section><h2>Account</h2><div class="cards" id="summary"></div><p class="muted" id="observed"></p></section><section><h2>Automation</h2><ul id="automation"><li>Loading saved status…</li></ul></section><section><h2>Data coverage</h2><ul id="coverage"></ul></section><script src="/local/alpaca/app.js"></script></body></html>`;

const APP = `const $=id=>document.getElementById(id);let generation=0,setupVersion=null,rulesVersion=null,rulesBlocked=true,setupBusy=false;
$('mode').value=new URL(location.href).searchParams.get('mode')==='paper'?'paper':'live';
const suffix=()=>'?mode='+$('mode').value;
const money=v=>v==null?'Unavailable':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v);
const items=(id,values)=>{$(id).replaceChildren(...values.map(value=>{const li=document.createElement('li');li.textContent=value;return li;}));};
function show(d){const a=d.automation??{},b=a.buyLimits??{};items('automation',[
'Trading '+(a.rulesApproved===true&&!a.stopped?'approved':'off')+(a.stopped?' · stop switch on':''),
'Price-trigger automation '+(a.enabled?'enabled':'off')+' · '+(a.configuredRules??0)+' configured rules',
'Automatic selling '+(a.automaticSellingAllowed?'allowed by saved policy':'off; owner request required'),
'Buy limits: '+money(b.maxOrderUSD)+' per order · '+money(b.maxDayUSD)+' per day · '+money(b.maxWeekUSD)+' per week',
'Payday schedule '+(a.payday?.anchorDate?'configured':'needs an approved start date')]);
$('summary').replaceChildren(...[['Equity',d.account?.equity],['Cash',d.account?.cash],['Unrealized P/L',d.unrealizedPL],['Invested',d.exposure?.grossMarketValue]].map(([label,value])=>{const card=document.createElement('div');card.className='card';const title=document.createElement('span'),number=document.createElement('strong');title.textContent=label;number.textContent=money(value);card.append(title,number);return card;}));
$('observed').textContent='Observed '+new Date(d.asOf).toLocaleString()+' · '+d.mode+' account';
const names={account:'Account',positions:'Holdings',activities:'Fills and cash movements',orders:'Recent orders',openOrders:'Open orders',history:'Equity history'};items('coverage',Object.entries(names).map(([key,label])=>label+': '+(d.coverage?.[key]===true?'retrieved':'incomplete')));
$('msg').textContent=d.freshness?.failedRefresh?'Latest refresh was incomplete; showing the saved report from the time above.':d.freshness?.stale?'Saved report is older than 36 hours. Refresh to check the account.':d.errors?.length?'Report contains source gaps; review the full report.':'Saved report loaded.';}
function clearKeys(){$('paper-key').value='';$('paper-secret').value='';}
function showSetup(data){setupVersion=data.version;rulesVersion=data.rulesVersion;rulesBlocked=data.automationEnabled===true||Boolean(data.policyIssue);const connected=data.credentialsInstalled===true;const connection=data.validated===true?'Paper account verified'+(data.account?.status?' · '+data.account.status:''):data.connection==='rejected'?'Saved paper keys were rejected by Alpaca':data.connection==='unavailable'?'Paper account could not be checked':'Paper account access pending';items('paper-ready',[connected?'Paper keys installed privately':'Paper keys needed',connection,'Paper trading '+(data.rulesApproved===true?'approved by saved limits':'off until paper limits are approved'),'Automatic trading '+(data.automationEnabled===true?'enabled by saved policy':'off'),...(data.policyIssue?[data.policyIssue]:[])]);$('paper-credentials').open=!connected||data.connection==='rejected';$('connect-paper').disabled=setupBusy||setupVersion==null||rulesBlocked;$('approve-paper').disabled=setupBusy||rulesVersion==null||rulesBlocked;$('paper-policy-hint').textContent=data.automationEnabled===true?'Automatic paper strategies are enabled. Review them before approving trading limits.':data.policyIssue?'Resolve the saved paper policy issue before approving trading limits.':'These limits apply only to fake-money trades. This form does not enable automatic strategies.';const b=data.buyLimits??{};$('paper-symbols').value=(data.allowedSymbols??[]).join(', ');$('paper-order').value=b.maxOrderUSD??'';$('paper-day').value=b.maxDayUSD??'';$('paper-week').value=b.maxWeekUSD??'';$('paper-sales').checked=data.sellingAllowed===true;}
async function loadSetup(turn=generation){$('paper-setup').hidden=$('mode').value!=='paper';if($('paper-setup').hidden)return;try{const response=await fetch('/local/alpaca/api/paper-setup',{cache:'no-store'}),data=await response.json();if(turn!==generation||$('mode').value!=='paper')return;if(!response.ok)throw Error(data.error||'Paper setup unavailable.');showSetup(data);$('setup-msg').textContent=data.credentialsInstalled?'Paper connection is saved.':'Ready for your paper keys.';}catch(error){if(turn===generation){setupVersion=null;rulesVersion=null;rulesBlocked=true;$('connect-paper').disabled=true;$('approve-paper').disabled=true;$('setup-msg').textContent=error.message;}}}
async function load(refresh=false){const turn=++generation;clearKeys();$('paper-setup').hidden=$('mode').value!=='paper';void loadSetup(turn);$('refresh').disabled=true;$('msg').textContent=refresh?'Reading Alpaca…':'Loading saved report…';$('html').href='/local/alpaca/report.html'+suffix();$('csv').href='/local/alpaca/report.csv'+suffix();try{const r=await fetch('/local/alpaca/api/'+(refresh?'refresh':'report')+suffix(),{method:refresh?'POST':'GET',cache:'no-store'});const d=await r.json();if(turn!==generation)return;if(!r.ok)throw Error(d.error||'Report unavailable');show(d);}catch(e){if(turn===generation){$('msg').textContent=e.message;items('automation',['No current report status available.']);$('summary').replaceChildren();$('observed').textContent='';$('coverage').replaceChildren();}}finally{if(turn===generation)$('refresh').disabled=false;}}
$('paper-form').onsubmit=async event=>{event.preventDefault();if(setupBusy)return;if(setupVersion==null||rulesBlocked){clearKeys();$('setup-msg').textContent=rulesBlocked?'Review the saved paper policy before changing the connection.':'Check connection status before saving.';return;}const turn=generation;let body=JSON.stringify({keyId:$('paper-key').value,secretKey:$('paper-secret').value,version:setupVersion});clearKeys();setupBusy=true;$('connect-paper').disabled=true;$('check-paper').disabled=true;$('mode').disabled=true;$('setup-msg').textContent='Verifying the paper account…';try{const pending=fetch('/local/alpaca/api/paper-setup',{method:'POST',headers:{'content-type':'application/json'},body,cache:'no-store'});body='';const response=await pending,data=await response.json();if(turn!==generation)return;if(!response.ok){if(response.status===409)await loadSetup(turn);throw Error(data.error||'Paper connection could not be saved.');}showSetup(data);$('setup-msg').textContent='Paper connection verified and saved.';}catch(error){if(turn===generation)$('setup-msg').textContent=error.message;}finally{body='';clearKeys();setupBusy=false;$('approve-paper').disabled=rulesVersion==null||rulesBlocked;$('connect-paper').disabled=setupVersion==null||rulesBlocked;$('check-paper').disabled=false;$('mode').disabled=false;}};
$('paper-rules').onsubmit=async event=>{event.preventDefault();if(setupBusy||rulesVersion==null||rulesBlocked)return;const turn=generation;const body={version:rulesVersion,allowedSymbols:$('paper-symbols').value.split(/[\\s,]+/).filter(Boolean).map(symbol=>symbol.toUpperCase()),maxOrderUSD:Number($('paper-order').value),maxDayUSD:Number($('paper-day').value),maxWeekUSD:Number($('paper-week').value),allowSales:$('paper-sales').checked};clearKeys();setupBusy=true;$('approve-paper').disabled=true;$('connect-paper').disabled=true;$('check-paper').disabled=true;$('mode').disabled=true;$('setup-msg').textContent='Saving your paper trading limits…';try{const response=await fetch('/local/alpaca/api/paper-rules',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),cache:'no-store'}),data=await response.json();if(turn!==generation)return;if(!response.ok){if(response.status===409)await loadSetup(turn);throw Error(data.error||'Paper limits could not be saved.');}showSetup(data);$('setup-msg').textContent='Paper trading limits approved.';}catch(error){if(turn===generation)$('setup-msg').textContent=error.message;}finally{setupBusy=false;$('approve-paper').disabled=rulesVersion==null||rulesBlocked;$('connect-paper').disabled=setupVersion==null||rulesBlocked;$('check-paper').disabled=false;$('mode').disabled=false;}};
$('check-paper').onclick=()=>loadSetup();addEventListener('pagehide',()=>{generation++;clearKeys();});
$('mode').onchange=()=>{clearKeys();load();};$('refresh').onclick=()=>load(true);load();`;
