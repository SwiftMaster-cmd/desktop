import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWebullEngine, quoteValue } from '../local-host/webull/engine.mjs';

const AT = Date.parse('2026-12-11T15:00:00.000Z');
const rawOrder = (overrides = {}) => ({ client_order_id: 'external1', order_id: 'broker-external1', symbol: 'AAPL', side: 'BUY',
  status: 'FILLED', order_type: 'LIMIT', instrument_type: 'EQUITY', support_trading_session: 'CORE', entrust_type: 'QTY',
  time_in_force: 'DAY', total_quantity: '1', filled_quantity: '1', filled_price: '10', limit_price: '10',
  place_time_at: new Date(AT).toISOString(), filled_time_at: new Date(AT).toISOString(), ...overrides });
const group = order => ({ combo_type: 'NORMAL', client_order_id: order.client_order_id, orders: [order] });

async function fixture(t, options = {}) {
  const stateDir = await mkdtemp(join(tmpdir(), 'webull-engine-')); t.after(() => rm(stateDir, { recursive: true, force: true }));
  const rules = { mode: 'paper', approved: true, allowedSymbols: ['AAPL', 'VOO', 'VTI'], core: 'VTI',
    buy: { minOrderUSD: 1, maxOrderUSD: 50, maxDayUSD: 50, maxWeekUSD: 100 }, sell: { allowed: true },
    marketHoursOnly: true, noMargin: true, noShorting: true, noOptions: true, ...options.rules };
  const calls = [], orders = new Map(), shares = new Map(Object.entries(options.shares ?? {}));
  const flags = { settled: options.settled ?? 100, unsettled: options.unsettled ?? 0, frozen: options.frozen ?? 0, held: options.held ?? 0,
    hideDetails: false, hideHistory: false, submitError: false, clockOpen: true, staleQuote: false, accountType: 'CASH', accountClass: 'INDIVIDUAL_CASH',
    usedMargin: undefined, marginCalls: undefined, assetStatus: 'OC', fractionable: true, previewFee: 0, assetCategory: 'COMMON_STOCK', ask: 10, ...options.flags };
  let engine, balances = 0, positions = 0, quotes = 0;
  const client = { mode: 'paper',
    async accounts() { calls.push('accounts'); await options.onAccounts?.(flags, rules); return [{ account_id: 'acc1', account_type: flags.accountType, account_class: flags.accountClass }]; },
    async balance() {
      calls.push('balance'); balances++; await options.onBalance?.(flags, balances);
      return { total_asset_currency: 'USD', total_cash_balance: String(flags.settled + flags.unsettled), total_net_liquidation_value: '100',
        total_market_value: '0', total_unrealized_profit_loss: '0', total_day_profit_loss: '0', used_margin: flags.usedMargin, open_margin_calls: flags.marginCalls,
        account_currency_assets: [{ currency: 'USD', settled_cash: String(flags.settled), unsettled_cash: String(flags.unsettled),
          frozen_amount: String(flags.frozen), held_amount: String(flags.held), cash_balance: String(flags.settled + flags.unsettled), buying_power: '100' }] };
    },
    async positions() {
      calls.push('positions'); positions++; await options.onPositions?.(shares, positions);
      return [...shares].map(([symbol, qty]) => ({ symbol, quantity: String(qty), currency: 'USD', instrument_type: 'EQUITY', last_price: '10',
        cost_price: '10', unrealized_profit_loss: '0', legs: [{ symbol, quantity: String(qty) }] }));
    },
    async instruments(symbols) { calls.push('instruments'); return { data: symbols.map(symbol => ({ symbol, currency: 'USD', status: flags.assetStatus, sub_category: flags.assetCategory, fractionable: flags.fractionable })) }; },
    async quote(symbol, category) {
      assert.equal(typeof symbol, 'string'); assert.equal(category,flags.assetCategory==='ETF'?'US_ETF':'US_STOCK'); calls.push('quote');
      quotes++; await options.onQuote?.(flags,quotes);
      return { symbol, quote_time: String(AT - (flags.staleQuote ? 61_000 : 0)), bids: [{ price: String(flags.ask - 0.01), size: '100' }], asks: [{ price: String(flags.ask), size: '100' }] };
    },
    async openOrders(account, query) { calls.push('openOrders'); return options.openOrders ? options.openOrders(account, query) : { data: [...orders.values()].filter(o => ['PENDING', 'SUBMITTED', 'PARTIAL_FILLED'].includes(o.status)).map(group) }; },
    async orderHistory(account, query) { calls.push('orderHistory'); return options.orderHistory ? options.orderHistory(account, query) : { data: flags.hideHistory ? [] : [...orders.values()].map(group) }; },
    async previewOrder(account, payload) { calls.push('preview'); await options.onPreview?.({ engine, flags, rules, shares }); return { estimated_cost: String(Number(payload.quantity) * Number(payload.limit_price ?? 10)), estimated_transaction_fee: String(flags.previewFee) }; },
    async submitOrder(account, payload) {
      calls.push('submit'); const qty = payload.entrust_type === 'AMOUNT' ? Number(payload.total_cash_amount) / 10 : Number(payload.quantity), cost = qty * 10;
      if (payload.side === 'BUY') { if(!flags.balanceLag)flags.settled -= cost; shares.set(payload.symbol, (shares.get(payload.symbol) ?? 0) + qty); }
      else { if(!flags.positionsLag)shares.set(payload.symbol, (shares.get(payload.symbol) ?? 0) - qty); flags.unsettled += cost; }
      orders.set(payload.client_order_id, rawOrder({ ...payload, order_id: 'broker-' + payload.client_order_id, total_quantity: String(qty),
        filled_quantity: String(qty), filled_price: '10', status: 'FILLED' }));
      if (flags.submitError) throw Error('Network response lost after acceptance');
      return { client_order_id: payload.client_order_id, order_id: 'broker-' + payload.client_order_id };
    },
    async orderDetail(account, id) { calls.push('detail'); if (flags.hideDetails || !orders.has(id)) throw Error('Order not available'); return group(orders.get(id)); },
  };
  const clock = async () => { calls.push('clock'); return { is_open: flags.clockOpen, timestamp: new Date(AT).toISOString(), next_close: new Date(AT + 6 * 3600000).toISOString() }; };
  engine = await createWebullEngine({ client, accountId: 'acc1', loadRules: async () => structuredClone(rules), stateDir, clock, now: () => AT });
  return { client, engine, rules, flags, calls, orders, shares, stateDir, clock };
}

