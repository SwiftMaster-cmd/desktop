import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createEngine } from '../local-host/alpaca/engine.mjs';

const AT = Date.parse('2026-12-11T16:00:00Z');
const baseRules = () => ({ approved: true, mode: 'paper', allowedSymbols: ['VTI', 'VOO'], core: 'VTI', buy: { minOrderUSD: 1, maxOrderUSD: 50, maxDayUSD: 50, maxWeekUSD: 100 }, sell: { allowed: false }, payday: { amountUSD: 50, symbol: 'VTI' }, marketHoursOnly: true, noMargin: true, noShorting: true, noOptions: true });
const order = (payload, extra = {}) => ({ id: 'broker-' + payload.client_order_id, ...payload, status: 'new', filled_qty: '0', filled_avg_price: null, submitted_at: new Date(AT).toISOString(), updated_at: new Date(AT).toISOString(), ...extra });
async function fixture(t) {
  const stateDir = await mkdtemp(join(tmpdir(), 'alpaca-engine-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const rules = baseRules(), account = { id: 'synthetic-account', status: 'ACTIVE', currency: 'USD', cash: '500', non_marginable_buying_power: '500', equity: '500', trading_blocked: false, account_blocked: false };
  const orders = new Map(), fills = [], positions = [{ symbol: 'VTI', qty: '5', qty_available: '5', side: 'long' }, { symbol: 'VOO', qty: '2', qty_available: '2', side: 'long' }];
  const calls = [];
  const broker = { mode: 'paper', account: async () => structuredClone(account), clock: async () => ({ is_open: true, timestamp: new Date(AT).toISOString(), next_close: '2026-12-11T21:00:00Z' }), positions: async () => structuredClone(positions), asset: async symbol => ({ symbol, class: 'us_equity', status: 'active', tradable: true, fractionable: true }),
    read: async () => structuredClone(fills), orders: async ({ status } = {}) => [...orders.values()].filter(o => status !== 'open' || !['filled', 'canceled', 'rejected', 'expired', 'replaced'].includes(o.status)), orderByClientId: async id => orders.get(id) ?? null,
    submitOrder: async payload => { calls.push(payload); const o = order(payload); orders.set(payload.client_order_id, o); return o; } };
  const make = () => createEngine({ broker, loadRules: async () => structuredClone(rules), stateDir, now: () => AT });
  return { stateDir, rules, broker, account, orders, fills, positions, calls, make, engine: await make() };
}
const buy = (requestId = 'buy-1', usd = 30) => ({ side: 'buy', symbol: 'VTI', usd, requestId });

test('unapproved rules, invalid mode and invalid amounts cannot submit', async t => {
  const f = await fixture(t); f.rules.approved = false;
  assert.equal((await f.engine.submit(buy())).state, 'blocked');
  f.rules.approved = true;
  for (const usd of [NaN, Infinity, -1, 0, 1.234, '1e2']) assert.equal((await f.engine.submit(buy('bad-value', usd))).state, 'blocked');
  assert.equal((await f.engine.submit({ ...buy(), requestId: undefined })).state, 'blocked');
  f.rules.mode = 'LIVE'; await assert.rejects(f.engine.status(), /exact mode/);
  f.rules.mode = 'live'; await assert.rejects(f.engine.status(), /mode disagree/);
  assert.equal(f.calls.length, 0);
});

test('different engine instances serialize guard and submission, enforcing pending cash caps', async t => {
  const f = await fixture(t), second = await f.make();
  const results = await Promise.all([f.engine.submit(buy('concurrent-a', 30)), second.submit(buy('concurrent-b', 30))]);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(f.calls.length, 1);
  assert.ok(results.find(r => !r.ok).reasons.some(r => /daily cap/.test(r)));
  assert.equal((await f.engine.status()).spent.reserved, 30);
});

test('request identities reconcile accepted timeouts once and reject changed-payload reuse', async t => {
  const f = await fixture(t);
  f.broker.submitOrder = async payload => { f.calls.push(payload); f.orders.set(payload.client_order_id, order(payload)); throw new Error('timeout after acceptance'); };
  const first = await f.engine.submit(buy('stable-request', 20)), replay = await f.engine.submit(buy('stable-request', 20));
  assert.equal(first.ok, true); assert.equal(replay.replayed, true);
  assert.equal(first.clientOrderId, replay.clientOrderId); assert.ok(first.clientOrderId.length <= 48);
  assert.equal((await f.engine.submit(buy('stable-request', 21))).state, 'conflict');
  assert.equal(f.calls.length, 1);
});

test('unknown submissions block new identities and survive process recreation without duplicate POST', async t => {
  const f = await fixture(t);
  f.broker.submitOrder = async payload => { f.calls.push(payload); throw new Error('network result unknown'); };
  assert.equal((await f.engine.submit(buy('uncertain', 10))).state, 'unknown');
  const recreated = await f.make();
  assert.equal((await recreated.submit(buy('uncertain', 10))).state, 'unknown');
  assert.equal((await recreated.submit(buy('new-id', 10))).state, 'blocked');
  assert.equal(f.calls.length, 1);
});

test('partial fills consume actual dollars and remaining reservations; cancellation frees only remainder', async t => {
  const f = await fixture(t), submitted = await f.engine.submit(buy('partial', 40));
  const o = f.orders.get(submitted.clientOrderId);
  Object.assign(o, { status: 'partially_filled', filled_qty: '1', filled_avg_price: '10' });
  f.fills.push({ id: 'fill-1', activity_type: 'FILL', order_id: o.id, side: 'buy', qty: '1', price: '10', transaction_time: new Date(AT).toISOString() });
  let spent = (await f.engine.status()).spent;
  assert.equal(spent.dayFilled, 10); assert.equal(spent.reserved, 30); assert.equal(spent.day, 40);
  o.status = 'canceled';
  spent = (await f.engine.status()).spent;
  assert.equal(spent.day, 10); assert.equal(spent.reserved, 0);
  assert.equal((await f.engine.submit(buy('after-cancel', 40))).ok, true);
});

test('an acknowledged fill remains reserved while the activity feed lags', async t => {
  const f = await fixture(t);
  f.broker.submitOrder = async payload => { f.calls.push(payload); const o = order(payload, { status: 'filled', filled_qty: '3', filled_avg_price: '10', filled_at: new Date(AT).toISOString() }); f.orders.set(payload.client_order_id, o); return o; };
  assert.equal((await f.engine.submit(buy('filled-before-feed', 30))).ok, true);
  assert.equal((await f.engine.submit(buy('second-buy', 30))).state, 'blocked');
  assert.equal(f.calls.length, 1);
});

test('observed external closed buys remain reserved while their activity records lag', async t => {
  const f = await fixture(t);
  f.orders.set('external-order', order({ client_order_id: 'external-order', symbol: 'VOO', side: 'buy', notional: '30' }, { status: 'filled', filled_qty: '3', filled_avg_price: '10', filled_at: new Date(AT).toISOString() }));
  assert.equal((await f.engine.submit(buy('after-external-buy', 30))).state, 'blocked');
  assert.equal(f.calls.length, 0);
});

test('corrupt or deleted initialized state and truncated broker history fail closed', async t => {
  const f = await fixture(t);
  await f.engine.status();
  await writeFile(join(f.stateDir, 'engine.json'), '{broken');
  await assert.rejects(f.engine.submit(buy()), /corrupt/);
  await unlink(join(f.stateDir, 'engine.json'));
  await assert.rejects(f.engine.submit(buy()), /missing or corrupt/);
  assert.equal(f.calls.length, 0);
  const g = await fixture(t);
  g.broker.orders = async () => Array.from({ length: 500 }, () => ({}));
  await assert.rejects(g.engine.submit(buy()), /truncated/);
  assert.equal(g.calls.length, 0);
});

test('stop or policy changes during preflight prevent the final submission', async t => {
  const f = await fixture(t);
  f.broker.asset = async symbol => { await f.engine.stop(); return { symbol, class: 'us_equity', status: 'active', tradable: true, fractionable: true }; };
  assert.equal((await f.engine.submit(buy())).state, 'blocked');
  assert.equal(f.calls.length, 0);
  const g = await fixture(t);
  g.broker.asset = async symbol => { g.rules.approved = false; return { symbol, class: 'us_equity', status: 'active', tradable: true, fractionable: true }; };
  assert.equal((await g.engine.submit(buy())).state, 'blocked');
  assert.equal(g.calls.length, 0);
});

test('sales preserve owner-only policy, positive long shares and pending-sale reservations', async t => {
  const f = await fixture(t);
  assert.equal((await f.engine.submit({ side: 'sell', symbol: 'VTI', qty: 1, requestId: 'unapproved-sale' })).state, 'blocked');
  for (const qty of [-1, 0, NaN, Infinity, 6]) assert.equal((await f.engine.submit({ side: 'sell', symbol: 'VTI', qty, owner: true, requestId: 'invalid-sale' })).state, 'blocked');
  assert.equal((await f.engine.submit({ side: 'sell', symbol: 'VTI', qty: 3, owner: true, requestId: 'sale-a' })).ok, true);
  assert.equal((await f.engine.submit({ side: 'sell', symbol: 'VTI', qty: 3, owner: true, requestId: 'sale-b' })).state, 'blocked');
  const all = await f.engine.submit({ side: 'sell', symbol: 'VTI', qty: 'all', owner: true, requestId: 'sale-remainder' });
  assert.equal(all.ok, true); assert.equal(f.calls.at(-1).qty, '2');
  f.positions[1].qty = '-2'; f.positions[1].side = 'short';
  assert.equal((await f.engine.submit({ side: 'sell', symbol: 'VOO', qty: 'all', owner: true, requestId: 'short-close' })).state, 'blocked');
  f.positions[1].qty = '2'; f.positions[1].side = 'long'; delete f.positions[1].qty_available;
  assert.equal((await f.engine.submit({ side: 'sell', symbol: 'VOO', qty: '1', owner: true, requestId: 'missing-free-qty' })).state, 'blocked');
});

test('account, asset, cash and fractional restrictions block unsafe buys without POST', async t => {
  const cases = [
    f => { f.account.trading_blocked = true; },
    f => { f.account.trade_suspended_by_user = true; },
    f => { f.account.status = 'SUSPENDED'; },
    f => { f.account.cash = '10'; },
    f => { f.broker.asset = async symbol => ({ symbol, class: 'us_option', status: 'active', tradable: true, fractionable: true }); },
    f => { f.broker.asset = async symbol => ({ symbol, class: 'us_equity', status: 'active', tradable: true, fractionable: false }); }
  ];
  for (const configure of cases) { const f = await fixture(t); configure(f); assert.equal((await f.engine.submit(buy())).state, 'blocked'); assert.equal(f.calls.length, 0); }
});

test('filled sales reserve unmatched shares until the activity feed catches up', async t => {
  const f = await fixture(t);
  f.broker.submitOrder = async payload => { f.calls.push(payload); const o = order(payload, { status: 'filled', filled_qty: payload.qty, filled_avg_price: '10', filled_at: new Date(AT).toISOString() }); f.orders.set(payload.client_order_id, o); return o; };
  const first = await f.engine.submit({ side: 'sell', symbol: 'VTI', qty: 3, owner: true, requestId: 'sell-filled-first' });
  assert.equal(first.ok, true);
  assert.equal((await f.engine.submit({ side: 'sell', symbol: 'VTI', qty: 3, owner: true, requestId: 'sell-during-feed-lag' })).state, 'blocked');
  assert.equal(f.calls.length, 1);
});

test('payday requires a real schedule anchor and reuses one identity per biweekly period', async t => {
  const f = await fixture(t);
  assert.equal((await f.engine.payday()).state, 'blocked');
  f.rules.payday.anchorDate = '2026-12-03'; f.rules.payday.periodDays = 14;
  const first = await f.engine.payday(), replay = await f.engine.payday();
  assert.equal(first.ok, true); assert.equal(replay.replayed, true); assert.equal(f.calls.length, 1);
});

test('Chicago Monday and DST boundaries use actual fill dates and pure calendar week keys', async t => {
  const f = await fixture(t);
  const engine = await createEngine({ broker: f.broker, loadRules: async () => f.rules, stateDir: f.stateDir, now: () => Date.parse('2026-11-02T06:30:00Z') });
  f.fills.push({ id: 'sunday-fill', activity_type: 'FILL', side: 'buy', qty: '1', price: '20', transaction_time: '2026-11-02T05:30:00Z' });
  const spent = (await engine.status()).spent;
  assert.equal(spent.date, '2026-11-02'); assert.equal(spent.weekStart, '2026-11-02'); assert.equal(spent.day, 0); assert.equal(spent.week, 0);
});

test('dry runs use current guards but persist no execution intent or broker order', async t => {
  const f = await fixture(t);
  const result = await f.engine.submit({ side: 'buy', symbol: 'VTI', usd: '10.29', dryRun: true });
  assert.equal(result.ok, true); assert.equal(result.state, 'dry-run'); assert.equal(f.calls.length, 0);
  assert.deepEqual(JSON.parse(await readFile(join(f.stateDir, 'engine.json'), 'utf8')).intents, {});
});

test('a restrictive automation recheck can block but cannot override engine guards', async t => {
  const f = await fixture(t);
  const disabled = await f.engine.submit({ ...buy('callback-disabled'), beforeSubmit: async () => false });
  assert.equal(disabled.state, 'blocked'); assert.equal(f.calls.length, 0);
  assert.deepEqual(JSON.parse(await readFile(join(f.stateDir, 'engine.json'), 'utf8')).intents, {});
  let checks = 0;
  const changedDuringSave = await f.engine.submit({ ...buy('callback-changed'), beforeSubmit: async () => ++checks === 1 });
  assert.equal(checks, 2); assert.equal(changedDuringSave.state, 'blocked'); assert.equal(f.calls.length, 0);
  f.rules.approved = false;
  assert.equal((await f.engine.submit({ ...buy('cannot-override'), beforeSubmit: async () => true })).state, 'blocked');
  assert.equal(f.calls.length, 0);
});

test('market close and stale broker clocks cannot slip through the final submission gate', async t => {
  const f = await fixture(t); let instant = AT;
  const engine = await createEngine({ broker: f.broker, loadRules: async () => f.rules, stateDir: f.stateDir, now: () => instant });
  f.broker.clock = async () => ({ is_open: true, timestamp: new Date(instant).toISOString(), next_close: new Date(AT + 1000).toISOString() });
  const crossing = await engine.submit({ ...buy('cross-market-close'), beforeSubmit: async () => { instant += 700; return true; } });
  assert.equal(crossing.state, 'blocked'); assert.equal(f.calls.length, 0);
  f.broker.clock = async () => ({ is_open: true, timestamp: new Date(AT - 120_000).toISOString(), next_close: '2026-12-11T21:00:00Z' });
  assert.equal((await engine.submit(buy('stale-clock'))).state, 'blocked'); assert.equal(f.calls.length, 0);
});

test('kernel lock survives contenders and releases automatically when its holder process dies', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'alpaca-process-lock-')), events = join(dir, 'events.txt'), stateDir = join(dir, 'state');
  const children = [];
  t.after(async () => { for (const child of children) if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill('SIGKILL'); await ended; } await rm(dir, { recursive: true, force: true }); });
  const module = new URL('../local-host/alpaca/engine.mjs', import.meta.url).href;
  const source = `import {createEngine} from ${JSON.stringify(module)}; import {appendFile} from 'node:fs/promises';
    const [label,hold]=process.argv.slice(1); const broker={mode:'paper',account:async()=>{await appendFile(${JSON.stringify(events)},label+'\\n');if(hold==='yes')await new Promise(()=>setInterval(()=>{},1000));return {id:'shared-account'};},read:async()=>[],orders:async()=>[],clock:async()=>({}),positions:async()=>[]};
    const engine=await createEngine({broker,loadRules:async()=>(${JSON.stringify(baseRules())}),stateDir:${JSON.stringify(stateDir)}});await engine.status();`;
  const launch = (label, hold) => { const child = spawn(process.execPath, ['--input-type=module', '-e', source, label, hold], { stdio: ['ignore', 'pipe', 'pipe'] }); children.push(child); return child; };
  const contents = async () => readFile(events, 'utf8').catch(() => '');
  const first = launch('first', 'yes');
  for (let i = 0; i < 100 && !(await contents()).includes('first'); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await contents(), 'first\n');
  const second = launch('second', 'no'); const secondEnded = once(second, 'exit');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await contents(), 'first\n');
  const firstEnded = once(first, 'exit'); first.kill('SIGKILL'); await firstEnded;
  const [code] = await secondEnded;
  assert.equal(code, 0); assert.equal(await contents(), 'first\nsecond\n');
});

