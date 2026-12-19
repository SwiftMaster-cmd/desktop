import { createPrivateKey, sign, constants } from 'node:crypto';

const HOSTS = Object.freeze({ live: 'https://external-api.kalshi.com', demo: 'https://external-api.demo.kalshi.co' });
const PATHS = new Set(['/api_keys', '/portfolio/balance', '/portfolio/positions', '/portfolio/fills', '/portfolio/settlements', '/portfolio/orders']);
export class KalshiReadError extends Error {
  constructor(message, status = 503) { super(message); this.name = 'KalshiReadError'; this.status = status; }
}
const invalid = () => { throw new KalshiReadError('Unsupported read-only Kalshi request.', 400); };
export function validateMode(mode) { if (!Object.hasOwn(HOSTS, mode)) invalid(); return mode; }
function checkedPath(input) {
  if (typeof input !== 'string' || !input.startsWith('/') || input.startsWith('//') || /[\\#\r\n]/.test(input)) invalid();
  const url = new URL(input, 'https://local.invalid');
  if (url.origin !== 'https://local.invalid' || !PATHS.has(url.pathname) || input.split('?')[0] !== url.pathname) invalid();
  const q = url.searchParams, allowed = url.pathname === '/api_keys' ? [] : url.pathname === '/portfolio/balance' ? ['subaccount'] : ['subaccount', 'limit', 'cursor'];
  for (const [k, v] of q) {
    if (!allowed.includes(k) || q.getAll(k).length !== 1) invalid();
    if (k === 'limit' && (!/^\d{1,3}$/.test(v) || +v < 1 || +v > 100)) invalid();
    if (k === 'subaccount' && (!/^(?:0|[1-9]\d?)$/.test(v) || +v > 63)) invalid();
    if (k === 'cursor' && !/^[A-Za-z0-9_~.+=:/-]{1,512}$/.test(v)) invalid();
  }
  return { path: url.pathname, query: url.search };
}

export class KalshiReadClient {
  #key; #keyId; #fetch; #now; #origin;
  constructor({ mode, keyId, privateKeyPem, fetchImpl = fetch, now = () => Date.now() } = {}) {
    this.mode = validateMode(mode);
    if (typeof keyId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(keyId) || typeof privateKeyPem !== 'string' || privateKeyPem.length > 16_384) throw new KalshiReadError('Enter a valid Kalshi key ID and private PEM privately.', 400);
    try { this.#key = createPrivateKey(privateKeyPem); } catch { throw new KalshiReadError('The private PEM could not be read.', 400); }
    this.keyType = this.#key.asymmetricKeyType;
    if (!['ed25519', 'rsa'].includes(this.keyType) || this.keyType === 'rsa' && this.#key.asymmetricKeyDetails.modulusLength < 2048) throw new KalshiReadError('Use an Ed25519 or RSA key of at least 2048 bits.', 400);
    this.#keyId = keyId; this.#fetch = fetchImpl; this.#now = now; this.#origin = HOSTS[mode];
  }
  // Kalshi rate limits bursts (429): wait and retry a few times before giving up.
  async read(input, options) {
    for (let i = 0; ; i++) {
      try { return await this.#readOnce(input, options); }
      catch (e) { if (e?.status !== 429 || i >= 3) throw e; await new Promise((r) => setTimeout(r, 800 * (i + 1) + Math.floor(Math.random() * 400))); }
    }
  }
  async #readOnce(input, options) {
    if (options !== undefined) invalid();
    const p = checkedPath(input), path = '/trade-api/v2' + p.path, timestamp = String(this.#now());
    const message = Buffer.from(timestamp + 'GET' + path);
    const signature = this.keyType === 'ed25519' ? sign(null, message, this.#key) : sign('sha256', message, { key: this.#key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST });
    let response;
    try { response = await this.#fetch(this.#origin + path + p.query, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { Accept: 'application/json', 'KALSHI-ACCESS-KEY': this.#keyId, 'KALSHI-ACCESS-TIMESTAMP': timestamp, 'KALSHI-ACCESS-SIGNATURE': signature.toString('base64') } }); }
    catch { throw new KalshiReadError('Kalshi did not return a confirmed account read.'); }
    if (response.status >= 300 && response.status < 400 || response.redirected) throw new KalshiReadError('Kalshi account redirects are not allowed.', 502);
    if (!response.ok) throw new KalshiReadError(response.status === 401 ? 'Kalshi rejected the selected account credentials.' : response.status === 403 ? 'Kalshi denied this account read.' : response.status === 429 ? 'Kalshi account reads are rate limited.' : 'Kalshi account read was unavailable.', response.status);
    let text;
    try { text = await response.text(); if (text.length > 2_000_000) throw Error(); return JSON.parse(text); }
    catch { throw new KalshiReadError('Kalshi returned an unreadable account response.', 502); }
  }
}