test('unapproved policy blocks before all broker operations', async t => {
  const f = await fixture(t, { rules: { approved: false } });
  const result = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'buy1' });
  assert.equal(result.ok, false); assert.equal(result.state, 'blocked'); assert.deepEqual(f.calls, []);
});

test('documented raw-schema buy, replay and covered sale complete without duplicate POSTs', async t => {
  const f = await fixture(t);
  const buy = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'buy1' });
  assert.equal(buy.ok, true); assert.equal(buy.state, 'terminal'); assert.equal(buy.payload.order_type, 'LIMIT'); assert.equal(buy.payload.quantity, '2');
  assert.match(buy.clientOrderId, /^wb[a-f0-9]{30}$/);
  const replay = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'buy1' });
  assert.equal(replay.ok, true); assert.equal(replay.replayed, true); assert.equal(f.calls.filter(c => c === 'submit').length, 1);
  const conflict = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 21, requestId: 'buy1' }); assert.equal(conflict.state, 'conflict');
  const sell = await f.engine.submit({ side: 'sell', symbol: 'AAPL', qty: 'all', requestId: 'sell1' });
  assert.equal(sell.ok, true); assert.equal(sell.payload.side, 'SELL'); assert.equal(sell.payload.quantity, '2'); assert.equal(f.shares.get('AAPL'), 0);
  assert.equal(f.calls.filter(c => c === 'submit').length, 2);
  const stored = JSON.parse(await readFile(join(f.stateDir, 'engine.json'), 'utf8')); assert.equal(Object.keys(stored.intents).length, 2);
  assert.equal((await stat(join(f.stateDir, 'engine.json'))).mode & 0o777, 0o600);
});

test('small fractional budget uses documented AMOUNT MARKET buy without unsupported preview', async t => {
  const f = await fixture(t);
  const result = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 5, requestId: 'small' });
  assert.equal(result.ok, true); assert.equal(result.payload.entrust_type, 'AMOUNT'); assert.equal(result.payload.total_cash_amount, '5.00');
  assert.equal(result.payload.order_type, 'MARKET'); assert.equal(f.calls.includes('preview'), false);
});

