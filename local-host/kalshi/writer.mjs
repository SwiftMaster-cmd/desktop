// Signed Kalshi order client. Only three operations exist: read one market, create a V2 order, cancel a V2 order.
// Nothing here moves money, manages keys or touches other endpoints. All order decisions go through trade.mjs's guard.
import { createPrivateKey, sign, constants } from 'node:crypto';
import { KalshiReadError, validateMode } from './client.mjs';

const HOSTS = Object.freeze({ live: 'https://external-api.kalshi.com', demo: 'https://external-api.demo.kalshi.co' });
const TICKER = /^[A-Z0-9][A-Z0-9._-]{0,99}$/i, ORDER_ID = /^[A-Za-z0-9-]{1,64}$/, CLIENT_ID = /^[A-Za-z0-9_\-:+=/]{1,64}$/;
const COUNT = /^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/, PRICE = /^0\.\d{2,4}$/;
const bad = (m = 'Unsupported Kalshi order request.') => { throw new KalshiReadError(m, 400); };

export class KalshiTradeClient {
  #key; #keyId; #fetch; #now; #origin;
  constructor({ mode, keyId, privateKeyPem, fetchImpl = fetch, now = () => Date.now() } = {}) {
    this.mode = validateMode(mode);
    try { this.#key = createPrivateKey(privateKeyPem); } catch { bad('The private PEM could not be read.'); }
    this.keyType = this.#key.asymmetricKeyType;
    if (!['ed25519', 'rsa'].includes(this.keyType)) bad('Use an Ed25519 or RSA key.');
    this.#keyId = keyId; this.#fetch = fetchImpl; this.#now = now; this.#origin = HOSTS[mode];
  }
  async #send(method, path, query = '', body) {
    const full = '/trade-api/v2' + path, timestamp = String(this.#now()), message = Buffer.from(timestamp + method + full);
    const signature = this.keyType === 'ed25519' ? sign(null, message, this.#key) : sign('sha256', message, { key: this.#key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST });
    const headers = { Accept: 'application/json', 'KALSHI-ACCESS-KEY': this.#keyId, 'KALSHI-ACCESS-TIMESTAMP': timestamp, 'KALSHI-ACCESS-SIGNATURE': signature.toString('base64') };
    if (body) headers['Content-Type'] = 'application/json';
    let response;
    try { response = await this.#fetch(this.#origin + full + query, { method, redirect: 'error', signal: AbortSignal.timeout(15_000), headers, ...(body ? { body: JSON.stringify(body) } : {}) }); }
    catch { const e = new KalshiReadError('Kalshi did not confirm the request. Check open orders before retrying.', 503); e.uncertain = method !== 'GET'; throw e; }
    if (response.status >= 300 && response.status < 400 || response.redirected) throw new KalshiReadError('Kalshi redirects are not allowed.', 502);
    let data = null; try { const text = await response.text(); data = text ? JSON.parse(text) : null; } catch {}
    if (!response.ok) {
      const code = typeof data?.error?.code === 'string' ? data.error.code.slice(0, 80) : typeof data?.code === 'string' ? data.code.slice(0, 80) : null;
      const e = new KalshiReadError(`Kalshi refused the ${method === 'GET' ? 'read' : 'order request'} (${response.status}${code ? ' ' + code : ''}).`, response.status); e.code = code; throw e;
    }
    if (!data || typeof data !== 'object') throw new KalshiReadError('Kalshi returned an unreadable response.', 502);
    return data;
  }
  async market(ticker) { if (typeof ticker !== 'string' || !TICKER.test(ticker)) bad('Invalid market ticker.'); return this.#send('GET', '/markets/' + ticker); }
  async event(eventTicker) { if (typeof eventTicker !== 'string' || !TICKER.test(eventTicker)) bad('Invalid event ticker.'); return this.#send('GET', '/events/' + eventTicker, '?with_nested_markets=false'); }
  async markets(tickers) {
    if (!Array.isArray(tickers) || !tickers.length || tickers.length > 20 || tickers.some(t => typeof t !== 'string' || !TICKER.test(t))) bad('Invalid market tickers.');
    return this.#send('GET', '/markets', '?' + new URLSearchParams({ tickers: tickers.join(',') }));
  }
  async createOrder(order) {
    const keys = ['ticker', 'side', 'count', 'price', 'time_in_force', 'self_trade_prevention_type', 'client_order_id', 'subaccount', 'reduce_only'];
    if (!order || Object.keys(order).some(k => !keys.includes(k))) bad();
    const { ticker, side, count, price, time_in_force: tif, self_trade_prevention_type: stp, client_order_id: cid, subaccount, reduce_only: ro } = order;
    if (!TICKER.test(ticker ?? '') || !['bid', 'ask'].includes(side) || !COUNT.test(count ?? '') || +count <= 0 || !PRICE.test(price ?? '') || +price <= 0 || +price >= 1
      || !['immediate_or_cancel', 'good_till_canceled'].includes(tif) || stp !== 'taker_at_cross' || !CLIENT_ID.test(cid ?? '')
      || !Number.isSafeInteger(subaccount) || subaccount < 0 || subaccount > 63 || ro !== undefined && (ro !== true || tif !== 'immediate_or_cancel')) bad();
    return this.#send('POST', '/portfolio/events/orders', '', order);
  }
  async cancelOrder(orderId, { ticker, subaccount = 0 } = {}) {
    if (!ORDER_ID.test(orderId ?? '') || !TICKER.test(ticker ?? '') || !Number.isSafeInteger(subaccount) || subaccount < 0 || subaccount > 63) bad();
    return this.#send('DELETE', '/portfolio/events/orders/' + orderId, '?' + new URLSearchParams({ subaccount: String(subaccount), market_ticker: ticker }));
  }
}
