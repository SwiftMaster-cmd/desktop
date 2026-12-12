import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat, chmod, symlink, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createAlpacaPaperSetup } from '../local-host/alpaca/paper-setup.mjs';

const at = Date.parse('2026-12-12T23:00:00Z'), keyId = 'PAPER_TEST_KEY', secretKey = 'PAPER_TEST_SECRET';
const rules = { mode: 'paper', approved: false, allowedSymbols: ['VTI', 'VOO'], core: 'VTI', buy: { minOrderUSD: 1, maxOrderUSD: 50, maxDayUSD: 50, maxWeekUSD: 100 }, sell: { allowed: false }, marketHoursOnly: true, noMargin: true, noShorting: true, noOptions: true };
const account = { id: 'paper-account-123456', status: 'ACTIVE', currency: 'USD', cash: '100000', equity: '100000', buying_power: '200000', trading_blocked: false };
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'alpaca-paper-setup-')), botDir = join(home, '.local/share/alpaca-bot');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(botDir, { recursive: true, mode: 0o700 }); await mkdir(join(home, 'Vault'), { mode: 0o700 });
  const keyFile = join(home, 'Vault/alpaca-paper.env'), rulesFile = join(botDir, 'paper-rules.json');
  await writeFile(rulesFile, JSON.stringify(rules), { mode: 0o600 });
  await writeFile(join(botDir, 'rules.json'), 'LIVE_POLICY_UNCHANGED', { mode: 0o600 });
  await writeFile(join(home, 'Vault/alpaca-live.env'), 'LIVE_CREDENTIALS_UNCHANGED', { mode: 0o600 });
  await writeFile(join(botDir, 'paper-automation.json'), JSON.stringify({ schemaVersion: 1, mode: 'paper', version: 1, enabled: false, rules: [] }), { mode: 0o600 });
  const calls = [];
  const fetchImpl = async (url, options) => { calls.push({ url, options }); return Response.json(account); };
  return { home, botDir, keyFile, rulesFile, calls, fetchImpl, create: (options = {}) => createAlpacaPaperSetup({ home, botDir, fetchImpl, now: () => at, ...options }) };
}
const inputRules = version => ({ version, allowedSymbols: ['VTI', 'VOO', 'AAPL'], maxOrderUSD: 1000, maxDayUSD: 2000, maxWeekUSD: 5000, allowSales: true });

test('missing paper keys show actual unapproved policy and never query the live account', async t => {
  const f = await fixture(t), status = await f.create().status();
  assert.equal(status.mode, 'paper'); assert.equal(status.version, 'missing'); assert.equal(status.credentialsInstalled, false);
  assert.equal(status.validated, false); assert.equal(status.connection, 'missing'); assert.equal(status.checkedAt, null); assert.equal(status.account, null);
  assert.equal(status.rulesApproved, false); assert.equal(status.automationEnabled, false); assert.deepEqual(status.buyLimits, rules.buy);
  assert.equal(f.calls.length, 0);
  await assert.rejects(readFile(f.keyFile), { code: 'ENOENT' });
});

test('paper keys are verified GET-only, saved privately and never echoed or used against live hosts', async t => {
  const f = await fixture(t), setup = f.create(); const saved = await setup.save({ keyId, secretKey, version: 'missing' });
  assert.equal(saved.connection, 'connected'); assert.equal(saved.validated, true); assert.equal(saved.checkedAt, new Date(at).toISOString());
  assert.equal(saved.account.ending, '123456'); assert.equal(saved.account.cash, 100000);
  assert.equal(saved.rulesApproved, false); assert.equal(saved.automationEnabled, false); assert.notEqual(saved.version, 'missing');
  assert.doesNotMatch(JSON.stringify(saved), /PAPER_TEST_KEY|PAPER_TEST_SECRET/);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].url, 'https://paper-api.alpaca.markets/v2/account');
  assert.equal(f.calls[0].options.method, 'GET'); assert.equal(f.calls[0].options.redirect, 'error');
  assert.equal((await stat(f.keyFile)).mode & 0o777, 0o600);
  assert.match(await readFile(f.keyFile, 'utf8'), /ALPACA_PAPER_KEY_ID=PAPER_TEST_KEY/);
  assert.equal(await readFile(join(f.home, 'Vault/alpaca-live.env'), 'utf8'), 'LIVE_CREDENTIALS_UNCHANGED');
  assert.equal(await readFile(join(f.botDir, 'rules.json'), 'utf8'), 'LIVE_POLICY_UNCHANGED');
  assert.deepEqual(JSON.parse(await readFile(f.rulesFile, 'utf8')), rules);
  assert.ok(!(await readdir(join(f.home, 'Vault'))).some(name => name.endsWith('.tmp')));
});

