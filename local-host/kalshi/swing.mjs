// Crypto swing trader (owner's design, 2026-12-13; reworked 2026-12-14 on owner feedback): 15-minute crypto markets swing back and
// forth. Plain code checks them every second, buys the side the market is moving toward (25-30¢ preferred) on a pullback, among the BIGGEST swingers that have already bounced up repeatedly — never against the trend, and switches sides when the market turns once they turn up (several
// at once, real size, no crumbs), and sells as soon as a position is up after fees and stops rising (or reaches the top of its
// range). No fixed % targets. Losers are held while there is time and the price keeps bouncing; they are sold only when the
// pattern dies (no bounce, still sliding) or close is near. Only this trader may sell its positions (trade.mjs guard).
// Every order still passes the guard (40% total, shard funding). State: dataDir/kalshi-swing.json.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

export const SWING_SERIES = ['KXBTC15M', 'KXETH15M', 'KXSOL15M', 'KXXRP15M', 'KXDOGE15M', 'KXHYPE15M', 'KXBNB15M', 'KXBTCD', 'KXETHD', 'KXSOLD', 'KXXRPD'];
export const SWING_DEFAULTS = Object.freeze({
  pollMs: 1_000, discoverMs: 60_000, windowMs: 3 * 60_000,
  minRangeCents: 6, minSwingPct: 30, // a market qualifies if its side swung at least 6¢ and ≥30% of its price in the window
  turnCents: 1,                      // entry: the side has ticked up off its last-few-seconds low…
  trendMs: 4 * 60_000, trendMinMs: 60_000, trendMinCents: 2, // …it is GAINING over the last 4 min (the market is moving its way; owner: never buy against the market)…
  pullbackFrac: 0.2, pullbackMinCents: 2, pullbackMs: 90_000, // …and it is buying a pullback from its recent high, not the top
  broadCents: 2,                      // if most coins' 15-min markets moved ≥2¢ one way, only buy that way (they move together)
  minAsk: 0.15, maxAsk: 0.40,        // high-risk cheap sides (owner: careful with ~50¢ coin flips — stay out of them; no sub-15¢ lottery tickets)
  minNetCents: 1,                    // "if it's up, sell": up at least 1¢ per contract after both fees…
  trailCents: 1,                     // …and it ticked down from its peak, or it is in the top 25% of its range
  topZone: 0.25,
  deadMs: 3 * 60_000, bounceCents: 2, // a loser is sold early only if, over 3 min, it never bounced 2¢ off a low and is still at its low
  enterBeforeCloseMs: 6 * 60_000, exitBeforeCloseMs: 90_000, salvageMinBid: 0.03, // owner: give it a chance — no buys inside the protector's last-5-min window
  patternMs: 6 * 60_000, upCents: 3, minUps: 2, // each market must already have bounced up ≥3¢ at least twice in the last 6 min (owner: look for ups)
  idealLo: 0.25, idealHi: 0.30,      // owner: 25-30¢ is the ideal entry; ranked first
  btc: { minUps: 3, minRangeCents: 8, sizeFrac: 0.5 }, // owner: Bitcoin moves slower — stricter pattern, half size
  cutLossPct: 40, lateMs: 5 * 60_000, lateCutPct: 20, protectGraceMs: 90_000, protectTicks: 5, sellRetryMs: 4_000, // protector waits 90s after a buy and needs 5 checks in a row below the line (no flash-dip sells); // protector (owner): past -40% a side rarely comes back — cut; inside the last 5 min cut at -20%
  sameWayMax: 2,                     // owner: crypto moves together — at most 2 swings betting the same way (up = YES, down = NO)
  maxOpen: 6, buysPerStep: 2, cooldownMs: 5_000, perTradePct: 20, minTradeFrac: 0.5, // real size per swing; skip anything under half of that
});
// Count completed up-swings: rises of ≥ step from a low, each separated by a fall of ≥ step.
export function upSwings(ms, stepCents) { let ups = 0, low = Infinity, high = -Infinity, rising = false;
  for (const v of ms) { const x = Math.round(v * 100); if (!rising) { low = Math.min(low, x); if (x - low >= stepCents) { ups++; rising = true; high = x; } } else { high = Math.max(high, x); if (high - x >= stepCents) { rising = false; low = x; } } }
  return ups; }
