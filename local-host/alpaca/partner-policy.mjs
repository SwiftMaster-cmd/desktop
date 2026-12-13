// Owner-authorized PAPER partner books have their own policy, separate from live and manual account trading.
import { mkdir, open, lstat, readFile, link, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';

const fail = message => { throw new Error(message); };
const fingerprint = text => createHash('sha256').update(text).digest('hex');
const validAccount = id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
export function createPartnerPolicy({ home = homedir(), botDir = join(home, '.local/share/alpaca-bot'), now = () => Date.now() } = {}) {
  const file = join(botDir, 'paper-partner-policy.json');
  async function read() {
    let h;
    try {
      const directory = await lstat(botDir);
      if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid() || directory.mode & 0o022) fail('Partner policy storage must be owner controlled.');
      h = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      const info = await h.stat();
      if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || info.mode & 0o077 || info.size > 8192) fail('Partner policy must be a private owner file.');
      const raw = await h.readFile('utf8'), p = JSON.parse(raw);
      if (p.schema !== 1 || p.mode !== 'paper' || typeof p.enabled !== 'boolean' || !validAccount(p.accountId) || JSON.stringify(p.parties) !== '["owner","gabe"]' || p.scope !== 'separate-equity-books' || !Number.isFinite(Date.parse(p.approvedAt))) fail('Partner policy is invalid; review it before trading.');
      return { ...p, version: fingerprint(raw) };
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    finally { await h?.close(); }
  }
  async function enable({ accountId, version } = {}) {
    if (!validAccount(accountId) || typeof version !== 'string') fail('A verified paper account and current policy version are required.');
    await mkdir(botDir, { recursive: true, mode: 0o700 });
    const current = await read();
    if ((current?.version ?? 'missing') !== version) fail('Partner policy changed. Read it again before enabling.');
    if (current) {
      if (!current.enabled || current.accountId !== accountId) fail('Existing partner policy needs owner review; it was kept unchanged.');
      return current;
    }
    const p = { schema: 1, mode: 'paper', enabled: true, accountId, parties: ['owner', 'gabe'], scope: 'separate-equity-books', approvedAt: new Date(now()).toISOString() };
    const temp = file + '.' + randomUUID() + '.tmp'; let h;
    try {
      h = await open(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      await h.writeFile(JSON.stringify(p, null, 2) + '\n'); await h.sync(); await h.close(); h = null;
      // Publish only if still absent; never overwrite another account/policy during setup.
      await link(temp, file); await unlink(temp);
      const directory = await open(botDir, 'r'); try { await directory.sync(); } finally { await directory.close(); }
      return await read();
    } finally { await h?.close(); await unlink(temp).catch(() => {}); }
  }
  async function executionRules(symbol = 'VTI') {
    if (typeof symbol !== 'string' || !/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol)) fail('Choose a valid stock symbol.');
    const policy = await read();
    // The book layer enforces each person's chosen caps. This engine envelope retains account,
    // market, equity, cash and share safeguards without applying the owner's manual spending caps.
    return { mode: 'paper', approved: policy?.enabled === true, scope: 'partner-books', accountId: policy?.accountId ?? null,
      allowedSymbols: [symbol], buy: { minOrderUSD: 1, maxOrderUSD: 1e12, maxDayUSD: 1e12, maxWeekUSD: 1e12 },
      sell: { allowed: true }, marketHoursOnly: true, extendedHours: true, noMargin: true, noShorting: true, noOptions: true,
      partnerVersion: policy?.version ?? 'missing' };
  }
  return { read, enable, executionRules, file };
}
