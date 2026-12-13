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
  // Two books (owner, gabe) inside the paper account. Identity (--by / --book) is supplied by the Desktop server from
  // the verified login; typed approvals come only from each person's own chat.
  const flag = name => { const eq = args.find(a => a.startsWith(`--${name}=`)); if (eq) return eq.slice(name.length + 3); const i = args.indexOf(`--${name}`); return i >= 0 && i + 1 < args.length && !args[i + 1].startsWith('--') ? args[i + 1] : undefined; };
  const bookName = flag('book');
  if (command === 'book') {
    if (runtime.mode !== 'paper') throw new Error('Books exist only in the paper account; add --paper.');
    const [, sub, a2, a3] = args;
    if (sub === 'enable') {
      const account = await runtime.broker.account(), current = await runtime.partnerPolicy.read();
      return out({ ok: true, policy: await runtime.partnerPolicy.enable({ accountId: account.id, version: current?.version ?? 'missing' }) });
    }
    const books = await runtime.books();
    if (sub === 'status') return out(await books.status(a2 && !a2.startsWith('--') ? a2 : 'all'));
    if (sub === 'transfer') return out(await books.transfer({ book: a2, amount: Number(a3), by: flag('by'), note: flag('note') ?? '', requestId: idFlag?.slice('--request-id='.length) }));
    if (sub === 'approve') return out(await books.approve({ id: a2, by: flag('by') }));
    if (sub === 'rules') return out(await books.setRules({ book: a2, by: flag('by'), rules: JSON.parse(flag('rules-json') ?? 'null') }));
    if (sub === 'auto') { const a = JSON.parse(flag('auto-json') ?? 'null') ?? {}; return out(await books.setAuto({ book: a2, by: flag('by'), enabled: a.enabled, rules: a.rules })); }
    if (sub === 'auto-run') return out(await books.autoRun({ dryRun }));
    if (sub === 'note') return out(await books.note({ book: a2, by: flag('by') === 'agent' ? 'agent' : flag('by') === a2 ? a2 : 'agent', text: flag('text') }));
    if (sub === 'agent-run') { const { runAgents } = await import('./agent-runner.mjs'); return out(await runAgents({ books })); }
    throw new Error('Use alpaca book status [who]|transfer WHO AMOUNT --by WHO [--note text]|approve P-ID --by WHO|rules WHO --by WHO --rules-json=JSON|auto WHO --by WHO --auto-json=JSON|auto-run [--dry]|note WHO --text T|agent-run|enable --paper');
  }
  if ((command === 'buy' || command === 'sell') && bookName) {
    if (runtime.mode !== 'paper') throw new Error('Books exist only in the paper account; add --paper.');
    const books = await runtime.books(), requestId = idFlag?.slice('--request-id='.length);
    const input = { book: bookName, symbol: String(symbol ?? '').toUpperCase(), requestId, dryRun };
    return out(command === 'buy' ? await books.buy({ ...input, usd: Number(amount) }) : await books.sell({ ...input, qty: amount === 'all' ? 'all' : Number(amount) }));
  }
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
  throw new Error('Use alpaca status|quote SYMBOL|orders|report [--days=30]|automation [--execute]|reconcile|buy SYMBOL USD --request-id=ID|sell SYMBOL QTY|all --owner --request-id=ID|payday-auto|stop|resume|book … (paper). Add --paper for a separately configured paper account.');
}

export async function main(args) {
  try {
    const result = await runCli(args);
    if (result?.ok === false) process.exitCode = 3;
    if (result?.errors?.length) process.exitCode = 1;
  } catch (error) { console.error(error.message || 'Alpaca command failed.'); process.exitCode = 1; }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
