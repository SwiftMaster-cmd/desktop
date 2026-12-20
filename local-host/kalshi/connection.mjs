// Desktop-owned account reader. Provider permissions stay with the owner; this service signs GET only.
import { open, mkdir, lstat, realpath, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { KalshiReadClient, KalshiReadError, validateMode } from './client.mjs';
import { KalshiTradeClient } from './writer.mjs';

const fail = (message, status = 409) => { throw new KalshiReadError(message, status); };
const hash = text => createHash('sha256').update(text).digest('hex');
const numeric = v => (typeof v === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v) || typeof v === 'number') && Number.isFinite(Number(v)) ? Number(v) : null;
const dollars = (d, name) => d[name + '_dollars'] !== undefined ? numeric(d[name + '_dollars']) : Number.isSafeInteger(d[name]) ? d[name] / 100 : null;
const safeText = v => typeof v === 'string' && v.length <= 240 && !/PRIVATE KEY|[\r\n]/.test(v) ? v : null;
const FIELDS = ['ticker', 'event_ticker', 'exchange_index', 'position_fp', 'position', 'market_exposure_dollars', 'market_exposure', 'realized_pnl_dollars', 'realized_pnl', 'fees_paid_dollars', 'fees_paid', 'total_traded_dollars', 'total_traded', 'resting_orders_count', 'count_fp', 'count', 'yes_price_dollars', 'no_price_dollars', 'yes_price', 'no_price', 'fee_cost', 'revenue_dollars', 'revenue', 'yes_count_fp', 'no_count_fp', 'yes_total_cost_dollars', 'no_total_cost_dollars', 'yes_count', 'no_count', 'yes_total_cost', 'no_total_cost', 'settled_time', 'created_time', 'last_update_time', 'last_updated_ts', 'ts', 'side', 'action', 'status', 'market_result', 'is_taker', 'outcome_side', 'book_side'];
const sanitizeRow = (row, secrets = []) => {
  if (!row || typeof row !== 'object' || Array.isArray(row)) fail('Kalshi activity had an invalid record.', 502);
  return Object.fromEntries(FIELDS.filter(k => Object.hasOwn(row, k)).map(k => [k, typeof row[k] === 'boolean' || typeof row[k] === 'number' && Number.isFinite(row[k]) ? row[k] : secrets.some(s => s && typeof row[k] === 'string' && row[k].includes(s)) ? '[redacted]' : safeText(row[k])]));
};

