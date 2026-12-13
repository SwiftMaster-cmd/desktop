const HOSTS = Object.freeze({ paper: 'https://paper-api.alpaca.markets/v2', live: 'https://api.alpaca.markets/v2' });
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,11}$/;
const CLIENT_ID = /^[A-Za-z0-9_.:-]{1,48}$/;
const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/;

export class AlpacaError extends Error {
  constructor(message, status = 502, code = 'broker-error') { super(message); this.name = 'AlpacaError'; this.status = status; this.code = code; }
}
const invalid = message => { throw new AlpacaError(message, 400, 'invalid-request'); };
const symbolOf = value => { if (typeof value !== 'string' || !SYMBOL.test(value)) invalid('Use a valid uppercase stock symbol.'); return value; };
const finiteDecimal = value => DECIMAL.test(String(value)) && Number.isFinite(Number(value)) && Number(value) > 0;
const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d(?:T[^\s]+)?$/.test(value) && Number.isFinite(Date.parse(value));

function checkedPayload(payload, mode = 'live') {
  // PAPER only: extended-hours (pre-market, after-hours, overnight) day LIMIT orders by share quantity.
  // The live account stays limited to day market orders.
  const night = mode === 'paper' && payload?.type === 'limit';
  const allowed = ['symbol', 'side', 'type', 'time_in_force', 'client_order_id', 'notional', 'qty', ...(night ? ['limit_price', 'extended_hours'] : [])];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(k => !allowed.includes(k))) invalid('Unsupported order payload.');
  symbolOf(payload.symbol);
  if (night) {
    if (!['buy', 'sell'].includes(payload.side) || payload.time_in_force !== 'day' || payload.extended_hours !== true || !finiteDecimal(payload.limit_price) || payload.notional !== undefined || !finiteDecimal(payload.qty) || !CLIENT_ID.test(String(payload.client_order_id))) invalid('Paper night orders must be identified day extended-hours limit orders by share quantity.');
    return payload;
  }
  if (!['buy', 'sell'].includes(payload.side) || payload.type !== 'market' || payload.time_in_force !== 'day' || !CLIENT_ID.test(String(payload.client_order_id))) invalid('Only identified day market equity orders are supported.');
  if ((payload.notional !== undefined) === (payload.qty !== undefined) || !finiteDecimal(payload.notional ?? payload.qty)) invalid('Provide exactly one positive finite order amount or quantity.');
  if (payload.side === 'sell' && payload.notional !== undefined) invalid('Sales require a share quantity.');
  return payload;
}

