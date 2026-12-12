import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, stat, chmod, symlink, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultRules, privateWrite, saveWebullCredentials, webullReadiness, createWebullRuntime, readSavedWebullReport } from '../local-host/webull/runtime.mjs';

const testHomes=[];after(async()=>{for(const home of testHomes)await rm(home,{recursive:true,force:true});});
const initialAt = Date.parse('2026-12-11T20:00:00.000Z');
const token = 'abcdef0123456789abcdef0123456789';
async function fixture({ keys = true, accountId = 'account-a', paper = false } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'webull-runtime-')), mode = paper ? 'paper' : 'live';
  testHomes.push(home);
  const botDir = join(home, '.local/share/webull-bot'), stateDir = join(home, '.local/state/webull-bot');
  await mkdir(botDir, { recursive: true, mode: 0o700 });
  await privateWrite(join(botDir, paper ? 'paper-rules.json' : 'rules.json'), defaultRules(mode));
  await privateWrite(join(botDir, paper ? 'paper-automation.json' : 'automation.json'), { schemaVersion: 1, version: 1, mode, enabled: false, rules: [] });
  if (keys) await saveWebullCredentials({ home, mode, appKey: 'private-app-key', appSecret: 'private-app-secret', accountId, expectedVersion: 0 });
  return { home, botDir, stateDir, paper, mode, keyFile: join(home, 'Vault', `webull-${mode}.json`) };
}
function mockClient({ mode = 'live', failActivities = false, failAccount = false } = {}) {
  const calls = [];
  const read = (name, fn) => async (...args) => { calls.push(name); return fn(...args); };
  return { calls, mode,
    accounts: read('accounts', () => [{ account_id: 'account-a', account_type: 'CASH', account_class: 'INDIVIDUAL_CASH' }, { account_id: 'account-b', account_type: 'CASH', account_class: 'INDIVIDUAL_CASH' }]),
    balance: read('balance', () => { if (failAccount) throw Error('secret account error'); return { total_asset_currency: 'USD', total_net_liquidation_value: '100', total_cash_balance: '100', total_unrealized_profit_loss: '0', account_currency_assets: [{ currency: 'USD', settled_cash: '100', unsettled_cash: '0', frozen_amount: '0', held_amount: '0', buying_power: '100' }] }; }),
    positions: read('positions', () => []), orderHistory: read('orderHistory', () => ({ data: [] })), openOrders: read('openOrders', () => ({ data: [] })),
    cashActivities: read('cashActivities', () => { if (failActivities) throw Error('secret activity error'); return { data: [] }; }),
    createToken: read('createToken', () => ({ token, status: 'PENDING', expires_at: initialAt + 300000 })),
    checkToken: read('checkToken', value => ({ token: value, status: 'NORMAL', expires_at: initialAt + 86400000 })),
    submitOrder: async () => { throw Error('A report attempted a trade.'); },
  };
}

test('missing keys still provide useful local readiness without any network request', async () => {
  const f = await fixture({ keys: false });
  const ready = await webullReadiness(f);
  assert.equal(ready.keysInstalled, false); assert.equal(ready.version, 0); assert.equal(ready.rulesApproved, false); assert.equal(ready.automationEnabled, false);
  assert.deepEqual(ready.buyLimits, { maxOrderUSD: 50, maxDayUSD: 50, maxWeekUSD: 100, minOrderUSD: 1 });
  assert.equal(await readSavedWebullReport(f), null);
  let called = false;
  await assert.rejects(createWebullRuntime({ ...f, clientFactory: () => { called = true; } }), /keys are not installed/);
  assert.equal(called, false);
});

