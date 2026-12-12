// Webull Trading API schemas: https://developer.webull.com/apis/llms.txt
// No historical account-equity endpoint is documented for the individual Trading
// API. The chart below uses explicitly bound, locally recorded snapshots only.
const numeric = value => (typeof value === 'number' || (typeof value === 'string' && value.trim())) && Number.isFinite(Number(value)) ? Number(value) : null;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const iso = (primary, millis) => {
  const value = typeof primary === 'string' && primary.trim() ? Date.parse(primary) : numeric(millis);
  return Number.isFinite(value) && value >= 0 ? new Date(value).toISOString() : null;
};
const sum = (values, { empty = 0 } = {}) => values.length ? (values.some(value => value === null) ? null : values.reduce((a, b) => a + b, 0)) : empty;
const positive = value => value !== null && value >= 0;

export function normalizeBalance(raw) {
  if (!object(raw)) throw new Error('Invalid Webull balance response.');
  const assets = Array.isArray(raw.account_currency_assets) ? raw.account_currency_assets.filter(asset => asset?.currency === 'USD') : [];
  const usd = assets.length === 1 ? assets[0] : {};
  const marginCalls = raw.open_margin_calls == null || raw.open_margin_calls === '' ? [] : (Array.isArray(raw.open_margin_calls) ? raw.open_margin_calls.map(String) : [String(raw.open_margin_calls)]);
  return {
    currency: typeof raw.total_asset_currency === 'string' ? raw.total_asset_currency : null,
    equity: numeric(raw.total_net_liquidation_value), cash: numeric(raw.total_cash_balance),
    settledCash: numeric(usd.settled_cash), unsettledCash: numeric(usd.unsettled_cash),
    frozenCash: numeric(usd.frozen_amount), heldCash: numeric(usd.held_amount), buyingPower: numeric(usd.buying_power),
    unrealizedPL: numeric(raw.total_unrealized_profit_loss), dayPL: numeric(raw.total_day_profit_loss),
    usedMargin: numeric(raw.used_margin ?? usd.used_margin), marginCalls,
  };
}

export function normalizePositions(raw) {
  if (!Array.isArray(raw)) throw new Error('Invalid Webull positions response.');
  return raw.map(position => {
    if (!object(position)) throw new Error('Invalid Webull position entry.');
    const qty = numeric(position.quantity), lastPrice = numeric(position.last_price);
    const legs = Array.isArray(position.legs) ? position.legs.filter(leg => leg?.symbol === position.symbol) : [];
    const legQty = legs.length === 1 ? numeric(legs[0].quantity) : null;
    return { symbol: typeof position.symbol === 'string' ? position.symbol : null,
      assetClass: typeof position.instrument_type === 'string' ? position.instrument_type : null,
      currency: typeof position.currency === 'string' ? position.currency : null,
      qty, availableQty: position.instrument_type === 'EQUITY' && positive(qty) && positive(legQty) ? Math.min(qty, legQty) : null,
      lastPrice, costPrice: numeric(position.cost_price),
      marketValue: position.instrument_type === 'EQUITY' && qty !== null && lastPrice !== null ? qty * lastPrice : null,
      unrealizedPL: numeric(position.unrealized_profit_loss) };
  });
}

