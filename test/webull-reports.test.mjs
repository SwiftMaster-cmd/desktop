import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBalance, normalizePositions, normalizeOrder, flattenOrders, collectOrders, collectWebullReport, renderWebullReportHtml, webullReportCsv } from '../local-host/webull/reports.mjs';

const at = Date.parse('2026-12-11T20:00:00.000Z');
const balance = () => ({ total_asset_currency: 'USD', total_net_liquidation_value: '1250', total_cash_balance: '1000', total_unrealized_profit_loss: '25', total_day_profit_loss: '5', used_margin: '0', account_currency_assets: [{ currency: 'USD', cash_balance: '1000', settled_cash: '900', unsettled_cash: '100', frozen_amount: '10', held_amount: '20', buying_power: '970' }] });
const order = (id, extra = {}) => ({ order_id: id, client_order_id: 'client-' + id, symbol: 'AAPL', instrument_type: 'EQUITY', side: 'BUY', status: 'FILLED', total_quantity: '2', filled_quantity: '2', filled_price: '10', place_time_at: '2026-12-10T15:00:00.000Z', filled_time_at: '2026-12-10T15:01:00.000Z', ...extra });
const group = (...orders) => ({ combo_type: 'NORMAL', orders });
const client = overrides => ({ mode: 'live', accounts: async () => [{ account_id: 'account-a', account_type: 'CASH', account_class: 'INDIVIDUAL_CASH' }], balance: async () => balance(), positions: async () => [{ symbol: 'AAPL', instrument_type: 'EQUITY', currency: 'USD', quantity: '5', last_price: '50', cost_price: '45', unrealized_profit_loss: '25', legs: [{ symbol: 'AAPL', quantity: '4' }] }],
  orderHistory: async () => ({ data: [group(order('1'))] }), openOrders: async () => ({ data: [] }), cashActivities: async () => ({ data: [] }), ...overrides });

test('balance distinguishes settled cash from buying power and preserves missing values', () => {
  const normal = normalizeBalance(balance());
  assert.equal(normal.settledCash, 900); assert.equal(normal.cash, 1000); assert.equal(normal.buyingPower, 970); assert.equal(normal.frozenCash, 10);
  assert.equal(normalizeBalance({ total_asset_currency: 'USD', total_cash_balance: '' }).cash, null);
  assert.equal(normalizeBalance({ total_asset_currency: 'USD', total_cash_balance: '0' }).cash, 0);
  const raw = balance(); raw.account_currency_assets.push({ currency: 'USD', settled_cash: '1000000' });
  assert.equal(normalizeBalance(raw).settledCash, null, 'duplicate currency entries cannot authorize spend');
});

test('positions never invent available shares or derivative market values', () => {
  const [plain, available, option] = normalizePositions([
    { symbol: 'AAPL', instrument_type: 'EQUITY', quantity: '5', last_price: '50' },
    { symbol: 'VTI', instrument_type: 'EQUITY', quantity: '3', last_price: '20', legs: [{ symbol: 'VTI', quantity: '2' }] },
    { symbol: 'CALL', instrument_type: 'OPTION', quantity: '1', last_price: '10' },
  ]);
  assert.equal(plain.availableQty, null); assert.equal(plain.marketValue, 250);
  assert.equal(available.availableQty, 2); assert.equal(option.marketValue, null);
  assert.throws(() => normalizePositions({ data: [] }));
});

test('order normalizer handles partial fills, milliseconds and unavailable amount reservations', () => {
  const normal = normalizeOrder(order('2', { status: 'PARTIAL_FILLED', filled_quantity: '1.25', filled_price: '11.2', place_time_at: undefined, place_time: '1796914800000' }));
  assert.equal(normal.status, 'partially_filled'); assert.equal(normal.filledNotional, 14); assert.equal(normal.notional, null);
  assert.equal(normal.submittedAt, '2026-12-10T15:00:00.000Z');
  assert.equal(normalizeOrder(order('3', { instrument_type: 'OPTION' })).filledNotional, null);
  assert.equal(normalizeOrder(order('3', { filled_price: '' })).filledNotional, null);
  assert.equal(normalizeOrder(order('3', { filled_quantity: '0', filled_price: null })).filledNotional, 0);
  assert.equal(flattenOrders({ data: [group(order('1'))] }).length, 1);
  assert.throws(() => flattenOrders({ data: [{}] }));
});

