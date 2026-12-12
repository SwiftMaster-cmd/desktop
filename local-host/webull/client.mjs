import { createHash, createHmac, randomUUID } from 'node:crypto';

// Webull Trading API v3, not the separate institutional Broker API.
// https://developer.webull.com/apis/docs/authentication/signature/
// Each method below matches the corresponding official /reference/*.md schema.
const HOSTS = Object.freeze({ live: 'api.webull.com', paper: 'api.sandbox.webull.com' });
const ROUTES = Object.freeze({
  '/trading/accounts/list': [],
  '/trading/assets/balances/get': ['account_id'],
  '/trading/assets/positions/list': ['account_id'],
  '/trading/orders/open-orders/list': ['account_id', 'pagination_key'],
  '/trading/orders/historical-orders/list': ['account_id', 'start_time', 'end_time', 'pagination_key'],
  '/trading/orders/get': ['account_id', 'client_order_id'],
  '/trading/activities/cash-activities/list': ['account_id', 'activity_types', 'start_time', 'end_time', 'pagination_key'],
  '/trading/instruments/stocks/profiles/list': ['category', 'symbols', 'status', 'sub_category', 'pagination_key'],
  '/market-data/stocks/depths/list': ['symbol', 'category', 'depth', 'overnight_required'],
});
const POSTS = new Set(['/trading/orders/place', '/trading/orders/preview', '/auth/tokens/create', '/auth/tokens/check']);
const endpointQueues = new Map();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function pace(key, spacing, now, sleep) {
  const entry = endpointQueues.get(key) ?? { tail: Promise.resolve(), next: 0 };
  const turn = entry.tail.then(async () => {
    const delay = Math.max(0, entry.next - now());
    if (delay) await sleep(delay);
    entry.next = now() + spacing;
  });
  entry.tail = turn.catch(() => {}); endpointQueues.set(key, entry);
  await turn;
}
const symbolPattern = /^[A-Z][A-Z0-9.-]{0,19}$/;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const clientIdPattern = /^[A-Za-z0-9_-]{1,32}$/;
const positive = value => typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) && Number(value) > 0;
const textValue = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(value);
const fail = message => { throw new Error(message); };
const id = value => idPattern.test(value ?? '') && typeof value === 'string' ? value : fail('A valid Webull account identifier is required.');
const clientId = value => clientIdPattern.test(value ?? '') && typeof value === 'string' ? value : fail('A stable client order identifier of at most 32 characters is required.');
const symbol = value => typeof value === 'string' && symbolPattern.test(value) ? value : fail('A valid US stock symbol is required.');
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** Official HMAC-SHA256 worked-example signature; body must equal sent bytes. */
export function webullSignature({ path, query = {}, body = '', appKey, appSecret, host, timestamp, nonce }) {
  const signing = { ...query, 'x-app-key': appKey, 'x-signature-algorithm': 'HMAC-SHA256', 'x-signature-version': '1.0',
    'x-signature-nonce': nonce, 'x-timestamp': timestamp, host };
  const pairs = Object.keys(signing).sort().map(key => `${key}=${signing[key]}`).join('&');
  const contents = `${path}&${pairs}${body ? `&${createHash('sha256').update(body).digest('hex').toUpperCase()}` : ''}`;
  return createHmac('sha256', `${appSecret}&`).update(encode(contents)).digest('base64');
}

export class WebullApiError extends Error {
  constructor(message, { status = null, providerCode = null, ambiguous = false } = {}) {
    super(message); this.name = 'WebullApiError'; this.status = status; this.providerCode = providerCode; this.ambiguous = ambiguous;
  }
}

function queryValues(query, allowed) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) fail('Invalid Webull query.');
  const result = {};
  for (const [key, value] of Object.entries(query)) {
    if (!allowed.includes(key)) fail('Unsupported Webull query parameter.');
    if (value === undefined || value === null) continue;
    const string = String(value);
    if (!textValue(string)) fail('Invalid Webull query value.');
    if (key === 'account_id') id(value);
    if (key === 'client_order_id') clientId(value);
    if (key === 'symbol') symbol(value);
    if (key === 'symbols' && (typeof value !== 'string' || value.split(',').length > 100 || value.split(',').some(s => !symbolPattern.test(s)))) fail('Invalid Webull symbols.');
    if (['start_time', 'end_time'].includes(key) && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(string) || !Number.isFinite(Date.parse(string)))) fail('Webull query timestamps must be UTC ISO dates.');
    result[key] = string;
  }
  return result;
}

