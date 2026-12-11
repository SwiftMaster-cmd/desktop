import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectReport, renderReportHtml, reportCsv, writeReport } from '../local-host/alpaca/reports.mjs';
import { AlpacaClient } from '../local-host/alpaca/client.mjs';

const now = Date.parse('2026-12-11T21:00:00Z');
const history = () => ({ timestamp: [1796803200,1796889600,1796976000], equity: [100,105,110], profit_loss: [0,5,10], profit_loss_pct: [0,.05,.1], base_value: 100, timeframe: '1D', cashflow: {} });
const account = () => ({ status: 'ACTIVE', currency: 'USD', cash: '60', equity: '110', buying_power: '60', last_equity: '105', trading_blocked: false, account_blocked: false });
const position = symbol => ({ symbol, side: 'long', qty: '1', qty_available: '1', market_value: '50', cost_basis: '40', avg_entry_price: '40', unrealized_pl: '10' });
function brokerFixture({ activities = [], positions = [position('VTI')], orders = [], openOrders = [], portfolio = history(), acct = account(), readImpl, ordersImpl } = {}) {
  const calls = [];
  return { calls, account: async () => acct, positions: async () => positions,
    orders: async args => { calls.push({ orders: args }); return ordersImpl ? ordersImpl(args) : args.status === 'open' ? openOrders : orders; },
    read: async path => { calls.push({ path }); if (readImpl) return readImpl(path); return path.startsWith('/account/portfolio/history?') ? portfolio : activities; },
  };
}
const fill = (id, side = 'buy', qty = '1', price = '2') => ({ id, activity_type: 'FILL', order_id: 'o-' + id, symbol: 'VTI', side, qty, price, transaction_time: '2026-12-10T15:00:00Z', type: 'partial_fill' });
const collect = broker => collectReport({ broker, mode: 'paper', now: () => now });

test('report uses broker fills, keeps pending orders separate, and exposes supplied automation without credentials', async () => {
  const broker = brokerFixture({ activities: [fill('a'), fill('b','buy','2','3'), fill('c','sell','1','9')],
    orders: [{ id:'accepted', status:'new', symbol:'VTI', side:'buy', submitted_at:'2026-12-11T15:00:00Z', filled_qty:'0' }, { id:'partial', status:'partially_filled', symbol:'VTI', side:'buy', filled_qty:'3', filled_avg_price:'2.6666667' }, { id:'rejected', status:'rejected', symbol:'VOO', side:'sell' }],
    openOrders: [{ id:'partial', status:'partially_filled', symbol:'VTI', side:'buy' }] });
  const r = await collectReport({ broker, mode:'paper', now, automation: { enabled:false, rulesApproved:false, buyLimits:{maxDayUSD:50}, secretKey:'must-not-appear', nested:{token:'must-not-appear'} } });
  assert.equal(r.fills.buy.notional, 8); assert.equal(r.fills.sell.notional, 9); assert.equal(r.fills.executions,3);
  assert.equal(r.orders.pendingCount,1); assert.equal(r.orders.partiallyFilledCount,1); assert.equal(r.orders.rejectedCount,1);
  assert.equal(r.unrealizedPL,10); assert.equal(r.exposure.grossPct,45.4545); assert.equal(r.performance.returnPct,10);
  assert.equal(r.performance.realizedPL,null); assert.equal(r.performance.strategyWinRate,null);
  assert.equal(r.automation.enabled,false); assert.equal(r.automation.buyLimits.maxDayUSD,50);
  assert.ok(!JSON.stringify(r).includes('must-not-appear'));
  assert.ok(broker.calls.some(c => c.path?.includes('cashflow_types=ALL')));
  assert.equal(r.errors.length,0);
});

test('a deposit is reported as external cash, never as investment profit or return', async () => {
  const r = await collect(brokerFixture({ portfolio: { ...history(), equity:[100,150,150], cashflow:{CSD:[0,50,0]} }, activities:[{ id:'deposit', activity_type:'CSD', net_amount:'50', date:'2026-12-10' }] }));
  assert.equal(r.cashflows.netExternal,50); assert.equal(r.performance.equityChangeUSD,50);
  assert.equal(r.performance.returnPct,null); assert.equal(r.performance.maxDrawdownPct,null);
  assert.match(r.performance.reasons.join(' '),/External cashflows/);
});

