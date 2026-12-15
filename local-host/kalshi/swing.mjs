// Crypto fair-value trader (rebuilt 2026-12-14 after a backtest of 840 settled 15-minute markets, see scripts/kalshi-backtest/).
// The old dip-buying and trend-following swings both lost ~18-32% per dollar on that history: a 15-minute "BTC up?" price is
// already a probability, so its wiggles carry no edge by themselves. What did hold up (with a 1-minute fill delay, in both
// halves of the data) is pricing each market from the live coin price: P(up) = Φ( ln(spot/open) / (σ_min · √minutes_left) ),
// buying a side when Kalshi asks ≥5¢ under that fair value (after fees), and selling when the price catches up to fair.
// Still the owner's idea — buy low, sell when it rises, repeat — but "low" now means low versus what the coin is actually doing.
// BTC and ETH only (liquid, Coinbase-priced). Every order passes the guard (caps, 40% total, shard funding).
// Exits: sell only when the bid (after fee) beats the risk-adjusted value of holding to the result. State: dataDir/kalshi-swing.json.
// Cheap-side mode (owner, 2026-12-14: "never the 70%ers, more can be done with 30s; time bought variable from history and our own
// bets"): buys the 25-35c side of any of the seven coins when that coin + minutes-left slot has paid in history, sells on a 5c drop,
// otherwise holds to the result. Which slots are open is learned: backtest priors (cheap-prior.json) shrunk toward the all-coin
// average for that minute, then outweighed by our own settled bets as they come in. No buys above swingMaxAsk (45c) in either mode.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { worth } from './history.mjs';

export const SWING_SERIES = ['KXBTC15M', 'KXETH15M'];
export const CHEAP_SERIES = ['KXBTC15M', 'KXETH15M', 'KXSOL15M', 'KXXRP15M', 'KXDOGE15M', 'KXHYPE15M', 'KXBNB15M'];
const PRIOR = (() => { try { return JSON.parse(fs.readFileSync(new URL('./cheap-prior.json', import.meta.url), 'utf8')).coins ?? {}; } catch { return {}; } })();
const coinOf = ticker => ticker.split('-')[0].replace(/^KX|15M$/g, '');
const SPOT = { KXBTC15M: 'BTC-USD', KXETH15M: 'ETH-USD' };
export const SWING_DEFAULTS = Object.freeze({
  pollMs: 1_000, discoverMs: 30_000,
  minEdge: 0.05,                       // backtest: ≥5¢ under fair (after fee) → +6¢/contract with a 1-min delay; positive in both halves
  enterMinLeft: 3, enterMaxLeft: 13,   // minutes left in the 15-min window when entries are allowed
  minAsk: 0.15, maxAsk: 0.45,         // owner: never buy the 70%ers (rules.swingMaxAsk overrides)
  cheapMin: 0.25, cheapMax: 0.35, cheapStop: 0.05, cheapPct: 4, cheapMinScore: 1, cheapMaxLeft: 13, // score in ¢/contract
  trailStart: 0.10, trailDrop: 0.07, trailFrac: 0.35, // trailing profit lock once a position gains >=10¢ above entry
  priorShrink: 10, priorWeight: 20,   // cell → all-coin minute average; backtest counts as 20 of our own bets
  risk: 0.7,                           // λ in the hold/sell rule; backtest: 0.7 → +4.1¢/trade, 19% end near 0 (1.0 → +3.3¢, 10%); rules.swingRisk overrides
  minFairDrop: 0.12,                   // protector only cuts a fair-value loser after fair actually drops >=12¢ below entry fair (prevents instant 2-sec self-dump)
  supervisorLossStreak: 2,             // consecutive losing exits trigger an AI supervisor check-off before new entries
  supervisorEveryMs: 30 * 60_000,      // periodic AI check-in while actively trading
  exitBeforeCloseMs: 90_000, salvageMinBid: 0.03,
  sameWayMax: 2, maxOpen: 6, buysPerStep: 1, cooldownMs: 20_000, perTradePct: 20, minTradeFrac: 0.5,
  volMinutes: 60,
});
const fee = p => 0.07 * p * (1 - p); // Kalshi quadratic taker fee per contract (series fee_multiplier 1)
const Phi = z => 0.5 * (1 + erf(z / Math.SQRT2));
function erf(x) { const s = Math.sign(x), a = Math.abs(x), t = 1 / (1 + 0.3275911 * a); return s * (1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a)); }
/** Fair probability that the coin finishes the window at or above where it opened. */
export function fairUp({ spot, open, sigmaPerMin, minutesLeft }) {
  if (!(spot > 0 && open > 0 && sigmaPerMin > 0)) return null;
  if (minutesLeft <= 0) return spot >= open ? 1 : 0;
  return Phi(Math.log(spot / open) / (sigmaPerMin * Math.sqrt(Math.max(minutesLeft, 0.25))));
}
export const swingOwnedFile = (home = homedir()) => path.join(home, '.local/state/kalshi-bot/swing-owned.json');
export function swingOwned(home = homedir()) { try { return new Set(JSON.parse(fs.readFileSync(swingOwnedFile(home), 'utf8')).tickers ?? []); } catch { return new Set(); } }
export function upSwings() { return 0; } // kept for old imports; the fair-value trader does not use swing counting

