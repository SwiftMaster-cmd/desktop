// Crypto swing trader (owner's design, 2026-12-13): 15-minute crypto markets swing back and forth. Plain code watches them
// every few seconds, buys a side near the low of its recent range once it turns up, sells into the rise (trailing — not
// waiting for settlement), and repeats when it is low again. A hard stop cuts losers. No model in the loop: it is too slow.
// Every order still passes the guard (caps, 40% total, shard funding). State: dataDir/kalshi-swing.json.
import fs from 'node:fs';
import path from 'node:path';

export const SWING_SERIES = ['KXBTC15M', 'KXETH15M', 'KXSOL15M', 'KXXRP15M', 'KXDOGE15M', 'KXHYPE15M', 'KXBNB15M', 'KXBTCD', 'KXETHD', 'KXSOLD', 'KXXRPD'];
export const SWING_DEFAULTS = Object.freeze({
  pollMs: 1_000, discoverMs: 60_000, windowMs: 3 * 60_000,
  minRangeCents: 6,     // only markets that swing at least this much in the window
  entryZone: 0.4,       // buy when the side's mid is in the bottom 25% of its range…
  turnCents: 1,          // …and has ticked up at least this much off its latest low
  armPct: 25,            // cheap sides (15-40¢) pay more per cent of swing: start trailing once up 25% of entry (min 4¢, covers ~2¢ round-trip fee)
  trailCents: 2,         // sell when it gives back this much from the peak (sell while rising, not at the win)
  takePct: 60,           // or sell outright at +60%
  stopPct: 30,           // protector: sell if down 30%
  minAsk: 0.15, maxAsk: 0.40, minSwingPct: 30, maxOpen: 5, // owner: no ~50¢ coin flips — cheap sides that swing ≥30% of their price; several at once
  enterBeforeCloseMs: 2 * 60_000, exitBeforeCloseMs: 90_000,
  cooldownMs: 5_000, perTradePct: 20, // owner: real dollars per swing (20% of account), all swings + bets ≤ 40%
});

const num = v => v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const c = x => Math.round(x * 100);

