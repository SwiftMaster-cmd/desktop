#!/usr/bin/env node
// Backfill the bet-history store (local-host/kalshi/history.mjs) from Kalshi public data: settled markets of the series we
// trade, with 1-minute bid/ask paths before their expected end. Usage: node backfill.mjs [days=14] [cryptoDays=4]
import { appendRecords, loadRecords } from '../../local-host/kalshi/history.mjs';
const API = 'https://api.elections.kalshi.com/trade-api/v2', days = Number(process.argv[2] ?? 14), cdays = Number(process.argv[3] ?? 4);
const SPORTS = ['KXNBAGAME', 'KXNHLGAME', 'KXNFLGAME', 'KXNCAAMBGAME', 'KXNCAAWBGAME', 'KXNCAAFGAME', 'KXEPLGAME', 'KXUCLGAME', 'KXATPMATCH', 'KXWTAMATCH',
  'KXITFMATCH', 'KXITFWMATCH', 'KXUFCFIGHT', 'KXVALORANTGAME', 'KXESOCCERGAME', 'KXNBASPREAD', 'KXNBATOTAL', 'KXLOLGAME', 'KXCS2GAME', 'KXEBASKETBALLGAME'];
const CRYPTO = ['KXBTC15M', 'KXETH15M', 'KXSOL15M', 'KXXRP15M', 'KXDOGE15M', 'KXHYPE15M', 'KXBNB15M'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(u) { for (let i = 0; i < 5; i++) { try { const r = await fetch(API + u, { signal: AbortSignal.timeout(20_000) }); if (r.status === 429) { await sleep(2000); continue; } return await r.json(); } catch { await sleep(1500); } } return {}; }
const have = new Set(loadRecords().map(r => r.tk)), now = Math.floor(Date.now() / 1000);
let total = 0;
for (const [series, d, lookMin] of [...SPORTS.map(s => [s, days, 240]), ...CRYPTO.map(s => [s, cdays, 16])]) {
  let cursor = '', ms = [];
  for (let pg = 0; pg < 10; pg++) {
    const r = await get(`/markets?series_ticker=${series}&status=settled&min_close_ts=${now - d * 86400}&limit=1000${cursor ? '&cursor=' + cursor : ''}`);
    ms.push(...(r.markets ?? [])); cursor = r.cursor; if (!cursor) break;
  }
  ms = ms.filter(m => (m.result === 'yes' || m.result === 'no') && !have.has(m.ticker) && Number(m.volume_fp) >= 200).slice(0, 600);
  const out = [];
  for (const m of ms) {
    const close = Math.floor(Date.parse(m.close_time) / 1000), exp = Date.parse(m.expected_expiration_time ?? m.close_time);
    const c = (await get(`/series/${series}/markets/${m.ticker}/candlesticks?start_ts=${close - lookMin * 60}&end_ts=${close}&period_interval=1`)).candlesticks ?? [];
    const p = [];
    for (const k of c) {
      const b = Math.round(Number(k.yes_bid?.close_dollars) * 100), a = Math.round(Number(k.yes_ask?.close_dollars) * 100);
      if (a > 0 && a < 100 && b > 0 && b < a) p.push([Math.round((exp - k.end_period_ts * 1000) / 6000) / 10, b, a]);
    }
    if (p.length >= 3) out.push({ tk: m.ticker, result: m.result, exp, src: 'backfill', p });
    await sleep(70);
  }
  appendRecords(out); total += out.length; console.log(series, ms.length, 'markets →', out.length, 'records');
}
console.log('total new records', total, 'store', loadRecords().length);