/** Learned value (¢/contract after fees) of a cheap-side buy for coin with `minute` whole minutes left: the backtest cell, shrunk
 *  toward the all-coin average for that minute, then blended with our own settled cheap bets in that slot (they take over as they grow). */
export function cheapScore(coin, minute, history = [], { prior = PRIOR, shrink = SWING_DEFAULTS.priorShrink, weight = SWING_DEFAULTS.priorWeight } = {}) {
  const m = String(minute), cell = prior[coin]?.[m] ?? [0, 0];
  let N = 0, S = 0; for (const c of Object.values(prior)) { const [n, a] = c[m] ?? [0, 0]; N += n; S += n * a; }
  const own = history.filter(h => h.mode === 'cheap' && h.coin === coin && h.minute === minute);
  const pooled = N ? S / N : 0, est = (cell[0] * cell[1] + shrink * pooled) / (cell[0] + shrink);
  if (N < 20 && own.length < 10) return { score: 0, prior: 0, own: own.length }; // too little history in this minute to judge: closed
  const w = Math.min(weight, cell[0] + shrink); // a thin backtest cell carries less weight against live results
  const score = (w * est + own.reduce((a, h) => a + h.cents, 0)) / (w + own.length);
  return { score: Math.round(score * 10) / 10, prior: Math.round(est * 10) / 10, own: own.length };
}

const num = v => v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const c = x => Math.round(x * 100);