const statuses = { PENDING: 'pending', SUBMITTED: 'new', CANCELLED: 'canceled', FILLED: 'filled', FAILED: 'rejected', PARTIAL_FILLED: 'partially_filled' };
export function normalizeOrder(raw) {
  if (!object(raw)) throw new Error('Invalid Webull order entry.');
  const filledQty = numeric(raw.filled_quantity), avgFillPrice = numeric(raw.filled_price);
  const fees = Array.isArray(raw.fees) ? sum(raw.fees.map(fee => numeric(fee?.actual_value))) : null;
  return { id: typeof raw.order_id === 'string' ? raw.order_id : null,
    clientOrderId: typeof raw.client_order_id === 'string' ? raw.client_order_id : null,
    symbol: typeof raw.symbol === 'string' ? raw.symbol : null,
    side: ['BUY', 'SELL', 'SHORT'].includes(raw.side) ? raw.side.toLowerCase() : null,
    status: statuses[raw.status] ?? 'unknown', rawStatus: typeof raw.status === 'string' ? raw.status : null,
    assetClass: typeof raw.instrument_type === 'string' ? raw.instrument_type : null,
    qty: numeric(raw.total_quantity), filledQty, avgFillPrice, limitPrice: numeric(raw.limit_price),
    notional: numeric(raw.total_cash_amount),
    filledNotional: raw.instrument_type !== 'EQUITY' ? null : filledQty === 0 ? 0 : positive(filledQty) && avgFillPrice !== null && avgFillPrice > 0 ? filledQty * avgFillPrice : null,
    submittedAt: iso(raw.place_time_at, raw.place_time), filledAt: iso(raw.filled_time_at, raw.filled_time),
    fees, commission: numeric(raw.commission?.actual_commission) };
}

export function flattenOrders(raw) {
  const groups = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : object(raw) && Array.isArray(raw.orders) ? [raw] : null;
  if (!groups) throw new Error('Invalid Webull order page.');
  return groups.flatMap(group => {
    if (!Array.isArray(group?.orders)) throw new Error('Invalid Webull order group.');
    return group.orders.map(order => normalizeOrder(order));
  });
}

async function pages(read, { maxPages = 100 } = {}) {
  const items = [], keys = new Set();
  let key;
  for (let index = 0; index < maxPages; index++) {
    const page = await read(key);
    if (!object(page) || !Array.isArray(page.data)) throw new Error('Invalid paginated Webull response.');
    items.push(...page.data);
    if (page.pagination_key == null || page.pagination_key === '') return items;
    if (typeof page.pagination_key !== 'string' || keys.has(page.pagination_key)) throw new Error('Webull pagination did not finish.');
    key = page.pagination_key; keys.add(key);
  }
  throw new Error('Webull pagination exceeded the report limit.');
}

function yearRanges(start, end) {
  const ranges = [];
  let from = start;
  while (from <= end) {
    const nextYear = Date.UTC(new Date(from).getUTCFullYear() + 1, 0, 1);
    const to = Math.min(end, nextYear - 1);
    ranges.push([new Date(from).toISOString(), new Date(to).toISOString()]);
    from = nextYear;
  }
  return ranges;
}

function uniqueOrders(orders) {
  const result = new Map();
  for (const order of orders) {
    const id = order.id || order.clientOrderId;
    if (!id) throw new Error('A Webull order has no stable identifier.');
    // Open-order snapshots are read after history in this merge. Prefer the
    // larger observed cumulative fill if these concurrent reads straddle a fill.
    const existing = result.get(id);
    if (!existing || (order.filledQty ?? -1) >= (existing.filledQty ?? -1)) result.set(id, order);
  }
  return [...result.values()];
}

// Complete means both sources reached the end of their cursors. A source error
// returns useful observed rows for diagnostics, but must never authorize a trade.
export async function collectOrders(client, accountId, { after, until } = {}) {
  if (typeof accountId !== 'string' || !accountId) throw new Error('Select an explicit Webull account.');
  const query = {};
  for (const [key, value] of [['start_time', after], ['end_time', until]]) {
    if (value !== undefined) {
      if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('Invalid Webull order query time.');
      query[key] = new Date(value).toISOString();
    }
  }
  if (query.start_time && query.end_time && query.start_time > query.end_time) throw new Error('Order query start must precede its end.');
  const results = await Promise.allSettled([
    pages(pagination_key => client.orderHistory(accountId, { ...query, ...(pagination_key ? { pagination_key } : {}) })).then(flattenOrders),
    pages(pagination_key => client.openOrders(accountId, pagination_key ? { pagination_key } : {})).then(flattenOrders),
  ]);
  const errors = results.flatMap((result, index) => result.status === 'rejected' ? [{ source: index === 0 ? 'orders' : 'openOrders', message: 'Webull order coverage is incomplete.' }] : []);
  const historical = results[0].status === 'fulfilled' ? results[0].value : [];
  const open = results[1].status === 'fulfilled' ? results[1].value : [];
  let rows;
  try { rows = uniqueOrders([...historical, ...open]); }
  catch { rows = []; errors.push({ source: 'orders', message: 'Order identifiers could not be reconciled.' }); }
  return { rows, open, complete: errors.length === 0, errors };
}

