// Private, paper-only onboarding. No setup action places an order or changes live policy.
import { open, lstat, realpath, mkdir, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join, dirname, basename, resolve, relative, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { AlpacaClient } from './client.mjs';
import { validateRules } from './engine.mjs';
import { validateAutomation } from './automation.mjs';

const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };
const fingerprint = text => createHash('sha256').update(text).digest('hex');
const pairValid = (a, b) => [a, b].every(v => typeof v === 'string' && /^[A-Za-z0-9_-]{8,256}$/.test(v));
const envValues = text => Object.fromEntries(text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#') && s.includes('=')).map(s => {
  const at = s.indexOf('='); return [s.slice(0, at).trim(), s.slice(at + 1).trim().replace(/^(["'])(.*)\1$/, '$2')];
}));
const amount = value => (typeof value === 'number' || typeof value === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) && Number.isFinite(Number(value)) ? Number(value) : null;
const statuses = new Set(['ACTIVE', 'ACCOUNT_CLOSED', 'DISABLED', 'ACTION_REQUIRED', 'APPROVAL_PENDING', 'REJECTED', 'ACCOUNT_UPDATED', 'ONBOARDING', 'SUBMISSION_FAILED']);

export function createAlpacaPaperSetup({ home = homedir(), botDir = join(home, '.local/share/alpaca-bot'), fetchImpl = fetch, now = () => Date.now() } = {}) {
  home = resolve(home); botDir = resolve(botDir);
  const keyFile = join(home, 'Vault/alpaca-paper.env'), rulesFile = join(botDir, 'paper-rules.json');

  async function parent(file, create = false) {
    const rel = relative(home, dirname(file));
    if (rel.startsWith('..') || isAbsolute(rel)) fail('Paper setup storage is outside the owner folder.');
    let at = home;
    try {
      if (await realpath(home) !== home) fail('Paper setup storage is redirected.');
      for (const part of ['', ...rel.split('/').filter(Boolean)]) {
        if (part) at = join(at, part);
        if (create && part) await mkdir(at, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
        const info = await lstat(at);
        if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o022)) fail('Paper setup storage must be an owner-controlled directory.');
      }
      const handle = await open(at, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      const info = await handle.stat(), current = await lstat(at);
      if (info.ino !== current.ino || info.dev !== current.dev) { await handle.close(); fail('Paper setup storage changed. Reload before saving.'); }
      return { handle, path: at, info, child: name => `/proc/self/fd/${handle.fd}/${name}` };
    } catch (e) {
      if (e.status) throw e;
      if (!create && e.code === 'ENOENT') return null;
      fail('Paper setup storage could not be opened safely.');
    }
  }
  async function read(file, secret = false) {
    const dir = await parent(file); if (!dir) return null;
    let handle;
    try {
      handle = await open(dir.child(basename(file)), constants.O_RDONLY | constants.O_NOFOLLOW);
      const info = await handle.stat();
      if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & (secret ? 0o077 : 0o022)) || info.size > 32_768) fail('Paper setup file is not a safe owner-controlled file.');
      const raw = await handle.readFile('utf8'); return { raw, version: fingerprint(raw) };
    } catch (e) { if (e.code === 'ENOENT') return null; if (e.status) throw e; fail('Paper setup file could not be read safely.'); }
    finally { await handle?.close(); await dir.handle.close(); }
  }
  async function write(file, text, expectedVersion, beforeCommit = async () => {}) {
    const dir = await parent(file, true), temp = `${basename(file)}.${randomUUID()}.tmp`;
    let handle;
    try {
      // Reject unsafe existing targets, and pin every write to the directory already verified.
      if (((await read(file, file === keyFile))?.version ?? 'missing') !== expectedVersion) fail('Paper setup changed. Reload before saving.');
      handle = await open(dir.child(temp), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      await handle.writeFile(text); await handle.sync(); await handle.close(); handle = null;
      const current = await parent(file);
      try { if (!current || current.info.ino !== dir.info.ino || current.info.dev !== dir.info.dev) fail('Paper setup storage changed. Reload before saving.'); }
      finally { await current?.handle.close(); }
      await beforeCommit();
      if (((await read(file, file === keyFile))?.version ?? 'missing') !== expectedVersion) fail('Paper setup changed. Reload before saving.');
      await rename(dir.child(temp), dir.child(basename(file))); await dir.handle.sync();
    } catch (e) { if (e.status) throw e; fail('Paper setup could not be saved safely.'); }
    finally { await handle?.close(); await unlink(dir.child(temp)).catch(() => {}); await dir.handle.close(); }
  }
  async function locked(callback) {
    const dir = await parent(join(home, 'Vault/.alpaca-paper-setup.lock'), true);
    let handle;
    try {
      handle = await open(dir.child('.alpaca-paper-setup.lock'), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
      const info = await handle.stat();
      if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 || (info.mode & 0o077)) fail('Paper setup lock is not private.');
      await new Promise((ok, no) => {
        const p = spawn('/usr/bin/flock', ['--exclusive', '--wait', '30', '3'], { stdio: ['ignore', 'ignore', 'ignore', handle.fd] });
        p.once('error', () => no(Object.assign(new Error('Paper setup lock is unavailable.'), { status: 503 })));
        p.once('exit', code => code === 0 ? ok() : no(Object.assign(new Error('Paper setup is busy. Reload before saving.'), { status: 409 })));
      });
      return await callback();
    } catch (e) { if (e.status) throw e; fail('Paper setup could not be locked safely.'); }
    finally { await handle?.close(); await dir.handle.close(); }
  }
  async function credentials() {
    const saved = await read(keyFile, true);
    if (saved) {
      const e = envValues(saved.raw), keyId = e.ALPACA_PAPER_KEY_ID, secretKey = e.ALPACA_PAPER_SECRET;
      if (!pairValid(keyId, secretKey)) fail('Saved paper credentials are invalid. Repair them through private setup.');
      return { keyId, secretKey, version: saved.version, source: 'vault' };
    }
    const fallback = await read(join(home, '.config/alpaca-connector/credentials.json'), true);
    if (fallback) {
      let value; try { value = JSON.parse(fallback.raw); } catch { fail('Saved paper connector settings are invalid.'); }
      if (value.mode === 'paper') {
        if (!pairValid(value.keyId, value.secretKey)) fail('Saved paper connector credentials are invalid.');
        return { keyId: value.keyId, secretKey: value.secretKey, version: fallback.version, source: 'connector' };
      }
    }
    return null;
  }
  async function policy() {
    const saved = await read(rulesFile); let rules = null, issue = null;
    if (saved) { try { rules = validateRules(JSON.parse(saved.raw)); if (rules.mode !== 'paper') throw Error(); } catch { issue = 'Paper trading limits need review.'; rules = null; } }
    let automation = null;
    const config = await read(join(botDir, 'paper-automation.json'));
    if (config) { try { automation = validateAutomation(JSON.parse(config.raw), 'paper'); } catch { issue ??= 'Paper automation settings need review.'; } }
    return { saved, rules, automationVersion: config?.version ?? 'missing', view: { rulesVersion: saved?.version ?? 'missing', policyConfigured: !!rules, rulesApproved: rules?.approved === true,
      buyLimits: rules?.buy ?? null, allowedSymbols: rules?.allowedSymbols ?? [], sellingAllowed: rules?.sell.allowed === true,
      core: rules?.core ?? null, automationEnabled: automation?.enabled === true, configuredRules: automation?.rules.length ?? 0, policyIssue: issue } };
  }
  async function check(keyId, secretKey) {
    const account = await new AlpacaClient({ mode: 'paper', keyId, secretKey, fetchImpl }).account();
    if (!account || typeof account.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(account.id) || !statuses.has(account.status)) fail('Paper account returned incomplete setup information.', 502);
    return { ending: account.id.includes(keyId) || account.id.includes(secretKey) ? null : account.id.slice(-6), status: account.status,
      currency: ['USD'].includes(account.currency) ? account.currency : null, cash: amount(account.cash), equity: amount(account.equity), buyingPower: amount(account.buying_power),
      tradingBlocked: typeof account.trading_blocked === 'boolean' ? account.trading_blocked : null };
  }
  const base = (creds, p) => ({ provider: 'alpaca', mode: 'paper', version: creds?.version ?? 'missing', credentialsInstalled: !!creds,
    validated: false, connection: creds ? 'unchecked' : 'missing', checkedAt: null, account: null, ...p.view });
  async function status() {
    const [creds, p] = await Promise.all([credentials(), policy()]); const result = base(creds, p);
    if (!creds) return result;
    try { result.account = await check(creds.keyId, creds.secretKey); result.validated = true; result.connection = 'connected'; }
    catch (e) { result.connection = [401, 403].includes(e.status) ? 'rejected' : 'unavailable'; }
    result.checkedAt = new Date(now()).toISOString();
    if ((await credentials())?.version !== creds.version) fail('Paper setup changed during the account check. Reload before continuing.');
    return result;
  }
  async function manualPolicyFresh(expected) {
    const current = await policy();
    if (current.view.automationEnabled || current.view.policyIssue) fail('Review and disable existing paper automation before changing manual setup.');
    if (current.view.rulesVersion !== expected.view.rulesVersion || current.automationVersion !== expected.automationVersion) fail('Paper policy changed. Reload before saving.');
  }
  async function save(input = {}) {
    if (!input || Object.keys(input).some(k => !['keyId', 'secretKey', 'version'].includes(k)) || !pairValid(input.keyId, input.secretKey) || typeof input.version !== 'string') fail('Enter valid paper API credentials privately.', 400);
    return locked(async () => {
      const current = await credentials(); if ((current?.version ?? 'missing') !== input.version) fail('Paper setup changed. Reload before saving.');
      const p = await policy();
      if (p.view.automationEnabled || p.view.policyIssue) fail('Review and disable existing paper automation before changing the connection through manual setup.');
      let account;
      try { account = await check(input.keyId, input.secretKey); }
      catch (e) { fail([401, 403].includes(e.status) ? 'These keys were not accepted by the paper account. Use paper credentials.' : 'The paper account could not be verified. Existing credentials were kept.', [401, 403].includes(e.status) ? 422 : 502); }
      if ((await credentials())?.version !== current?.version) fail('Paper setup changed during verification. Reload before saving.');
      // The primary Vault file may be absent when the existing version comes from the connector.
      const vaultVersion = (await read(keyFile, true))?.version ?? 'missing';
      await write(keyFile, `# Private paper setup ${randomUUID()}\nALPACA_PAPER_KEY_ID=${input.keyId}\nALPACA_PAPER_SECRET=${input.secretKey}\n`, vaultVersion, async () => {
        if ((await credentials())?.version !== current?.version) fail('Paper setup changed. Reload before saving.');
        await manualPolicyFresh(p);
      });
      const saved = await credentials();
      return { ok: true, ...base(saved, await policy()), validated: true, connection: 'connected', checkedAt: new Date(now()).toISOString(), account };
    });
  }
  async function saveRules(input = {}) {
    if (!input || Object.keys(input).some(k => !['version', 'allowedSymbols', 'maxOrderUSD', 'maxDayUSD', 'maxWeekUSD', 'allowSales'].includes(k)) || typeof input.version !== 'string' || typeof input.allowSales !== 'boolean') fail('Choose explicit paper trading limits.', 400);
    return locked(async () => {
      const p = await policy(); if ((p.saved?.version ?? 'missing') !== input.version) fail('Paper trading limits changed. Reload before approving.');
      if (p.saved && !p.rules) fail('Existing paper policy needs repair before it can be approved.');
      if (p.view.automationEnabled || p.view.policyIssue) fail('Review and disable existing paper automation before approving manual trading limits.');
      let rules;
      try { rules = validateRules({ ...p.rules, mode: 'paper', approved: true, allowedSymbols: input.allowedSymbols,
        buy: { minOrderUSD: 1, maxOrderUSD: input.maxOrderUSD, maxDayUSD: input.maxDayUSD, maxWeekUSD: input.maxWeekUSD }, sell: { allowed: input.allowSales },
        marketHoursOnly: true, noMargin: true, noShorting: true, noOptions: true }); }
      catch { fail('Choose unique stock symbols and positive limits: order ≤ day ≤ week. Existing protected or payday symbols must stay allowed.', 400); }
      await write(rulesFile, JSON.stringify(rules, null, 2) + '\n', input.version, () => manualPolicyFresh(p));
      return { ok: true, ...await status() };
    });
  }
  return { status, save, saveRules };
}
export const createPaperSetup = createAlpacaPaperSetup;