test('collectOrders completes every cursor and deduplicates concurrent cumulative fills', async () => {
  const calls = [];
  const c = client({ orderHistory: async (_, query) => {
    calls.push(query);
    return query.pagination_key ? { data: [group(order('2'))] } : { data: [group(order('1', { filled_quantity: '1' }))], pagination_key: 'page-2' };
  }, openOrders: async () => ({ data: [group(order('1', { status: 'PARTIAL_FILLED', filled_quantity: '1.5' }))] }) });
  const result = await collectOrders(c, 'account-a', { after: '2026-10-11T00:00:00Z', until: new Date(at).toISOString() });
  assert.equal(result.complete, true); assert.equal(result.rows.length, 2); assert.equal(result.rows.find(row => row.id === '1').filledQty, 1.5);
  assert.equal(calls.length, 2); assert.equal(calls[1].pagination_key, 'page-2'); assert.equal(calls[1].start_time, '2026-10-11T00:00:00.000Z');
});

test('collectOrders fails closed on cursor loops, missing IDs and provider failures', async () => {
  const loop = await collectOrders(client({ orderHistory: async () => ({ data: [], pagination_key: 'repeat' }) }), 'account-a');
  assert.equal(loop.complete, false); assert.equal(loop.errors.length, 1);
  const failed = await collectOrders(client({ openOrders: async () => { throw new Error('secret provider payload'); } }), 'account-a');
  assert.equal(failed.complete, false); assert.doesNotMatch(JSON.stringify(failed.errors), /secret/);
  const malformed = await collectOrders(client({ orderHistory: async () => ({ data: [group(order(null, { order_id: null, client_order_id: null }))] }) }), 'account-a');
  assert.equal(malformed.complete, false); assert.equal(malformed.rows.length, 0);
});

test('report separates deposits from profit and exposes cumulative fill scope', async () => {
  const c = client({ cashActivities: async () => ({ data: [{ id: 'deposit', account_id: 'account-a', currency: 'USD', activity_type: 'DEPOSIT', activity_sub_type: 'ACH', net_amount: '1000', biz_time: '2026-12-10T14:00:00Z' }] }) });
  const report = await collectWebullReport({ client: c, accountId: 'account-a', mode: 'live', now: () => at });
  assert.equal(report.account.equity, 1250); assert.equal(report.exposure.grossMarketValue, 250); assert.equal(report.exposure.largestPositionPct, 100);
  assert.equal(report.fills.buyNotional, 20); assert.match(report.fills.basis, /Cumulative/);
  assert.equal(report.cashFlow.deposits, 1000); assert.equal(report.performance.totalReturnPct, null); assert.equal(report.performance.realizedPL, null); assert.equal(report.performance.maxDrawdownPct, null);
  assert.equal(report.coverage.history, false); assert.equal(report.history.samples.length, 1); assert.equal(report.errors.length, 0);
});

test('cash activity queries split years and exhaust pagination without duplicate records', async () => {
  const calls = [], janAt = Date.parse('2027-01-02T20:00:00.000Z');
  const c = client({ cashActivities: async (_, query) => {
    calls.push(query);
    if (query.pagination_key) return { data: [] };
    return { data: [{ id: query.start_time.slice(0, 4), account_id: 'account-a', currency: 'USD', activity_type: 'DIVIDENDS', activity_sub_type: 'INCOME', net_amount: '3', biz_time: query.start_time }], pagination_key: 'next' };
  } });
  const report = await collectWebullReport({ client: c, accountId: 'account-a', mode: 'live', now: () => janAt });
  assert.equal(calls.length, 4); assert(calls.every(query => query.start_time.slice(0, 4) === query.end_time.slice(0, 4)));
  assert.equal(report.cashFlow.income, 6); assert.equal(report.activities.length, 2);
});

