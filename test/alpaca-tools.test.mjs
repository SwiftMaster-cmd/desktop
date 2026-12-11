import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAlpacaTools } from '../local-host/alpaca-tools.mjs';
import { collectReport } from '../local-host/alpaca/reports.mjs';

async function fixture(t) {
  const stateDir = await mkdtemp(join(tmpdir(), 'alpaca-report-routes-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const report = await collectReport({ mode: 'live', now: () => Date.parse('2026-12-11T21:00:00Z'),
    broker: { account: async () => ({ status: 'ACTIVE', cash: '0', equity: '0', trading_blocked: false }), positions: async () => [], orders: async () => [], read: async p => p.startsWith('/account/portfolio/history') ? { timestamp: [], equity: [] } : [] },
    automation: { enabled: false, rulesApproved: false, automaticSellingAllowed: false } });
  await mkdir(join(stateDir, 'reports'));
  await writeFile(join(stateDir, 'reports/latest.json'), JSON.stringify(report));
  const calls = [];
  const handler = createAlpacaTools({ TAILSCALE_OWNER: 'owner@example.test' }, { stateDir, runtimeFactory: async input => { calls.push(['runtime', input]); return { mode: input.paper ? 'paper' : 'live', report: async options => { calls.push(['report', options]); return { ...report, mode: input.paper ? 'paper' : 'live' }; } }; } });
  const request = async (url, { method = 'GET', headers = {}, remoteAddress = '127.0.0.1' } = {}) => {
    const req = Readable.from([]);
    Object.assign(req, { url, method, headers: { host: 'localhost:3000', ...(method === 'POST' ? { origin: 'http://localhost:3000' } : {}), ...headers }, socket: { remoteAddress } });
    const res = { writeHead(status, values) { this.status = status; this.headers = values; }, end(raw) { this.raw = raw; } };
    return { ...res, handled: await handler(req, res), response: res };
  };
  return { calls, request, report, stateDir };
}

test('owner reports are private, mode-specific, and never expose trade execution routes', async t => {
  const f = await fixture(t);
  const saved = (await f.request('/local/alpaca/api/report')).response;
  assert.equal(saved.status, 200);
  assert.match(saved.headers['cache-control'], /private.*no-store/);
  assert.deepEqual(JSON.parse(saved.raw).account, f.report.account);
  assert.equal(typeof JSON.parse(saved.raw).freshness.stale, 'boolean');
  assert.equal((await f.request('/local/alpaca/api/report?mode=paper')).response.status, 404);
  assert.equal((await f.request('/local/alpaca/api/report?mode=oops')).response.status, 400);
  const csv = (await f.request('/local/alpaca/report.csv')).response;
  assert.equal(csv.status, 200);
  assert.match(csv.headers['content-disposition'], /attachment/);
  const html = (await f.request('/local/alpaca/report.html')).response;
  assert.equal(html.status, 200);
  assert.match(html.headers['content-security-policy'], /frame-ancestors 'none'/);
  for (const action of ['buy', 'sell', 'enable', 'cancel', 'approve']) {
    assert.equal((await f.request('/local/alpaca/api/' + action, { method: 'POST' })).response.status, 404);
  }
  assert.deepEqual(f.calls, []);
  assert.equal((await f.request('/unrelated')).handled, false);
});

test('a newer failed refresh stays visible while saved measurement timestamps remain unchanged', async t => {
  const f = await fixture(t);
  await writeFile(join(f.stateDir, 'reports/last-attempt.json'), JSON.stringify({ asOf: '2026-12-12T21:00:00Z', errors: [{ source: 'account', message: 'Unavailable' }], coverage: { account: false } }));
  const response = (await f.request('/local/alpaca/api/report')).response;
  const report = JSON.parse(response.raw);
  assert.equal(report.asOf, f.report.asOf);
  assert.equal(report.freshness.failedRefresh, true);
  assert.equal(report.lastAttempt.coverage.account, false);
});

test('report refresh only invokes a bounded read and rejects public, guest and cross-site access', async t => {
  const f = await fixture(t);
  for (const options of [
    { headers: { 'cf-ray': 'public' } }, { remoteAddress: '192.0.2.5' }, { headers: { host: 'evil.example' } },
    { headers: { 'x-forwarded-for': '100.1.1.1', 'tailscale-user-login': 'guest@example.test', 'x-forwarded-host': 'host.ts.net' } },
    { method: 'POST', headers: { origin: 'https://evil.example' } }, { method: 'POST', headers: { origin: '' } },
  ]) assert.equal((await f.request('/local/alpaca/api/refresh', options)).response.status, 403);
  assert.deepEqual(f.calls, []);
  const refreshed = (await f.request('/local/alpaca/api/refresh?mode=paper', { method: 'POST' })).response;
  assert.equal(refreshed.status, 200);
  assert.deepEqual(f.calls, [['runtime', { paper: true }], ['report', { days: 30, save: true }]]);
});