const KEY_CACHE = new Map(); // mode:keyId -> { at, keys }
export function createKalshiConnection({ home = homedir(), fetchImpl = fetch, now = () => Date.now() } = {}) {
  home = resolve(home); const vault = join(home, 'Vault');
  const fileName = mode => 'kalshi-readonly-' + validateMode(mode) + '.json';
  async function directory(create = false) {
    if (await realpath(home) !== home) fail('Kalshi storage is redirected.');
    if (create) await mkdir(vault, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
    try {
      for (const path of [home, vault]) { const s = await lstat(path); if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid() || s.mode & (path === vault ? 0o077 : 0o022)) fail('Kalshi storage must be owner controlled and the Vault private.'); }
      return await open(vault, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch (e) { if (!create && e.code === 'ENOENT') return null; throw e; }
  }
  async function load(mode) {
    const name = fileName(mode), dir = await directory(); if (!dir) return null; let h;
    try {
      h = await open(`/proc/self/fd/${dir.fd}/${name}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); const s = await h.stat();
      if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || s.mode & 0o077 || s.size > 24_576) fail('Saved Kalshi credentials are not a safe private file.');
      const raw = await h.readFile('utf8'); let d; try { d = JSON.parse(raw); } catch { fail('Saved Kalshi connection needs private repair.'); }
      if (d.mode !== mode || typeof d.keyId !== 'string' || typeof d.privateKeyPem !== 'string') fail('Saved Kalshi connection does not match the selected account.');
      return { ...d, version: hash(raw) };
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    finally { await h?.close(); await dir.close(); }
  }
  async function locked(fn) {
    const dir = await directory(true); let lock;
    try {
      lock = await open(`/proc/self/fd/${dir.fd}/.kalshi-readonly.lock`, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      const s = await lock.stat(); if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || s.mode & 0o077) fail('Kalshi connection lock is not private.');
      await new Promise((yes, no) => { const p = spawn('/usr/bin/flock', ['--exclusive', '--wait', '30', '3'], { stdio: ['ignore', 'ignore', 'ignore', lock.fd] }); p.once('error', () => no(new KalshiReadError('Kalshi storage lock is unavailable.'))); p.once('exit', code => code === 0 ? yes() : no(new KalshiReadError('Kalshi setup is busy. Reload before saving.', 409))); });
      return await fn(dir);
    } finally { await lock?.close(); await dir.close(); }
  }
  const client = d => new KalshiReadClient({ mode: d.mode, keyId: d.keyId, privateKeyPem: d.privateKeyPem, fetchImpl, now });
  async function verified(d) {
    // The key's scopes rarely change: cache the /api_keys lookup 10 min per key (it was read on every status/trade and hit Kalshi's rate limit).
    const c = client(d), ck = d.mode + ':' + d.keyId, hit = KEY_CACHE.get(ck), keys = hit && now() - hit.at < 600_000 ? hit.keys : await c.read('/api_keys');
    if (!hit || hit.keys !== keys) KEY_CACHE.set(ck, { at: now(), keys });
    const matches = Array.isArray(keys?.api_keys) ? keys.api_keys.filter(k => k.api_key_id === d.keyId) : [];
    const key = matches.length === 1 ? matches[0] : null, scopes = key?.scopes;
    if (!Array.isArray(scopes) || !scopes.length || scopes.some(s => typeof s !== 'string' || !/^(?:read|write)(?:::[A-Za-z0-9_-]+)*$/.test(s)) || !scopes.includes('read')) fail('The selected key must permit account reads; permissions could not be verified.', 403);
    const subaccount = key.subaccount ?? 0;
    if (!Number.isSafeInteger(subaccount) || subaccount < 0 || subaccount > 63) fail('The key account scope could not be verified.', 403);
    const balance = await c.read('/portfolio/balance?subaccount=' + subaccount);
    if (!balance || typeof balance !== 'object' || Array.isArray(balance) || dollars(balance, 'balance') === null || dollars(balance, 'portfolio_value') === null) fail('Kalshi returned incomplete account values.', 502);
    const ts = numeric(balance.updated_ts);
    return { c, subaccount, balance: Object.fromEntries(['balance_dollars', 'portfolio_value_dollars', 'balance', 'portfolio_value', 'updated_ts'].filter(k => Object.hasOwn(balance, k)).map(k => [k, typeof balance[k] === 'number' ? balance[k] : safeText(balance[k])])), permissions: { scopes: [...scopes], scopesVerified: true, readable: true, providerReadOnly: !scopes.some(s => s === 'write' || s.startsWith('write::')) },
      account: { balanceUSD: dollars(balance, 'balance'), portfolioValueUSD: dollars(balance, 'portfolio_value'), providerUpdatedAt: ts === null || Math.abs(ts * 1000) > 8.64e15 ? null : new Date(ts * 1000).toISOString() } };
  }
  const base = (mode, d) => ({ provider: 'kalshi', mode, readOnly: true, configured: !!d, connected: false, state: d ? 'unchecked' : 'missing', version: d?.version ?? 'missing', checkedAt: null, permissions: null, account: null });
  const good = (mode, d, v) => ({ ...base(mode, d), connected: true, state: 'connected', checkedAt: new Date(now()).toISOString(), permissions: v.permissions, account: v.account, balance: v.balance, accountScope: { subaccount: v.subaccount } });
  async function fresh(mode, d) { if ((await load(mode))?.version !== d?.version) fail('Kalshi connection changed. Reload before continuing.'); }
  async function status(mode = 'live') {
    validateMode(mode); const d = await load(mode); if (!d) return base(mode, d);
    try { const v = await verified(d); await fresh(mode, d); return good(mode, d, v); }
    catch (e) { if (e.status === 409) throw e; return { ...base(mode, d), state: e.status === 401 ? 'rejected' : e.status === 403 ? 'denied' : 'unavailable', checkedAt: new Date(now()).toISOString(), notice: e.status === 401 ? 'Kalshi rejected the saved credentials.' : e.status === 403 ? 'Kalshi account-read permission could not be verified.' : 'Kalshi account could not be checked.' }; }
  }
  async function save(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['mode', 'keyId', 'privateKeyPem', 'version'].includes(k)) || typeof input.version !== 'string') fail('Send a current private connection version.', 400);
    const mode = validateMode(input.mode), d = { mode, keyId: input.keyId, privateKeyPem: input.privateKeyPem }; client(d);
    return locked(async dir => {
      const previous = await load(mode); if ((previous?.version ?? 'missing') !== input.version) fail('Kalshi connection changed. Reload before saving.');
      const v = await verified(d); await fresh(mode, previous);
      const name = fileName(mode), temp = name + '.' + randomUUID() + '.tmp', path = n => `/proc/self/fd/${dir.fd}/${n}`; let h;
      try {
        h = await open(path(temp), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600); await h.writeFile(JSON.stringify(d) + '\n'); await h.sync(); await h.close(); h = null;
        const currentDir = await directory(); try { const a = await currentDir?.stat(), b = await dir.stat(); if (!a || a.ino !== b.ino || a.dev !== b.dev) fail('Kalshi storage changed. Reload before saving.'); } finally { await currentDir?.close(); }
        await fresh(mode, previous); await rename(path(temp), path(name)); await dir.sync();
      } finally { await h?.close(); await unlink(path(temp)).catch(() => {}); }
      return good(mode, await load(mode), v);
    });
  }
  // Forget the saved key (the person asked to remove it). Returns the now-missing status.
  async function remove(mode = 'live') {
    validateMode(mode);
    return locked(async dir => { await unlink(`/proc/self/fd/${dir.fd}/${fileName(mode)}`).catch(e => { if (e.code !== 'ENOENT') throw e; }); await dir.sync(); return base(mode, null); });
  }
  async function snapshot(mode = 'live') {
    validateMode(mode); const d = await load(mode); if (!d) return { ...base(mode, d), coverage: {}, historyNotice: 'Connect privately before reading account data.' };
    const v = await verified(d), result = good(mode, d, v); result.coverage = { balance: true };
    await Promise.all(['positions', 'fills', 'settlements', 'orders'].map(async name => {
      const rows = [], cursors = new Set(); let cursor = '', pages = 0, complete = false;
      try {
        for (; pages < 3;) {
          const q = new URLSearchParams({ subaccount: String(v.subaccount), limit: '100' }); if (cursor) q.set('cursor', cursor);
          const data = await v.c.read('/portfolio/' + name + '?' + q), list = data[name === 'positions' ? 'market_positions' : name];
          if (!Array.isArray(list) || list.length > (name === 'positions' ? 10_000 : 100) || data.cursor !== undefined && typeof data.cursor !== 'string') fail('Kalshi account activity was incomplete.', 502);
          const secrets = [d.keyId, ...d.privateKeyPem.split(/\r?\n/).filter(s => s && !s.startsWith('-----'))];
          rows.push(...list.map(row => sanitizeRow(row, secrets))); pages++; cursor = data.cursor ?? '';
          if (!cursor) { complete = true; break; } if (cursors.has(cursor)) fail('Kalshi account pagination repeated.', 502); cursors.add(cursor);
        }
        result[name] = { rows, pages, complete, notice: complete ? null : 'Recent results are capped at 300 records.' }; result.coverage[name] = complete;
      } catch { result[name] = { rows, pages, complete: false, notice: 'Some recent account activity is unavailable.' }; result.coverage[name] = false; }
    }));
    await fresh(mode, d);
    result.historyNotice = 'Recent unarchived primary/key-scoped account data only; not a complete lifetime history. Exposure is cost basis; reported realized P/L can exclude fees. Balance and portfolio value are shown as reported; no combined total is inferred.';
    return result;
  }
  // Guarded trading only (trade.mjs). Never exposed over HTTP or to Local AI/members. Requires the key's provider write scope.
  async function tradeAccess(mode = 'live') {
    validateMode(mode); const d = await load(mode); if (!d) fail('Connect Kalshi privately before trading.', 409);
    const v = await verified(d); if (v.permissions.providerReadOnly) fail('This Kalshi key is read-only; trading needs a key with write permission.', 403);
    await fresh(mode, d);
    return { mode, subaccount: v.subaccount, balanceUSD: v.account.balanceUSD, portfolioValueUSD: v.account.portfolioValueUSD, reader: v.c, writer: new KalshiTradeClient({ mode, keyId: d.keyId, privateKeyPem: d.privateKeyPem, fetchImpl, now }) };
  }
  return { status, save, remove, snapshot, tradeAccess };
}