const fee = p => 0.07 * p * (1 - p);
// Side's move in ¢ over the trend window (needs ≥ trendMinMs of history), or null.
function trendOf(h, side, t, O = SWING_DEFAULTS) {
  const w = h.filter(x => t - x.t <= O.trendMs); if (w.length < 2 || w.at(-1).t - w[0].t < O.trendMinMs) return null;
  const m = x => side === 'yes' ? (x.yb + x.ya) / 2 : (x.nb + x.na) / 2; return Math.round((m(w.at(-1)) - m(w[0])) * 100);
} // Kalshi taker fee per contract (estimate; rounded up per order by Kalshi)
export const swingOwnedFile = (home = homedir()) => path.join(home, '.local/state/kalshi-bot/swing-owned.json');
export function swingOwned(home = homedir()) { try { return new Set(JSON.parse(fs.readFileSync(swingOwnedFile(home), 'utf8')).tickers ?? []); } catch { return new Set(); } }

const num = v => v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const c = x => Math.round(x * 100);

export function createSwing({ trader, dataDir, home = homedir(), post = async () => {}, fetchImpl = fetch, now = () => Date.now(), opts = {}, sleep = ms => new Promise(r => setTimeout(r, ms)),
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; } } = {}) {
  const O = { ...SWING_DEFAULTS, ...opts }, FILE = path.join(dataDir, 'kalshi-swing.json');
  const hist = new Map(); // ticker -> [{t, yb, ya, nb, na, close}]
  let tickers = [], discoveredAt = 0, timer = null, stopped = true, busy = false;
  const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { open: {}, cooldown: {}, stats: { trades: 0, pnl: 0 } }; } };
  const save = st => {
    fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(st), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE);
    const own = swingOwnedFile(home); fs.mkdirSync(path.dirname(own), { recursive: true }); fs.writeFileSync(own + '.tmp', JSON.stringify({ tickers: Object.keys(st.open) }), { mode: 0o600 }); fs.renameSync(own + '.tmp', own);
  };
  const get = async url => { const r = await fetchImpl('https://api.elections.kalshi.com/trade-api/v2' + url, { signal: AbortSignal.timeout(8_000) }); if (r.ok === false) throw new Error('Market read failed: ' + r.status); return r.json(); };

  async function discover() {
    const found = [];
    for (const sr of SWING_SERIES) { try {
      const ms = ((await get(`/markets?status=open&series_ticker=${sr}`)).markets ?? []).filter(m => { const a = Number(m.yes_ask_dollars); return a >= 0.08 && a <= 0.92 && Date.parse(m.close_time ?? '') - now() > O.enterBeforeCloseMs; });
      for (const m of ms.slice(0, 8)) found.push(m.ticker); // either side may be the cheap one; the swing ranking picks among them
    } catch {} }
    const st = load(); tickers = [...new Set([...Object.keys(st.open), ...found])].slice(0, 80); discoveredAt = now();
  }
  function record(m) {
    const t = now(), close = Date.parse(m.close_time ?? '');
    const s = { t, yb: num(m.yes_bid_dollars), ya: num(m.yes_ask_dollars), nb: num(m.no_bid_dollars), na: num(m.no_ask_dollars), close };
    if ([s.yb, s.ya, s.nb, s.na].some(x => x === null)) return null;
    const h = (hist.get(m.ticker) ?? []).filter(x => t - x.t <= Math.max(O.windowMs, O.patternMs, O.trendMs)); h.push(s); hist.set(m.ticker, h); return s;
  }
  // side view of the history: mid of that side
  const mids = (h, side) => h.map(x => side === 'yes' ? (x.yb + x.ya) / 2 : (x.nb + x.na) / 2);

  async function step() {
    const R = trader.rules(); if (!R.swing) return 'off';
    if (!tickers.length || now() - discoveredAt > O.discoverMs) await discover();
    if (!tickers.length) return 'none';
    const st = load(), t = now();
    let markets; try { const d = await get(`/markets?tickers=${tickers.join(',')}`); if (!Array.isArray(d?.markets) || d.markets.some(m => !m || typeof m.ticker !== 'string' || !m.ticker)) return 'read-failed'; markets = d.markets; } catch { return 'read-failed'; }
    // Expired swings no longer use directional/position slots, even when final quotes are missing.
    // A missing market alone proves nothing; only its previously saved expiry can retire it.
    const byTicker = new Map(markets.map(m => [m.ticker, m]));
    for (const [ticker, pos] of Object.entries(st.open)) {
      const m = byTicker.get(ticker), closeTime = m ? m.close_time : pos.closeTime, close = typeof closeTime === 'string' ? Date.parse(closeTime) : NaN;
      if (['determined', 'finalized', 'settled'].includes(m?.status) || (Number.isFinite(close) && close <= t)) { delete st.open[ticker]; if (st.lost) delete st.lost[ticker]; hist.delete(ticker); }
      else if (m && Number.isFinite(close)) pos.closeTime = new Date(close).toISOString();
    }
    const cands = [];
    // Broad direction: median 4-min YES move across the 15-min coin markets. +1 = coins going up, -1 = down, 0 = mixed.
    const moves = markets.filter(m => /15M-/.test(m.ticker)).map(m => trendOf(hist.get(m.ticker) ?? [], 'yes', t)).filter(x => x !== null).sort((a, b) => a - b);
    const med = moves.length ? moves[Math.floor(moves.length / 2)] : 0, broad = moves.length >= 2 && med >= O.broadCents ? 1 : moves.length >= 2 && med <= -O.broadCents ? -1 : 0;
    for (const m of markets) {
      const s = record(m); if (!s || m.status !== 'active') continue;
      const h = hist.get(m.ticker), pos = st.open[m.ticker], left = s.close - t;
      if (pos) { // manage an open swing
        const bid = pos.side === 'yes' ? s.yb : s.nb, ms = mids(h, pos.side), hi = Math.max(...ms), lo = Math.min(...ms);
        pos.peak = Math.max(pos.peak ?? bid, bid);
        const net = c(bid - pos.entry - fee(pos.entry) - fee(bid)), fromPeak = c(pos.peak - bid), inTop = hi - lo > 0 && bid >= hi - (hi - lo) * O.topZone;
        let why = null;
        if (net >= O.minNetCents) why = fromPeak >= O.trailCents ? 'up, turning' : inTop ? 'up, top of swing' : left <= O.exitBeforeCloseMs ? 'up, closing' : null;
        else if (left <= O.exitBeforeCloseMs) why = bid >= O.salvageMinBid ? 'closing' : null; // under ~3¢ there is nothing to save: let it settle
        else if ((pos.under = (bid <= pos.entry * (1 - O.cutLossPct / 100) || (left <= O.lateMs && bid <= pos.entry * (1 - O.lateCutPct / 100))) ? (pos.under ?? 0) + 1 : 0) >= O.protectTicks && t - pos.at >= O.protectGraceMs) why = left <= O.lateMs && bid > pos.entry * (1 - O.cutLossPct / 100) ? 'protector: down late, no time to recover' : 'protector: too far down to come back';
        else { // losing with time left: hold while it keeps bouncing; sell only if the pattern died
          const recent = h.filter(x => t - x.t <= O.deadMs), rm = mids(recent, pos.side);
          let bounced = false, low = Infinity; for (const v of rm) { low = Math.min(low, v); if (c(v - low) >= O.bounceCents) { bounced = true; break; } }
          const covered = recent.length && t - recent[0].t >= O.deadMs * 0.9 && t - pos.at >= O.deadMs;
          if (covered && !bounced && c(rm.at(-1) - Math.min(...rm)) <= 0) why = 'no bounce, sliding';
        }
        if (!why || bid <= 0 || (why !== 'closing' && t < (pos.retryAt ?? 0))) continue; // an unfilled sell waits a few seconds instead of chasing the price down
        try {
          let r; for (let i = 0; i < 3; i++) { try { r = await trader.order({ action: 'sell', outcome: pos.side, ticker: m.ticker, count: pos.count, price: bid, confirm: true, owner: true, by: 'swing' }); break; } catch (e) { if (e.status !== 429 && !/rate limit/i.test(e.message) || i === 2) throw e; await sleep(1200); } }
          if (r.sent) {
            const sold = Number(r.filled ?? 0), pnl = Math.round(sold * (bid - pos.entry - fee(pos.entry) - fee(bid)) * 100) / 100;
            if (sold > 0) { st.stats.trades++; st.stats.pnl = Math.round((st.stats.pnl + pnl) * 100) / 100;
              await post(`🎢 Swing sell (${why}): ${sold} ${pos.side.toUpperCase()} ${m.ticker.split('-')[0].replace(/^KX/, '')} @ ${c(bid)}¢ (in ${c(pos.entry)}¢, ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} after fees)`); }
            if (sold > 0 && pnl < 0) (st.lost ??= {})[m.ticker] = pos.side;
            if (sold >= pos.count - 0.005) { delete st.open[m.ticker]; st.cooldown[m.ticker] = t; } else { if (sold <= 0) pos.retryAt = t + O.sellRetryMs; pos.count = Math.round((pos.count - sold) * 100) / 100; }
          } else if ((r.blocked ?? []).some(b => /cannot sell|you hold 0/.test(b))) delete st.open[m.ticker];
        } catch (e) { st.lastError = { at: new Date(t).toISOString(), ticker: m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; }
        continue;
      }
      if (left < O.enterBeforeCloseMs || t - (st.cooldown[m.ticker] ?? 0) < O.cooldownMs || h.length < 4) continue;
      const btc = /^KXBTC/.test(m.ticker), need = btc ? { ...O, ...O.btc } : O, win = h.filter(x => t - x.t <= O.windowMs);
      for (const side of ['yes', 'no']) {
        const ms = mids(win, side), hi = Math.max(...ms), lo = Math.min(...ms), range = c(hi - lo), mid = ms.at(-1);
        const ups = upSwings(mids(h, side), O.upCents);
        const ask = side === 'yes' ? s.ya : s.na, recentLo = Math.min(...ms.slice(-7));
        if (range < need.minRangeCents || range < c(ask) * O.minSwingPct / 100 || ask < O.minAsk || ask > O.maxAsk || ups < need.minUps) continue;
        if (st.lost?.[m.ticker] === side) continue; // lost on this side here already: only the other side, if the market turns
        const tr = trendOf(h, side, t); if (tr === null || tr < O.trendMinCents) continue; // must be rising with the market
        if (broad !== 0 && (side === 'yes' ? 1 : -1) !== broad) continue; // never against where all the coins are going
        const recentHi = Math.max(...mids(h.filter(x => t - x.t <= O.pullbackMs), side)), pull = c(recentHi - mid);
        if (pull < Math.max(O.pullbackMinCents, range * O.pullbackFrac) || c(mid - recentLo) < O.turnCents) continue;
        const band = ask >= O.idealLo - 0.005 && ask <= O.idealHi + 0.005 ? 1.5 : ask >= 0.20 && ask <= 0.35 ? 1.2 : 1;
        cands.push({ m, s, side, ask, range, lo, hi, mid, recentLo, left, ups, btc, tr, pull, swingPct: range / c(ask), score: range / c(ask) * band * Math.min(1.5, 1 + (ups - need.minUps) * 0.15) * (1 + Math.min(tr, 10) / 20) });
      }
    }
    cands.sort((x, y) => y.score - x.score); // big swings, proven ups, 25-30¢ first
    let bought = 0;
    for (const k of cands) {
      if (bought >= O.buysPerStep || Object.keys(st.open).length >= O.maxOpen) break;
      if (st.open[k.m.ticker]) continue;
      const way = k.side === 'yes' ? 'up' : 'down';
      if (Object.values(st.open).filter(p => (p.side === 'yes' ? 'up' : 'down') === way).length >= O.sameWayMax) continue; // coins move together
      const R2 = trader.rules(); let dep; try { dep = await trader.deployed(); } catch { break; }
      const per = dep.valueUSD * (Number(R2.swingTradePct) || O.perTradePct) / 100 * (k.btc ? O.btc.sizeFrac : 1), room = dep.valueUSD * (Number(R2.maxTotalPct) || 40) / 100 - dep.inPlayUSD;
      const budget = Math.min(per, room); if (budget < per * O.minTradeFrac) break; // no crumb trades
      const count = Math.floor(budget / (k.ask + fee(k.ask) + 0.005) * 100) / 100; if (count < 1) break;
      const name = k.m.ticker.split('-')[0].replace(/^KX/, ''), t2 = now();
      const whyTxt = `Crypto swing ${name}: ${k.side.toUpperCase()} mid ${c(k.mid)}c near the low of its ${Math.round(O.windowMs / 60000)}-min range ${c(k.lo)}-${c(k.hi)}c (${k.range}c swing, ${Math.round(k.swingPct * 100)}% of price, ${k.ups} ups in ${Math.round(O.patternMs / 60000)} min), turned up ${c(k.mid - k.recentLo)}c; ${Math.round(k.left / 60000)} min left`;
      try {
        let r; for (let i = 0; i < 3; i++) { await sleep(1200); try { r = await trader.order({ action: 'buy', outcome: k.side, ticker: k.m.ticker, count, price: k.ask, confirm: true, owner: true, by: 'swing', prob: Math.min(0.99, k.ask + 0.02), why: whyTxt }); break; } catch (e) { if (e.status !== 429 && !/rate limit/i.test(e.message) || i === 2) throw e; } }
        if (r.sent && Number(r.filled) > 0) { bought++; st.open[k.m.ticker] = { side: k.side, count: Number(r.filled), entry: k.ask, peak: k.side === 'yes' ? k.s.yb : k.s.nb, at: t2, closeTime: Number.isFinite(k.s.close) ? new Date(k.s.close).toISOString() : null }; save(st); await post(`🎢 Swing buy: ${r.filled} ${k.side.toUpperCase()} ${name} @ ${c(k.ask)}¢ ($${(Number(r.filled) * k.ask).toFixed(2)}) — ${k.range}¢ swing, ${Math.round(k.swingPct * 100)}% of price`); }
        else st.cooldown[k.m.ticker] = t2;
      } catch (e) { st.lastError = { at: new Date(t2).toISOString(), ticker: k.m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; st.cooldown[k.m.ticker] = t2 - O.cooldownMs + 10_000; }
    }
    for (const k of Object.keys(st.cooldown)) if (t - st.cooldown[k] > 3600_000) delete st.cooldown[k];
    save(st); return 'ok';
  }
  async function loop() { if (stopped) return; if (!busy) { busy = true; try { await step(); } catch {} finally { busy = false; } } timer = setTimer(loop, O.pollMs); }
  return { start() { if (!stopped) return; stopped = false; timer = setTimer(loop, 5_000); }, stop() { stopped = true; if (timer) clearTimeout(timer); }, step, state: load };
}
