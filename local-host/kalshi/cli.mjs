#!/usr/bin/env node
// Account aggregation only. There is intentionally no trade, cancel, funding or credential command.
import { fileURLToPath } from 'node:url';
import { createKalshiConnection } from './connection.mjs';

export async function runCli(args = process.argv.slice(2), { connection = createKalshiConnection(), stdout = console.log } = {}) {
  const [command, ...flags] = args;
  if (!['status', 'account', 'positions', 'history'].includes(command) || flags.length > 1 || flags.some(f => !/^--mode=(live|demo)$/.test(f))) throw new Error('Use kalshi-read status|account|positions|history [--mode=live|demo]. All commands are read-only.');
  const mode = flags[0]?.slice('--mode='.length) ?? 'live';
  let data;
  if (command === 'status') data = await connection.status(mode);
  else {
    const snapshot = await connection.snapshot(mode);
    data = command === 'account' ? snapshot : { provider: 'kalshi', mode, readOnly: true, state: snapshot.state, connected: snapshot.connected,
      checkedAt: snapshot.checkedAt, coverage: snapshot.coverage,
      ...(command === 'positions' ? { positions: snapshot.positions } : { fills: snapshot.fills, settlements: snapshot.settlements, orders: snapshot.orders }) };
  }
  stdout(JSON.stringify(data, null, 2));
  return data;
}
export async function main(args) {
  try { await runCli(args); }
  catch { console.error('Kalshi account read unavailable. Check the private connection page; no action was taken.'); process.exitCode = 1; }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
