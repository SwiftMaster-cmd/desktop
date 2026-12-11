import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTradingRuntime } from '../local-host/alpaca/runtime.mjs';

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'alpaca-runtime-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const botDir = join(home, '.local/share/alpaca-bot');
  await mkdir(botDir, { recursive: true }); await mkdir(join(home, 'Vault'));
  const rules = { approved: false, mode: 'live', allowedSymbols: ['VTI'], core: 'VTI', buy: { minOrderUSD: 1, maxOrderUSD: 50, maxDayUSD: 50, maxWeekUSD: 100 }, sell: { allowed: false }, payday: { amountUSD: 50, symbol: 'VTI' }, marketHoursOnly: true, noMargin: true, noShorting: true, noOptions: true };
  await writeFile(join(botDir, 'rules.json'), JSON.stringify(rules));
  await writeFile(join(botDir, 'paper-rules.json'), JSON.stringify({ ...rules, mode: 'paper' }));
  await writeFile(join(home, 'Vault/alpaca-live.env'), 'ALPACA_LIVE_KEY_ID=live_test_key\nALPACA_LIVE_SECRET=live_test_secret\n');
  return { home, botDir, rules };
}

test('paper runtime cannot use available live credentials and unknown modes cannot select a live endpoint', async t => {
  const f = await fixture(t), requests = [];
  const fetchImpl = async (url, options) => { requests.push([url, options]); throw Error('Unexpected network request'); };
  await assert.rejects(createTradingRuntime({ home: f.home, paper: true, fetchImpl }), /Paper Alpaca credentials/);
  assert.equal(requests.length, 0);
  await writeFile(join(f.botDir, 'rules.json'), JSON.stringify({ ...f.rules, mode: 'typo' }));
  await assert.rejects(createTradingRuntime({ home: f.home, fetchImpl }), /exactly paper or live/);
  assert.equal(requests.length, 0);
});

test('partial provider reports preserve the last complete report instead of inventing current values', async t => {
  const f = await fixture(t), requests = [];
  const runtime = await createTradingRuntime({ home: f.home, fetchImpl: async (url, options) => { requests.push([url, options.method]); return new Response('{}', { status: 503 }); } });
  const reports = join(runtime.stateDir, 'reports');
  await mkdir(reports, { recursive: true });
  await writeFile(join(reports, 'latest.json'), '{"existing":"complete"}');
  const report = await runtime.report({ save: true });
  assert.ok(report.errors.length > 0);
  assert.equal(report.account.cash, null);
  assert.deepEqual(JSON.parse(await readFile(join(reports, 'latest.json'), 'utf8')), { existing: 'complete' });
  assert.ok(JSON.parse(await readFile(join(reports, 'last-attempt.json'), 'utf8')).errors.length > 0);
  assert.ok(requests.every(([, method]) => method === 'GET'));
});