/** Only ordinary, cash-funded long-equity order payloads are represented here.
 * No combo, short, derivative, extended-hours, replacement or cancellation API.
 * Policy approval, affordability, holdings and idempotency belong to the engine.
 */
function equityOrder(order, { preview = false } = {}) {
  if (!order || typeof order !== 'object' || Array.isArray(order)) fail('A Webull equity order is required.');
  const allowed = ['client_order_id', 'combo_type', 'instrument_type', 'market', 'symbol', 'side', 'order_type', 'time_in_force',
    'support_trading_session', 'entrust_type', 'quantity', 'total_cash_amount', 'limit_price'];
  if (Object.keys(order).some(key => !allowed.includes(key))) fail('Unsupported Webull order field.');
  clientId(order.client_order_id); symbol(order.symbol);
  if (order.combo_type !== 'NORMAL' || order.instrument_type !== 'EQUITY' || order.market !== 'US' || order.time_in_force !== 'DAY'
    || order.support_trading_session !== 'CORE' || !['BUY', 'SELL'].includes(order.side) || !['MARKET', 'LIMIT'].includes(order.order_type)) fail('Only ordinary regular-session DAY stock buy/sell orders are supported.');
  if (!['QTY', 'AMOUNT'].includes(order.entrust_type)) fail('Choose a quantity or cash amount.');
  if (order.entrust_type === 'QTY') {
    if (!positive(order.quantity) || order.total_cash_amount !== undefined) fail('A single positive finite stock quantity is required.');
  } else {
    // The current official preview schema has no total_cash_amount field, and
    // amount-based fractional orders are accepted here only as MARKET orders.
    if (preview || order.side !== 'BUY' || order.order_type !== 'MARKET' || !positive(order.total_cash_amount) || order.quantity !== undefined) fail('Cash-amount orders require one positive MARKET buy amount and cannot be previewed.');
  }
  if (order.order_type === 'LIMIT') {
    if (!positive(order.limit_price)) fail('A positive finite limit price is required.');
  } else if (order.limit_price !== undefined) fail('A market order cannot carry a limit price.');
  return { ...order };
}

export class WebullClient {
  #appKey; #appSecret; #accessToken; #fetch; #now; #nonce; #host; #pacing; #sleep; #queueKey;
  constructor({ mode, appKey, appSecret, accessToken, fetchImpl = fetch, now = () => Date.now(), nonce = () => randomUUID().replaceAll('-', ''), pacing = true, sleep = wait } = {}) {
    if (!Object.hasOwn(HOSTS, mode)) fail('Webull mode must be live or paper.');
    if (!textValue(appKey) || !textValue(appSecret) || (accessToken !== undefined && !textValue(accessToken))) fail('Webull credentials are missing or invalid.');
    if (typeof fetchImpl !== 'function' || typeof now !== 'function' || typeof nonce !== 'function') fail('Invalid Webull client dependencies.');
    if (typeof pacing !== 'boolean' || typeof sleep !== 'function') fail('Invalid Webull pacing dependencies.');
    Object.defineProperty(this, 'mode', { value: mode, enumerable: true }); this.#host = HOSTS[mode]; this.#appKey = appKey; this.#appSecret = appSecret; this.#accessToken = accessToken;
    this.#fetch = fetchImpl; this.#now = now; this.#nonce = nonce;
    this.#pacing = pacing; this.#sleep = sleep; this.#queueKey = `${mode}:${createHash('sha256').update(appKey).digest('hex')}`;
  }