export function createSwing({ trader, dataDir, home = homedir(), post = async () => {}, supervisor = null, fetchImpl = fetch, now = () => Date.now(), opts = {}, sleep = ms => new Promise(r => setTimeout(r, ms)),
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; } } = {}) {
  const O = { ...SWING_DEFAULTS, ...opts }, FILE = path.join(dataDir, 'kalshi-swing.json');
  let tickers = [], discoveredAt = 0, timer = null, stopped = true, busy = false, supBusy = false;
  const paths = new Map(); // ticker -> [[minutesLeft, bid¢, ask¢]] once a minute, for the swing-shape part of the history check
  const opens = new Map(), vols = new Map(); // product:openMs -> open price; product -> { at, sigma }
  const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { open: {}, cooldown: {}, stats: { trades: 0, pnl: 0 }, history: [] }; } };
  const record = (st, pos, ticker, cents, how) => { // one finished bet → history (feeds cheapScore); capped at 2000
    (st.history ??= []).push({ at: new Date(now()).toISOString(), ticker, coin: coinOf(ticker), mode: pos.mode ?? 'fair', minute: pos.minute ?? null, entry: pos.entry, cents: Math.round(cents * 10) / 10, how });
    if (st.history.length > 2000) st.history.splice(0, st.history.length - 2000);
  };
  const save = st => {
    fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(st), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE);
    const own = swingOwnedFile(home); fs.mkdirSync(path.dirname(own), { recursive: true }); fs.writeFileSync(own + '.tmp', JSON.stringify({ tickers: Object.keys(st.open) }), { mode: 0o600 }); fs.renameSync(own + '.tmp', own);
  };
  const kalshi = async u => (await fetchImpl('https://api.elections.kalshi.com/trade-api/v2' + u, { signal: AbortSignal.timeout(8_000) })).json();
  const coinbase = async u => (await fetchImpl('https://api.exchange.coinbase.com' + u, { signal: AbortSignal.timeout(8_000), headers: { 'User-Agent': 'desktop-kalshi' } })).json();
  const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

  async function spotNow(prod) { const d = await coinbase(`/products/${prod}/ticker`); return num(d.price); }
  async function openPrice(prod, openMs) { // close of the minute that ends at the window open (≈ the 60-second average Kalshi settles against)
    const key = prod + ':' + openMs; if (opens.has(key)) return opens.get(key);
    const rows = await coinbase(`/products/${prod}/candles?granularity=60&start=${iso(openMs - 120_000)}&end=${iso(openMs)}`);
    const row = Array.isArray(rows) ? rows.filter(r => r[0] * 1000 < openMs).sort((a, b) => b[0] - a[0])[0] : null;
    const v = row ? num(row[4]) : null; if (v) opens.set(key, v); return v;
  }
  async function sigma(prod) { // per-minute stdev of log returns over the last hour, refreshed each minute
    const v = vols.get(prod); if (v && now() - v.at < 60_000) return v.sigma;
    const rows = await coinbase(`/products/${prod}/candles?granularity=60&start=${iso(now() - (O.volMinutes + 2) * 60_000)}&end=${iso(now())}`);
    if (!Array.isArray(rows) || rows.length < 20) return v?.sigma ?? null;
    const closes = rows.sort((a, b) => a[0] - b[0]).map(r => r[4]), rets = [];
    for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
    const m = rets.reduce((a, b) => a + b, 0) / rets.length, s = Math.sqrt(rets.reduce((a, b) => a + (b - m) ** 2, 0) / rets.length);
    vols.set(prod, { at: now(), sigma: s }); return s;
  }
  async function discover() {
    const found = [];
    for (const s of CHEAP_SERIES) { try { for (const m of (await kalshi(`/markets?status=open&series_ticker=${s}`)).markets ?? []) found.push(m.ticker); } catch {} }
    const st = load(); tickers = [...new Set([...Object.keys(st.open), ...found])]; discoveredAt = now();
  }
  const order = async o => { let r; for (let i = 0; i < 3; i++) { try { r = await trader.order(o); break; } catch (e) { if (e.status !== 429 && !/rate limit/i.test(e.message) || i === 2) throw e; await sleep(1200); } } return r; };

  async function step() {
    const R = trader.rules(); if (!R.swing) return 'off';
    if (!tickers.length || now() - discoveredAt > O.discoverMs) await discover();
    if (!tickers.length) return 'none';
    const st = load(), t = now();
    let markets = []; try { markets = (await kalshi(`/markets?tickers=${tickers.join(',')}`)).markets ?? []; } catch { return 'read-failed'; }
    const cands = [];
    for (const m of markets) {
      const series = m.ticker.split('-')[0], prod = SPOT[series]; if (!CHEAP_SERIES.includes(series)) continue;
      const closeMs = Date.parse(m.close_time ?? ''), left = closeMs - t, yb = num(m.yes_bid_dollars), ya = num(m.yes_ask_dollars), nb = num(m.no_bid_dollars), na = num(m.no_ask_dollars);
      const pos = st.open[m.ticker];
      if (yb !== null && ya !== null && ya > 0) { const P = paths.get(m.ticker) ?? [], ml = Math.round(left / 6000) / 10; if (!P.length || P.at(-1)[0] - ml >= 1) { P.push([ml, Math.round(yb * 100), Math.round(ya * 100)]); paths.set(m.ticker, P.slice(-31)); } }
      if ([yb, ya, nb, na].some(x => x === null) || m.status !== 'active') {
        if (pos && m.status && m.status !== 'active') {
          if (m.result === 'yes' || m.result === 'no') { const v = m.result === pos.side ? 1 : 0, cents = (v - pos.entry - fee(pos.entry)) * 100;
            record(st, pos, m.ticker, cents, 'settled'); st.stats.trades++; st.stats.pnl = Math.round((st.stats.pnl + pos.count * cents / 100) * 100) / 100; delete st.open[m.ticker]; }
          else if (t - pos.at > 3 * 3600_000) delete st.open[m.ticker]; // result never arrived; stop tracking
        }
        continue;
      }
      if (pos?.mode === 'cheap') { // trailing profit lock on gains + close-soon coin-flip take + 5¢ loss protector
        const bid = pos.side === 'yes' ? yb : nb;
        if (bid > 0) {
          const prevPeak = pos.peakBid ?? pos.entry;
          if (bid > prevPeak) pos.peakBid = bid;
          const peak = pos.peakBid ?? pos.entry, rtFee = fee(pos.entry) + fee(bid), gain = peak - pos.entry;
          const netProfit = bid - pos.entry - rtFee;
          const minLock = pos.entry + rtFee + 0.02;
          const trail = Math.max(minLock, peak - Math.max(O.trailDrop, gain * O.trailFrac));
          let exitKind = null;
          if (gain >= O.trailStart && netProfit > 0 && bid <= trail + 1e-9) exitKind = 'trail';
          else if (left <= O.exitBeforeCloseMs && netProfit >= 0.05 && bid <= 0.68) exitKind = 'take';
          else if (bid <= pos.entry - O.cheapStop && left > 30_000) exitKind = 'stop';
          if (exitKind) {
            try {
              const r = await order({ action: 'sell', outcome: pos.side, ticker: m.ticker, count: pos.count, price: bid, confirm: true, owner: true, by: 'swing' });
              const sold = Number(r?.filled ?? 0);
              if (r?.sent && sold > 0) {
                const cents = (bid - pos.entry - rtFee) * 100, pnl = sold * cents / 100;
                record(st, pos, m.ticker, cents, exitKind);
                st.stats.trades++; st.stats.pnl = Math.round((st.stats.pnl + pnl) * 100) / 100;
                const label = exitKind === 'trail' ? `Cheap-side profit lock (peak ${c(peak)}¢)` : exitKind === 'take' ? 'Cheap-side close-soon take' : 'Cheap-side stop';
                await post(`🎯 ${label}: ${sold} ${pos.side.toUpperCase()} ${coinOf(m.ticker)} @ ${c(bid)}¢ (in ${c(pos.entry)}¢, ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)})`);
                if (sold >= pos.count - 0.005) { delete st.open[m.ticker]; st.cooldown[m.ticker] = t; } else pos.count = Math.round((pos.count - sold) * 100) / 100;
              }
              else if ((r?.blocked ?? []).some(b => /cannot sell|you hold 0/.test(b))) delete st.open[m.ticker];
            } catch (e) { st.lastError = { at: new Date(t).toISOString(), ticker: m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; }
          }
        }
        continue;
      }
      const R1 = trader.rules(), maxAsk = num(R1.swingMaxAsk) ?? O.maxAsk;
      if (!pos && R1.swingCheap !== false && left > 30_000 && left <= O.cheapMaxLeft * 60_000 && t - (st.cooldown[m.ticker] ?? 0) >= O.cooldownMs && !(st.lost ?? {})[m.ticker]) {
        const minute = Math.ceil(left / 60_000), coin = coinOf(m.ticker);
        for (const [side, ask] of [['yes', ya], ['no', na]]) {
          if (ask < O.cheapMin || ask > Math.min(O.cheapMax, maxAsk)) continue;
          // History check: the live store (backfill + recorder) once it has 20+ similar crypto markets, else the backtest priors.
          let sc = cheapScore(coin, minute, st.history ?? []);
          try { const w = worth({ ticker: m.ticker, side, ask, minutesLeft: left / 60_000, pathSoFar: paths.get(m.ticker) ?? [], home }); if (w.n[2] >= 20) sc = { score: w.cents, prior: w.cents, own: w.n[2], shape: w.shape }; } catch {}
          if (sc.score >= O.cheapMinScore) cands.push({ mode: 'cheap', m, series, side, ask, fair: null, edge: sc.score / 100, left, minute, sc });
        }
      }
      if (!SPOT[series]) continue;
      let pUp = null;
      if (prod && (pos || left <= O.enterMaxLeft * 60_000)) try { const [spot, open, sig] = await Promise.all([spotNow(prod), openPrice(prod, closeMs - 15 * 60_000), sigma(prod)]); pUp = fairUp({ spot, open, sigmaPerMin: sig, minutesLeft: left / 60_000 }); } catch {}
      if (pos) { // manage
        const bid = pos.side === 'yes' ? yb : nb, fair = pUp === null ? null : pos.side === 'yes' ? pUp : 1 - pUp;
        if (bid > 0 && bid > (pos.peakBid ?? pos.entry)) pos.peakBid = bid;
        // One decision for gains and losses (backtest fv3.py): hold value = fair − λ·fair·(1−fair) (no fee at settlement, penalised
        // while the outcome is still uncertain); sell value = bid − fee. Sell only when selling is worth more. So: 80¢ gets taken when
        // the coin says ~80% or less, a 90%+ winner rides to $1, and a fading loser is cut while its bid is still worth something.
        // Also protect solid gains with a trailing floor when a winner fades and is no longer a near-certainty.
        let why = null;
        const R0 = trader.rules(), lam = Number.isFinite(Number(R0.swingRisk)) ? Number(R0.swingRisk) : O.risk;
        const peak = pos.peakBid ?? pos.entry, rtFee = fee(pos.entry) + fee(bid), peakGain = peak - pos.entry;
        const trail = Math.max(pos.entry + rtFee + 0.02, peak - Math.max(O.trailDrop, peakGain * O.trailFrac));
        if (fair !== null) {
          const hold = fair - lam * fair * (1 - fair), sellV = bid - fee(bid);
          const isProfit = bid > pos.entry + rtFee;
          const fairDrop = (pos.fairAtEntry ?? pos.entry) - fair;
          if (bid > 0 && sellV >= hold && (isProfit || fairDrop >= O.minFairDrop)) {
            why = isProfit ? `take: ${c(bid)}¢ beats holding (worth ~${c(hold)}¢)` : `protector: ${c(bid)}¢ now beats a likely loss (fair dropped ${c(fairDrop)}¢ to ~${c(fair)}¢, hold ~${c(hold)}¢)`;
          } else if (bid > 0 && isProfit && peakGain >= O.trailStart && fair < 0.85 && bid <= trail + 1e-9) {
            why = `profit lock: ${c(bid)}¢ faded from ${c(peak)}¢ peak (fair ~${c(fair)}¢)`;
          }
        } else if (left <= O.exitBeforeCloseMs && bid >= O.salvageMinBid) why = 'closing (no live price)';
        if (!why || bid <= 0) continue;
        try {
          const r = await order({ action: 'sell', outcome: pos.side, ticker: m.ticker, count: pos.count, price: bid, confirm: true, owner: true, by: 'swing' });
          if (r?.sent) {
            const sold = Number(r.filled ?? 0), pnl = Math.round(sold * (bid - pos.entry - fee(pos.entry) - fee(bid)) * 100) / 100;
            if (sold > 0) { record(st, pos, m.ticker, (bid - pos.entry - fee(pos.entry) - fee(bid)) * 100, 'sell'); st.stats.trades++; st.stats.pnl = Math.round((st.stats.pnl + pnl) * 100) / 100;
              await post(`🎢 Fair-value sell (${why}): ${sold} ${pos.side.toUpperCase()} ${series.replace(/^KX|15M$/g, '')} @ ${c(bid)}¢ (in ${c(pos.entry)}¢, fair ${fair === null ? '?' : c(fair) + '¢'}, ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} after fees)`); }
            if (sold >= pos.count - 0.005) { delete st.open[m.ticker]; st.cooldown[m.ticker] = t; } else pos.count = Math.round((pos.count - sold) * 100) / 100;
          } else if ((r?.blocked ?? []).some(b => /cannot sell|you hold 0/.test(b))) delete st.open[m.ticker];
        } catch (e) { st.lastError = { at: new Date(t).toISOString(), ticker: m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; }
        continue;
      }
      if (pUp === null || left < O.enterMinLeft * 60_000 || left > O.enterMaxLeft * 60_000 || t - (st.cooldown[m.ticker] ?? 0) < O.cooldownMs) continue;
      for (const [side, ask, fair] of [['yes', ya, pUp], ['no', na, 1 - pUp]]) {
        const edge = fair - ask - fee(ask);
        if (ask >= O.minAsk && ask <= maxAsk && edge >= O.minEdge) cands.push({ mode: 'fair', m, series, side, ask, fair, edge, left });
      }
    }
    // Intelligent supervisor check-off: after a loss streak (or periodic check while active), ask Antigravity before opening new swings.
    const sup = (st.supervisor ??= { pauseUntil: 0, checkedLen: 0, checkedAt: 0 });
    const hist = st.history ?? [];
    if (supervisor && !supBusy && hist.length > sup.checkedLen) {
      let streak = 0;
      for (let i = hist.length - 1; i >= sup.checkedLen; i--) { if (hist[i].cents < 0) streak++; else break; }
      const streakHit = streak >= O.supervisorLossStreak;
      const periodicHit = sup.checkedAt > 0 && t - sup.checkedAt >= O.supervisorEveryMs;
      if (streakHit || periodicHit) {
        supBusy = true;
        const reason = streakHit ? `${streak} consecutive losing swing exits` : 'periodic 30m swing check-in';
        try {
          const res = await supervisor({ open: st.open, recent: hist.slice(-10), stats: st.stats, reason });
          sup.checkedLen = hist.length;
          sup.checkedAt = now();
          sup.lastVerdict = { at: new Date(sup.checkedAt).toISOString(), action: res?.action ?? 'continue', mins: res?.mins ?? 0, note: res?.note ?? '' };
          if (res?.action === 'pause') sup.pauseUntil = sup.checkedAt + Math.max(10, Number(res.mins) || 30) * 60_000;
          else sup.pauseUntil = 0;
          save(st);
        } catch {} finally { supBusy = false; }
      }
    }
    const paused = (sup.pauseUntil ?? 0) > now();
    cands.sort((a, b) => b.edge - a.edge);
    let bought = 0;
    for (const k of paused ? [] : cands) {
      if (bought >= O.buysPerStep || Object.keys(st.open).length >= O.maxOpen || st.open[k.m.ticker]) continue;
      const way = k.side === 'yes' ? 'up' : 'down';
      if (Object.values(st.open).filter(p => (p.side === 'yes' ? 'up' : 'down') === way).length >= O.sameWayMax) continue; // coins move together
      const R2 = trader.rules(); let dep; try { dep = await trader.deployed(); } catch { break; }
      // Size by risk: fair-value buys bet half-Kelly ((fair − ask − fee) ÷ (1 − ask) ÷ 2), capped at swingTradePct; cheap-side buys a flat
      // swingCheapPct (4%) until our own bets give a reliable win rate.
      const capPct = Number(R2.swingTradePct) || O.perTradePct;
      const pct = k.mode === 'cheap' ? (num(R2.swingCheapPct) ?? O.cheapPct) : Math.min(capPct, 100 * k.edge / (1 - k.ask) / 2);
      const per = dep.valueUSD * pct / 100, room = dep.valueUSD * (Number(R2.maxTotalPct) || 40) / 100 - dep.inPlayUSD;
      const budget = Math.min(per, room); if (budget < per * O.minTradeFrac) break;
      const count = Math.floor(budget / (k.ask + fee(k.ask) + 0.005) * 100) / 100; if (count < 1) break;
      const coin = k.series.replace(/^KX|15M$/g, ''), t2 = now();
      const why = k.mode === 'cheap' ? `Cheap-side ${coin}: ${k.side.toUpperCase()} at ${c(k.ask)}c with ${k.minute} min left; this coin/minute slot is worth ${k.sc.score}c per contract in history (${k.sc.own} similar)` : `Fair-value ${coin}: ${k.side.toUpperCase()} asks ${c(k.ask)}c but the live ${coin} price puts it at ${c(k.fair)}c (${Math.round(k.edge * 100)}c edge after fee); ${Math.round(k.left / 60000)} min left`;
      try {
        await sleep(1200); // Kalshi allows ~1 balance read per second and deployed() just used it
        const r = await order({ action: 'buy', outcome: k.side, ticker: k.m.ticker, count, price: k.ask, confirm: true, owner: true, by: 'swing', prob: k.mode === 'cheap' ? Math.min(0.99, k.ask + fee(k.ask) + k.edge) : Math.min(0.99, k.fair), why });
        if (r?.sent && Number(r.filled) > 0) {
          const fillAvgYes = num(r.avgYesFillPrice);
          const actualEntry = fillAvgYes !== null ? (k.side === 'yes' ? fillAvgYes : Math.round((1 - fillAvgYes) * 10000) / 10000) : k.ask;
          bought++; st.open[k.m.ticker] = { mode: k.mode, minute: k.minute ?? Math.ceil(k.left / 60_000), side: k.side, count: Number(r.filled), entry: actualEntry, peakBid: actualEntry, fairAtEntry: k.fair, at: t2 }; save(st);
          if (k.mode === 'cheap') await post(`🎯 Cheap-side buy: ${r.filled} ${k.side.toUpperCase()} ${coin} @ ${c(actualEntry)}¢ ($${(Number(r.filled) * actualEntry).toFixed(2)}), ${k.minute} min left, slot worth ${k.sc.score}¢`);
          else await post(`🎢 Fair-value buy: ${r.filled} ${k.side.toUpperCase()} ${coin} @ ${c(actualEntry)}¢ ($${(Number(r.filled) * actualEntry).toFixed(2)}) — fair ${c(k.fair)}¢, ${Math.round(k.edge * 100)}¢ edge`); }
        else st.cooldown[k.m.ticker] = t2;
      } catch (e) { st.lastError = { at: new Date(t2).toISOString(), ticker: k.m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; st.cooldown[k.m.ticker] = t2; }
    }
    for (const k of Object.keys(st.cooldown)) if (t - st.cooldown[k] > 3600_000) delete st.cooldown[k];
    for (const k of paths.keys()) if (!tickers.includes(k)) paths.delete(k);
    save(st); return 'ok';
  }
  async function loop() { if (stopped) return; if (!busy) { busy = true; try { await step(); } catch {} finally { busy = false; } } timer = setTimer(loop, O.pollMs); }
  return { start() { if (!stopped) return; stopped = false; timer = setTimer(loop, 5_000); }, stop() { stopped = true; if (timer) clearTimeout(timer); }, step, state: load };
}