test('missing fields and history observations remain null instead of silently becoming zero', async () => {
  const r = await collect(brokerFixture({ acct:{...account(),cash:null}, positions:[{...position('VTI'),unrealized_pl:null,market_value:undefined}], portfolio:{...history(),equity:[100,null,110]} }));
  assert.equal(r.cash,null); assert.equal(r.unrealizedPL,null); assert.equal(r.exposure.grossMarketValue,null);
  assert.equal(r.history.series[1].equity,null); assert.equal(r.performance.returnPct,null); assert.equal(r.performance.maxDrawdownPct,null);
  assert.equal(r.coverage.account,false); assert.equal(r.coverage.positions,false); assert.ok(r.errors.length);
  const csv = reportCsv(r); assert.ok(!csv.includes('"cash","",0,'));
});

test('activities paginate by ID and deduplicate repeated partial fills while preserving their incremental quantities', async () => {
  const page = Array.from({length:100},(_,i)=>fill('activity-' + i));
  const broker = brokerFixture({ readImpl:path => {
    if (path.startsWith('/account/portfolio/history?')) return history();
    const q = new URL('http://x' + path).searchParams;
    return q.has('page_token') ? [page[99],fill('final','sell','2','3')] : page;
  } });
  const r = await collect(broker);
  assert.equal(r.coverage.activities,true); assert.equal(r.coverage.activityPages,2);
  assert.equal(r.fills.executions,101); assert.equal(r.fills.buy.notional,200); assert.equal(r.fills.sell.notional,6);
  assert.ok(broker.calls.some(c => c.path?.includes('page_token=activity-99')));
});

test('stalled or failed pagination marks totals unavailable and retains observed rows as partial evidence', async () => {
  const page = Array.from({length:100},(_,i)=>fill('activity-' + i));
  const r = await collect(brokerFixture({ readImpl:path => path.startsWith('/account/portfolio/history?') ? history() : page }));
  assert.equal(r.coverage.activities,false); assert.equal(r.fills.executions,null); assert.equal(r.fills.buy.notional,null);
  assert.equal(r.fills.observedExecutions,100); assert.ok(r.errors.some(e=>e.code==='pagination-stalled'));
  const fail = await collect(brokerFixture({ readImpl:path => { if (path.startsWith('/account/portfolio/history?')) return history(); throw new Error('SECRET-upstream-response'); } }));
  assert.equal(fail.fills.buy.notional,null); assert.equal(fail.cashflows.netExternal,null);
  assert.ok(!JSON.stringify(fail).includes('SECRET-upstream-response'));
});

test('full order pages are followed but timestamp-cursor uncertainty is visible rather than a false complete count', async () => {
  const page = Array.from({length:500},(_,i)=>({id:'o-'+i,status:'filled',symbol:'VTI',submitted_at:new Date(now - i * 1000).toISOString()}));
  let reads = 0;
  const r = await collect(brokerFixture({ ordersImpl: args => args.status==='open' ? [] : ++reads===1 ? page : [] }));
  assert.equal(reads,2); assert.equal(r.orders.observedCount,500); assert.equal(r.orders.count,null);
  assert.equal(r.coverage.orders,false); assert.ok(r.errors.some(e=>e.code==='timestamp-boundary'));
});

test('exports escape hostile symbols and neutralize spreadsheet formulas', async () => {
  const attack = '<img src=x onerror="alert(1)">', formula = '=HYPERLINK("https://example.invalid")';
  const r = await collect(brokerFixture({positions:[position(attack),position(formula)]}));
  const html = renderReportHtml(r), csv = reportCsv(r);
  assert.ok(!html.includes(attack)); assert.ok(html.includes('&lt;img'));
  assert.ok(!html.includes('<script')); assert.ok(!html.includes('src="http'));
  assert.ok(csv.includes('"\'=HYPERLINK(""https://example.invalid"")"'));
});

test('report artifacts are private, individually atomic and reject a redirected directory', async t => {
  const root = await mkdtemp(join(tmpdir(),'alpaca-report-')); t.after(()=>rm(root,{recursive:true,force:true}));
  const directory = join(root,'reports'); await mkdir(directory,{mode:0o755});
  const r = await collect(brokerFixture()), files = await writeReport({report:r,directory});
  assert.equal((await stat(directory)).mode & 0o777,0o700);
  for(const path of Object.values(files)) assert.equal((await stat(path)).mode & 0o777,0o600);
  assert.equal(JSON.parse(await readFile(files.json,'utf8')).schemaVersion,1);
  assert.ok((await readFile(files.html,'utf8')).startsWith('<!doctype html>'));
  assert.ok((await readFile(files.csv,'utf8')).startsWith('"section"'));
  assert.ok(!(await readdir(directory)).some(x=>x.endsWith('.tmp')));
  await symlink(directory,join(root,'alias')); await assert.rejects(writeReport({report:r,directory:join(root,'alias')}),/symbolic link/);
});