  async #request(method, path, { query = {}, body } = {}) {
    if ((method === 'GET' && !Object.hasOwn(ROUTES, path)) || (method === 'POST' && !POSTS.has(path)) || !['GET', 'POST'].includes(method)) fail('Unsupported Webull API operation.');
    const params = queryValues(query, ROUTES[path] ?? []);
    const bodyString = body === undefined ? '' : JSON.stringify(body);
    // Per-key, per-endpoint queues observe the documented quotas without retrying
    // rejected calls. Other processes may share the key; a 429 still fails closed.
    if (this.#pacing) {
      const spacing = this.mode === 'paper' ? (path.startsWith('/auth/') ? 1100 : 2100)
        : path === '/trading/accounts/list' ? 3100 : method === 'GET' ? 1100
          : path.startsWith('/auth/') ? 1100 : path.endsWith('/preview') ? 75 : 110;
      await pace(`${this.#queueKey}:${path}`, spacing, this.#now, this.#sleep);
    }
    const timestamp = new Date(this.#now()).toISOString().replace(/\.\d{3}Z$/, 'Z'), nonce = this.#nonce();
    if (!textValue(nonce) || nonce.length > 128) fail('Invalid request nonce.');
    const url = new URL(path, `https://${this.#host}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const headers = { 'x-app-key': this.#appKey, 'x-timestamp': timestamp, 'x-signature-algorithm': 'HMAC-SHA256',
      'x-signature-version': '1.0', 'x-signature-nonce': nonce, 'x-version': 'v3', accept: 'application/json',
      'x-signature': webullSignature({ path, query: params, body: bodyString, appKey: this.#appKey, appSecret: this.#appSecret,
        host: this.#host, timestamp, nonce }), ...(this.#accessToken ? { 'x-access-token': this.#accessToken } : {}),
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) };
    let response;
    try {
      response = await this.#fetch(url.href, { method, headers, ...(bodyString ? { body: bodyString } : {}), redirect: 'error', signal: AbortSignal.timeout(15_000) });
    } catch { throw new WebullApiError('Webull did not return a verified response. Reconcile an order by its original client identifier before retrying.', { ambiguous: method === 'POST' && path === '/trading/orders/place' }); }
    let value;
    try {
      const raw = await response.text();
      if (raw.length > 2_000_000) throw new Error('oversized');
      value = JSON.parse(raw);
    } catch { throw new WebullApiError('Webull returned an invalid response.', { status: response.status, ambiguous: method === 'POST' && path === '/trading/orders/place' }); }
    if (!response.ok || (value && !Array.isArray(value) && value.error_code)) {
      const rawCode = value?.error_code;
      const providerCode = typeof rawCode === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(rawCode)
        && ![this.#appKey, this.#appSecret, this.#accessToken].filter(Boolean).some(secret => rawCode.includes(secret)) ? rawCode : null;
      throw new WebullApiError(`Webull request was rejected (HTTP ${Number(response.status) || 0}).`, { status: Number(response.status) || 0, providerCode,
        ambiguous: method === 'POST' && path === '/trading/orders/place' && response.status >= 500 });
    }
    return value;
  }

  accounts() { return this.#request('GET', '/trading/accounts/list'); }
  balance(accountId) { return this.#request('GET', '/trading/assets/balances/get', { query: { account_id: id(accountId) } }); }
  positions(accountId) { return this.#request('GET', '/trading/assets/positions/list', { query: { account_id: id(accountId) } }); }
  openOrders(accountId, query = {}) { return this.#request('GET', '/trading/orders/open-orders/list', { query: { ...queryValues(query, ['pagination_key']), account_id: id(accountId) } }); }
  orderHistory(accountId, query = {}) { return this.#request('GET', '/trading/orders/historical-orders/list', { query: { ...queryValues(query, ['start_time', 'end_time', 'pagination_key']), account_id: id(accountId) } }); }
  orderDetail(accountId, clientOrderId) { return this.#request('GET', '/trading/orders/get', { query: { account_id: id(accountId), client_order_id: clientId(clientOrderId) } }); }
  cashActivities(accountId, query = {}) { return this.#request('GET', '/trading/activities/cash-activities/list', { query: { ...queryValues(query, ['activity_types', 'start_time', 'end_time', 'pagination_key']), account_id: id(accountId) } }); }
  instruments(symbols, query = {}) {
    return this.#request('GET', '/trading/instruments/stocks/profiles/list', { query: { ...queryValues(query, ['status', 'sub_category', 'pagination_key']), category: 'US_STOCK', symbols: Array.isArray(symbols) ? symbols.map(symbol).join(',') : symbols } });
  }
  quote(ticker, category = 'US_STOCK') {
    if (!['US_STOCK', 'US_ETF'].includes(category)) fail('Unsupported quote category.');
    return this.#request('GET', '/market-data/stocks/depths/list', { query: { symbol: symbol(ticker), category, depth: '1', overnight_required: 'false' } });
  }
  submitOrder(accountId, order) { return this.#request('POST', '/trading/orders/place', { body: { account_id: id(accountId), new_orders: [equityOrder(order)] } }); }
  previewOrder(accountId, order) { return this.#request('POST', '/trading/orders/preview', { body: { account_id: id(accountId), new_orders: [equityOrder(order, { preview: true })] } }); }
  // Explicit authorization actions only. Never automatically create/approve 2FA.
  createToken() { return this.#request('POST', '/auth/tokens/create'); }
  checkToken(token = this.#accessToken) {
    if (!textValue(token)) fail('A private Webull access token is required.');
    return this.#request('POST', '/auth/tokens/check', { body: { token } });
  }
}
