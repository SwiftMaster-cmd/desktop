import test from 'node:test';
import assert from 'node:assert/strict';
import { runAutomation, validateAutomation } from '../local-host/alpaca/automation.mjs';
import { createEngine } from '../local-host/alpaca/engine.mjs';
import { collectReport } from '../local-host/alpaca/reports.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const at = Date.parse('2026-12-11T16:00:00Z');
const config = () => ({ schemaVersion: 1, version: 1, mode: 'paper', enabled: true, rules: [
  { id: 'entry', symbol: 'VTI', side: 'buy', when: 'at-or-below', price: 300, usd: 20 },
  { id: 'exit', symbol: 'VTI', side: 'sell', when: 'at-or-above', price: 299, qty: 0.01 },
] });
function fixture() {
  const calls = [];
  return { calls, broker: { clock: async () => ({ is_open: true }), quote: async () => ({ quote: { ap: 300, bp: 299, t: new Date(at).toISOString() } }) },
    engine: { submit: async input => { calls.push(input); return { ok: true, state: input.dryRun ? 'dry-run' : 'submitted' }; } } };
}
test('explicit owner thresholds can trigger both directions without granting manual-sale authority', async () => {
  const f = fixture(), settings = config();
  const result = await runAutomation({ ...f, config: settings, mode: 'paper', now: () => at });
  assert.equal(result.decisions.length, 2);
  assert.deepEqual(f.calls.map(x => [x.side, x.owner, x.dryRun]), [['buy', false, true], ['sell', false, true]]);
  const identities = f.calls.map(x => x.requestId);
  await runAutomation({ ...f, config: settings, mode: 'paper', now: () => at, dryRun: false });
  assert.deepEqual(f.calls.slice(2).map(x => x.requestId), identities);
  assert.ok(f.calls.slice(2).every(x => x.dryRun === false));
  const reordered = config();
  reordered.rules = reordered.rules.map(({ id, ...other }) => ({ ...other, ignored: 'extra data', id }));
  await runAutomation({ ...f, config: reordered, mode: 'paper', now: () => at });
  assert.deepEqual(f.calls.slice(4).map(x => x.requestId), identities);
});

test('execution rechecks fresh policy so a disable during a quote read blocks automatic submission', async () => {
  const f = fixture(), settings = config();
  await runAutomation({ ...f, config: settings, mode: 'paper', now: () => at, dryRun: false, loadConfig: async () => ({ ...settings, enabled: false }) });
  assert.ok((await f.calls[0].beforeSubmit()).some(reason => reason.includes('disabled')));
  await runAutomation({ ...f, config: settings, mode: 'paper', now: () => at, dryRun: false });
  assert.ok((await f.calls[2].beforeSubmit()).some(reason => reason.includes('fresh policy')));
});
test('disabled, closed, non-triggered and stale/future quotes never submit an order', async () => {
  const f = fixture();
  assert.match((await runAutomation({ ...f, config: { ...config(), enabled: false }, mode: 'paper', now: () => at })).skipped, /disabled/);
  f.broker.clock = async () => ({ is_open: false });
  assert.match((await runAutomation({ ...f, config: config(), mode: 'paper', now: () => at })).skipped, /closed/);
  f.broker.clock = async () => ({ is_open: true });
  for (const timestamp of [at - 61_000, at + 6_000, NaN]) {
    f.broker.quote = async () => ({ quote: { ap: 300, bp: 299, t: Number.isNaN(timestamp) ? 'invalid' : new Date(timestamp).toISOString() } });
    const result = await runAutomation({ ...f, config: config(), mode: 'paper', now: () => at });
    assert.ok(result.decisions.every(x => x.state === 'stale-or-missing-quote'));
  }
  f.broker.quote = async () => ({ quote: { ap: 301, bp: 298, t: new Date(at).toISOString() } });
  const result = await runAutomation({ ...f, config: config(), mode: 'paper', now: () => at });
  assert.ok(result.decisions.every(x => x.state === 'no-signal'));
  assert.equal(f.calls.length, 0);
  f.broker.quote = async () => ({ quote: { ap: 298, bp: 299, t: new Date(at).toISOString() } });
  await runAutomation({ ...f, config: config(), mode: 'paper', now: () => at });
  assert.equal(f.calls.length, 0);
});
test('unknown accounts, duplicate rules and invalid trade quantities fail before source calls', () => {
  assert.throws(() => validateAutomation(config(), 'live'), /account mode/);
  assert.throws(() => validateAutomation({ ...config(), rules: [config().rules[0], config().rules[0]] }, 'paper'), /unique ID/);
  for (const qty of [0, -1, NaN, Infinity, 'bad']) {
    assert.throws(() => validateAutomation({ ...config(), rules: [{ ...config().rules[1], qty }] }, 'paper'), /positive/);
  }
});