export async function collectWebullReport({ client, accountId, mode, now = () => Date.now(), days = 30, automation = null, snapshots = [] }) {
  if (!client || typeof accountId !== 'string' || !accountId || !['paper', 'live'].includes(mode)) throw new Error('Select an explicit Webull account and mode.');
  if (client.mode != null && client.mode !== mode) throw new Error('Webull client mode does not match the report.');
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new Error('Report days must be between 1 and 366.');
  const at = typeof now === 'function' ? now() : now;
  if (!Number.isFinite(at)) throw new Error('Invalid report time.');
  const start = at - days * 86400000, asOf = new Date(at).toISOString(), from = new Date(start).toISOString();
  const errors = [], coverage = { account: false, positions: false, orders: false, openOrders: false, activities: false, history: false };
  const attempt = async (source, callback) => {
    try { const value = await callback(); coverage[source] = true; return value; }
    catch { errors.push({ source, message: `Webull ${source} data could not be fully retrieved.` }); return null; }
  };
  const [account, positions, historical, pending, activities] = await Promise.all([
    attempt('account', async () => {
      const accounts = await client.accounts();
      if (!Array.isArray(accounts)) throw new Error('Invalid account list.');
      const matches = accounts.filter(item => item?.account_id === accountId);
      if (matches.length !== 1) throw new Error('Account is not available to these credentials.');
      const balance = normalizeBalance(await client.balance(accountId));
      if (balance.equity === null || balance.cash === null || balance.currency !== 'USD') throw new Error('Incomplete account balance.');
      return { ...balance, type: matches[0].account_type ?? null, class: matches[0].account_class ?? null };
    }),
    attempt('positions', async () => normalizePositions(await client.positions(accountId))),
    attempt('orders', async () => flattenOrders(await pages(pagination_key => client.orderHistory(accountId, { start_time: from, end_time: asOf, ...(pagination_key ? { pagination_key } : {}) })))),
    attempt('openOrders', async () => flattenOrders(await pages(pagination_key => client.openOrders(accountId, pagination_key ? { pagination_key } : {})))),
    attempt('activities', async () => {
      const results = [];
      for (const [start_time, end_time] of yearRanges(start, at)) {
        results.push(...await pages(pagination_key => client.cashActivities(accountId, { start_time, end_time, ...(pagination_key ? { pagination_key } : {}) })));
      }
      const seen = new Map();
      for (const value of results) {
        if (!object(value) || typeof value.id !== 'string' || value.account_id !== accountId || value.currency !== 'USD' || numeric(value.net_amount) === null || !iso(value.biz_time)) throw new Error('Invalid cash activity.');
        seen.set(value.id, { id: value.id, accountId: value.account_id, type: value.activity_type ?? null, subType: value.activity_sub_type ?? null,
          currency: value.currency, symbol: value.symbol ?? null, amount: numeric(value.net_amount), at: iso(value.biz_time), tradeDate: value.trade_date ?? null });
      }
      return [...seen.values()];
    }),
  ]);
  let orders = [];
  try { orders = uniqueOrders([...(historical ?? []), ...(pending ?? [])]); }
  catch { coverage.orders = false; coverage.openOrders = false; errors.push({ source: 'orders', message: 'Order identifiers could not be reconciled.' }); }
  const filledOrders = orders.filter(order => order.filledQty !== null && order.filledQty > 0);
  const equities = (positions ?? []).filter(position => position.assetClass === 'EQUITY');
  const exposureKnown = coverage.positions && equities.every(position => position.marketValue !== null) && equities.length === (positions ?? []).length;
  const gross = exposureKnown ? sum(equities.map(position => Math.abs(position.marketValue))) : null;
  const largest = exposureKnown && gross > 0 ? Math.max(...equities.map(position => Math.abs(position.marketValue))) / gross * 100 : exposureKnown && gross === 0 ? 0 : null;
  const flows = type => coverage.activities ? sum(activities.filter(activity => type.includes(activity.type)).map(activity => activity.amount)) : null;
  const current = coverage.account ? [{ provider: 'webull', mode, accountId, asOf, equity: account.equity, cash: account.cash }] : [];
  const historyMap = new Map();
  for (const sample of [...snapshots, ...current]) {
    if (sample?.provider !== 'webull' || sample.mode !== mode || sample.accountId !== accountId || !Number.isFinite(Date.parse(sample.asOf)) || Date.parse(sample.asOf) < start || Date.parse(sample.asOf) > at) continue;
    historyMap.set(sample.asOf, { asOf: sample.asOf, equity: numeric(sample.equity), cash: numeric(sample.cash) });
  }
  const history = [...historyMap.values()].sort((a, b) => Date.parse(a.asOf) - Date.parse(b.asOf));
  return { schemaVersion: 1, provider: 'webull', mode, accountId, asOf, period: { start: from, end: asOf, days }, account,
    positions: positions ?? [], orders, openOrders: pending ?? [], activities: activities ?? [], automation,
    exposure: { grossMarketValue: gross, netMarketValue: exposureKnown ? sum(equities.map(position => position.marketValue)) : null, largestPositionPct: largest },
    fills: { orderCount: coverage.orders && coverage.openOrders ? filledOrders.length : null,
      buyNotional: coverage.orders && coverage.openOrders ? sum(filledOrders.filter(order => order.side === 'buy').map(order => order.filledNotional)) : null,
      sellNotional: coverage.orders && coverage.openOrders ? sum(filledOrders.filter(order => order.side === 'sell').map(order => order.filledNotional)) : null,
      basis: 'Cumulative fills on retrieved orders; order history is filtered by placement time. These are not individual execution counts.' },
    cashFlow: { deposits: flows(['DEPOSIT']), withdrawals: flows(['WITHDRAW']), transfers: flows(['TRANSFER', 'JOURNAL']), income: flows(['DIVIDENDS', 'INTERESTS']), fees: flows(['FEES', 'TAX']) },
    history: { source: 'Locally recorded account snapshots', samples: history },
    performance: { totalReturnPct: null, realizedPL: null, winRate: null, maxDrawdownPct: null }, coverage, errors,
    warnings: ['Historical equity is limited to locally recorded snapshots; missing readings are not filled in.',
      'Realized profit, win rate, return and drawdown remain unavailable until opening cost basis and cash flows can be reconciled.',
      'Fees and commissions are not included in cumulative order-fill notionals.'] };
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const money = value => value === null || value === undefined ? 'Unavailable' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
const cell = value => `<td>${escapeHtml(value)}</td>`;
const table = (headings, rows) => `<div class="table"><table><thead><tr>${headings.map(value => `<th scope="col">${escapeHtml(value)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(row => `<tr>${row.map(cell).join('')}</tr>`).join('') : `<tr><td colspan="${headings.length}">No records retrieved.</td></tr>`}</tbody></table></div>`;

function equityChart(samples) {
  const numbers = samples.map(sample => numeric(sample.equity)).filter(value => value !== null);
  if (numbers.length < 2) return '<p>Equity history needs at least two recorded readings.</p>';
  const min = Math.min(...numbers), max = Math.max(...numbers), low = min === max ? min - 0.5 : min, high = min === max ? max + 0.5 : max;
  const width = 700, height = 240, left = 100, right = width - 22, top = 24, bottom = height - 60;
  const times = samples.map(sample => Date.parse(sample.asOf)), timed = times.every(Number.isFinite) && Math.max(...times) > Math.min(...times);
  const first = timed ? Math.min(...times) : 0, span = timed ? Math.max(...times) - first : Math.max(1, samples.length - 1);
  const points = samples.map((sample, index) => {
    const value = numeric(sample.equity); if (value === null) return null;
    return { x: left + ((timed ? times[index] - first : index) / span) * (right - left), y: bottom - (value - low) / (high - low) * (bottom - top), value, asOf: sample.asOf };
  });
  const segments = []; let segment = [];
  for (const point of [...points, null]) { if (point === null) { if (segment.length) segments.push(segment); segment = []; } else segment.push(point); }
  const timeLabel = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Unknown time';
  return `<svg role="img" aria-label="Locally recorded Webull account equity; gaps indicate missing readings" viewBox="0 0 ${width} ${height}"><title>Webull account equity observations</title><g stroke="#647689" stroke-width="1"><line x1="${left}" y1="${top}" x2="${left}" y2="${bottom}"/><line x1="${left}" y1="${bottom}" x2="${right}" y2="${bottom}"/></g><g fill="currentColor" font-size="18"><text x="${left - 10}" y="${top + 6}" text-anchor="end">${escapeHtml(money(high))}</text><text x="${left - 10}" y="${bottom + 6}" text-anchor="end">${escapeHtml(money(low))}</text><text x="${left}" y="${bottom + 32}">${escapeHtml(timeLabel(samples[0]?.asOf))}</text><text x="${right}" y="${bottom + 32}" text-anchor="end">${escapeHtml(timeLabel(samples.at(-1)?.asOf))}</text></g>${segments.filter(line => line.length > 1).map(line => `<polyline points="${line.map(point => `${point.x},${point.y}`).join(' ')}" fill="none" stroke="#80c7ff" stroke-width="3"/>`).join('')}${points.filter(Boolean).map(point => `<circle cx="${point.x}" cy="${point.y}" r="5" fill="#80c7ff"><title>${escapeHtml(point.asOf)}: ${escapeHtml(money(point.value))}</title></circle>`).join('')}</svg><p>${escapeHtml(money(min))}–${escapeHtml(money(max))}. Locally recorded balances; changes may include deposits or withdrawals. Times are Central.</p>`;
}

export function renderWebullReportHtml(report) {
  const cards = [['Equity', report.account?.equity], ['Cash', report.account?.cash], ['Settled cash', report.account?.settledCash], ['Unrealized P/L', report.account?.unrealizedPL]];
  const title = `Webull ${report.mode === 'paper' ? 'sandbox' : 'live'} trading report`;
  const freshness = report.freshness?.failedRefresh ? `<p class="warn">The latest refresh was incomplete. This saved report still shows observations from ${escapeHtml(report.asOf)}.</p>` : report.freshness?.stale ? `<p class="warn">This saved report is older than 36 hours. Its observations remain dated ${escapeHtml(report.asOf)}.</p>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark light"><title>${escapeHtml(title)}</title><style>body{margin:auto;padding:24px;max-width:960px;background:#12161b;color:#eef2f7;font:16px/1.5 system-ui}h1{font-size:1.7rem}h2{font-size:1.3rem}section{margin:24px 0;padding:18px;background:#1c242e;border-radius:14px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px}.cards strong{display:block;font-size:1.5rem}.muted{color:#b9c4d0}.table{overflow-x:auto}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:8px;border-bottom:1px solid #46525e;white-space:nowrap}svg{width:100%;height:auto}ul{padding-left:20px}.warn{color:#ffd68d}@media(max-width:440px){body{padding:14px}.cards{grid-template-columns:1fr 1fr}section{padding:14px}}@media print{body{background:white;color:black}section{background:#f0f0f0}}</style></head><body><h1>${escapeHtml(title)}</h1><p class="muted">Observed ${escapeHtml(report.asOf)} · account ending ${escapeHtml(report.accountId?.slice(-6))} · ${escapeHtml(report.account?.type ?? 'Unknown account type')}</p>${freshness}${report.errors?.length ? '<p class="warn">Some source reads failed. Missing readings remain unavailable.</p>' : ''}<section class="cards">${cards.map(([label, value]) => `<div>${escapeHtml(label)}<strong>${escapeHtml(money(value))}</strong></div>`).join('')}</section><section><h2>Equity snapshots</h2>${equityChart(report.history?.samples ?? [])}</section><section><h2>Holdings and exposure</h2><p>Gross exposure: ${escapeHtml(money(report.exposure?.grossMarketValue))} · Largest holding: ${report.exposure?.largestPositionPct == null ? 'Unavailable' : escapeHtml(report.exposure.largestPositionPct.toFixed(1) + '%')}</p>${table(['Symbol', 'Quantity', 'Market value', 'Unrealized P/L'], (report.positions ?? []).map(position => [position.symbol, position.qty ?? 'Unavailable', money(position.marketValue), money(position.unrealizedPL)]))}</section><section><h2>Orders and cumulative fills</h2><p>Buy fills: ${escapeHtml(money(report.fills?.buyNotional))} · Sell fills: ${escapeHtml(money(report.fills?.sellNotional))}</p><p class="muted">${escapeHtml(report.fills?.basis)}</p>${table(['Symbol', 'Side', 'Status', 'Filled quantity', 'Average fill', 'Submitted'], (report.orders ?? []).map(order => [order.symbol, order.side, order.status, order.filledQty ?? 'Unavailable', money(order.avgFillPrice), order.submittedAt ?? 'Unavailable']))}</section><section><h2>Cash movements</h2>${table(['Time', 'Type', 'Subtype', 'Amount'], (report.activities ?? []).map(activity => [activity.at, activity.type, activity.subType, money(activity.amount)]))}</section><section><h2>Data coverage</h2><ul>${Object.entries(report.coverage ?? {}).map(([name, complete]) => `<li>${escapeHtml(name)}: ${complete ? 'Retrieved' : name === 'history' ? 'Local snapshots only; no broker history endpoint' : 'Incomplete'}</li>`).join('')}</ul><ul>${(report.warnings ?? []).map(warning => `<li>${escapeHtml(warning)}</li>`).join('')}</ul></section></body></html>`;
}

export function webullReportCsv(report) {
  const safe = value => {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[\s]*[=+@-]/.test(text) && typeof value !== 'number') text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  const rows = [['provider', 'mode', 'account', 'observed', 'record', 'symbol', 'side/type', 'status/subtype', 'quantity', 'price', 'amount'],
    ['webull', report.mode, report.accountId, report.asOf, 'equity', '', '', '', '', '', report.account?.equity],
    ...(report.positions ?? []).map(position => ['webull', report.mode, report.accountId, report.asOf, 'position', position.symbol, '', '', position.qty, position.lastPrice, position.marketValue]),
    ...(report.orders ?? []).map(order => ['webull', report.mode, report.accountId, order.submittedAt, 'order_cumulative_fill', order.symbol, order.side, order.status, order.filledQty, order.avgFillPrice, order.filledNotional]),
    ...(report.activities ?? []).map(activity => ['webull', report.mode, report.accountId, activity.at, 'cash_activity', activity.symbol, activity.type, activity.subType, '', '', activity.amount])];
  return rows.map(row => row.map(safe).join(',')).join('\r\n') + '\r\n';
}
