#!/usr/bin/env node
// Crypto risk regime picker (owner, Dec 30: "3 sets high med and low risk profiles and based on the stability of the market either
// play high risk favorites or low risk when in unstable market. Every 15 min. No skips just approach based on where it stands").
// Every quarter hour (:00/:15/:30/:45) it measures how calm the crypto market is right now — BTC + ETH 1-minute moves over the last
// 15 min against their typical 15-min wiggle over the past 24h (Coinbase public candles, past-only) — and sets each active book's
// crypto lane to one of three profiles:
//   calm     → HIGH risk: cheaper favorites (65-80¢), entered earlier (6-10 min left); more payout per win
//   normal   → MEDIUM:    77-88¢, 3-8 min left
//   unstable → LOW risk:  strong favorites (88-95¢), last 1-3 min only
// There is always a profile (no skip). Only the lane's price/timing window changes; each book's own size caps (maxPerBetPct,
// maxOpenPct, rules.json) are never touched. Log: ~/.local/state/kalshi-bot/regime.jsonl.  Usage: node regime.mjs [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

const H = homedir(), DRY = process.argv.includes('--dry');
const BOOKS = ['dan', 'gabriel', 'gabe'].map((b) => [b, path.join(H, '.local/state/desktop-members', b, '.local/share/kalshi-bot/hunt-plan.json')]);
const LOG = path.join(H, '.local/state/kalshi-bot/regime.jsonl');
export const PROFILES = {
  high: { minPrice: 0.65, maxPrice: 0.80, minCloseMin: 6, maxCloseMin: 10 },
  medium: { minPrice: 0.77, maxPrice: 0.88, minCloseMin: 3, maxCloseMin: 8 },
  low: { minPrice: 0.88, maxPrice: 0.95, minCloseMin: 1, maxCloseMin: 3 },
};
// ratio = last-15-min volatility / median 15-min volatility of the past 24h
export const pick = (ratio) => (ratio == null ? 'medium' : ratio < 0.8 ? 'high' : ratio > 1.3 ? 'low' : 'medium');

async function candles(product, startMs, endMs) {
  const out = [];
  for (let s = startMs; s < endMs; s += 300 * 60e3) { // Coinbase caps 300 candles per call
    const e = Math.min(endMs, s + 300 * 60e3);
    const r = await fetch(`https://api.exchange.coinbase.com/products/${product}/candles?granularity=60&start=${new Date(s).toISOString()}&end=${new Date(e).toISOString()}`, { headers: { 'user-agent': 'desktop-regime' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`${product} ${r.status}`);
    out.push(...(await r.json()));
  }
  return [...new Map(out.map((c) => [c[0], c])).values()].sort((a, b) => a[0] - b[0]).map((c) => c[4]); // closes, oldest first
}
const sd = (xs) => { const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length - 1)); };
export function volRatio(closes) {
  const r = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  if (r.length < 120) return null;
  const now = sd(r.slice(-15)), past = [];
  for (let i = 0; i + 15 <= r.length - 15; i += 15) past.push(sd(r.slice(i, i + 15)));
  past.sort((a, b) => a - b);
  const med = past[Math.floor(past.length / 2)];
  return med > 0 ? now / med : null;
}

const end = Date.now(), start = end - 24 * 3600e3;
const ratios = {};
for (const p of ['BTC-USD', 'ETH-USD']) { try { ratios[p] = volRatio(await candles(p, start, end)); } catch (e) { ratios[p] = null; console.error(`candles ${p}: ${e.message}`); } }
const got = Object.values(ratios).filter((v) => v != null);
const ratio = got.length ? Math.max(...got) : null; // the shakier of the two decides
const profile = pick(ratio);
const changed = [];
for (const [book, file] of BOOKS) {
  let plan; try { plan = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
  const lane = (plan.lanes ?? []).find((l) => l.sleeve === 'crypto' || (l.onlySports ?? []).includes('CRYPTO'));
  if (!lane) continue;
  const was = lane.regime ?? null;
  Object.assign(lane, PROFILES[profile], { regime: profile, regimeAt: new Date(end).toISOString() });
  if (!DRY) { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(plan, null, 1) + '\n'); fs.renameSync(tmp, file); }
  changed.push(`${book}:${was ?? '-'}→${profile}`);
}
const rec = { at: new Date(end).toISOString(), ratio: ratio == null ? null : Math.round(ratio * 100) / 100, btc: ratios['BTC-USD'], eth: ratios['ETH-USD'], profile, books: changed, dry: DRY };
if (!DRY) { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, JSON.stringify(rec) + '\n'); }
console.log(JSON.stringify(rec));