test('history only uses matching provider mode and account snapshots, with null gaps', async () => {
  const snapshot = { provider: 'webull', mode: 'live', accountId: 'account-a', asOf: '2026-12-10T20:00:00Z', equity: 100, cash: 50 };
  const report = await collectWebullReport({ client: client(), accountId: 'account-a', mode: 'live', now: () => at, snapshots: [snapshot, { ...snapshot, accountId: 'other', asOf: '2026-12-09T20:00:00Z', equity: 900 }, { ...snapshot, mode: 'paper' }, { ...snapshot, provider: 'alpaca' }, { ...snapshot, asOf: '2026-12-11T10:00:00Z', equity: null }] });
  assert.deepEqual(report.history.samples.map(sample => sample.equity), [100, null, 1250]);
  assert.throws(() => renderWebullReportHtml(null));
});

test('source failures and unsupported holdings remain unavailable, not zero or successful coverage', async () => {
  const report = await collectWebullReport({ client: client({ positions: async () => [{ symbol: 'OPTION', instrument_type: 'OPTION', quantity: '2', last_price: '1' }], cashActivities: async () => { throw new Error('private token'); } }), accountId: 'account-a', mode: 'live', now: () => at });
  assert.equal(report.exposure.grossMarketValue, null); assert.equal(report.cashFlow.deposits, null); assert.equal(report.coverage.activities, false);
  assert.doesNotMatch(JSON.stringify(report.errors), /private token/);
  const mismatch = await collectWebullReport({ client: client({ accounts: async () => [{ account_id: 'wrong' }] }), accountId: 'account-a', mode: 'live', now: () => at });
  assert.equal(mismatch.account, null); assert.equal(mismatch.coverage.account, false);
  await assert.rejects(collectWebullReport({ client: client({ mode: 'paper' }), accountId: 'account-a', mode: 'live', now: () => at }), /mode/);
});

test('HTML and CSV escape broker strings and clearly label local snapshots and source gaps', async () => {
  const report = await collectWebullReport({ client: client({ orderHistory: async () => ({ data: [group(order('x', { symbol: '=1+2<script>alert(1)</script>', status: 'FAILED' }))] }) }), accountId: 'account-a', mode: 'live', now: () => at });
  const html = renderWebullReportHtml(report), csv = webullReportCsv(report);
  assert.match(html, /Webull live trading report/); assert.doesNotMatch(html, /<script>/); assert.match(html, /&lt;script&gt;/);
  assert.match(html, /Local snapshots only/); assert.match(csv, /"'=1\+2<script>/);
  assert.equal(csv.includes('\r\n'), true);
});

test('equity chart retains isolated observations around null gaps and positions dates by elapsed time', async () => {
  const report = await collectWebullReport({ client: client(), accountId: 'account-a', mode: 'live', now: () => at });
  report.history.samples = [{ asOf: '2026-12-10T10:00:00Z', equity: 490 }, { asOf: '2026-12-10T11:00:00Z', equity: null }, { asOf: '2026-12-10T20:00:00Z', equity: 500 }];
  const gapped = renderWebullReportHtml(report);
  assert.equal((gapped.match(/<circle /g) ?? []).length, 2);
  assert.doesNotMatch(gapped, /<polyline /, 'missing readings must not be bridged');
  assert.match(gapped, /2026-12-10T10:00:00Z: \$490\.00/);
  assert.match(gapped, /Dec 10/);
  report.history.samples[1].equity = 491;
  assert.match(renderWebullReportHtml(report), /<circle cx="157\.8"/, 'one hour should use one tenth of a ten-hour range');
});

test('full HTML report preserves original observation time in stale and failed-refresh notices', async () => {
  const report = await collectWebullReport({ client: client(), accountId: 'account-a', mode: 'live', now: () => at });
  const stale = renderWebullReportHtml({ ...report, freshness: { stale: true } });
  assert.match(stale, /older than 36 hours/); assert.match(stale, /2026-12-11T20:00:00\.000Z/);
  const failed = renderWebullReportHtml({ ...report, freshness: { stale: false, failedRefresh: true } });
  assert.match(failed, /latest refresh was incomplete/); assert.match(failed, /observations from 2026-12-11T20:00:00\.000Z/);
});