test('unsettled proceeds never fund intraday buys and protected core requires an owner sale', async t => {
  const f = await fixture(t, { settled: 0, unsettled: 100, shares: { VTI: 2 } });
  const buy = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 5, requestId: 'cash' });
  assert.equal(buy.ok, false); assert.match(buy.reasons.join(' '), /settled/);
  const sale = await f.engine.submit({ side: 'sell', symbol: 'VTI', qty: 1, requestId: 'core' });
  assert.equal(sale.ok, false); assert.match(sale.reasons.join(' '), /owner/);
  const owner = await f.engine.submit({ side: 'sell', symbol: 'VTI', qty: 1, owner: true, requestId: 'owner-core' }); assert.equal(owner.ok, true);
});

test('taxable CASH permits absent margin fields; margin, retirement and margin calls block', async t => {
  for (const flags of [{ accountType: 'MARGIN', accountClass: 'INDIVIDUAL_MARGIN' }, { accountClass: 'ROTH_IRA' }, { usedMargin: '1' }, { marginCalls: ['EM'] }]) {
    const f = await fixture(t, { flags }); const result = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 5, requestId: 'blocked' });
    assert.equal(result.ok, false); assert.equal(f.calls.includes('submit'), false);
  }
});

test('local acknowledged fills still consume budget while broker order history lags', async t => {
  const f = await fixture(t);
  assert.equal((await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'first' })).ok, true);
  f.flags.hideHistory = true;
  const second = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 40, requestId: 'second' });
  assert.equal(second.ok, false); assert.match(second.reasons.join(' '), /budget/); assert.equal(f.calls.filter(c => c === 'submit').length, 1);
});

test('partial fills plus remaining open reservations count toward daily caps', async t => {
  const partial = rawOrder({ status: 'PARTIAL_FILLED', total_quantity: '4', filled_quantity: '2' });
  const f = await fixture(t, { orderHistory: async () => ({ data: [group(partial)] }), openOrders: async () => ({ data: [group({ ...partial, filled_quantity: '1' })] }) });
  const result = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'cap' });
  assert.equal(result.ok, false); assert.match(result.reasons.join(' '), /budget/); assert.equal(f.calls.includes('submit'), false);
});

test('preview fees cannot consume unavailable settled cash', async t => {
  const f = await fixture(t, { settled: 20, flags: { previewFee: 1 } });
  const result = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'fees' });
  assert.equal(result.ok, false); assert.match(result.reasons.join(' '), /fees/); assert.equal(f.calls.includes('submit'), false);
});

test('lost acceptance blocks every new identity until original order reconciliation succeeds', async t => {
  const f = await fixture(t, { flags: { hideDetails: true, submitError: true } });
  const input = { side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'ambiguous' };
  const result = await f.engine.submit(input); assert.equal(result.state, 'unknown');
  assert.equal((await f.engine.submit(input)).state, 'unknown');
  const next = await f.engine.submit({ ...input, requestId: 'new-identity' }); assert.equal(next.state, 'blocked');
  assert.equal(f.calls.filter(c => c === 'submit').length, 1);
  f.flags.hideDetails = false;
  assert.equal((await f.engine.reconcile()).ok, true);
  const replay = await f.engine.submit(input); assert.equal(replay.ok, true); assert.equal(replay.replayed, true);
  assert.equal(f.calls.filter(c => c === 'submit').length, 1);
});

test('stale quotes, closed clock, unavailable assets and fractional restrictions block', async t => {
  for (const flags of [{ staleQuote: true }, { clockOpen: false }, { assetStatus: 'CO' }, { fractionable: false }]) {
    const f = await fixture(t, { flags }); const result = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 5, requestId: 'blocked' });
    assert.equal(result.ok, false); assert.equal(f.calls.includes('submit'), false);
  }
});

test('policy revocation and stop switch after preview prevent dispatch', async t => {
  for (const type of ['rules', 'stop']) {
    const f = await fixture(t, { onPreview: async ({ rules, engine }) => { if (type === 'rules') rules.approved = false; else await engine.stop(); } });
    const result = await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'changed' });
    assert.equal(result.ok, false); assert.equal(result.state, 'blocked'); assert.equal(f.calls.includes('submit'), false);
  }
});

