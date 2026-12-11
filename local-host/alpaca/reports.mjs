import { mkdir, lstat, chmod, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const PAGE_LIMIT = 20;
const terminal = new Set(['filled', 'canceled', 'expired', 'rejected', 'replaced']);
const externalTypes = new Set(['CSD', 'CSW', 'ACATC']);
const incomeTypes = new Set(['DIV', 'CGD', 'INT']);
const feeTypes = new Set(['FEE', 'CFEE', 'DIVFEE', 'DIVNRA', 'INTNRA', 'INTTW']);
const knownNonTrade = new Set([...externalTypes, ...incomeTypes, ...feeTypes]);
const n = v => v === null || v === undefined || typeof v === 'boolean' || (typeof v === 'string' && !v.trim()) ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const sum = xs => xs.some(v => v === null) ? null : xs.reduce((a, b) => a + b, 0);
const round = (v, places = 4) => v === null ? null : Number(v.toFixed(places));
const str = (v, max = 160) => typeof v === 'string' ? v.slice(0, max) : null;
const bool = v => typeof v === 'boolean' ? v : null;
const validTime = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
const error = (source, code, message) => ({ source, code, message });

function publicAutomation(value, depth = 0) {
  if (depth > 5) return null;
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return value.slice(0, 1000);
  if (Array.isArray(value)) return value.slice(0, 40).map(v => publicAutomation(v, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !/secret|password|token|credential|api.?key|authorization/i.test(key)).slice(0, 40).map(([key, v]) => [key, publicAutomation(v, depth + 1)]));
  return null;
}

async function pagedActivities(broker, after, until, errors) {
  const rows = new Map(), tokens = new Set(); let token, complete = false, pages = 0;
  for (; pages < PAGE_LIMIT; pages++) {
    const q = new URLSearchParams({ direction: 'asc', page_size: '100', after, until });
    if (token) q.set('page_token', token);
    let page;
    try { page = await broker.read('/account/activities?' + q); }
    catch { errors.push(error('activities', 'read-failed', 'Broker activities could not be retrieved.')); break; }
    if (!Array.isArray(page) || page.length > 100) { errors.push(error('activities', 'invalid-response', 'Broker activities returned an invalid page.')); break; }
    let added = 0, invalid = false;
    for (const row of page) {
      if (!row || typeof row.id !== 'string' || !row.id || !row.activity_type) { invalid = true; continue; }
      const fingerprint = JSON.stringify(row);
      if (rows.has(row.id) && rows.get(row.id).fingerprint !== fingerprint) invalid = true;
      else if (!rows.has(row.id)) { rows.set(row.id, { row, fingerprint }); added++; }
    }
    if (invalid) { errors.push(error('activities', 'invalid-record', 'Activity identifiers were missing or conflicting.')); break; }
    if (page.length < 100) { complete = true; pages++; break; }
    const next = page.at(-1)?.id;
    if (!added || !next || tokens.has(next)) { errors.push(error('activities', 'pagination-stalled', 'Activity pagination did not advance.')); break; }
    tokens.add(next); token = next;
  }
  if (!complete && pages === PAGE_LIMIT) errors.push(error('activities', 'page-limit', 'Activity history exceeded the bounded report limit.'));
  return { rows: [...rows.values()].map(v => v.row), complete, pages };
}

async function pagedOrders(broker, { status, after, until }, errors, source) {
  const rows = new Map(); let complete = false, pages = 0, upper = until, uncertainBoundary = false;
  for (; pages < PAGE_LIMIT; pages++) {
    let page;
    try { page = await broker.orders({ status, ...(after ? { after } : {}), ...(upper ? { until: upper } : {}), limit: 500, direction: 'desc' }); }
    catch { errors.push(error(source, 'read-failed', 'Broker orders could not be retrieved.')); break; }
    if (!Array.isArray(page) || page.length > 500) { errors.push(error(source, 'invalid-response', 'Broker orders returned an invalid page.')); break; }
    let invalid = false, added = 0;
    for (const row of page) {
      if (!row || typeof row.id !== 'string' || !row.id || typeof row.status !== 'string' || !row.status) { invalid = true; continue; }
      if (!rows.has(row.id)) { rows.set(row.id, row); added++; }
    }
    if (invalid) { errors.push(error(source, 'invalid-record', 'An order identifier was missing.')); break; }
    if (page.length < 500) { complete = !uncertainBoundary; pages++; break; }
    const next = page.at(-1)?.submitted_at;
    if (!added || !validTime(next) || (upper && Date.parse(next) >= Date.parse(upper))) { errors.push(error(source, 'pagination-stalled', 'Order pagination did not advance.')); break; }
    // Orders have a timestamp cursor rather than an activity-ID cursor. A full
    // page cannot prove that every order sharing its boundary time was returned.
    uncertainBoundary = true;
    upper = next;
  }
  if (uncertainBoundary) errors.push(error(source, 'timestamp-boundary', 'Order history crossed a full page; orders sharing a boundary timestamp may be missing.'));
  if (!complete && pages === PAGE_LIMIT) errors.push(error(source, 'page-limit', 'Order history exceeded the bounded report limit.'));
  return { rows: [...rows.values()].map(o => ({ id: o.id, clientOrderId: str(o.client_order_id), symbol: str(o.symbol), side: str(o.side), status: str(o.status), submittedAt: str(o.submitted_at), qty: n(o.qty), notional: n(o.notional), filledQty: n(o.filled_qty), filledAvgPrice: n(o.filled_avg_price) })), complete, pages };
}

function summarizeActivities(source, errors) {
  const fills = [], cashRows = []; let invalidFills = 0, invalidCash = 0;
  for (const a of source.rows) {
    if (a.activity_type === 'FILL') {
      const qty = n(a.qty), price = n(a.price);
      if (qty === null || qty <= 0 || price === null || price < 0 || !['buy', 'sell'].includes(a.side) || !validTime(a.transaction_time)) { invalidFills++; continue; }
      fills.push({ id: a.id, orderId: str(a.order_id), symbol: str(a.symbol), side: a.side, qty, price, notional: round(qty * price, 6), at: a.transaction_time, type: str(a.type) });
    } else cashRows.push({ id: a.id, type: str(a.activity_type), amount: n(a.net_amount), date: str(a.date), symbol: str(a.symbol) });
  }
  if (invalidFills) errors.push(error('activities', 'invalid-fill', 'Some fills lacked valid quantity, price, side or timestamp.'));
  invalidCash = cashRows.filter(a => a.amount === null && knownNonTrade.has(a.type)).length;
  if (invalidCash) errors.push(error('activities', 'invalid-cashflow', 'Some cash activities lacked a valid amount.'));
  const complete = source.complete && !invalidFills, cashComplete = source.complete && !invalidCash;
  const bySide = side => { const selected = fills.filter(f => f.side === side); return { executions: complete ? selected.length : null, observedExecutions: selected.length, quantity: complete ? round(sum(selected.map(f => f.qty)), 8) : null, notional: complete ? round(sum(selected.map(f => f.notional)), 2) : null }; };
  const byType = {};
  for (const a of cashRows) (byType[a.type] ??= []).push(a.amount);
  const amounts = Object.fromEntries(Object.entries(byType).map(([type, values]) => [type, round(sum(values), 2)]));
  const total = types => cashComplete ? round(sum(cashRows.filter(a => types.has(a.type)).map(a => a.amount)), 2) : null;
  const unsupportedTypes = [...new Set(cashRows.map(a => a.type).filter(t => !knownNonTrade.has(t)))];
  return {
    fills: { complete, invalid: invalidFills, executions: complete ? fills.length : null, observedExecutions: fills.length, buy: bySide('buy'), sell: bySide('sell'), rows: fills },
    cashflows: { complete: cashComplete, netExternal: total(externalTypes), income: total(incomeTypes), fees: total(feeTypes), byType: amounts, unsupportedTypes, rows: cashRows },
  };
}

function summarizeHistory(raw, errors, period) {
  const empty = { period, timeframe: '1D', baseValue: null, baseValueAsOf: null, series: [], complete: false };
  if (!raw) return empty;
  if (!Array.isArray(raw.timestamp) || !Array.isArray(raw.equity) || raw.timestamp.length !== raw.equity.length) { errors.push(error('history', 'invalid-response', 'Portfolio history arrays were absent or misaligned.')); return empty; }
  if (!raw.timestamp.length) { errors.push(error('history', 'no-observations', 'Portfolio history returned no valuations for this window.')); return empty; }
  let valid = true, previous = -Infinity;
  const series = raw.timestamp.map((timestamp, i) => {
    const stamp = n(timestamp), ms = stamp === null ? NaN : stamp * 1000;
    const time = Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : null;
    if (!time || stamp <= previous) valid = false;
    previous = stamp;
    return { timestamp: stamp, time, equity: n(raw.equity[i]), profitLoss: n(raw.profit_loss?.[i]), profitLossPct: n(raw.profit_loss_pct?.[i]), cashflows: Object.fromEntries(Object.entries(raw.cashflow ?? {}).filter(([, values]) => Array.isArray(values)).map(([type, values]) => [type, n(values[i])])) };
  });
  if (!valid) errors.push(error('history', 'invalid-timestamp', 'Portfolio history contained invalid timestamps.'));
  const equityComplete = series.every(p => p.equity !== null);
  if (!equityComplete) errors.push(error('history', 'missing-equity', 'Some daily equity valuations were unavailable.'));
  const cashflowValid = raw.cashflow === undefined || (raw.cashflow && typeof raw.cashflow === 'object' && !Array.isArray(raw.cashflow) && Object.values(raw.cashflow).every(values => Array.isArray(values) && values.length === series.length && values.every(value => n(value) !== null)));
  if (!cashflowValid) errors.push(error('history', 'incomplete-cashflows', 'Portfolio cashflow observations were absent or misaligned.'));
  return { period, timeframe: str(raw.timeframe) ?? '1D', baseValue: n(raw.base_value), baseValueAsOf: str(raw.base_value_asof), series, complete: valid && equityComplete && !!cashflowValid };
}

function performanceFor(history, cashflows, activitiesComplete) {
  const values = history.series.map(p => p.equity), first = values[0] ?? null, last = values.at(-1) ?? null;
  const hasMissing = !values.length || values.some(v => v === null), externalPresent = cashflows.rows.some(r => externalTypes.has(r.type) && r.amount !== 0) || history.series.some(p => Object.entries(p.cashflows).some(([type, amount]) => externalTypes.has(type) && amount !== null && amount !== 0));
  const reasons = [];
  if (!history.complete || hasMissing) reasons.push('Complete equity observations are unavailable.');
  if (!activitiesComplete || !cashflows.complete) reasons.push('Complete account activities are unavailable.');
  if (cashflows.unsupportedTypes.length) reasons.push('Transfers or corporate actions require reconciliation.');
  if (externalPresent) reasons.push('External cashflows are present; unadjusted returns and drawdown are suppressed.');
  if (first === null || first <= 0) reasons.push('A positive starting equity value is unavailable.');
  const comparable = reasons.length === 0;
  let drawdown = null;
  if (comparable) { let peak = first; drawdown = 0; for (const value of values) { peak = Math.max(peak, value); drawdown = Math.min(drawdown, (value / peak - 1) * 100); } }
  return { equityChangeUSD: first === null || last === null ? null : round(last - first, 2), returnPct: comparable ? round((last / first - 1) * 100) : null, maxDrawdownPct: comparable ? round(drawdown) : null, measurement: 'Daily observed equity between first and last returned sample; returns/drawdown only when no external flows or unreconciled activities are observed.', realizedPL: null, strategyWinRate: null, realizedPLReason: 'Opening lots, corporate actions and the broker cost-basis method have not been fully reconciled.', reasons };
}

export async function collectReport({ broker, mode, now = () => Date.now(), days = 30, automation = null }) {
  if (!broker || !['live', 'paper'].includes(mode)) throw new Error('A broker and explicit live/paper mode are required.');
  if (broker.mode && broker.mode !== mode) throw new Error('Report mode must match the broker mode.');
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('Report days must be an integer from 1 to 3650.');
  const at = typeof now === 'function' ? now() : now, asOf = new Date(at).toISOString(), after = new Date(new Date(at).getTime() - days * 86400000).toISOString(), errors = [], period = `${days}D`;
  const read = async (source, fn) => { try { return await fn(); } catch { errors.push(error(source, 'read-failed', `${source} data could not be retrieved.`)); return null; } };
  const [rawAccount, rawPositions, rawHistory, activities, recent, open] = await Promise.all([
    read('account', () => broker.account()), read('positions', () => broker.positions()),
    read('history', () => broker.read('/account/portfolio/history?' + new URLSearchParams({ period, timeframe: '1D', cashflow_types: 'ALL' }))),
    pagedActivities(broker, after, asOf, errors), pagedOrders(broker, { status: 'all', after, until: asOf }, errors, 'orders'), pagedOrders(broker, { status: 'open' }, errors, 'open-orders'),
  ]);
  const account = { status: str(rawAccount?.status), currency: str(rawAccount?.currency, 8), cash: n(rawAccount?.cash), equity: n(rawAccount?.equity), buyingPower: n(rawAccount?.buying_power), lastEquity: n(rawAccount?.last_equity), tradingBlocked: bool(rawAccount?.trading_blocked), accountBlocked: bool(rawAccount?.account_blocked), tradeSuspendedByUser: bool(rawAccount?.trade_suspended_by_user) };
  const accountValid = rawAccount !== null && account.status !== null && account.cash !== null && account.equity !== null;
  if (rawAccount !== null && !accountValid) errors.push(error('account', 'invalid-response', 'Account status, cash or equity was missing.'));
  const positionsValid = Array.isArray(rawPositions);
  if (rawPositions !== null && !positionsValid) errors.push(error('positions', 'invalid-response', 'Positions did not return an array.'));
  const positions = (positionsValid ? rawPositions : []).map(p => ({ symbol: str(p?.symbol), side: str(p?.side), qty: n(p?.qty), qtyAvailable: n(p?.qty_available), marketValue: n(p?.market_value), costBasis: n(p?.cost_basis), avgEntryPrice: n(p?.avg_entry_price), unrealizedPL: n(p?.unrealized_pl) }));
  const positionsComplete = positionsValid && positions.every(p => p.symbol && ['long','short'].includes(p.side) && p.qty !== null && p.marketValue !== null && p.unrealizedPL !== null);
  if (positionsValid && !positionsComplete) errors.push(error('positions', 'incomplete-record', 'Some position quantities, values, sides or profit/loss fields were missing.'));
  const marketValues = positions.map(p => p.marketValue), gross = positionsValid ? sum(marketValues.map(v => v === null ? null : Math.abs(v))) : null;
  const sidesKnown = positionsValid && positions.every(p => ['long','short'].includes(p.side));
  const exposure = { grossMarketValue: round(gross, 2), longMarketValue: sidesKnown ? round(sum(positions.filter(p => p.side === 'long').map(p => p.marketValue)), 2) : null, shortMarketValue: sidesKnown ? round(sum(positions.filter(p => p.side === 'short').map(p => p.marketValue)), 2) : null, grossPct: gross !== null && account.equity > 0 ? round(gross / account.equity * 100) : null, positions };
  const concentration = positions.map(p => ({ symbol: p.symbol, marketValue: p.marketValue, equityPct: p.marketValue !== null && account.equity > 0 ? round(p.marketValue / account.equity * 100) : null })).sort((a, b) => Math.abs(b.marketValue ?? 0) - Math.abs(a.marketValue ?? 0));
  const { fills, cashflows } = summarizeActivities(activities, errors), history = summarizeHistory(rawHistory, errors, period);
  const statusCounts = recent.rows.reduce((out, o) => { out[o.status ?? 'unknown'] = (out[o.status ?? 'unknown'] ?? 0) + 1; return out; }, {});
  const orders = { complete: recent.complete, count: recent.complete ? recent.rows.length : null, observedCount: recent.rows.length, pendingCount: open.complete ? open.rows.filter(o => !terminal.has(o.status)).length : null, partiallyFilledCount: recent.complete ? statusCounts.partially_filled ?? 0 : null, rejectedCount: recent.complete ? statusCounts.rejected ?? 0 : null, statusCounts, rows: recent.rows, open: { complete: open.complete, count: open.complete ? open.rows.length : null, observedCount: open.rows.length, rows: open.rows } };
  return { schemaVersion: 1, asOf, mode, window: { after, until: asOf, days }, account, cash: account.cash, exposure, concentration, unrealizedPL: positionsValid ? round(sum(positions.map(p => p.unrealizedPL)), 2) : null, orders, fills, cashflows, history, performance: performanceFor(history, cashflows, activities.complete), automation: publicAutomation(automation), coverage: { account: accountValid, positions: positionsComplete, activities: activities.complete && fills.complete && cashflows.complete, orders: recent.complete, openOrders: open.complete, history: history.complete, activityPages: activities.pages, orderPages: recent.pages, openOrderPages: open.pages }, errors };
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const display = (v, suffix = '') => v === null || v === undefined ? 'Unavailable' : `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 }).format(v)}${suffix}`;
const usd = v => v === null || v === undefined ? 'Unavailable' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(v);

function equityChart(history) {
  const observed = history.series.filter(p => p.equity !== null && p.time), h = escapeHtml;
  if (!observed.length) return '<p class="notice">No equity observations are available to chart.</p>';
  const low = Math.min(...observed.map(p => p.equity)), high = Math.max(...observed.map(p => p.equity));
  const span = Math.max(high - low, Math.abs(high) * 0.04, 1), bottom = low - span * .1, top = high + span * .1;
  const x = i => 86 + i / Math.max(1, history.series.length - 1) * 610, y = v => 20 + (top - v) / (top - bottom) * 150;
  let penDown = false, path = '', dots = '';
  history.series.forEach((p, i) => {
    if (p.equity === null || !p.time) { penDown = false; return; }
    const px = x(i).toFixed(2), py = y(p.equity).toFixed(2);
    path += `${penDown ? 'L' : 'M'}${px} ${py} `; penDown = true;
    dots += `<circle cx="${px}" cy="${py}" r="2.5" fill="currentColor"><title>${h(p.time)}: ${h(usd(p.equity))}</title></circle>`;
  });
  const grid = [bottom,(bottom+top)/2,top].map(v => `<line x1="86" x2="696" y1="${y(v).toFixed(2)}" y2="${y(v).toFixed(2)}" stroke="currentColor" opacity=".12"/><text x="78" y="${(y(v)+4).toFixed(2)}" text-anchor="end">${h(usd(v))}</text>`).join('');
  return `<figure style="margin:12px 0"><svg viewBox="0 0 720 210" role="img" aria-labelledby="equity-chart-title equity-chart-desc" style="display:block;width:100%;height:auto;color:#298768;font:12px system-ui,sans-serif"><title id="equity-chart-title">Daily broker equity</title><desc id="equity-chart-desc">${observed.length} observed valuations. Missing observations create gaps. Equity includes cash transfers and is not an investment return.</desc>${grid}<path data-equity-line d="${path.trim()}" fill="none" stroke="currentColor" stroke-width="2.5"/>${dots}<text x="86" y="198">${h(observed[0].time.slice(0,10))}</text><text x="696" y="198" text-anchor="end">${h(observed.at(-1).time.slice(0,10))}</text></svg><figcaption class="muted">Daily equity in USD · UTC interval labels · gaps preserve unavailable readings${observed.length === 1 ? ' · one observation cannot establish a trend' : ''}.</figcaption></figure>`;
}

function automationRows(automation) {
  if (!automation) return [];
  const onOff = v => typeof v === 'boolean' ? v ? 'On' : 'Off' : 'Unavailable';
  const count = Array.isArray(automation.configuredRules) ? automation.configuredRules.length : typeof automation.configuredRules === 'number' ? automation.configuredRules : typeof automation.configuredRules === 'boolean' ? automation.configuredRules ? 'Present' : 'Missing' : 'Unavailable';
  const rows = [['Automation enabled',onOff(automation.enabled)],['Trading approved',onOff(automation.rulesApproved ?? automation.approved)],['Automatic selling allowed',onOff(automation.automaticSellingAllowed)],['Configured rules',count],['Kill switch',typeof automation.stopped === 'boolean' ? automation.stopped ? 'Active — orders blocked' : 'Clear' : 'Unavailable'],['Allowed symbols',Array.isArray(automation.allowedSymbols) ? automation.allowedSymbols.join(', ') : 'Unavailable'],['Cash-only rule',onOff(automation.noMargin)],['Regular-market-hours rule',onOff(automation.marketHoursOnly)]];
  const limits = automation.buyLimits ?? automation.executionLimits;
  if (limits && typeof limits === 'object') for (const [key,label] of [['minOrderUSD','Minimum buy'],['maxOrderUSD','Maximum per buy'],['maxDayUSD','Daily buy cap'],['maxWeekUSD','Weekly buy cap']]) if (key in limits) rows.push([label,usd(n(limits[key]))]);
  if (automation.payday && typeof automation.payday === 'object') rows.push(['Payday plan',`${usd(n(automation.payday.amountUSD))} · ${str(automation.payday.symbol) ?? 'symbol unavailable'}`]);
  if (automation.lastStopAt ?? automation.stoppedAt) rows.push(['Last stop',str(automation.lastStopAt ?? automation.stoppedAt)]);
  return rows;
}

export function renderReportHtml(report) {
  const h = escapeHtml, table = (caption, headers, rows) => `<div class="scroll"><table><caption>${h(caption)}</caption><thead><tr>${headers.map(x => `<th scope="col">${h(x)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(row => `<tr>${row.map(x => `<td>${h(x)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${headers.length}">No observations returned</td></tr>`}</tbody></table></div>`;
  const card = (title, value) => `<div class="card"><span>${h(title)}</span><strong>${h(value)}</strong></div>`;
  const p = report.performance;
  const stale = report.freshness?.stale === true, failedRefresh = report.freshness?.failedRefresh === true;
  const freshnessNotice = stale || failedRefresh ? `<aside class="notice" role="status"><strong>${stale ? 'This saved report is stale.' : 'The latest refresh did not complete.'}</strong> ${failedRefresh && stale ? 'The latest refresh also did not complete. ' : ''}Showing the last complete report observed ${h(report.asOf)}; these values have not been refreshed.${report.lastAttempt?.asOf ? ` Refresh attempted ${h(report.lastAttempt.asOf)}.` : ''}</aside>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'"><title>Alpaca account report</title><style>:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif}body{max-width:1100px;margin:auto;padding:20px;background:Canvas;color:CanvasText}h1{margin-bottom:0}h2{font-size:1.15rem;margin-top:28px}.muted,caption{opacity:.75}header p{margin-top:4px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}.card,section{border:1px solid color-mix(in srgb,CanvasText 20%,transparent);border-radius:12px;padding:14px}.card span,.card strong{display:block}.card strong{font-size:1.35rem;margin-top:4px}section{margin-top:16px}.scroll{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left;font-size:.9rem}caption{text-align:left;padding:8px 0}th,td{padding:9px;border-bottom:1px solid color-mix(in srgb,CanvasText 15%,transparent);white-space:nowrap}th{font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.8rem}.notice{border-left:4px solid #b8860b;padding:8px 12px}li{margin:6px 0}@media(max-width:440px){body{padding:12px}.cards{grid-template-columns:1fr 1fr}.card{padding:10px}.card strong{font-size:1.12rem}}</style></head><body><header><h1>Alpaca account report</h1><p class="muted">${h(report.mode)} · USD · observed ${h(report.asOf)} · ${h(report.window.days)} days</p></header>
  ${freshnessNotice}${report.errors.length ? `<p class="notice">Some sources are incomplete. Unavailable measurements are not zero.</p><details><summary>Source issues</summary><ul>${report.errors.map(e => `<li>${h(e.source)}: ${h(e.message)}</li>`).join('')}</ul></details>` : ''}
  <div class="cards">${card('Equity', usd(report.account.equity))}${card('Cash', usd(report.cash))}${card('Unrealized P/L', usd(report.unrealizedPL))}${card('Gross exposure', display(report.exposure.grossPct, '%'))}${card('Observed return', display(p.returnPct, '%'))}${card('Realized P/L', usd(p.realizedPL))}</div>
  <section><h2>Performance and coverage</h2><p>Equity change: ${h(usd(p.equityChangeUSD))}. This balance change alone is not investment profit.</p><p>Maximum observed daily drawdown: ${h(display(p.maxDrawdownPct, '%'))}.</p><p class="muted">${h(p.measurement)}</p>${p.reasons.length ? `<ul>${p.reasons.map(x => `<li>${h(x)}</li>`).join('')}</ul>` : ''}<p>${h(p.realizedPLReason)} Strategy win rate: ${h(display(p.strategyWinRate, '%'))}.</p><details><summary>Source completeness</summary>${table('Retrieved source coverage',['Source','State'],Object.entries(report.coverage).map(([source,value])=>[({account:'Account',positions:'Positions',activities:'Account activities',orders:'Recent orders',openOrders:'Open orders',history:'Equity history',activityPages:'Activity pages',orderPages:'Order pages',openOrderPages:'Open-order pages'})[source]??source,typeof value==='boolean'?value?'Complete':'Incomplete':value]))}</details></section>
  <section><h2>Holdings</h2>${table('Current broker positions; unavailable fields remain blank estimates.', ['Symbol','Side','Quantity','Available','Market value','Equity weight','Unrealized P/L'], report.exposure.positions.map(p => [p.symbol,p.side,display(p.qty),display(p.qtyAvailable),usd(p.marketValue),display(report.concentration.find(x => x.symbol === p.symbol)?.equityPct, '%'),usd(p.unrealizedPL)]))}</section>
  <section><h2>Executions and orders</h2><div class="cards">${card('Filled buy value', usd(report.fills.buy.notional))}${card('Filled sell value', usd(report.fills.sell.notional))}${card('Open orders', display(report.orders.pendingCount))}${card('Partial orders in window', display(report.orders.partiallyFilledCount))}${card('Rejected in window', display(report.orders.rejectedCount))}</div>${table('Recent submitted orders; accepted orders are not completed fills.', ['Submitted','Symbol','Side','Status','Filled qty','Average fill'], report.orders.rows.slice(0, 100).map(o => [o.submittedAt,o.symbol,o.side,o.status,display(o.filledQty),usd(o.filledAvgPrice)]))}</section>
  <section><h2>Cash movements</h2><p>Net external transfers: ${h(usd(report.cashflows.netExternal))}. Income: ${h(usd(report.cashflows.income))}. Fees/withholding: ${h(usd(report.cashflows.fees))}.</p>${table('Broker activity totals by type; transfers are separate from trading profit.', ['Activity','Net USD'], Object.entries(report.cashflows.byType).map(([type, value]) => [type,usd(value)]))}</section>
  <section><h2>Equity history</h2><p class="muted">Daily observations; timestamps label the start of each broker interval and equity is valued at its end.</p>${equityChart(report.history)}${table('Most recent daily equity samples', ['Interval label','Equity','Broker reported P/L'], report.history.series.slice(-40).map(p => [p.time,usd(p.equity),usd(p.profitLoss)]))}</section>
  <section><h2>Automation configuration</h2>${report.automation === null ? '<p>Automation state was not supplied for this report.</p>' : table('Current owner-supplied execution settings',['Setting','Current state'],automationRows(report.automation))}<p class="muted">This report reads account data and does not place or approve orders.</p></section></body></html>`;
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = String(value);
  if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function reportCsv(report) {
  const rows = [['section','metric','symbol','value','unit','as_of']];
  const add = (section, metric, symbol, value, unit = 'USD', at = report.asOf) => rows.push([section,metric,symbol,value,unit,at]);
  for (const k of ['cash','equity','buyingPower']) add('account',k,'',report.account[k]);
  add('performance','unrealizedPL','',report.unrealizedPL); add('performance','realizedPL','',report.performance.realizedPL); add('performance','returnPct','',report.performance.returnPct,'%'); add('performance','maxDrawdownPct','',report.performance.maxDrawdownPct,'%');
  for (const p of report.exposure.positions) { add('position','marketValue',p.symbol,p.marketValue); add('position','unrealizedPL',p.symbol,p.unrealizedPL); add('position','quantity',p.symbol,p.qty,'shares'); }
  for (const p of report.history.series) add('history','equity','',p.equity,'USD',p.time);
  for (const f of report.fills.rows) { add('fill',f.side,f.symbol,f.notional,'USD',f.at); add('fill','quantity',f.symbol,f.qty,'shares',f.at); }
  for (const c of report.cashflows.rows) add('cashflow',c.type,c.symbol,c.amount,'USD',c.date);
  for (const o of report.orders.rows) add('order',o.status,o.symbol,o.filledQty,'shares',o.submittedAt);
  for (const [source, complete] of Object.entries(report.coverage)) if (typeof complete === 'boolean') add('coverage',source,'',String(complete),'boolean');
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export async function writeReport({ report, directory }) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await lstat(directory)).isSymbolicLink()) throw new Error('Report directory must not be a symbolic link.');
  await chmod(directory, 0o700);
  const paths = { json: join(directory, 'latest.json'), html: join(directory, 'latest.html'), csv: join(directory, 'latest.csv') };
  const contents = { json: JSON.stringify(report, null, 2) + '\n', html: renderReportHtml(report), csv: reportCsv(report) }, temp = [];
  try {
    for (const type of ['json','html','csv']) { const path = paths[type] + '.' + randomUUID() + '.tmp'; temp.push(path); await writeFile(path, contents[type], { mode: 0o600, flag: 'wx' }); }
    for (const [i, type] of ['json','html','csv'].entries()) await rename(temp[i], paths[type]);
  } finally { await Promise.all(temp.map(path => rm(path, { force: true }))); }
  return paths;
}
