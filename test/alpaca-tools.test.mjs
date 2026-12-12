import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAlpacaTools } from '../local-host/alpaca-tools.mjs';
import { collectReport } from '../local-host/alpaca/reports.mjs';

async function fixture(t, { paperSetup } = {}) {
  const stateDir = await mkdtemp(join(tmpdir(), 'alpaca-report-routes-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const report = await collectReport({ mode: 'live', now: () => Date.parse('2026-12-11T21:00:00Z'),
    broker: { account: async () => ({ status: 'ACTIVE', cash: '0', equity: '0', trading_blocked: false }), positions: async () => [], orders: async () => [], read: async p => p.startsWith('/account/portfolio/history') ? { timestamp: [], equity: [] } : [] },
    automation: { enabled: false, rulesApproved: false, automaticSellingAllowed: false } });
  await mkdir(join(stateDir, 'reports'));
  await writeFile(join(stateDir, 'reports/latest.json'), JSON.stringify(report));
  const calls = [];
  const handler = createAlpacaTools({ TAILSCALE_OWNER: 'owner@example.test' }, { stateDir, ...(paperSetup ? { paperSetup } : {}), runtimeFactory: async input => { calls.push(['runtime', input]); return { mode: input.paper ? 'paper' : 'live', report: async options => { calls.push(['report', options]); return { ...report, mode: input.paper ? 'paper' : 'live' }; } }; } });
  const request = async (url, { method = 'GET', headers = {}, remoteAddress = '127.0.0.1', body, rawBody } = {}) => {
    const req = Readable.from([Buffer.from(rawBody ?? (body === undefined ? '' : JSON.stringify(body)))]);
    Object.assign(req, { url, method, headers: { host: 'localhost:3000', ...(method === 'POST' ? { origin: 'http://localhost:3000' } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, socket: { remoteAddress } });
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

test('paper setup only reaches the private paper service with bounded JSON and exact versioned fields', async t => {
  const calls = [], status = { mode: 'paper', version: 'connection-v1', rulesVersion: 'rules-v1', credentialsInstalled: false, validated: false, rulesApproved: false, automationEnabled: false };
  const f = await fixture(t, { paperSetup: { status: async () => { calls.push(['status']); return status; }, save: async input => { calls.push(['save', input]); return { ...status, version: 'connection-v2', credentialsInstalled: true, validated: true }; } } });
  assert.deepEqual(JSON.parse((await f.request('/local/alpaca/api/paper-setup')).response.raw), status);
  for (const options of [
    { headers: { 'cf-ray': 'public' } }, { remoteAddress: '192.0.2.5' },
    { headers: { 'x-forwarded-for': '100.1.1.1', 'tailscale-user-login': 'guest@example.test', 'x-forwarded-host': 'host.ts.net' } },
    { method: 'POST', headers: { origin: 'https://evil.example' }, body: {} },
  ]) assert.equal((await f.request('/local/alpaca/api/paper-setup', options)).response.status, 403);
  assert.equal((await f.request('/local/alpaca/api/paper-setup?mode=live')).response.status, 400);
  assert.equal((await f.request('/local/alpaca/api/paper-setup', { method: 'PUT', headers: { origin: 'http://localhost:3000' } })).response.status, 405);
  assert.equal((await f.request('/local/alpaca/api/paper-setup', { method: 'POST', rawBody: '{}' })).response.status, 415);
  assert.equal((await f.request('/local/alpaca/api/paper-setup', { method: 'POST', headers: { 'content-type': 'application/json' }, rawBody: '{broken' })).response.status, 400);
  assert.equal((await f.request('/local/alpaca/api/paper-setup', { method: 'POST', body: { keyId: 'id', secretKey: 'secret', mode: 'live' } })).response.status, 400);
  assert.equal((await f.request('/local/alpaca/api/paper-setup', { method: 'POST', body: { keyId: 'x'.repeat(9000) } })).response.status, 413);
  assert.deepEqual(calls, [['status']]);
  const input = { keyId: 'synthetic-key', secretKey: 'synthetic-secret', version: 'connection-v1' };
  const saved = (await f.request('/local/alpaca/api/paper-setup', { method: 'POST', body: input })).response;
  assert.equal(saved.status, 200); assert.deepEqual(calls[1], ['save', input]);
  assert.doesNotMatch(saved.raw, /synthetic-key|synthetic-secret/);
  assert.deepEqual(f.calls, [], 'setup never invokes report or trade runtime');
});

test('paper trading limits require a separate explicit versioned request and sanitize provider errors', async t => {
  const calls = [], status = { mode: 'paper', version: 'connection-v1', rulesVersion: 'rules-v1', rulesApproved: false };
  const f = await fixture(t, { paperSetup: {
    status: async () => status,
    save: async () => { throw Object.assign(new Error('SYNTHETIC_SECRET upstream error'), { status: 422 }); },
    saveRules: async input => { calls.push(input); return { ...status, rulesVersion: 'rules-v2', rulesApproved: true, automationEnabled: false }; },
  } });
  await f.request('/local/alpaca/api/paper-setup'); assert.equal(calls.length, 0);
  const input = { version: 'rules-v1', allowedSymbols: ['VTI', 'VOO'], maxOrderUSD: 50, maxDayUSD: 50, maxWeekUSD: 100, allowSales: false };
  const saved = (await f.request('/local/alpaca/api/paper-rules', { method: 'POST', body: input })).response;
  assert.equal(saved.status, 200); assert.deepEqual(calls, [input]);
  assert.equal(JSON.parse(saved.raw).automationEnabled, false);
  assert.equal((await f.request('/local/alpaca/api/paper-rules?mode=live', { method: 'POST', body: input })).response.status, 400);
  assert.equal((await f.request('/local/alpaca/api/paper-rules', { method: 'POST', body: { ...input, approved: true } })).response.status, 400);
  assert.equal(calls.length, 1);
  const error = (await f.request('/local/alpaca/api/paper-setup', { method: 'POST', body: { keyId: 'test-key', secretKey: 'test-secret', version: 'connection-v1' } })).response;
  assert.equal(error.status, 422); assert.doesNotMatch(error.raw, /SYNTHETIC_SECRET|test-secret|upstream/);
  assert.deepEqual(f.calls, []);
});

test('paper setup form protects credentials even without JavaScript and served code retains symbol parsing', async t => {
  const f = await fixture(t);
  const page = (await f.request('/local/alpaca?mode=paper')).response;
  assert.match(page.raw, /id="paper-form" method="post" action="\/local\/alpaca\/api\/paper-setup" autocomplete="off"/);
  assert.match(page.raw, /id="paper-key" type="password"/);
  assert.match(page.raw, /id="paper-secret" type="password"/);
  assert.doesNotMatch(page.raw, /id="paper-(?:key|secret)"[^>]*(?:name=|value=)/);
  assert.match(page.headers['content-security-policy'], /connect-src 'self'/);
  const script = (await f.request('/local/alpaca/app.js')).response.raw;
  assert.doesNotThrow(() => new Function(script));
  assert.ok(script.includes('.split(/[\\s,]+/)'));
  assert.doesNotMatch(script, /localStorage|sessionStorage|console\./);
});