test('final cash and share rechecks detect external changes after preview', async t => {
  const cash = await fixture(t, { onBalance: (flags, count) => { if (count === 2) flags.settled = 0; } });
  assert.equal((await cash.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'cash' })).ok, false); assert.equal(cash.calls.includes('submit'), false);
  const shares = await fixture(t, { shares: { AAPL: 4 }, onPositions: (values, count) => { if (count === 2) values.set('AAPL', 0); } });
  assert.equal((await shares.engine.submit({ side: 'sell', symbol: 'AAPL', qty: 4, requestId: 'shares' })).ok, false); assert.equal(shares.calls.includes('submit'), false);
});

test('pending sells reduce free long shares without treating unsettled cash as shares', async t => {
  const pending = rawOrder({ symbol: 'AAPL', side: 'SELL', status: 'SUBMITTED', total_quantity: '3', filled_quantity: '0', filled_price: null });
  const f = await fixture(t, { shares: { AAPL: 4 }, openOrders: async () => ({ data: [group(pending)] }) });
  const result = await f.engine.submit({ side: 'sell', symbol: 'AAPL', qty: 2, requestId: 'sell' });
  assert.equal(result.ok, false); assert.match(result.reasons.join(' '), /free long/);
});

test('pagination repetition and unknown statuses fail closed', async t => {
  const repeated = await fixture(t, { orderHistory: async () => ({ data: [], pagination_key: 'repeat' }) });
  await assert.rejects(repeated.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 5, requestId: 'page' }), /pagination repeated/);
  const unknown = await fixture(t, { openOrders: async () => ({ data: [group(rawOrder({ status: 'MYSTERY' }))] }) });
  await assert.rejects(unknown.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 5, requestId: 'status' }), /unrecognized/);
});

test('kernel lock serializes simultaneous same-identity submissions across engine instances', async t => {
  const f = await fixture(t);
  const other = await createWebullEngine({ client: f.client, accountId: 'acc1', loadRules: async () => structuredClone(f.rules), stateDir: f.stateDir, clock: f.clock, now: () => AT });
  const input = { side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'same' };
  const results = await Promise.all([f.engine.submit(input), other.submit(input)]);
  assert.equal(results.every(result => result.ok), true); assert.equal(results.filter(result => result.replayed).length, 1);
  assert.equal(f.calls.filter(c => c === 'submit').length, 1);
});

test('state cannot be reused across accounts or silently reset after loss', async t => {
  const f = await fixture(t); await f.engine.submit({ side: 'buy', symbol: 'AAPL', usd: 20, requestId: 'first' });
  const saved = JSON.parse(await readFile(join(f.stateDir, 'engine.json'), 'utf8')); saved.accountId = 'another';
  await writeFile(join(f.stateDir, 'engine.json'), JSON.stringify(saved)); await assert.rejects(f.engine.localStatus(), /another account/);
  await rm(join(f.stateDir, 'engine.json')); await assert.rejects(f.engine.localStatus(), /missing or corrupt/);
});

test('quote schema requires exact symbol, finite uncrossed spread and fresh epoch milliseconds', () => {
  const good = { symbol: 'AAPL', quote_time: String(AT), bids: [{ price: '9.99' }], asks: [{ price: '10' }] };
  assert.equal(quoteValue(good, 'AAPL', AT).ask, 10);
  for (const bad of [{ ...good, symbol: 'VOO' }, { ...good, quote_time: '2026-12-11T15:00:00Z' }, { ...good, quote_time: String(AT - 61_000) },
    { ...good, quote_time: String(AT + 6000) }, { ...good, asks: [{ price: '9' }] }, { ...good, bids: [{ price: 'Infinity' }] }, [good]]) assert.equal(quoteValue(bad, 'AAPL', AT), null);
});

test('durable cash ceiling prevents reusing stale settled cash after a confirmed local buy', async t => {
  const f=await fixture(t,{settled:30,flags:{balanceLag:true}});
  assert.equal((await f.engine.submit({side:'buy',symbol:'AAPL',usd:20,requestId:'first'})).ok,true);
  assert.equal(f.flags.settled,30);
  const result=await f.engine.submit({side:'buy',symbol:'AAPL',usd:20,requestId:'second'});
  assert.equal(result.ok,false);assert.match(result.reasons.join(' '),/settled/);assert.equal(f.calls.filter(x=>x==='submit').length,1);
  const s=JSON.parse(await readFile(join(f.stateDir,'engine.json'),'utf8'));assert.equal(s.ledger.cash.remainingCents,1000);
});