function checkedPath(input) {
  if (typeof input !== 'string' || !input.startsWith('/') || input.startsWith('//') || /[\r\n#\\]/.test(input)) invalid('Unsupported broker read.');
  const raw = input.startsWith('/v2/') ? input.slice(3) : input;
  const url = new URL(raw, 'https://local.invalid');
  if (url.origin !== 'https://local.invalid' || raw.includes('..')) invalid('Unsupported broker read.');
  const p = url.pathname, q = url.searchParams;
  if ([...q.keys()].some((k, i, all) => all.indexOf(k) !== i)) invalid('Duplicate broker query parameter.');
  let keys;
  if (['/account', '/clock', '/positions'].includes(p) || /^\/assets\/[A-Z][A-Z0-9.-]{0,11}$/.test(p)) keys = [];
  else if (p === '/orders') keys = ['status', 'after', 'until', 'limit', 'direction', 'nested'];
  else if (p === '/orders:by_client_order_id') keys = ['client_order_id'];
  else if (p === '/account/portfolio/history') keys = ['period', 'timeframe', 'date_end', 'extended_hours', 'intraday_reporting', 'pnl_reset', 'cashflow_types', 'start', 'end'];
  else if (/^\/account\/activities(?:\/[A-Z_,]+)?$/.test(p)) keys = ['activity_types', 'date', 'after', 'until', 'direction', 'page_size', 'page_token'];
  else invalid('Unsupported broker read.');
  for (const [key, value] of q) {
    if (!keys.includes(key) || value.length > 256 || !value || /[\r\n]/.test(value)) invalid('Unsupported broker query parameter.');
    if (['after', 'until', 'start', 'end', 'date', 'date_end'].includes(key) && !timestamp(value)) invalid('Invalid broker time window.');
    if (key === 'status' && !['all', 'open', 'closed'].includes(value)) invalid('Invalid order status.');
    if (key === 'direction' && !['asc', 'desc'].includes(value)) invalid('Invalid result direction.');
    if (key === 'limit' && (!/^\d+$/.test(value) || +value < 1 || +value > 500)) invalid('Order limit must be 1–500.');
    if (key === 'page_size' && (!/^\d+$/.test(value) || +value < 1 || +value > 100)) invalid('Activity page size must be 1–100.');
    if (key === 'client_order_id' && !CLIENT_ID.test(value)) invalid('Invalid client order identity.');
    if (['nested', 'extended_hours'].includes(key) && !['true', 'false'].includes(value)) invalid('Invalid broker boolean.');
    if (key === 'period' && (!/^[1-9]\d{0,3}[DWMYA]$/.test(value) || +value.slice(0, -1) > 3650)) invalid('Invalid portfolio period.');
    if (key === 'timeframe' && !['1Min', '5Min', '15Min', '1H', '1D'].includes(value)) invalid('Invalid portfolio timeframe.');
    if (key === 'intraday_reporting' && !['market_hours', 'extended_hours', 'continuous'].includes(value)) invalid('Invalid intraday reporting mode.');
    if (key === 'pnl_reset' && !['per_day', 'no_reset'].includes(value)) invalid('Invalid profit/loss reset.');
    if (['cashflow_types', 'activity_types'].includes(key) && !/^[A-Z_,]+$/.test(value)) invalid('Invalid activity filter.');
    if (key === 'page_token' && !/^[A-Za-z0-9_.:-]{1,256}$/.test(value)) invalid('Invalid pagination token.');
  }
  if (p === '/orders:by_client_order_id' && !q.has('client_order_id')) invalid('A client order identity is required.');
  return p + url.search;
}

export class AlpacaClient {
  constructor({ mode, keyId, secretKey, fetchImpl = fetch } = {}) {
    if (!Object.hasOwn(HOSTS, mode)) invalid('Choose exactly paper or live mode.');
    if (![keyId, secretKey].every(v => typeof v === 'string' && /^[A-Za-z0-9_-]{8,256}$/.test(v))) invalid('A valid API key pair is required for the selected mode.');
    this.mode = mode;
    this.baseUrl = HOSTS[mode];
    this.fetchImpl = fetchImpl;
    Object.defineProperty(this, 'credentials', { value: { keyId, secretKey }, enumerable: false });
  }
  async request(url, method = 'GET', body) {
    let target;
    try { target = new URL(url); } catch { invalid('Unsupported broker destination.'); }
    if (target.username || target.password || target.hash || target.port) invalid('Unsupported broker destination.');
    const origin = new URL(this.baseUrl).origin;
    if (target.origin === origin && target.pathname.startsWith('/v2/')) {
      if (method === 'GET' && body === undefined) checkedPath(target.pathname + target.search);
      else if (method === 'POST' && target.pathname === '/v2/orders' && !target.search) checkedPayload(body, this.mode);
      else invalid('Unsupported broker operation.');
    } else if (!(method === 'GET' && body === undefined && target.origin === 'https://data.alpaca.markets' && /^\/v2\/stocks\/[A-Z][A-Z0-9.-]{0,11}\/quotes\/latest$/.test(target.pathname) && target.search === '?feed=iex')) invalid('Unsupported broker destination.');
    let r;
    try {
      r = await this.fetchImpl(url, { method, redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { 'APCA-API-KEY-ID': this.credentials.keyId, 'APCA-API-SECRET-KEY': this.credentials.secretKey, Accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch { throw new AlpacaError('Broker request did not return a confirmed result.', 503, 'uncertain-request'); }
    if (!r.ok) {
      const text = r.status === 401 ? 'Broker credentials were rejected for the selected mode.' : r.status === 403 ? 'Broker access was denied.' : r.status === 404 ? 'Broker record was not found.' : r.status === 429 ? 'Broker rate limit reached.' : 'Broker request was rejected.';
      throw new AlpacaError(text, r.status, 'broker-response');
    }
    try { return await r.json(); } catch { throw new AlpacaError('Broker response was unreadable; execution is unconfirmed.', 502, 'uncertain-request'); }
  }
  read(path) { return this.request(this.baseUrl + checkedPath(path)); }
  account() { return this.read('/account'); }
  clock() { return this.read('/clock'); }
  positions() { return this.read('/positions'); }
  asset(symbol) { return this.read('/assets/' + symbolOf(symbol)); }
  orders({ status = 'all', after, until, limit = 500, direction = 'asc' } = {}) {
    const q = new URLSearchParams({ status, limit: String(limit), direction });
    if (after) q.set('after', after); if (until) q.set('until', until);
    return this.read('/orders?' + q);
  }
  async orderByClientId(id) {
    if (!CLIENT_ID.test(String(id))) invalid('Invalid client order identity.');
    try { return await this.read('/orders:by_client_order_id?' + new URLSearchParams({ client_order_id: id })); }
    catch (e) { if (e instanceof AlpacaError && e.status === 404) return null; throw e; }
  }
  submitOrder(payload) {
    return this.request(this.baseUrl + '/orders', 'POST', checkedPayload(payload, this.mode));
  }
  quote(symbol) { return this.request('https://data.alpaca.markets/v2/stocks/' + symbolOf(symbol) + '/quotes/latest?feed=iex'); }
}
