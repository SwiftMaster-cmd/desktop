import { mkdir, readFile, open, rename, unlink, access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const TZ = 'America/Chicago';
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,11}$/;
const TERMINAL = new Set(['filled', 'canceled', 'expired', 'rejected', 'replaced']);
const STATES = new Set(['prepared', 'submitted', 'unknown', 'terminal', 'rejected']);
const ORDER_STATES = new Set(['new', 'partially_filled', 'filled', 'done_for_day', 'canceled', 'expired', 'replaced', 'pending_cancel', 'pending_replace', 'accepted', 'pending_new', 'accepted_for_bidding', 'stopped', 'rejected', 'suspended', 'calculated']);
const decimal = value => /^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(String(value)) && Number.isFinite(Number(value));
const positive = value => decimal(value) && Number(value) > 0;
const cents = value => Math.round(Number(value) * 100);
const centAmount = value => positive(value) && /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(value)) && Number.isSafeInteger(cents(value));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = message => { throw new Error(message); };
const day = instant => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(instant));
const dateShift = (ymd, n) => { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const monday = ymd => dateShift(ymd, -((new Date(ymd + 'T12:00:00Z').getUTCDay() + 6) % 7));

export function validateRules(value) {
  const r = structuredClone(value);
  if (!r || typeof r !== 'object' || !['paper', 'live'].includes(r.mode) || typeof r.approved !== 'boolean') fail('Rules need an exact mode and boolean owner approval.');
  if (!Array.isArray(r.allowedSymbols) || !r.allowedSymbols.length || r.allowedSymbols.length > 100 || r.allowedSymbols.some(s => typeof s !== 'string' || !SYMBOL.test(s)) || new Set(r.allowedSymbols).size !== r.allowedSymbols.length) fail('Rules need a valid, unique allowed-symbol list.');
  const b = r.buy;
  if (!b || !['minOrderUSD', 'maxOrderUSD', 'maxDayUSD', 'maxWeekUSD'].every(k => centAmount(b[k])) || !(+b.minOrderUSD <= +b.maxOrderUSD && +b.maxOrderUSD <= +b.maxDayUSD && +b.maxDayUSD <= +b.maxWeekUSD)) fail('Buy limits must be positive cent amounts in increasing order.');
  if (!r.sell || typeof r.sell.allowed !== 'boolean' || typeof r.marketHoursOnly !== 'boolean') fail('Selling and market-hours rules must be explicit booleans.');
  if (r.extendedHours !== undefined && (typeof r.extendedHours !== 'boolean' || r.extendedHours && r.mode !== 'paper')) fail('Night trading is a paper-only boolean.');
  if (r.noMargin !== true || r.noShorting !== true || r.noOptions !== true) fail('This engine requires cash-only, long-only equity rules.');
  if (r.core !== undefined && !r.allowedSymbols.includes(r.core)) fail('The protected core symbol must be allowed.');
  if (r.payday && (!centAmount(r.payday.amountUSD) || !r.allowedSymbols.includes(r.payday.symbol))) fail('Payday amount and symbol are invalid.');
  return r;
}

async function writeAtomic(path, value) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  const handle = await open(tmp, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value, null, 2) + '\n'); await handle.sync(); } finally { await handle.close(); }
  try { await rename(tmp, path); } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
  const dir = await open(join(path, '..'), 'r');
  try { await dir.sync(); } finally { await dir.close(); }
}
async function exists(path) { try { await access(path); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
async function locked(dir, fn) {
  if (process.platform !== 'linux') fail('This execution engine requires Linux kernel file locking.');
  // flock applies to the shared open file description, not to a pathname or PID file. The child
  // acquires it through inherited fd3; the parent keeps the same description open until finally.
  // Never unlink this persistent lock file: process death releases it in the kernel automatically.
  const lease = await open(join(dir, 'execution.lock'), 'a', 0o600);
  try {
    await new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/flock', ['--exclusive', '--wait', '30', '3'], { stdio: ['ignore', 'ignore', 'ignore', lease.fd] });
      child.once('error', () => reject(new Error('Kernel execution lock could not be acquired.')));
      child.once('exit', code => code === 0 ? resolve() : reject(new Error('Trading is busy; retry the same request identity.')));
    });
    return await fn();
  } finally { await lease.close(); }
}