test('durable share ceiling prevents selling the same stale provider holdings twice', async t => {
  const f=await fixture(t,{shares:{AAPL:2},flags:{positionsLag:true}});
  assert.equal((await f.engine.submit({side:'sell',symbol:'AAPL',qty:2,requestId:'first'})).ok,true);
  assert.equal(f.shares.get('AAPL'),2);
  const result=await f.engine.submit({side:'sell',symbol:'AAPL',qty:2,requestId:'second'});
  assert.equal(result.ok,false);assert.match(result.reasons.join(' '),/free long/);assert.equal(f.calls.filter(x=>x==='submit').length,1);
});

test('ETF queries use verified category and liquidate-only status permits covered sales', async t => {
  const etf=await fixture(t,{flags:{assetCategory:'ETF'}});
  assert.equal((await etf.engine.submit({side:'buy',symbol:'VOO',usd:20,requestId:'etf'})).ok,true);
  const liquidation=await fixture(t,{shares:{AAPL:2},flags:{assetStatus:'CO'}});
  assert.equal((await liquidation.engine.submit({side:'sell',symbol:'AAPL',qty:2,requestId:'liquidate'})).ok,true);
});

test('final quote context rechecks automation trigger before dispatch', async t => {
  const f=await fixture(t,{onQuote:(flags,n)=>{if(n===2)flags.ask=11;}}),seen=[];
  const result=await f.engine.submit({side:'buy',symbol:'AAPL',usd:20,requestId:'trigger',beforeSubmit:({quote,payload})=>{seen.push(quote.ask);assert.equal(payload.symbol,'AAPL');return quote.ask<=10;}});
  assert.equal(result.ok,false);assert.deepEqual(seen,[10,11]);assert.equal(f.calls.includes('submit'),false);
});

test('old GTC placement is included even when a recent fill falls within weekly budget', async t => {
  const old=rawOrder({place_time_at:'2026-08-01T15:00:00.000Z',total_quantity:'5',filled_quantity:'5'});
  const f=await fixture(t,{rules:{buy:{minOrderUSD:1,maxOrderUSD:50,maxDayUSD:100,maxWeekUSD:100}},orderHistory:async(_,q)=>{assert.equal(q.start_time,'2018-05-21T00:00:00.000Z');return{data:[group(old)]};}});
  const first=await f.engine.submit({side:'buy',symbol:'AAPL',usd:50,requestId:'fifty'});assert.equal(first.ok,true);
  const second=await f.engine.submit({side:'buy',symbol:'AAPL',usd:1,requestId:'one'});assert.equal(second.ok,false);assert.match(second.reasons.join(' '),/budget/);
});

test('previewed fees remain reserved against stale cash after fills and pending acknowledgments', async t => {
  for(const pending of [false,true]) {
    const f=await fixture(t,{settled:40,flags:{balanceLag:true,previewFee:1}});
    if(pending) {
      const original=f.client.submitOrder;
      f.client.submitOrder=async(account,payload)=>{const r=await original(account,payload);const o=f.orders.get(payload.client_order_id);o.status='SUBMITTED';o.filled_quantity='0';o.filled_price=null;o.filled_time_at=null;return r;};
    }
    assert.equal((await f.engine.submit({side:'buy',symbol:'AAPL',usd:20,requestId:'first'})).ok,true);
    f.flags.previewFee=0;
    const result=await f.engine.submit({side:'buy',symbol:'AAPL',usd:20,requestId:'second'});
    assert.equal(result.ok,false);assert.match(result.reasons.join(' '),/settled/);assert.equal(f.calls.filter(x=>x==='submit').length,1);
    const s=JSON.parse(await readFile(join(f.stateDir,'engine.json'),'utf8'));
    assert.equal(s.intents.first.feeReserve,1);assert.equal(s.ledger.cash.remainingCents,pending?3900:1900);
  }
});

test('covered sale proceeds do not replenish cash ceiling and known selling fees reduce it', async t => {
  const f=await fixture(t,{settled:20,shares:{AAPL:2},flags:{previewFee:1}});
  assert.equal((await f.engine.submit({side:'sell',symbol:'AAPL',qty:2,requestId:'sale'})).ok,true);
  f.flags.previewFee=0;
  const buy=await f.engine.submit({side:'buy',symbol:'AAPL',usd:20,requestId:'rebuy'});
  assert.equal(buy.ok,false);assert.match(buy.reasons.join(' '),/settled/);assert.equal(f.calls.filter(x=>x==='submit').length,1);
});