test('paper night trading: extended-hours limit orders before a trading day only; live and unopted rules stay market-hours', async t => {
  const f = await fixture(t), iso = ms => new Date(ms).toISOString();
  f.broker.clock = async () => ({ is_open: false, timestamp: iso(AT), next_open: iso(AT + 10 * 3600e3), next_close: iso(AT + 16 * 3600e3) });
  f.broker.quote = async () => ({ quote: { ap: 101, bp: 99 } });
  assert.match((await f.engine.submit(buy('night-off', 20))).reasons.join(' '), /closed/, 'night trading needs the paper opt-in');
  f.rules.extendedHours = true;
  const r = await f.engine.submit(buy('night-1', 20));
  assert.equal(r.ok, true);
  assert.deepEqual({ ...f.calls[0], client_order_id: 'x' }, { symbol: 'VTI', side: 'buy', type: 'limit', time_in_force: 'day', extended_hours: true, limit_price: '101.00', client_order_id: 'x', qty: '0.198019' });
  f.broker.clock = async () => ({ is_open: false, timestamp: iso(AT), next_open: iso(AT + 60 * 3600e3), next_close: iso(AT + 66 * 3600e3) });
  assert.match((await f.engine.submit(buy('weekend', 5))).reasons.join(' '), /No trading session/, 'no orders on weekends or before holidays');
  f.rules.mode = 'live'; f.broker.mode = 'live';
  await assert.rejects(f.engine.submit(buy('live-night', 5)), /paper-only/);
});
