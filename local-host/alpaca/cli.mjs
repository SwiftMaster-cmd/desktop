#!/usr/bin/env node
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTradingRuntime } from './runtime.mjs';

export async function runCli(args = process.argv.slice(2), { runtimeFactory = createTradingRuntime, stdout = console.log } = {}) {
  const [command, symbol, amount] = args, dryRun = args.includes('--dry'), paper = args.includes('--paper');
  const idFlag = args.find(arg => arg.startsWith('--request-id='));
  const out = value => { stdout(JSON.stringify(value, null, 1)); return value; };
  if (command === 'stop') {
    const root = join(homedir(), '.local/state/alpaca-bot');
    for (const directory of paper ? [join(root, 'paper')] : [root, join(root, 'paper')]) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, 'STOPPED'), new Date().toISOString() + '\n', { mode: 0o600 });
    }
    return out({ ok: true, stopped: true, scope: paper ? 'paper' : 'live-and-paper' });
  }
  const runtime = await runtimeFactory({ paper });
  if (command === 'status') return out({ ...(await runtime.engine.status()), automation: await runtime.automationStatus() });
  if (command === 'quote') return out(await runtime.broker.quote(String(symbol ?? '').toUpperCase()));
  if (command === 'orders') return out(await runtime.broker.orders({ status: 'all', limit: 500, direction: 'desc' }));
  if (command === 'report') return out(await runtime.report({ days: Number(args.find(arg => arg.startsWith('--days='))?.slice(7) ?? 30), save: true }));
  if (command === 'automation') return out(await runtime.automation({ dryRun: !args.includes('--execute') }));
  if (command === 'reconcile') return out(await runtime.engine.reconcile());
  if (command === 'resume') return out(await runtime.engine.resume());
  if (command === 'payday' || command === 'payday-auto') return out(await runtime.engine.payday({ dryRun }));
  if (command === 'buy' || command === 'sell') {
    const requestId = idFlag?.slice('--request-id='.length);
    if (!requestId && !dryRun) throw new Error('Provide --request-id=UNIQUE_REQUEST so retries can reconcile the same order.');
    return out(await runtime.engine.submit({ side: command, symbol: String(symbol ?? '').toUpperCase(),
      ...(command === 'buy' ? { usd: Number(amount) } : { qty: amount === 'all' ? 'all' : Number(amount) }),
      owner: args.includes('--owner'), requestId: requestId || 'dry-preview', dryRun, reason: 'owner CLI request' }));
  }
  if (command === 'log') {
    const file = join(runtime.stateDir, 'engine.json');
    return out(JSON.parse(await readFile(file, 'utf8')));
  }
  throw new Error('Use alpaca status|quote SYMBOL|orders|report [--days=30]|automation [--execute]|reconcile|buy SYMBOL USD --request-id=ID|sell SYMBOL QTY|all --owner --request-id=ID|payday-auto|stop|resume. Add --paper for a separately configured paper account.');
}

export async function main(args) {
  try {
    const result = await runCli(args);
    if (result?.ok === false) process.exitCode = 3;
    if (result?.errors?.length) process.exitCode = 1;
  } catch (error) { console.error(error.message || 'Alpaca command failed.'); process.exitCode = 1; }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