test('credential writes are private, versioned and serialized across simultaneous saves', async () => {
  const f = await fixture({ keys: false });
  const input = { home: f.home, mode: 'live', appKey: 'private-app-key', appSecret: 'private-app-secret', expectedVersion: 0 };
  const results = await Promise.allSettled([saveWebullCredentials(input), saveWebullCredentials(input)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal((await stat(f.keyFile)).mode & 0o777, 0o600);
  assert.equal((await webullReadiness(f)).version, 1);
  assert.doesNotMatch(JSON.stringify(results), /private-app-key|private-app-secret/);
  await assert.rejects(saveWebullCredentials({ ...input, expectedVersion: 1, accountId: 123 }), /valid/);
});

test('insecure or redirected credential files are rejected without exposing their contents', async () => {
  const f = await fixture(); await chmod(f.keyFile, 0o644);
  await assert.rejects(webullReadiness(f), /owner-only/);
  const fresh = await fixture({ keys: false }); await mkdir(join(fresh.home, 'Vault'), { mode: 0o700 });
  await symlink(f.keyFile, fresh.keyFile);
  await assert.rejects(webullReadiness(fresh), /read safely/);
});

test('2FA is explicit, follows documented token fields, and never returns token values', async () => {
  const f = await fixture({ accountId: null }), c = mockClient(), options = [];
  const runtime = await createWebullRuntime({ ...f, now: () => initialAt, clientFactory: option => { options.push(option); return c; } });
  assert.equal(c.calls.length, 0);
  assert.deepEqual(await runtime.checkToken(), { ok: false, status: 'MISSING' });
  const auth = await runtime.authenticate();
  assert.equal(auth.verificationRequired, true); assert.equal(auth.status, 'PENDING'); assert.equal(auth.version, 2);
  const checked = await runtime.checkToken();
  assert.equal(checked.ok, true); assert.equal(checked.status, 'NORMAL'); assert.equal(checked.version, 3);
  assert.equal(options.at(-1).accessToken, token);
  assert.doesNotMatch(JSON.stringify([auth, checked, await webullReadiness(f)]), new RegExp(token + '|private-app-secret'));
  const ready = await webullReadiness(f); assert.equal(ready.tokenInstalled, true); assert.equal(ready.tokenStatus, 'NORMAL');
  const connected = await runtime.connect(); assert.equal(connected.version, 3); assert.equal(connected.accounts.length, 2);
  const selected = await runtime.selectAccount('account-a', 3); assert.equal(selected.version, 4); assert.equal(runtime.accountId, 'account-a');
});

test('invalid token metadata and stale setup versions cannot overwrite credentials', async () => {
  const f = await fixture(), c = mockClient();
  c.createToken = async () => ({ token: 'not-a-token', status: 'NORMAL', expires_at: initialAt + 10000 });
  const runtime = await createWebullRuntime({ ...f, now: () => initialAt, clientFactory: () => c });
  await assert.rejects(runtime.authenticate(), /invalid authentication/); assert.equal((await webullReadiness(f)).version, 1);
  await saveWebullCredentials({ home: f.home, mode: 'live', appKey: 'rotated-key', appSecret: 'rotated-secret', accountId: 'account-b', expectedVersion: 1 });
  await assert.rejects(runtime.connect(), /setup changed/); await assert.rejects(runtime.selectAccount('account-a', 1), /setup changed/);
  assert.equal(c.calls.length, 0);
});

test('report refresh only calls read APIs and keeps complete last-good data on later failure', async () => {
  const f = await fixture(); let at = initialAt, failing = false;
  const c = mockClient();
  c.cashActivities = async () => { c.calls.push('cashActivities'); if (failing) throw Error('secret provider error'); return { data: [] }; };
  const runtime = await createWebullRuntime({ ...f, clientFactory: () => c, now: () => at, clockProvider: async () => { throw Error('Reports must not query the trading clock.'); } });
  const first = await runtime.report({ save: true });
  assert.equal(first.errors.length, 0); assert.equal(first.coverage.history, false);
  assert(c.calls.every(name => ['accounts', 'balance', 'positions', 'cashActivities', 'orderHistory', 'openOrders'].includes(name)));
  const saved = await readSavedWebullReport({ ...f, now: () => at }); assert.equal(saved.asOf, first.asOf); assert.equal(saved.freshness.stale, false);
  at += 60000; failing = true; const failed = await runtime.report({ save: true }); assert.equal(failed.errors.length, 1);
  const retained = await readSavedWebullReport({ ...f, now: () => at });
  assert.equal(retained.asOf, first.asOf); assert.equal(retained.freshness.failedRefresh, true); assert.equal(retained.lastAttempt.asOf, failed.asOf);
  const files = await readdir(join(f.stateDir, 'reports')); assert(files.includes('latest.html')); assert(files.includes('latest.csv'));
  assert.equal((await stat(join(f.stateDir, 'reports', 'latest.json'))).mode & 0o777, 0o600);
});

test('saved reports cannot cross account or environment boundaries', async () => {
  const f = await fixture(), c = mockClient();
  const runtime = await createWebullRuntime({ ...f, now: () => initialAt, clientFactory: () => c });
  await runtime.report({ save: true }); assert.equal((await readSavedWebullReport(f)).accountId, 'account-a');
  await runtime.selectAccount('account-b', 1); assert.equal(await readSavedWebullReport(f), null);
  assert.equal(await readSavedWebullReport({ ...f, paper: true }), null);
  const next = await createWebullRuntime({ ...f, now: () => initialAt + 1000, clientFactory: () => mockClient({ failActivities: true }) });
  const report = await next.report({ save: true }); assert.equal(report.accountId, 'account-b'); assert.equal(report.errors.length, 1);
  const selected = await readSavedWebullReport(f); assert.equal(selected.accountId, 'account-b'); assert.equal(selected.errors.length, 1);
  assert(selected.history.samples.every(sample => sample.asOf !== new Date(initialAt).toISOString()), 'account A history must not enter account B chart');
});

test('failed account refreshes are recorded as null historical gaps after recovery', async () => {
  const f = await fixture(); let at = initialAt, fail = false;
  const c = mockClient(), healthy = c.balance;
  c.balance = async (...args) => { if (fail) throw Error('unavailable'); return healthy(...args); };
  const runtime = await createWebullRuntime({ ...f, now: () => at, clientFactory: () => c });
  await runtime.report({ save: true }); at += 60000; fail = true; await runtime.report({ save: true });
  at += 60000; fail = false; const recovered = await runtime.report({ save: true });
  assert.deepEqual(recovered.history.samples.map(sample => sample.equity), [100, null, 100]);
  assert.equal((await readSavedWebullReport({ ...f, now: () => at })).freshness.failedRefresh, false);
});

test('disabled automation performs no broker calls and leaves approval unchanged', async () => {
  const f = await fixture(), c = mockClient();
  const runtime = await createWebullRuntime({ ...f, now: () => initialAt, clientFactory: () => c });
  const result = await runtime.automation({ dryRun: false });
  assert.equal(result.state, 'disabled'); assert.equal(result.decisions.length, 0); assert.equal(c.calls.length, 0);
  assert.equal(JSON.parse(await readFile(join(f.botDir, 'rules.json'), 'utf8')).approved, false);
});

test('automatic buys and sells recheck their price condition against the engine quote before dispatch', async () => {
  for(const side of ['buy','sell']){
    const f=await fixture(),c=mockClient();let quotes=0,posts=0;
    await privateWrite(join(f.botDir,'rules.json'),{...defaultRules('live'),approved:true,sell:{allowed:true}});
    await privateWrite(join(f.botDir,'automation.json'),{schemaVersion:1,version:1,mode:'live',enabled:true,rules:[{id:'price-rule',symbol:'VOO',side,when:side==='buy'?'at-or-below':'at-or-above',price:10,...(side==='buy'?{usd:5}:{qty:1})}]});
    c.instruments=async()=>({data:[{symbol:'VOO',status:'OC',currency:'USD',sub_category:'ETF',fractionable:true}]});
    c.quote=async(symbol,category)=>{assert.equal(category,'US_ETF');quotes++;const price=quotes===1?10:side==='buy'?11:9;return{symbol,quote_time:initialAt,bids:[{price:String(price)}],asks:[{price:String(price)}]};};
    c.positions=async()=>side==='sell'?[{symbol:'VOO',quantity:'2',currency:'USD',instrument_type:'EQUITY',last_price:'10',legs:[{symbol:'VOO',quantity:'2'}]}]:[];
    c.previewOrder=async()=>({estimated_cost:'10',estimated_transaction_fee:'0'});
    c.submitOrder=async()=>{posts++;throw Error('The changed price must prevent dispatch.');};
    const runtime=await createWebullRuntime({...f,now:()=>initialAt,clientFactory:()=>c,clockProvider:async()=>({is_open:true,timestamp:new Date(initialAt).toISOString(),next_close:new Date(initialAt+3600000).toISOString()})});
    const result=await runtime.automation({dryRun:false});assert.equal(result.ok,false);assert.equal(result.decisions[0].state,'blocked');assert.equal(posts,0);assert.ok(quotes>=2);
  }
});

test('real runtime automates a simulated buy and covered sell, then exports the reconciled report',async()=>{
  const f=await fixture(),c=mockClient(),orders=new Map();let price=10,held=0,settled=100,unsettled=0,posts=0;
  await privateWrite(join(f.botDir,'rules.json'),{...defaultRules('live'),approved:true,sell:{allowed:true}});
  await privateWrite(join(f.botDir,'automation.json'),{schemaVersion:1,version:1,mode:'live',enabled:true,rules:[{id:'entry',symbol:'VOO',side:'buy',when:'at-or-below',price:10,usd:20},{id:'exit',symbol:'VOO',side:'sell',when:'at-or-above',price:11,qty:'all'}]});
  c.instruments=async()=>({data:[{symbol:'VOO',status:'OC',currency:'USD',sub_category:'ETF',fractionable:true}]});
  c.quote=async(symbol,category)=>{assert.equal(category,'US_ETF');return{symbol,quote_time:initialAt,bids:[{price:String(price)}],asks:[{price:String(price)}]};};
  c.balance=async()=>({total_asset_currency:'USD',total_net_liquidation_value:String(settled+unsettled+held*price),total_cash_balance:String(settled+unsettled),total_unrealized_profit_loss:'0',account_currency_assets:[{currency:'USD',settled_cash:String(settled),unsettled_cash:String(unsettled),held_amount:'0',frozen_amount:'0'}]});
  c.positions=async()=>held?[{symbol:'VOO',quantity:String(held),currency:'USD',instrument_type:'EQUITY',last_price:String(price),unrealized_profit_loss:'0',legs:[{symbol:'VOO',quantity:String(held)}]}]:[];
  const group=o=>({combo_type:'NORMAL',orders:[o]});c.orderHistory=async()=>({data:[...orders.values()].map(group)});c.openOrders=async()=>({data:[]});c.orderDetail=async(account,id)=>group(orders.get(id));
  c.previewOrder=async(account,order)=>({estimated_cost:String(Number(order.quantity)*price),estimated_transaction_fee:'0'});
  c.submitOrder=async(account,order)=>{posts++;const qty=Number(order.quantity);if(order.side==='BUY'){held+=qty;settled-=qty*price;}else{held-=qty;unsettled+=qty*price;}orders.set(order.client_order_id,{...order,order_id:'broker-'+order.client_order_id,total_quantity:String(qty),filled_quantity:String(qty),filled_price:String(price),status:'FILLED',place_time_at:new Date(initialAt).toISOString(),filled_time_at:new Date(initialAt).toISOString()});return{};};
  const runtime=await createWebullRuntime({...f,now:()=>initialAt,clientFactory:()=>c,clockProvider:async()=>({is_open:true,timestamp:new Date(initialAt).toISOString(),next_close:new Date(initialAt+3600000).toISOString()})});
  assert.equal((await runtime.automation({dryRun:false})).ok,true);assert.equal(held,2);assert.equal(posts,1);
  assert.equal((await runtime.automation({dryRun:false})).ok,true);assert.equal(posts,1,'daily entry identity must replay');
  price=11;assert.equal((await runtime.automation({dryRun:false})).ok,true);assert.equal(held,0);assert.equal(posts,2);
  const report=await runtime.report({save:true});assert.equal(report.errors.length,0);assert.equal(report.fills.buyNotional,20);assert.equal(report.fills.sellNotional,22);assert.equal(report.performance.realizedPL,null);assert.equal(report.account.settledCash,80);assert.equal(report.account.unsettledCash,22);assert.match(await readFile(join(f.stateDir,'reports/latest.html'),'utf8'),/Webull live trading report/);
});

test('readiness rejects policy-mode confusion rather than falling back to live defaults', async () => {
  const f = await fixture(); await privateWrite(join(f.botDir, 'rules.json'), defaultRules('paper'));
  await assert.rejects(webullReadiness(f), /mode mismatch/);
});

test('readiness reflects the selected-mode kill switch and fails closed on unreadable state', async () => {
  const f = await fixture();
  assert.equal((await webullReadiness(f)).stopped, false);
  await privateWrite(join(f.stateDir, 'STOPPED'), { at: new Date(initialAt).toISOString() });
  assert.equal((await webullReadiness(f)).stopped, true);
  assert.equal((await webullReadiness({ ...f, paper: true })).stopped, false);
  const other = await fixture(); await mkdir(join(other.stateDir, 'STOPPED'));
  await assert.rejects(webullReadiness(other), /stop-switch/);
});
