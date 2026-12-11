import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { codexAccessError } from './codex-tools.mjs';
import { createTradingRuntime } from './alpaca/runtime.mjs';
import { renderReportHtml, reportCsv } from './alpaca/reports.mjs';

export function createAlpacaTools(env, { runtimeFactory = createTradingRuntime, stateDir = join(homedir(), '.local/state/alpaca-bot') } = {}) {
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
body{font:16px/1.5 system-ui;background:#12161b;color:#eef2f7;margin:auto;padding:24px;max-width:850px}h1{font-size:1.6rem}a{color:#a6d6ff}nav{display:flex;gap:14px;flex-wrap:wrap;align-items:center}button,select{font:inherit;border:1px solid #576b7d;background:#203246;color:inherit;padding:10px 14px;border-radius:10px}button:disabled{opacity:.6}section{margin-top:20px;padding:18px;background:#1c242e;border-radius:14px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:12px}.card span,.card strong{display:block}.card strong{font-size:1.5rem}ul{padding-left:20px}#msg{min-height:1.5em}.muted{color:#b9c4d0}@media(max-width:440px){body{padding:14px}.cards{grid-template-columns:1fr 1fr}}</style></head><body>
<h1>Trading reports</h1><p class="muted">Broker-backed balances, fills, exposure and performance coverage. Refreshing only reads the account.</p>
<nav><label>Account <select id="mode"><option value="live">Live</option><option value="paper">Paper</option></select></label><button id="refresh">Refresh report</button><a id="html" href="/local/alpaca/report.html">Open full report</a><a id="csv" href="/local/alpaca/report.csv">Download CSV</a></nav>
<p id="msg" role="status" aria-live="polite"></p><section><h2>Account</h2><div class="cards" id="summary"></div><p class="muted" id="observed"></p></section><section><h2>Automation</h2><ul id="automation"><li>Loading saved status…</li></ul></section><section><h2>Data coverage</h2><ul id="coverage"></ul></section><script src="/local/alpaca/app.js"></script></body></html>`;

const APP = `const $=id=>document.getElementById(id);let generation=0;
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
async function load(refresh=false){const turn=++generation;$('refresh').disabled=true;$('msg').textContent=refresh?'Reading Alpaca…':'Loading saved report…';$('html').href='/local/alpaca/report.html'+suffix();$('csv').href='/local/alpaca/report.csv'+suffix();try{const r=await fetch('/local/alpaca/api/'+(refresh?'refresh':'report')+suffix(),{method:refresh?'POST':'GET',cache:'no-store'});const d=await r.json();if(turn!==generation)return;if(!r.ok)throw Error(d.error||'Report unavailable');show(d);}catch(e){if(turn===generation){$('msg').textContent=e.message;items('automation',['No current status available.']);$('summary').replaceChildren();$('observed').textContent='';$('coverage').replaceChildren();}}finally{if(turn===generation)$('refresh').disabled=false;}}
$('mode').onchange=()=>load();$('refresh').onclick=()=>load(true);load();`;