test('rejected or unavailable verification preserves saved keys and sanitizes provider errors', async t => {
  const f = await fixture(t), setup = f.create(); const first = await setup.save({ keyId, secretKey, version: 'missing' });
  const before = await readFile(f.keyFile, 'utf8');
  const bad = f.create({ fetchImpl: async () => new Response(keyId + secretKey, { status: 401 }) });
  await assert.rejects(bad.save({ keyId: 'LIVE_TEST_KEY', secretKey: 'LIVE_TEST_SECRET', version: first.version }), e => e.status === 422 && !/TEST_KEY|TEST_SECRET/.test(e.message));
  const unavailable = f.create({ fetchImpl: async () => { throw Error(keyId + secretKey); } });
  await assert.rejects(unavailable.save({ keyId, secretKey, version: first.version }), e => e.status === 502 && !/TEST_KEY|TEST_SECRET/.test(e.message));
  assert.equal(await readFile(f.keyFile, 'utf8'), before);
  const fresh = await unavailable.status(); assert.equal(fresh.validated, false); assert.equal(fresh.connection, 'unavailable'); assert.equal(fresh.account, null);
  assert.equal(fresh.checkedAt, new Date(at).toISOString()); assert.doesNotMatch(JSON.stringify(fresh), /TEST_KEY|TEST_SECRET/);
});

test('concurrent instances serialize credential CAS and reject stale versions before provider calls', async t => {
  const f = await fixture(t);
  const result = await Promise.allSettled([f.create().save({ keyId, secretKey, version: 'missing' }), f.create().save({ keyId, secretKey, version: 'missing' })]);
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1); assert.equal(result.filter(r => r.status === 'rejected' && r.reason.status === 409).length, 1);
  assert.equal(f.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /PAPER_TEST_KEY|PAPER_TEST_SECRET/);
});

test('manual credential changes during provider validation invalidate the stale write', async t => {
  const f = await fixture(t); let release, entered;
  const held = new Promise(r => { release = r; }), started = new Promise(r => { entered = r; });
  const setup = f.create({ fetchImpl: async () => { entered(); await held; return Response.json(account); } });
  const saving = setup.save({ keyId, secretKey, version: 'missing' }); await started;
  const manual = 'ALPACA_PAPER_KEY_ID=MANUAL_TEST_KEY\nALPACA_PAPER_SECRET=MANUAL_TEST_SECRET\n';
  await writeFile(f.keyFile, manual, { mode: 0o600 }); release();
  await assert.rejects(saving, e => e.status === 409); assert.equal(await readFile(f.keyFile, 'utf8'), manual);
});

test('redirected and nonprivate credential storage fails before network or overwrite', async t => {
  const f = await fixture(t), outside = join(f.home, 'outside.env'); await writeFile(outside, 'UNCHANGED', { mode: 0o600 });
  await symlink(outside, f.keyFile);
  await assert.rejects(f.create().status(), /safely|owner-controlled/);
  await assert.rejects(f.create().save({ keyId, secretKey, version: 'missing' }), /safely|owner-controlled/);
  assert.equal(await readFile(outside, 'utf8'), 'UNCHANGED'); assert.equal(f.calls.length, 0);
  await rm(f.keyFile); await writeFile(f.keyFile, `ALPACA_PAPER_KEY_ID=${keyId}\nALPACA_PAPER_SECRET=${secretKey}\n`, { mode: 0o644 });
  await assert.rejects(f.create().status(), /owner-controlled/);
  await rm(join(f.home, 'Vault'), { recursive: true }); await mkdir(join(f.home, 'redirected-vault')); await symlink(join(f.home, 'redirected-vault'), join(f.home, 'Vault'));
  await assert.rejects(f.create().save({ keyId, secretKey, version: 'missing' }), /owner-controlled|safely/);
});

test('only an explicitly paper connector is accepted as fallback; status never copies its keys', async t => {
  const f = await fixture(t), configDir = join(f.home, '.config/alpaca-connector'); await mkdir(configDir, { recursive: true, mode: 0o700 });
  const file = join(configDir, 'credentials.json');
  await writeFile(file, JSON.stringify({ mode: 'live', keyId, secretKey }), { mode: 0o600 });
  assert.equal((await f.create().status()).credentialsInstalled, false); assert.equal(f.calls.length, 0);
  await writeFile(file, JSON.stringify({ mode: 'paper', keyId, secretKey }));
  assert.equal((await f.create().status()).validated, true);
  await assert.rejects(readFile(f.keyFile), { code: 'ENOENT' });
});