function clockProblem(clock, at, requireOpen) {
  const timestamp = Date.parse(clock?.timestamp), close = Date.parse(clock?.next_close);
  if (typeof clock?.is_open !== 'boolean' || !Number.isFinite(timestamp) || !Number.isFinite(close) || timestamp > at + 5000 || at - timestamp > 60_000 || close <= timestamp) return 'The broker market clock is missing, stale or invalid.';
  if (requireOpen && (!clock.is_open || at >= close)) return 'The market is closed or closed during preflight.';
  return null;
}

/** Outside regular hours: 'extended' on nights before a trading day (after-hours, overnight, pre-market: the next
 *  open is at most 17.5 hours away), otherwise null. Regular hours: 'regular'. */
export function sessionOf(clock, at) {
  if (clock?.is_open === true) return 'regular';
  const next = Date.parse(clock?.next_open);
  return Number.isFinite(next) && next > at && next - at <= 17.5 * 3600e3 ? 'extended' : null;
}
const easternHour = at => Number(new Date(at).toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }));

function checkedOrder(order, expectedId) {
  if (!order || typeof order.id !== 'string' || !order.id || !ORDER_STATES.has(order.status) || typeof order.client_order_id !== 'string' || expectedId && order.client_order_id !== expectedId || !['buy', 'sell'].includes(order.side) || !SYMBOL.test(order.symbol ?? '')) fail('Broker order identity or status could not be verified.');
  if (!decimal(order.filled_qty ?? '0') || Number(order.filled_qty) > 0 && !positive(order.filled_avg_price)) fail('Broker fill values could not be verified.');
  return Object.fromEntries(['id', 'client_order_id', 'symbol', 'side', 'status', 'notional', 'qty', 'filled_qty', 'filled_avg_price', 'submitted_at', 'filled_at', 'updated_at', 'limit_price'].filter(k => order[k] !== undefined).map(k => [k, order[k]]));
}
const intentView = i => ({ requestId: i.requestId, clientOrderId: i.clientOrderId, state: i.state, side: i.side, symbol: i.symbol, createdAt: i.createdAt, ...(i.order ? { order: i.order } : {}) });

