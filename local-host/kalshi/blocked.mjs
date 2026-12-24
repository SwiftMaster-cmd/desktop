// Markets blocked on EVERY Kalshi account (owner and members), set by the owner. Owner, 2026-12-23: "Block doge for all
// accounts but keep watching it on paper so I can know if it comes back". The guard refuses buys (sells still work so held
// positions can exit). The paper watch replays the favorites rule (buy the side priced 75–99¢, 1–5 min before close, hold
// to the result) on every recorded settled market of the blocked series, and says once when it turns profitable.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { loadRecords } from './history.mjs';

export const blockedFile = (home = homedir()) => path.join(home, '.local/share/kalshi-bot/blocked.json');
const DEFAULT = { prefixes: { KXDOGE: { at: '2026-12-23T00:00:00Z', why: 'owner blocked DOGE on all accounts; paper watch only' } } };
export function readBlocked(home = homedir()) { try { const d = JSON.parse(fs.readFileSync(blockedFile(home), 'utf8')); return d && typeof d.prefixes === 'object' ? d : DEFAULT; } catch { return DEFAULT; } }
/** The blocked prefix this ticker falls under, or null. */
export function blockedPrefix(ticker, home = homedir()) {
  const t = String(ticker ?? '').toUpperCase();
  return Object.keys(readBlocked(home).prefixes ?? {}).find((p) => t.startsWith(p.toUpperCase())) ?? null;
}

const fee = (c) => 7 * (c / 100) * (1 - c / 100);
// 15-minute crypto: recorded minutes are counted to the expected settlement, 5 minutes after trading closes.
const CLOSE_OFFSET_MIN = 5;
/** Paper results of the favorites rule on settled markets of one blocked series (default the 15-minute one). */
export function paperWatch({ prefix = 'KXDOGE15M', since = null, minPrice = 75, maxPrice = 99, minClose = 1, maxClose = 5, recs = null, home = homedir() } = {}) {
  const sinceMs = since ? Date.parse(since) : 0, bets = [];
  for (const r of recs ?? loadRecords(home)) {
    if (!String(r.tk).startsWith(prefix) || !(Number(r.exp) >= sinceMs)) continue;
    for (const [m, b, a] of [...r.p].sort((x, y) => y[0] - x[0])) {
      const before = m - CLOSE_OFFSET_MIN; if (before < minClose || before > maxClose) continue;
      const side = a >= minPrice && a <= maxPrice ? 'yes' : 100 - b >= minPrice && 100 - b <= maxPrice ? 'no' : null; if (!side) continue;
      const px = side === 'yes' ? a : 100 - b;
      bets.push({ tk: r.tk, exp: r.exp, side, px, cents: Math.round(((side === r.result ? 100 : 0) - px - fee(px)) * 10) / 10 }); break;
    }
  }
  const n = bets.length, cents = n ? Math.round(bets.reduce((s, x) => s + x.cents, 0) / n * 100) / 100 : null;
  const last = bets.sort((a, b) => a.exp - b.exp).slice(-50), lastCents = last.length ? Math.round(last.reduce((s, x) => s + x.cents, 0) / last.length * 100) / 100 : null;
  return { prefix, n, wins: bets.filter((x) => x.cents > 0).length, cents, last: last.length, lastCents };
}
/** Back = the last 50 paper bets average at least +1¢ per contract after fees. */
export const isBack = (w) => w.last >= 50 && w.lastCents >= 1;

/** In-service: every 6 hours, post once when a blocked series looks profitable again on paper (and once when it fades). */
export function startPaperWatch({ post = async () => {}, home = homedir(), everyMs = 6 * 3600_000, stateFile = path.join(home, '.local/state/kalshi-bot/paper-watch.json') } = {}) {
  const tick = async () => {
    let st = {}; try { st = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
    for (const p of Object.keys(readBlocked(home).prefixes ?? {})) {
      const w = paperWatch({ prefix: `${p}15M`, home }), back = isBack(w), coin = p.replace(/^KX/, '');
      if (back !== (st[p]?.back ?? false)) await post(back ? `📈 ${coin} is back on paper: last ${w.last} pretend favorites bets averaged +${w.lastCents}¢ each after fees (${w.wins}/${w.n} won overall). Still blocked until you say so.` : `📉 ${coin} slipped again on paper (last ${w.last}: ${w.lastCents}¢ each). Still blocked.`);
      st[p] = { back, at: new Date().toISOString(), ...w };
    }
    fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(st, null, 1));
  };
  const iv = setInterval(() => tick().catch(() => {}), everyMs); iv.unref?.(); setTimeout(() => tick().catch(() => {}), 120_000).unref?.();
  return { tick, stop: () => clearInterval(iv) };
}
