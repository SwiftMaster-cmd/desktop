// Isolated browser QA: synthetic brokerage data, no saved browser profile or live account calls.
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { createAlpacaTools } from '../../local-host/alpaca-tools.mjs';
import { collectReport } from '../../local-host/alpaca/reports.mjs';

const stateDir = await mkdtemp(join(tmpdir(), 'alpaca-ui-'));
const at = Date.now(), out = process.env.ALPACA_QA_OUTPUT ?? join(tmpdir(), 'alpaca-qa');
const report = await collectReport({ mode: 'live', now: () => at,
  broker: { account: async () => ({ status: 'ACTIVE', currency: 'USD', cash: '100', equity: '150', trading_blocked: false, account_blocked: false }),
    positions: async () => [{ symbol: 'VTI', side: 'long', qty: '.2', qty_available: '.2', market_value: '50', unrealized_pl: '2', cost_basis: '48' }], orders: async () => [],
    read: async path => path.startsWith('/account/portfolio/history') ? { timestamp: [at / 1000 - 172800, at / 1000 - 86400, at / 1000], equity: [145, null, 150], cashflow: { CSD: [0, 0, 0] } } : [] },
  automation: { enabled: false, configuredRules: 0, rulesApproved: false, automaticSellingAllowed: false, buyLimits: { maxOrderUSD: 50, maxDayUSD: 50, maxWeekUSD: 100 } } });
await mkdir(join(stateDir, 'reports')); await mkdir(out, { recursive: true });
await writeFile(join(stateDir, 'reports/latest.json'), JSON.stringify(report));
let refreshes = 0;
const handler = createAlpacaTools({}, { stateDir, runtimeFactory: async ({ paper }) => ({ mode: paper ? 'paper' : 'live', report: async () => { refreshes++; return report; } }) });
const server = createServer(async (req, res) => { if (!await handler(req, res)) { res.writeHead(404); res.end(); } });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const modulePath = process.env.PLAYWRIGHT_MODULE ?? join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
const { chromium } = await import(pathToFileURL(modulePath).href);
let browser;
try {
  browser = await chromium.launch({ executablePath: join(homedir(), '.local/bin/google-chrome'), headless: true });
  for (const [width, height] of [[390, 844], [1280, 900]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/local/alpaca');
    await page.waitForFunction(() => document.querySelector('#summary strong'));
    assert.match(await page.locator('#automation').innerText(), /Trading off/);
    assert.equal(await page.locator('#summary .card').count(), 4);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.getByRole('button', { name: 'Refresh report' }).click();
    await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
    await page.screenshot({ path: join(out, `dashboard-${width}.png`), fullPage: true });
    await page.goto(base + '/local/alpaca/report.html');
    assert.ok(await page.locator('svg').count());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.match(await page.locator('body').innerText(), /Automatic selling.*off|Automatic selling.*Off|Owner-only/si);
    await page.screenshot({ path: join(out, `report-${width}.png`), fullPage: true });
    assert.deepEqual(errors, []);
    await page.close();
  }
  assert.equal(refreshes, 2);
  console.log(JSON.stringify({ ok: true, widths: [390, 1280], refreshes, screenshots: out, syntheticDataOnly: true }));
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); await rm(stateDir, { recursive: true, force: true }); }
