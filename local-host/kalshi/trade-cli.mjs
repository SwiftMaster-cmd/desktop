#!/usr/bin/env node
// kalshi — read + guarded trading for the owner's Kalshi account. Reads reuse the account reader; orders go through trade.mjs's guard.
//   kalshi status | account | positions | history          read (same as kalshi-read)
//   kalshi market TICKER                                   one market's prices and status
//   kalshi buy TICKER yes|no COUNT PRICE --prob=P --why="..." [--confirm] [--rest]   preview unless --confirm; PRICE = that side's price in dollars; P = your own win chance
//   kalshi sell TICKER yes|no COUNT PRICE --owner [--confirm]           reduce-only, immediate-or-cancel
//   kalshi cancel ORDER_ID TICKER                          cancel a resting order
//   kalshi rules | stop | resume                           guard status, kill switch
//   kalshi set KEY VALUE --owner                           change one rule (agentsAct, wakeActs, stopLossPct, takeProfitPct, caps; null = off)
// Common flags: --mode=live|demo  --by=claude|codex|owner. There is no funding, withdrawal or key command.
import { fileURLToPath } from 'node:url';
import { createKalshiConnection } from './connection.mjs';
import { createKalshiTrader } from './trade.mjs';
import { runCli as runRead } from './cli.mjs';

export async function runCli(argv = process.argv.slice(2), { connection = createKalshiConnection(), trader, stdout = console.log } = {}) {
  trader ??= createKalshiTrader({ connection, reviewer: async (a) => { const { reviewBetSmart } = await import('./antigravity-watch.mjs'); return reviewBetSmart(a, { prefer: trader.rules().aiProvider ?? 'antigravity' }); } });
  const flags = new Map(), pos = [];
  for (const a of argv) { const m = /^--([a-z]+)(?:=([\s\S]*))?$/.exec(a); if (m) flags.set(m[1], m[2] ?? true); else pos.push(a); }
  const allowed = ['mode', 'by', 'confirm', 'owner', 'rest', 'prob', 'why', 'legs'];
  for (const k of flags.keys()) if (!allowed.includes(k)) throw new Error('Unknown flag --' + k);
  const mode = flags.get('mode'); if (mode !== undefined && !['live', 'demo'].includes(mode)) throw new Error('--mode=live|demo');
  const by = typeof flags.get('by') === 'string' ? flags.get('by').slice(0, 20) : 'agent', [cmd, ...rest] = pos;
  const out = d => { stdout(JSON.stringify(d, null, 2)); return d; };
  if (['status', 'account', 'positions', 'history'].includes(cmd)) return runRead([cmd, ...(mode ? ['--mode=' + mode] : [])], { connection, stdout });
  if (cmd === 'market' && rest.length === 1) return out(await trader.market({ ticker: rest[0], mode }));
  if ((cmd === 'buy' || cmd === 'sell') && rest.length === 4) {
    const [ticker, outcome, count, price] = rest;
    return out(await trader.order({ action: cmd, outcome: outcome.toLowerCase(), ticker, count, price, mode, by, confirm: flags.get('confirm') === true, owner: flags.get('owner') === true, rest: flags.get('rest') === true, prob: typeof flags.get('prob') === 'string' ? flags.get('prob') : null, why: typeof flags.get('why') === 'string' ? flags.get('why') : null, legs: typeof flags.get('legs') === 'string' ? flags.get('legs') : null }));
  }
  if (cmd === 'cancel' && rest.length === 2) return out(await trader.cancel({ orderId: rest[0], ticker: rest[1], mode, by }));
  if (cmd === 'rules' && !rest.length) return out(trader.status());
  if (cmd === 'set' && rest.length === 2) return out(trader.set({ key: rest[0], value: rest[1], owner: flags.get('owner') === true, by }));
  if (cmd === 'stop' && !rest.length) return out(trader.stop());
  if (cmd === 'resume' && !rest.length) return out(trader.resume());
  throw new Error('Use kalshi status|account|positions|history|market T|buy T yes|no N PRICE [--confirm]|sell T yes|no N PRICE --owner [--confirm]|cancel ID T|rules|set KEY VALUE --owner|stop|resume');
}
export async function main(args) {
  try { await runCli(args); }
  catch (e) { console.error(String(e?.message ?? 'Kalshi command failed.').replace(/-----BEGIN[\s\S]*/g, '[redacted]')); process.exitCode = 1; }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