test('invalid mode/window inputs fail before any broker call', async () => {
  const broker = brokerFixture();
  await assert.rejects(collectReport({broker,mode:'unknown'}),/explicit live\/paper/);
  await assert.rejects(collectReport({broker,mode:'paper',days:0}),/Report days/);
  assert.equal(broker.calls.length,0);
});

test('the equity chart breaks its path across missing readings and automation uses human labels', async () => {
  const r = await collectReport({broker:brokerFixture({portfolio:{...history(),equity:[100,null,110]}}),mode:'paper',now,automation:{enabled:false,rulesApproved:false,automaticSellingAllowed:false,stopped:true,configuredRules:2,buyLimits:{maxDayUSD:50}}});
  const html = renderReportHtml(r), path = html.match(/data-equity-line d="([^"]+)"/)[1];
  assert.equal((path.match(/M/g)??[]).length,2); assert.equal((path.match(/L/g)??[]).length,0);
  assert.ok(html.includes('aria-labelledby="equity-chart-title equity-chart-desc"'));
  assert.ok(html.includes('Automatic selling allowed')); assert.ok(html.includes('Active — orders blocked'));
  assert.ok(!html.includes('"rulesApproved"')); assert.ok(!html.includes('<pre>'));
  assert.equal(r.coverage.history,false); assert.ok(r.errors.some(e=>e.code==='missing-equity'));
});

test('an empty history has explicit incomplete coverage rather than a zero-value trend', async () => {
  const r = await collect(brokerFixture({portfolio:{timestamp:[],equity:[]}}));
  assert.equal(r.coverage.history,false); assert.equal(r.performance.returnPct,null);
  assert.ok(r.errors.some(e=>e.code==='no-observations'));
  assert.ok(renderReportHtml(r).includes('No equity observations are available to chart.'));
});

test('missing cashflow observations suppress performance rather than implying no transfers', async () => {
  const r = await collect(brokerFixture({portfolio:{...history(),cashflow:{CSD:[0,null,0]}}}));
  assert.equal(r.history.series[1].cashflows.CSD,null); assert.equal(r.coverage.history,false);
  assert.equal(r.performance.returnPct,null); assert.ok(r.errors.some(e=>e.code==='incomplete-cashflows'));
});

test('reports integrate with the actual restricted client using paper GETs only and reject a misleading mode label', async () => {
  const calls = [], broker = new AlpacaClient({mode:'paper',keyId:'paper-key-123',secretKey:'paper-secret-123',fetchImpl:async (url,options)=>{
    calls.push({url,method:options.method}); const path = new URL(url).pathname;
    const data = path.endsWith('/portfolio/history') ? history() : path.endsWith('/account') ? account() : path.endsWith('/positions') ? [position('VTI')] : [];
    return Response.json(data);
  }});
  const r = await collect(broker);
  assert.equal(r.errors.length,0); assert.ok(calls.length>=6);
  assert.ok(calls.every(c=>c.method==='GET'&&c.url.startsWith('https://paper-api.alpaca.markets/v2/')));
  assert.ok(!JSON.stringify(r).includes('paper-secret-123'));
  const before = calls.length; await assert.rejects(collectReport({broker,mode:'live'}),/mode must match/); assert.equal(calls.length,before);
});

test('a failed newer refresh clearly labels the preserved snapshot without replacing its timestamp or values', async () => {
  const report = await collect(brokerFixture()), original = structuredClone(report);
  report.freshness = {ageSeconds:200000,staleAfterSeconds:129600,stale:true,failedRefresh:true};
  report.lastAttempt = {asOf:'2026-12-14T21:00:00Z',errors:[{source:'account',message:'Unavailable'}],coverage:{account:false},account:{equity:999999}};
  const html = renderReportHtml(report);
  assert.ok(html.includes('This saved report is stale.')); assert.ok(html.includes('latest refresh also did not complete'));
  assert.ok(html.includes('last complete report observed ' + original.asOf));
  assert.ok(html.includes('Refresh attempted 2026-12-14T21:00:00Z.'));
  assert.ok(html.includes('$110.00')); assert.ok(!html.includes('999999'));
  assert.equal(report.account.equity,original.account.equity); assert.equal(report.asOf,original.asOf);
  report.freshness.stale = false;
  assert.ok(renderReportHtml(report).includes('The latest refresh did not complete.'));
});