test('the real engine completes a simulated automated buy/sell cycle, reconciles retries and reports broker fills', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'alpaca-cycle-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const orders = [], fills = []; let cash = 100, held = 0, ask = 100, bid = 99;
  const broker = { mode: 'paper',
    account: async () => ({ id: 'synthetic-paper-account', status: 'ACTIVE', currency: 'USD', cash: String(cash), equity: String(cash + held * bid), non_marginable_buying_power: String(cash), buying_power: String(cash), trading_blocked: false, account_blocked: false, trade_suspended_by_user: false }),
    clock: async () => ({ is_open: true, timestamp: new Date(at).toISOString(), next_close: '2026-12-11T21:00:00Z' }),
    asset: async symbol => ({ symbol, class: 'us_equity', status: 'active', tradable: true, fractionable: true }),
    positions: async () => held > 0 ? [{ symbol: 'VOO', side: 'long', qty: String(held), qty_available: String(held), market_value: String(held * bid), unrealized_pl: String(held * (bid - 100)), cost_basis: String(held * 100) }] : [],
    orders: async ({ status }) => status === 'open' ? [] : orders,
    orderByClientId: async id => orders.find(order => order.client_order_id === id) ?? null,
    quote: async () => ({ quote: { ap: ask, bp: bid, t: new Date(at).toISOString() } }),
    read: async path => path.startsWith('/account/portfolio/history') ? { timestamp: [at / 1000 - 86400, at / 1000], equity: [100, cash + held * bid], cashflow: { CSD: [0, 0] } } : fills,
    submitOrder: async payload => {
      const price = payload.side === 'buy' ? ask : bid, qty = payload.side === 'buy' ? Number(payload.notional) / price : Number(payload.qty);
      const order = { ...payload, id: 'synthetic-order-' + (orders.length + 1), qty: String(qty), status: 'filled', filled_qty: String(qty), filled_avg_price: String(price), submitted_at: new Date(at).toISOString(), filled_at: new Date(at).toISOString() };
      held += payload.side === 'buy' ? qty : -qty; cash += (payload.side === 'buy' ? -1 : 1) * qty * price;
      orders.push(order); fills.push({ id: 'synthetic-fill-' + orders.length, order_id: order.id, activity_type: 'FILL', symbol: payload.symbol, side: payload.side, qty: String(qty), price: String(price), transaction_time: new Date(at).toISOString(), type: 'fill' });
      return order;
    } };
  const rules = { mode: 'paper', approved: true, allowedSymbols: ['VTI', 'VOO'], core: 'VTI', buy: { minOrderUSD: 1, maxOrderUSD: 50, maxDayUSD: 50, maxWeekUSD: 100 }, sell: { allowed: true }, marketHoursOnly: true, noMargin: true, noShorting: true, noOptions: true };
  const engine = await createEngine({ broker, loadRules: async () => rules, stateDir, now: () => at });
  let current = { schemaVersion: 1, version: 1, mode: 'paper', enabled: true, rules: [{ id: 'entry', symbol: 'VOO', side: 'buy', when: 'at-or-below', price: 100, usd: 10 }] };
  const run = () => runAutomation({ broker, engine, mode: 'paper', config: current, loadConfig: async () => current, now: () => at, dryRun: false });
  assert.equal((await run()).decisions[0].execution.ok, true);
  assert.equal((await run()).decisions[0].execution.replayed, true);
  assert.equal(orders.length, 1);
  bid = 101; ask = 102;
  current = { ...current, version: 2, rules: [{ id: 'exit', symbol: 'VOO', side: 'sell', when: 'at-or-above', price: 101, qty: 'all' }] };
  assert.equal((await run()).decisions[0].execution.ok, true);
  assert.equal(orders.length, 2);
  assert.equal(held, 0);
  const report = await collectReport({ broker, mode: 'paper', now: () => at });
  assert.equal(report.fills.buy.notional, 10);
  assert.equal(report.fills.sell.notional, 10.1);
  assert.equal(report.orders.pendingCount, 0);
  assert.equal(report.performance.realizedPL, null);
});