export function createSwing({ trader, dataDir, post = async () => {}, fetchImpl = fetch, now = () => Date.now(), opts = {}, sleep = ms => new Promise(r => setTimeout(r, ms)),
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; } } = {}) {
  const O = { ...SWING_DEFAULTS, ...opts }, FILE = path.join(dataDir, 'kalshi-swing.json');
  const hist = new Map(); // ticker -> [{t, yb, ya, nb, na, close}]
  let tickers = [], discoveredAt = 0, timer = null, stopped = true, busy = false;
  const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { open: {}, cooldown: {}, stats: { trades: 0, pnl: 0 } }; } };
  const save = st => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(st), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); };
  const get = async url => (await fetchImpl('https://api.elections.kalshi.com/trade-api/v2' + url, { signal: AbortSignal.timeout(8_000) })).json();

  async function discover() {
    const found = [];
    for (const s of SWING_SERIES) { try {
      const ms = ((await get(`/markets?status=open&series_ticker=${s}`)).markets ?? []).filter(m => { const a = Number(m.yes_ask_dollars); return a >= 0.15 && a <= 0.85 && Date.parse(m.close_time ?? '') - now() > 3 * 60_000; });
      ms.sort((x, y) => Math.abs(Number(x.yes_ask_dollars) - 0.5) - Math.abs(Number(y.yes_ask_dollars) - 0.5)); for (const m of ms.slice(0, 4)) found.push(m.ticker);
    } catch {} }
    tickers = found.slice(0, 40); discoveredAt = now();
  }
  function record(m) {
    const t = now(), close = Date.parse(m.close_time ?? '');
    const s = { t, yb: num(m.yes_bid_dollars), ya: num(m.yes_ask_dollars), nb: num(m.no_bid_dollars), na: num(m.no_ask_dollars), close };
    if ([s.yb, s.ya, s.nb, s.na].some(x => x === null)) return null;
    const h = (hist.get(m.ticker) ?? []).filter(x => t - x.t <= O.windowMs); h.push(s); hist.set(m.ticker, h); return s;
  }
  // side view of the history: mid of that side
  const mids = (h, side) => h.map(x => side === 'yes' ? (x.yb + x.ya) / 2 : (x.nb + x.na) / 2);

  async function step() {
    const R = trader.rules(); if (!R.swing) return 'off';
    if (!tickers.length || now() - discoveredAt > O.discoverMs) await discover();
    if (!tickers.length) return 'none';
    const st = load(), t = now();
    let markets = []; try { markets = (await get(`/markets?tickers=${tickers.join(',')}`)).markets ?? []; } catch { return 'read-failed'; }
    for (const m of markets) {
      const s = record(m); if (!s || m.status !== 'active') continue;
      const h = hist.get(m.ticker), pos = st.open[m.ticker], left = s.close - t;
      if (pos) { // manage an open swing
        const bid = pos.side === 'yes' ? s.yb : s.nb; pos.peak = Math.max(pos.peak ?? bid, bid);
        const gain = c(bid - pos.entry), fromPeak = c(pos.peak - bid), e = c(pos.entry);
        const why = gain <= -Math.max(3, e * O.stopPct / 100) ? 'stop' : left <= O.exitBeforeCloseMs ? 'close-soon' : gain >= Math.max(6, e * O.takePct / 100) ? 'take' : gain >= Math.max(4, e * O.armPct / 100) && fromPeak >= O.trailCents ? 'trail' : null;
        if (!why || bid <= 0) continue;
        try {
          let r; for (let i = 0; i < 3; i++) { try { r = await trader.order({ action: 'sell', outcome: pos.side, ticker: m.ticker, count: pos.count, price: bid, confirm: true, owner: true, by: 'swing' }); break; } catch (e) { if (e.status !== 429 && !/rate limit/i.test(e.message) || i === 2) throw e; await sleep(1200); } }
          if (r.sent) {
            const sold = Number(r.filled ?? 0), pnl = Math.round(sold * (bid - pos.entry) * 100) / 100;
            st.stats.trades++; st.stats.pnl = Math.round((st.stats.pnl + pnl) * 100) / 100;
            await post(`🎢 Swing ${why}: sold ${sold} ${pos.side.toUpperCase()} ${m.ticker.split('-')[0].replace(/^KX/, '')} @ ${c(bid)}¢ (in ${c(pos.entry)}¢, ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} before fees)`);
            if (sold >= pos.count - 0.005) { delete st.open[m.ticker]; st.cooldown[m.ticker] = t; } else pos.count = Math.round((pos.count - sold) * 100) / 100;
          } else if ((r.blocked ?? []).some(b => /cannot sell|you hold 0/.test(b))) delete st.open[m.ticker];
        } catch (e) { st.lastError = { at: new Date(t).toISOString(), ticker: m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; /* try again next tick */ }
        continue;
      }
      // look for an entry
      if (left < O.enterBeforeCloseMs || t - (st.cooldown[m.ticker] ?? 0) < O.cooldownMs || h.length < 4) continue;
      for (const side of ['yes', 'no']) {
        const ms = mids(h, side), hi = Math.max(...ms), lo = Math.min(...ms), range = c(hi - lo), mid = ms.at(-1);
        const ask = side === 'yes' ? s.ya : s.na, recentLo = Math.min(...ms.slice(-7));
        if (range < O.minRangeCents || range < c(ask) * O.minSwingPct / 100 || ask < O.minAsk || ask > O.maxAsk || Object.keys(st.open).length >= O.maxOpen) continue;
        if (!(mid <= lo + (hi - lo) * O.entryZone + 0.005 && c(mid - recentLo) >= O.turnCents)) continue;
        let dep; try { dep = await trader.deployed(); } catch { break; }
        const budget = Math.min(dep.valueUSD * O.perTradePct / 100, dep.valueUSD * (Number(R.maxTotalPct) || 40) / 100 - dep.inPlayUSD);
        const count = Math.floor(budget / (ask + 0.02) * 100) / 100; if (count < 0.5) break;
        const name = m.ticker.split('-')[0].replace(/^KX/, '');
        const whyTxt = `Crypto swing ${name}: ${side.toUpperCase()} mid ${c(mid)}c near the low of its ${Math.round(O.windowMs / 60000)}-min range ${c(lo)}-${c(hi)}c (${range}c swing), turned up ${c(mid - recentLo)}c; ${Math.round(left / 60000)} min left`;
        try {
          // Kalshi allows ~1 balance read per second and deployed() just used it: wait, and retry rate-limited orders.
          let r; for (let i = 0; i < 3; i++) { await sleep(1200); try { r = await trader.order({ action: 'buy', outcome: side, ticker: m.ticker, count, price: ask, confirm: true, owner: true, by: 'swing', prob: Math.min(0.99, ask + 0.02), why: whyTxt }); break; } catch (e) { if (e.status !== 429 && !/rate limit/i.test(e.message) || i === 2) throw e; } }
          if (r.sent && Number(r.filled) > 0) { st.open[m.ticker] = { side, count: Number(r.filled), entry: ask, peak: side === 'yes' ? s.yb : s.nb, at: t }; await post(`🎢 Swing buy: ${r.filled} ${side.toUpperCase()} ${name} @ ${c(ask)}¢ — low of a ${range}¢ swing`); }
          else st.cooldown[m.ticker] = t;
        } catch (e) { st.lastError = { at: new Date(t).toISOString(), ticker: m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; st.cooldown[m.ticker] = t - O.cooldownMs + 10_000; } // retry in 10s (e.g. Kalshi rate limit)
        break;
      }
    }
    for (const k of Object.keys(st.cooldown)) if (t - st.cooldown[k] > 3600_000) delete st.cooldown[k];
    save(st); return 'ok';
  }
  async function loop() { if (stopped) return; if (!busy) { busy = true; try { await step(); } catch {} finally { busy = false; } } timer = setTimer(loop, O.pollMs); }
  return { start() { if (!stopped) return; stopped = false; timer = setTimer(loop, 5_000); }, stop() { stopped = true; if (timer) clearTimeout(timer); }, step, state: load };
}