test('manual paper rule approval is explicit, versioned, cash-only and leaves live and automation untouched', async t => {
  const f = await fixture(t), setup = f.create(); const initial = await setup.status();
  const result = await setup.saveRules(inputRules(initial.rulesVersion));
  assert.equal(result.rulesApproved, true); assert.equal(result.credentialsInstalled, false); assert.equal(result.automationEnabled, false);
  assert.deepEqual(result.allowedSymbols, ['VTI', 'VOO', 'AAPL']); assert.equal(result.sellingAllowed, true);
  const saved = JSON.parse(await readFile(f.rulesFile, 'utf8'));
  assert.equal(saved.mode, 'paper'); assert.equal(saved.noMargin, true); assert.equal(saved.noShorting, true); assert.equal(saved.noOptions, true); assert.equal(saved.marketHoursOnly, true); assert.equal(saved.core, 'VTI');
  assert.equal(await readFile(join(f.botDir, 'rules.json'), 'utf8'), 'LIVE_POLICY_UNCHANGED');
  assert.equal(JSON.parse(await readFile(join(f.botDir, 'paper-automation.json'), 'utf8')).enabled, false);
  await assert.rejects(setup.saveRules(inputRules(initial.rulesVersion)), e => e.status === 409);
  for (const patch of [{ maxOrderUSD: 99999 }, { allowedSymbols: ['AAPL'] }, { mode: 'live' }, { allowSales: 'true' }]) await assert.rejects(setup.saveRules({ ...inputRules(result.rulesVersion), ...patch }), e => e.status === 400);
  assert.deepEqual(JSON.parse(await readFile(f.rulesFile, 'utf8')), saved);
});

test('rules cannot follow a symlink or silently repair a mismatched live policy', async t => {
  const f = await fixture(t), setup = f.create(); await writeFile(f.rulesFile, JSON.stringify({ ...rules, mode: 'live' }));
  const status = await setup.status(); assert.equal(status.rulesApproved, false); assert.match(status.policyIssue, /review/);
  await assert.rejects(setup.saveRules(inputRules(status.rulesVersion)), e => e.status === 409);
  await rm(f.rulesFile); const outside = join(f.home, 'elsewhere-rules.json'); await writeFile(outside, JSON.stringify(rules)); await symlink(outside, f.rulesFile);
  await assert.rejects(setup.status(), /safely|owner-controlled/); assert.equal(JSON.parse(await readFile(outside, 'utf8')).approved, false);
});

test('manual setup cannot activate an enabled or malformed paper automation strategy', async t => {
  const f = await fixture(t), setup = f.create(), file = join(f.botDir, 'paper-automation.json'), before = await readFile(f.rulesFile, 'utf8');
  for (const config of [JSON.stringify({ schemaVersion: 1, mode: 'paper', version: 1, enabled: true, rules: [] }), '{invalid']) {
    await writeFile(file, config);
    const status = await setup.status();
    await assert.rejects(setup.saveRules(inputRules(status.rulesVersion)), /disable existing paper automation/);
    await assert.rejects(setup.save({ keyId, secretKey, version: 'missing' }), /disable existing paper automation/);
    assert.equal(await readFile(f.rulesFile, 'utf8'), before); assert.equal(await readFile(file, 'utf8'), config);
    await assert.rejects(readFile(f.keyFile), { code: 'ENOENT' });
  }
  assert.equal(f.calls.length, 0);
});

test('automation enabled during credential verification blocks activation at the final save', async t => {
  const f = await fixture(t); let entered, release;
  const started = new Promise(r => { entered = r; }), held = new Promise(r => { release = r; });
  const setup = f.create({ fetchImpl: async () => { entered(); await held; return Response.json(account); } });
  const saving = setup.save({ keyId, secretKey, version: 'missing' }); await started;
  await writeFile(join(f.botDir, 'paper-automation.json'), JSON.stringify({ schemaVersion: 1, mode: 'paper', version: 2, enabled: true, rules: [] }));
  release(); await assert.rejects(saving, /disable existing paper automation/);
  await assert.rejects(readFile(f.keyFile), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(f.rulesFile, 'utf8')).approved, false);
});

test('unavailable or structurally invalid account amounts remain null instead of becoming zero', async t => {
  const f = await fixture(t), setup = f.create({ fetchImpl: async () => Response.json({ ...account, cash: [], equity: {}, buying_power: '' }) });
  const result = await setup.save({ keyId, secretKey, version: 'missing' });
  assert.equal(result.account.cash, null); assert.equal(result.account.equity, null); assert.equal(result.account.buyingPower, null);
});

test('the setup lock arbitrates writes from separate Node processes', async t => {
  const f = await fixture(t), exec = promisify(execFile), moduleUrl = new URL('../local-host/alpaca/paper-setup.mjs', import.meta.url).href;
  const script = `import {createAlpacaPaperSetup} from ${JSON.stringify(moduleUrl)}; const s=createAlpacaPaperSetup({home:process.argv[1],fetchImpl:async()=>{await new Promise(r=>setTimeout(r,50));return Response.json(${JSON.stringify(account)})}});try{await s.save({keyId:'CHILD_TEST_KEY',secretKey:'CHILD_TEST_SECRET',version:'missing'});console.log(JSON.stringify({ok:true}))}catch(e){console.log(JSON.stringify({ok:false,status:e.status}))}`;
  const results = await Promise.all([exec(process.execPath, ['--input-type=module', '-e', script, f.home]), exec(process.execPath, ['--input-type=module', '-e', script, f.home])]);
  const values = results.map(r => JSON.parse(r.stdout)); assert.equal(values.filter(r => r.ok).length, 1); assert.equal(values.filter(r => r.status === 409).length, 1);
});