export async function createEngine({ broker, loadRules, stateDir, now = () => Date.now() } = {}) {
  if (!broker || typeof loadRules !== 'function' || typeof stateDir !== 'string') fail('Broker, rules loader and state directory are required.');
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const file = join(stateDir, 'engine.json'), marker = join(stateDir, 'initialized.json'), stopped = join(stateDir, 'STOPPED');
  const rules = async () => { const r = validateRules(await loadRules()); if (broker.mode !== r.mode) fail('Broker and rules mode disagree; execution stopped.'); return r; };
  async function load(r) {
    let s;
    try { s = JSON.parse(await readFile(file, 'utf8')); }
    catch (e) {
      if (e.code !== 'ENOENT' || await exists(marker)) fail('Trading state is missing or corrupt; execution stopped for review.');
      return { schema: 1, mode: r.mode, accountId: null, intents: {} };
    }
    if (s.schema !== 1 || s.mode !== r.mode || !(s.accountId === null || typeof s.accountId === 'string') || !s.intents || typeof s.intents !== 'object' || Array.isArray(s.intents) || Object.keys(s.intents).length > 10000) fail('Trading state is invalid or belongs to a different mode.');
    for (const [id, i] of Object.entries(s.intents)) {
      if (id !== i.requestId || !STATES.has(i.state) || !/^[a-f0-9]{64}$/.test(i.fingerprint ?? '') || !/^[A-Za-z0-9_.:-]{1,48}$/.test(i.clientOrderId ?? '') || !['buy', 'sell'].includes(i.side) || !SYMBOL.test(i.symbol ?? '') || !Number.isFinite(Date.parse(i.createdAt))) fail('Trading intent history is corrupt; execution stopped.');
      if (i.order) checkedOrder(i.order, i.clientOrderId);
    }
    return s;
  }
  async function save(s) { await writeAtomic(file, s); if (!await exists(marker)) await writeAtomic(marker, { schema: 1, mode: s.mode }); }
  function bind(s, a) {
    if (!a || typeof a.id !== 'string' || !a.id) fail('Broker account identity could not be verified.');
    if (s.accountId && s.accountId !== a.id) fail('Broker account changed; use separately reviewed account state.');
    s.accountId = a.id;
  }
  async function sync(s) {
    for (const i of Object.values(s.intents)) {
      if (i.state === 'terminal' || i.state === 'rejected') continue;
      const o = await broker.orderByClientId(i.clientOrderId);
      if (o) { i.order = checkedOrder(o, i.clientOrderId); i.state = TERMINAL.has(o.status) ? 'terminal' : 'submitted'; }
      else i.state = 'unknown';
    }
    await save(s);
  }
  async function budget(s) {
    const date = day(now()), week = monday(date);
    // Start before the Chicago week boundary; filter the actual fill timestamps below.
    const after = dateShift(week, -1) + 'T00:00:00Z', until = new Date(now() + 1000).toISOString();
    let token, complete = false; const activities = [], seen = new Set();
    for (let page = 0; page < 50; page++) {
      const q = new URLSearchParams({ after, until, direction: 'asc', page_size: '100' });
      if (token) q.set('page_token', token);
      const rows = await broker.read('/account/activities/FILL?' + q);
      if (!Array.isArray(rows) || rows.length > 100) fail('Broker fill history is malformed.');
      for (const a of rows) {
        if (!a || typeof a.id !== 'string' || seen.has(a.id)) fail('Broker fill pagination is incomplete or repeated.');
        seen.add(a.id); activities.push(a);
      }
      if (rows.length < 100) { complete = true; break; }
      token = rows.at(-1).id;
    }
    if (!complete) fail('Broker fill history exceeded its safe pagination bound.');
    const [openOrders, recentOrders] = await Promise.all([
      broker.orders({ status: 'open', limit: 500, direction: 'asc' }),
      broker.orders({ status: 'all', after, until, limit: 500, direction: 'asc' }),
    ]);
    if (!Array.isArray(openOrders) || openOrders.length >= 500) fail('Broker open-order history is truncated or malformed.');
    if (!Array.isArray(recentOrders) || recentOrders.length >= 500) fail('Broker recent-order history is truncated or malformed.');
    const recentMap = new Map();
    for (const o of recentOrders) { const checked = checkedOrder(o); if (recentMap.has(checked.id)) fail('Broker returned duplicate recent orders.'); recentMap.set(checked.id, checked); }
    const openMap = new Map();
    for (const o of openOrders) {
      const checked = checkedOrder(o);
      if (openMap.has(checked.id)) fail('Broker returned duplicate open orders.');
      openMap.set(checked.id, checked);
    }
    for (const i of Object.values(s.intents)) if (i.state === 'submitted' && i.order && !TERMINAL.has(i.order.status)) openMap.set(i.order.id, i.order);
    let dayFilled = 0, weekFilled = 0, reserved = 0;
    const recordedFillCost = new Map(), recordedFillQty = new Map();
    for (const a of activities) {
      if (a.activity_type && a.activity_type !== 'FILL') fail('Broker returned an unexpected activity in fill history.');
      if (!['buy', 'sell'].includes(a.side) || !positive(a.qty) || !positive(a.price) || !Number.isFinite(Date.parse(a.transaction_time))) fail('Broker fill values are invalid.');
      if (a.order_id) recordedFillQty.set(a.order_id, (recordedFillQty.get(a.order_id) ?? 0) + Number(a.qty));
      if (a.side !== 'buy') continue;
      const dateOfFill = day(a.transaction_time), cost = Math.ceil(Number(a.qty) * Number(a.price) * 100 - 1e-7);
      if (a.order_id) recordedFillCost.set(a.order_id, (recordedFillCost.get(a.order_id) ?? 0) + cost);
      if (dateOfFill === date) dayFilled += cost;
      if (dateOfFill >= week && dateOfFill <= date) weekFilled += cost;
    }
    for (const o of openMap.values()) {
      if (o.side !== 'buy') continue;
      let total;
      if (positive(o.notional)) total = Math.ceil(Number(o.notional) * 100 - 1e-7);
      else if (positive(o.qty) && positive(o.limit_price)) total = Math.ceil(Number(o.qty) * Number(o.limit_price) * 100);
      else fail('An open buy has unbounded cash exposure; review it before automated trading.');
      const filled = Math.floor(Number(o.filled_qty ?? 0) * Number(o.filled_avg_price ?? 0) * 100 + 1e-7);
      reserved += Math.max(0, total - filled);
    }
    // The broker may acknowledge fills before they appear in activities. Reserve that unmatched cost
    // conservatively until the authoritative fill feed catches up; never open a cap gap between polls.
    const fillOrders = new Map([...recentMap, ...openMap, ...Object.values(s.intents).filter(i => i.order).map(i => [i.order.id, i.order])]);
    const unreconciledSellShares = [];
    for (const o of fillOrders.values()) {
      const filledDate = o.filled_at ?? o.updated_at ?? o.submitted_at;
      if (!positive(o.filled_qty) || !Number.isFinite(Date.parse(filledDate)) || day(filledDate) < week) continue;
      if (o.side === 'sell') {
        const unmatched = Math.max(0, Number(o.filled_qty) - (recordedFillQty.get(o.id) ?? 0));
        if (unmatched) unreconciledSellShares.push({ symbol: o.symbol, qty: unmatched });
        continue;
      }
      const filledCost = Math.ceil(Number(o.filled_qty) * Number(o.filled_avg_price) * 100 - 1e-7);
      reserved += Math.max(0, filledCost - (recordedFillCost.get(o.id) ?? 0));
    }
    return { date, weekStart: week, dayFilled: dayFilled / 100, weekFilled: weekFilled / 100, reserved: reserved / 100,
      day: (dayFilled + reserved) / 100, week: (weekFilled + reserved) / 100, openOrders: [...openMap.values()], unreconciledSellShares };
  }
  async function status() {
    return locked(stateDir, async () => {
      const r = await rules(), s = await load(r), a = await broker.account(); bind(s, a); await sync(s);
      const [clock, positions, spent] = await Promise.all([broker.clock(), broker.positions(), budget(s)]);
      return { ok: true, mode: r.mode, approved: r.approved, stopped: await exists(stopped), account: { status: a.status, cash: a.cash, equity: a.equity, tradingBlocked: a.trading_blocked, accountBlocked: a.account_blocked }, clock, positions, spent,
        cash: decimal(a.cash) ? Number(a.cash) : null, equity: decimal(a.equity) ? Number(a.equity) : null, marketOpen: typeof clock?.is_open === 'boolean' ? clock.is_open : null, nextOpen: clock?.next_open ?? null,
        allowed: r.allowedSymbols, caps: r.buy, sellAutomationAllowed: r.sell.allowed, paydayConfigured: !!r.payday?.anchorDate && r.payday?.periodDays === 14,
        intents: Object.values(s.intents).map(intentView), checkedAt: new Date(now()).toISOString() };
    });
  }
  async function submit(input) {
    return locked(stateDir, async () => {
      const r = await rules(), snapshot = hash(r), s = await load(r);
      const side = input?.side, symbol = String(input?.symbol ?? '').toUpperCase(), owner = input?.owner === true, dryRun = input?.dryRun === true;
      const requestId = String(input?.requestId ?? (dryRun ? 'dry-run' : '')), reasons = [];
      if (input?.beforeSubmit !== undefined && typeof input.beforeSubmit !== 'function') reasons.push('The final authorization check is invalid.');
      if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(requestId)) reasons.push('A stable request identity is required.');
      if (!['buy', 'sell'].includes(side) || !SYMBOL.test(symbol)) reasons.push('Choose a valid buy/sell symbol.');
      if (!r.approved) reasons.push('Trading rules have not been approved by the owner.');
      if (await exists(stopped)) reasons.push('The kill switch is on.');
      if (!r.allowedSymbols.includes(symbol)) reasons.push('The symbol is not allowed.');
      if (side === 'buy' && !centAmount(input.usd)) reasons.push('Buy amount must be a positive finite cent amount.');
      if (side === 'sell' && input.qty !== 'all' && !positive(input.qty)) reasons.push('Sell quantity must be positive and finite.');
      if (side === 'sell' && !owner && (!r.sell.allowed || symbol === r.core)) reasons.push('This sale requires an explicit owner command.');
      if (reasons.length) return { ok: false, state: 'blocked', reasons };
      const fingerprint = hash({ mode: r.mode, side, symbol, usd: side === 'buy' ? cents(input.usd) : null, qty: side === 'sell' ? String(input.qty) : null, owner });
      const prior = s.intents[requestId];
      if (prior && prior.fingerprint !== fingerprint) return { ok: false, state: 'conflict', reasons: ['Request identity was already used for a different order.'] };
      const a = await broker.account(); bind(s, a); await sync(s);
      if (prior) return { ok: prior.state === 'submitted' || prior.state === 'terminal' && prior.order?.status === 'filled', ...intentView(prior), replayed: true };
      if (Object.values(s.intents).some(i => i.state === 'unknown' || i.state === 'prepared')) return { ok: false, state: 'blocked', reasons: ['An earlier order is unconfirmed; reconcile it before any new submission.'] };
      const [clock, asset, positions, spent] = await Promise.all([broker.clock(), broker.asset(symbol), broker.positions(), budget(s)]);
      if (a.status !== 'ACTIVE' || a.trading_blocked !== false || a.account_blocked !== false || a.trade_suspended_by_user === true) reasons.push('The account is inactive or trading is blocked.');
      if (a.currency !== 'USD') reasons.push('This engine requires a USD cash equity account.');
      const nightOk = r.mode === 'paper' && r.extendedHours === true, extended = nightOk && clock?.is_open === false;
      const initialClockProblem = clockProblem(clock, now(), r.marketHoursOnly && !nightOk) ?? (extended && !sessionOf(clock, now()) ? 'No trading session right now (nights are open only before a trading day).' : null);
      if (initialClockProblem) reasons.push(initialClockProblem);
      if (extended && asset?.overnight_tradable === false && (easternHour(now()) >= 20 || easternHour(now()) < 4)) reasons.push('This stock does not trade overnight.');
      if (!asset || asset.symbol !== symbol || asset.class !== 'us_equity' || asset.status !== 'active' || asset.tradable !== true) reasons.push('The asset is not an active tradable US equity.');
      let qty;
      if (!Array.isArray(positions)) fail('Broker positions are malformed.');
      if (side === 'buy') {
        const usd = Number(input.usd), b = r.buy;
        if (asset?.fractionable !== true) reasons.push('Notional buys require a fractionable asset.');
        if (usd < b.minOrderUSD || usd > b.maxOrderUSD) reasons.push('The amount is outside the per-order limits.');
        if (cents(spent.day) + cents(usd) > cents(b.maxDayUSD)) reasons.push('The buy would exceed the daily cap.');
        if (cents(spent.week) + cents(usd) > cents(b.maxWeekUSD)) reasons.push('The buy would exceed the weekly cap.');
        if (!decimal(a.cash) || !decimal(a.non_marginable_buying_power)) reasons.push('Cash buying power could not be verified.');
        else if (usd > Math.max(0, Math.min(Number(a.cash), Number(a.non_marginable_buying_power)) - spent.reserved)) reasons.push('Insufficient unreserved cash; borrowing is disabled.');
      } else {
        const p = positions.find(p => p.symbol === symbol), held = Number(p?.qty);
        if (!p || !positive(p.qty) || p.side && p.side !== 'long') reasons.push('No positive long position is available.');
        const pending = spent.openOrders.filter(o => o.side === 'sell' && o.symbol === symbol).reduce((sum, o) => {
          if (!positive(o.qty) || !decimal(o.filled_qty ?? 0)) fail('An existing sale has an unverifiable remaining quantity.');
          return sum + Math.max(0, Number(o.qty) - Number(o.filled_qty ?? 0));
        }, 0) + spent.unreconciledSellShares.filter(o => o.symbol === symbol).reduce((sum, o) => sum + o.qty, 0);
        let available = held - pending;
        if (!decimal(p?.qty_available)) reasons.push('Authoritative free share quantity could not be verified.');
        else available = Math.min(available, Number(p.qty_available));
        qty = input.qty === 'all' ? Math.floor(available * 1e9) / 1e9 : Number(input.qty);
        if (!Number.isFinite(qty) || qty <= 0 || qty > available + 1e-9) reasons.push('Sale exceeds unreserved long shares.');
        if (Number.isFinite(qty) && !Number.isInteger(qty) && asset?.fractionable !== true) reasons.push('The asset does not support fractional shares.');
      }
      const clientOrderId = 'desktop-' + hash({ mode: r.mode, account: s.accountId, requestId }).slice(0, 40);
      let payload = { symbol, side, type: 'market', time_in_force: 'day', client_order_id: clientOrderId,
        ...(side === 'buy' ? { notional: Number(input.usd).toFixed(2) } : { qty: Number(qty).toFixed(9).replace(/\.?0+$/, '') }) };
      if (extended && !reasons.length) {
        // Night orders are limit orders: 1% through the latest quote midpoint, so they fill near the price or not at all.
        let mid = null;
        try { const q = (await broker.quote(symbol))?.quote ?? {}, ap = Number(q.ap), bp = Number(q.bp); mid = ap > 0 && bp > 0 ? (ap + bp) / 2 : ap > 0 ? ap : bp > 0 ? bp : null; } catch { /* below */ }
        if (!mid) reasons.push('No price is available for a night order.');
        else {
          const limit = Math.round(mid * (side === 'buy' ? 1.01 : 0.99) * 100) / 100;
          const shares = side === 'buy' ? Math.floor(Number(input.usd) / limit * 1e6) / 1e6 : qty;
          if (!(shares > 0)) reasons.push('The amount is too small for one night order.');
          else if (!Number.isInteger(shares) && asset?.fractionable !== true) reasons.push('The asset does not support fractional shares.');
          payload = { symbol, side, type: 'limit', time_in_force: 'day', extended_hours: true, limit_price: limit.toFixed(2), client_order_id: clientOrderId, qty: Number(shares).toFixed(9).replace(/\.?0+$/, '') };
        }
      }
      if (reasons.length) return { ok: false, state: 'blocked', reasons, spent };
      const authorize = async () => {
        if (!input.beforeSubmit) return [];
        try {
          const result = await input.beforeSubmit();
          if (result === true) return [];
          if (Array.isArray(result) && result.length && result.every(x => typeof x === 'string')) return result.map(x => x.slice(0, 240));
          return ['Automation authorization changed or was disabled before submission.'];
        } catch { return ['Automation authorization could not be verified before submission.']; }
      };
      const authorizationReasons = await authorize();
      if (authorizationReasons.length) return { ok: false, state: 'blocked', reasons: authorizationReasons };
      if (dryRun) return { ok: true, state: 'dry-run', dryRun: true, payload, spent };
      if (Object.keys(s.intents).length >= 10000) fail('Intent archive reached its safety limit; review before trading.');
      // Persist before sending. A crash or timeout leaves a durable identity to reconcile, never a fresh retry identity.
      const i = { requestId, clientOrderId, fingerprint, side, symbol, state: 'prepared', createdAt: new Date(now()).toISOString(), reason: String(input.reason ?? '').slice(0, 240), payload };
      s.intents[requestId] = i; await save(s);
      let finalClock;
      try { finalClock = await broker.clock(); } catch { /* Failure is closed by clockProblem below. */ }
      const finalAuthorizationReasons = await authorize();
      if (finalAuthorizationReasons.length) { i.state = 'rejected'; i.failure = 'Final automation authorization was denied.'; await save(s); return { ok: false, state: 'blocked', reasons: finalAuthorizationReasons, clientOrderId }; }
      const stopRequested = await exists(stopped), policyChanged = hash(await rules()) !== snapshot;
      const finalClockProblem = clockProblem(finalClock, now(), r.marketHoursOnly && !extended) ?? (extended && !sessionOf(finalClock, now()) ? 'The night session closed during preflight.' : null);
      if (stopRequested || policyChanged || finalClockProblem) { i.state = 'rejected'; i.failure = finalClockProblem ?? 'Local stop or rules change before submission.'; await save(s); return { ok: false, state: 'blocked', reasons: [i.failure], clientOrderId }; }
      try {
        i.order = checkedOrder(await broker.submitOrder(payload), clientOrderId);
        i.state = TERMINAL.has(i.order.status) ? 'terminal' : 'submitted';
      } catch (e) {
        // Even an HTTP rejection may be a duplicate identity response after an earlier acceptance.
        try {
          const found = await broker.orderByClientId(clientOrderId);
          if (found) { i.order = checkedOrder(found, clientOrderId); i.state = TERMINAL.has(found.status) ? 'terminal' : 'submitted'; }
          else i.state = e.status >= 400 && e.status < 500 && ![408, 409, 429].includes(e.status) ? 'rejected' : 'unknown';
        } catch { i.state = 'unknown'; }
        i.failure = i.state === 'unknown' ? 'Order result is unconfirmed; reconcile before further trading.' : 'Broker submission did not succeed.';
      }
      await save(s);
      return { ok: i.state === 'submitted' || i.state === 'terminal' && i.order?.status === 'filled', ...intentView(i), ...(i.failure ? { message: i.failure } : {}) };
    });
  }
  async function payday({ dryRun = false } = {}) {
    const r = await rules(), p = r.payday;
    if (!p || !/^\d{4}-\d\d-\d\d$/.test(p.anchorDate ?? '') || p.periodDays !== 14 || !Number.isFinite(Date.parse(p.anchorDate + 'T00:00:00Z')) || new Date(p.anchorDate + 'T00:00:00Z').toISOString().slice(0, 10) !== p.anchorDate) return { ok: false, state: 'blocked', reasons: ['A reviewed biweekly payday anchor date is required before automatic buying.'] };
    const currentDay = day(now()), elapsed = Math.floor((Date.parse(currentDay + 'T00:00:00Z') - Date.parse(p.anchorDate + 'T00:00:00Z')) / 86400000);
    if (elapsed < 0) return { ok: true, state: 'skipped', reason: 'The first approved payday has not arrived.' };
    const period = Math.floor(elapsed / 14), start = dateShift(p.anchorDate, period * 14);
    return submit({ side: 'buy', symbol: p.symbol, usd: p.amountUSD, requestId: 'payday-' + start, dryRun, reason: 'Approved biweekly payday buy' });
  }
  async function reconcile() {
    return locked(stateDir, async () => { const r = await rules(), s = await load(r), a = await broker.account(); bind(s, a); await sync(s); return { ok: !Object.values(s.intents).some(i => i.state === 'unknown'), intents: Object.values(s.intents).map(intentView), checkedAt: new Date(now()).toISOString() }; });
  }
  // Stop intentionally does not wait for an in-flight order lock: preflight rechecks it immediately before submission.
  async function stop() { const h = await open(stopped, 'w', 0o600); try { await h.writeFile(new Date(now()).toISOString()); await h.sync(); } finally { await h.close(); } const dir = await open(stateDir, 'r'); try { await dir.sync(); } finally { await dir.close(); } return { ok: true, stopped: true }; }
  async function resume() { return locked(stateDir, async () => { await rules(); await unlink(stopped).catch(e => { if (e.code !== 'ENOENT') throw e; }); return { ok: true, stopped: false }; }); }
  return { status, submit, payday, reconcile, stop, resume };
}
