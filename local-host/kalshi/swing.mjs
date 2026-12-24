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
// Fair-swing strategy (owner, 2026-12-23: "capture swings, more greens than reds, AI checks every 15 min"): rules.swingExit = 'fair'
// sells as soon as the bid catches up to the live-coin fair value (or with 1 min left), no stop; rules.swingMinAsk/swingMaxAsk set the
// band (0.50–0.85), rules.swingEnterMin/Max the window for every coin (5–14 min left), rules.swingCoins the coins. Backtest on 1,445
// markets Dec 21–23 (1-min fill delay, split halves): +7.8¢/+7.9¢ per contract, 59%/58% of trades green. Price-only swings lost.
import { blockedPrefix } from './blocked.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { worth } from './history.mjs';

export const SWING_SERIES = ['KXBTC15M', 'KXETH15M', 'KXSOL15M', 'KXXRP15M', 'KXDOGE15M', 'KXHYPE15M', 'KXBNB15M'];
export const CHEAP_SERIES = ['KXBTC15M', 'KXETH15M', 'KXSOL15M', 'KXXRP15M', 'KXDOGE15M', 'KXHYPE15M', 'KXBNB15M'];
const MAJOR_SERIES = new Set(['KXBTC15M', 'KXETH15M']);
const MAJOR_COINS = new Set(['BTC', 'ETH']);
const PRIOR = (() => { try { return JSON.parse(fs.readFileSync(new URL('./cheap-prior.json', import.meta.url), 'utf8')).coins ?? {}; } catch { return {}; } })();
const coinOf = ticker => ticker.split('-')[0].replace(/^KX|15M$/g, '');
const SPOT = {
  KXBTC15M: 'BTC-USD', KXETH15M: 'ETH-USD',
  KXSOL15M: 'SOL-USD', KXXRP15M: 'XRP-USD', KXDOGE15M: 'DOGE-USD', KXHYPE15M: 'HYPE-USD', KXBNB15M: 'BNB-USD',
};
export const SWING_DEFAULTS = Object.freeze({
  pollMs: 1_000, discoverMs: 30_000,
  minEdge: 0.05,                       // backtest: ≥5¢ under fair (after fee) → +6¢/contract with a 1-min delay; positive in both halves
  enterMinLeft: 3, enterMaxLeft: 13,   // BTC/ETH fair-value entry window (minutes left)
  smallEnterMinLeft: 1.5, smallEnterMaxLeft: 6, // small coins: late-only entries (7–13m lost every minute in backtest; 2–6m paid +8..+45¢)
  smallCheapMaxLeft: 6, smallFairPct: 8,        // small coins never buy cheap-side early (>6m); cap fair-value size on thinner alt books
  minAsk: 0.15, maxAsk: 0.45,         // owner: never buy the 70%ers (rules.swingMaxAsk overrides)
  maxBuyDrift: 0.03,                  // abort buy if fresh single-market ask drifted >3¢ from batch quote (kills crashing-knife fills)
  cheapMin: 0.25, cheapMax: 0.35, cheapStop: 0.05, cheapPct: 4, cheapMinScore: 1, cheapMaxLeft: 13, // score in ¢/contract
  trailStart: 0.10, trailDrop: 0.07, trailFrac: 0.35, // trailing profit lock once a position gains >=10¢ above entry
  priorShrink: 10, priorWeight: 20,   // cell → all-coin minute average; backtest counts as 20 of our own bets
  risk: 0.7,                           // λ in the hold/sell rule; backtest: 0.7 → +4.1¢/trade, 19% end near 0 (1.0 → +3.3¢, 10%); rules.swingRisk overrides
  minFairDrop: 0.12,                   // protector only cuts a fair-value loser after fair actually drops >=12¢ below entry fair (prevents instant 2-sec self-dump)
  minHoldMs: 20_000,                   // avoid 2-second penny flips right after entry unless bid reaches fair or +6¢ net
  minTakeProfit: 0.04,                 // fair-value profit-take must net ≥4¢/contract after fees (or bid ≥ fair − fee)
  minQuickTake: 0.06,                  // profit-take inside minHoldMs requires ≥6¢ net (or bid ≥ fair − fee)
  sellRetryMs: 4_000,                  // backoff after an unfilled IOC sell (kills 1s stale-bid sell loops)
  maxSellFails: 4,                     // after 4 consecutive zero-fill sells, pause retries 15s
  urgentSlip: 0.01,                    // step 1¢ below fresh bid when retrying urgent stop/protector exits
  supervisorLossStreak: 2,             // consecutive losing exits trigger an AI supervisor check-in
  supervisorEveryMs: 15 * 60_000,      // periodic AI check-in while actively trading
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
  const m = String(minute), cell = prior[coin]?.[m] ?? [0, 0], isSmall = !MAJOR_COINS.has(coin);
  let N = 0, S = 0;
  for (const [k, c] of Object.entries(prior)) {
    if (isSmall && MAJOR_COINS.has(k)) continue; // small coins pool with small coins so BTC/ETH late losses don't suppress alts
    const [n, a] = c[m] ?? [0, 0]; N += n; S += n * a;
  }
  const own = history.filter(h => h.mode === 'cheap' && h.coin === coin && h.minute === minute);
  if (N < 4 && own.length < 5) return { score: 0, prior: 0, own: own.length }; // too little history in this minute to judge: closed
  const pooled = N ? S / (N + shrink) : 0, est = (cell[0] * cell[1] + shrink * pooled) / (cell[0] + shrink);
  const w = Math.min(weight, cell[0] + shrink); // a thin backtest cell carries less weight against live results
  const score = (w * est + own.reduce((a, h) => a + h.cents, 0)) / (w + own.length);
  return { score: Math.round(score * 10) / 10, prior: Math.round(est * 10) / 10, own: own.length };
}

const num = v => v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const c = x => Math.round(x * 100);
const CAL_N = 20, CAL_MIN = 12;
// swingMinEdge (owner's wide swing, Dec 24): rule overrides the tuned minimum edge; 2–15¢.
const edgeMin = (R, T) => { const e = num(R?.swingMinEdge); return e !== null ? Math.min(0.15, Math.max(0.02, e)) : T.minEdge; }; // prediction check: last 20 settled picks, needs 12+

export function createSwing({ trader, dataDir, home = homedir(), post = async () => {}, supervisor = null, fetchImpl = fetch, now = () => Date.now(), opts = {}, sleep = ms => new Promise(r => setTimeout(r, ms)),
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; } } = {}) {
  const O = { ...SWING_DEFAULTS, ...opts }, FILE = path.join(dataDir, 'kalshi-swing.json'), TUNING_FILE = path.join(dataDir, 'kalshi-swing-tuning.json');
  let tickers = [], discoveredAt = 0, timer = null, stopped = true, busy = false, supBusy = false;
  let tuningCache = { mtime: 0, data: {} };
  const paths = new Map(); // ticker -> [[minutesLeft, bid¢, ask¢]] once a minute, for the swing-shape part of the history check
  const opens = new Map(), vols = new Map(); // product:openMs -> open price; product -> { at, sigma }
  const load = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { open: {}, cooldown: {}, entered: {}, stats: { trades: 0, pnl: 0 }, history: [] }; } };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const loadTuning = (t) => {
    try {
      const s = fs.statSync(TUNING_FILE);
      if (s.mtimeMs !== tuningCache.mtime) tuningCache = { mtime: s.mtimeMs, data: JSON.parse(fs.readFileSync(TUNING_FILE, 'utf8')) ?? {} };
    } catch { tuningCache = { mtime: 0, data: {} }; }
    const d = tuningCache.data ?? {};
    return {
      minEdge: num(d.minEdge) !== null ? clamp(num(d.minEdge), 0.05, 0.09) : O.minEdge,
      smallEnterMaxLeft: num(d.smallEnterMaxLeft) !== null ? clamp(num(d.smallEnterMaxLeft), 4, 6) : O.smallEnterMaxLeft,
      smallCheapMaxLeft: num(d.smallCheapMaxLeft) !== null ? clamp(num(d.smallCheapMaxLeft), 4, 6) : O.smallCheapMaxLeft,
      maxBuyDrift: num(d.maxBuyDrift) !== null ? clamp(num(d.maxBuyDrift), 0.02, 0.03) : O.maxBuyDrift,
      sellRetryMs: num(d.sellRetryMs) !== null ? clamp(num(d.sellRetryMs), 4_000, 8_000) : O.sellRetryMs,
      urgentSlip: num(d.urgentSlip) !== null ? clamp(num(d.urgentSlip), 0.01, 0.02) : O.urgentSlip,
      smallFairDisabled: (num(d.smallFairDisableUntil) ?? 0) > t,
      skipCoins: d.skipCoins && typeof d.skipCoins === 'object' ? d.skipCoins : {},
    };
  };
  const record = (st, pos, ticker, cents, how) => { // one finished bet → history (feeds cheapScore); capped at 2000
    (st.history ??= []).push({ at: new Date(now()).toISOString(), ticker, coin: coinOf(ticker), mode: pos.mode ?? 'fair', minute: pos.minute ?? null, entry: pos.entry, cents: Math.round(cents * 10) / 10, how });
    if (st.history.length > 2000) st.history.splice(0, st.history.length - 2000);
    // Cool-off after a real loss (owner Dec 24: no losses in a row): pretend trades only for swingLossPauseMin, doubled after 2 in a row.
    if (cents < 0) { const m = num(trader.rules().swingLossPauseMin), h = st.history, two = h.length >= 2 && h[h.length - 2].cents < 0;
      if (m) st.lossPauseUntil = now() + m * (two ? 2 : 1) * 60_000; }
  };
  const save = st => {
    fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(st), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE);
    const own = swingOwnedFile(home); fs.mkdirSync(path.dirname(own), { recursive: true }); fs.writeFileSync(own + '.tmp', JSON.stringify({ tickers: Object.keys(st.open) }), { mode: 0o600 }); fs.renameSync(own + '.tmp', own);
  };
  const kalshi = async u => (await fetchImpl('https://api.elections.kalshi.com/trade-api/v2' + u, { signal: AbortSignal.timeout(8_000) })).json();
  const coinbase = async u => (await fetchImpl('https://api.exchange.coinbase.com' + u, { signal: AbortSignal.timeout(8_000), headers: { 'User-Agent': 'desktop-kalshi' } })).json();
  const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

  async function spotNow(prod) { const d = await coinbase(`/products/${prod}/ticker`); return num(d.price); }
  // Fair swing (Dec 23 live: 5 of 7 red buying 1-second blips): price from the coin's last-60s average, like the 1-minute test data.
  const spotSeen = new Map();
  async function spotSmooth(prod) {
    const v = await spotNow(prod), t = now(), a = (spotSeen.get(prod) ?? []).filter(([at]) => t - at <= 60_000);
    if (v > 0) a.push([t, v]); spotSeen.set(prod, a);
    return a.length ? a.reduce((x, [, p]) => x + p, 0) / a.length : v;
  }
  // Kalshi's own line (floor_strike, its 60-second average) is used when the market gives it: the Coinbase minute close was $22–39 off
  // on BTC (Dec 23), flipping which side looked cheap. openPrice is only the fallback.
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
  // Account total after a finished bet (owner Dec 24): cash + positions, so result alerts show where the account stands.
  const acctNote = async () => { try { await sleep(1200); const d = await trader.deployed?.(); return Number.isFinite(d?.valueUSD) ? ` · account $${d.valueUSD.toFixed(2)}` : ''; } catch { return ''; } };
  const order = async o => { let r; for (let i = 0; i < 3; i++) { try { r = await trader.order(o); break; } catch (e) { if (e.status !== 429 && !/rate limit/i.test(e.message) || i === 2) throw e; await sleep(1200); } } return r; };
  // Single-market live quote: batch /markets?tickers=... lags ~10-15s on Kalshi and caused crashing-knife buys & runaway sell loops.
  async function freshQuote(ticker, fallback) {
    try {
      const m = typeof trader.market === 'function' ? await trader.market({ ticker }) : (await kalshi(`/markets/${ticker}`))?.market;
      if (m && typeof m === 'object' && m.status) return m;
    } catch {}
    return fallback;
  }
  const fillSidePrice = (r, side, fallback) => {
    const avgYes = num(r?.avgYesFillPrice);
    return avgYes !== null ? (side === 'yes' ? avgYes : Math.round((1 - avgYes) * 10000) / 10000) : fallback;
  };
  const paperClose = (st, tk, pp, exitPx, t, how) => {
    const cents = Math.round((exitPx - pp.entry - fee(pp.entry) - (how === 'paper' ? fee(exitPx) : 0)) * 1000) / 10;
    (st.paperHist ??= []).push({ at: new Date(t).toISOString(), coin: coinOf(tk), ticker: tk, mode: 'paper', minute: pp.minute, entry: pp.entry, cents, how });
    st.paperHist = st.paperHist.slice(-300); delete st.paper[tk];
  };
  const sellBackoffActive = (pos, t, retryMs = O.sellRetryMs) => {
    if (!pos?.lastSellFailAt) return false;
    const wait = (pos.sellFails ?? 0) >= O.maxSellFails ? 15_000 : retryMs;
    return t - pos.lastSellFailAt < wait;
  };

  async function step() {
    const R = trader.rules(); if (!R.swing) return 'off';
    if (!tickers.length || now() - discoveredAt > O.discoverMs) await discover();
    if (!tickers.length) return 'none';
    const st = load(), t = now(), T = loadTuning(t);
    st.entered ??= {};
    let markets = []; try { markets = (await kalshi(`/markets?tickers=${tickers.join(',')}`)).markets ?? []; } catch { return 'read-failed'; }
    // Prediction check (owner Dec 24: "how do we know it's not hallucinating now"): every buy, real or pretend, records what the bot
    // said its side's chance was; after the close we read Kalshi's result. If its picks come true well less often than Kalshi's own
    // price implied, the model is wrong (like the Dec 23 line bug), so real buys stop and only pretend trades run until it recovers.
    st.calib ??= []; { let n = 0; for (const e of st.calib) if (e.won == null && t > e.close + 90_000 && n++ < 3) try { const mk = (await kalshi('/markets/' + e.tk)).market; if (mk?.result === 'yes' || mk?.result === 'no') e.won = mk.result === e.side; } catch {} }
    st.calib = st.calib.slice(-300);
    { const done = st.calib.filter(e => e.v === 2 && e.won != null).slice(-CAL_N), n = done.length;
      const hit = n ? done.filter(e => e.won).length / n : null, said = n ? done.reduce((a, e) => a + e.prob, 0) / n : null, price = n ? done.reduce((a, e) => a + e.price, 0) / n : null;
      const bad = n >= CAL_MIN && hit < price - 0.05;
      if (bad !== !!st.calibBad) { st.calibBad = bad; await post(bad ? `🧭 Prediction check: the last ${n} picks were said to win ${Math.round(said * 100)}% but won ${Math.round(hit * 100)}% (Kalshi priced them ${Math.round(price * 100)}¢). Real buys stop; pretend trades keep checking.` : `🧭 Prediction check: picks are coming true again (${Math.round(hit * 100)}% vs ${Math.round(price * 100)}¢). Real buys back on.`).catch?.(() => {}); }
      st.calibStats = { n, said, hit, price }; }
    const cands = [];
    for (const m of markets) {
      const series = m.ticker.split('-')[0], prod = SPOT[series]; if (!CHEAP_SERIES.includes(series)) continue;
      { const only = trader.rules().swingCoins; if (Array.isArray(only) && only.length && !only.includes(coinOf(m.ticker)) && !st.open[m.ticker]) continue; }
      const closeMs = Date.parse(m.close_time ?? ''), left = closeMs - t, yb = num(m.yes_bid_dollars), ya = num(m.yes_ask_dollars), nb = num(m.no_bid_dollars), na = num(m.no_ask_dollars);
      const pos = st.open[m.ticker];
      if (yb !== null && ya !== null && ya > 0) { const P = paths.get(m.ticker) ?? [], ml = Math.round(left / 6000) / 10; if (!P.length || P.at(-1)[0] - ml >= 1) { P.push([ml, Math.round(yb * 100), Math.round(ya * 100)]); paths.set(m.ticker, P.slice(-31)); } }
      if ([yb, ya, nb, na].some(x => x === null) || m.status !== 'active') {
        { const pp = st.paper?.[m.ticker]; if (pp && (m.result === 'yes' || m.result === 'no')) { paperClose(st, m.ticker, pp, m.result === pp.side ? 1 : 0, t, 'paper-settled'); } }
        if (pos && m.status && m.status !== 'active') {
          if (m.result === 'yes' || m.result === 'no') { const v = m.result === pos.side ? 1 : 0, cents = (v - pos.entry - fee(pos.entry)) * 100;
            record(st, pos, m.ticker, cents, 'settled'); st.stats.trades++; st.stats.pnl = Math.round((st.stats.pnl + pos.count * cents / 100) * 100) / 100; delete st.open[m.ticker]; 
            await post(`🎢 Fair-value settled (${v ? 'won' : 'lost'}): ${pos.count} ${pos.side.toUpperCase()} ${coinOf(m.ticker)} @ ${v * 100}¢ (in ${c(pos.entry)}¢, ${cents >= 0 ? '+' : '-'}$${Math.abs(pos.count * cents / 100).toFixed(2)} after fees)${await acctNote()}`).catch?.(() => {}); }
          else if (t - pos.at > 3 * 3600_000) delete st.open[m.ticker]; // result never arrived; stop tracking
        }
        continue;
      }
      if (pos?.mode === 'cheap') { // trailing profit lock on gains + close-soon coin-flip take + 5¢ loss protector
        const bid0 = pos.side === 'yes' ? yb : nb;
        if (bid0 > 0 && !sellBackoffActive(pos, t, T.sellRetryMs)) {
          const prevPeak = pos.peakBid ?? pos.entry;
          if (bid0 > prevPeak) pos.peakBid = bid0;
          const evalCheap = (b) => {
            const pk = Math.max(pos.peakBid ?? pos.entry, b), rf = fee(pos.entry) + fee(b), gn = pk - pos.entry;
            const np = b - pos.entry - rf, ml = pos.entry + rf + 0.02, tr = Math.max(ml, pk - Math.max(O.trailDrop, gn * O.trailFrac));
            if (gn >= O.trailStart && np > 0 && b <= tr + 1e-9) return { exitKind: 'trail', peak: pk, rtFee: rf };
            if (left <= O.exitBeforeCloseMs && np >= 0.05 && b <= 0.68) return { exitKind: 'take', peak: pk, rtFee: rf };
            if (b <= pos.entry - O.cheapStop && left > 30_000) return { exitKind: 'stop', peak: pk, rtFee: rf };
            return null;
          };
          if (evalCheap(bid0)) {
            const fm = await freshQuote(m.ticker, m);
            if (fm.status && fm.status !== 'active') continue;
            const bid = num(pos.side === 'yes' ? fm.yes_bid_dollars : fm.no_bid_dollars);
            const ev = bid > 0 ? evalCheap(bid) : null;
            if (ev) {
              if (bid > (pos.peakBid ?? pos.entry)) pos.peakBid = bid;
              const sellPx = ev.exitKind === 'stop' && (pos.sellFails ?? 0) > 0 && bid >= 0.02
                ? Math.max(0.01, Math.round((bid - T.urgentSlip) * 100) / 100) : bid;
              try {
                const r = await order({ action: 'sell', outcome: pos.side, ticker: m.ticker, count: pos.count, price: sellPx, confirm: true, owner: true, by: 'swing' });
                const sold = Number(r?.filled ?? 0);
                if (r?.sent && sold > 0) {
                  pos.sellFails = 0; pos.lastSellFailAt = 0;
                  const execBid = fillSidePrice(r, pos.side, sellPx);
                  const cents = (execBid - pos.entry - fee(pos.entry) - fee(execBid)) * 100, pnl = sold * cents / 100;
                  record(st, pos, m.ticker, cents, ev.exitKind);
                  st.stats.trades++; st.stats.pnl = Math.round((st.stats.pnl + pnl) * 100) / 100;
                  const label = ev.exitKind === 'trail' ? `Cheap-side profit lock (peak ${c(ev.peak)}¢)` : ev.exitKind === 'take' ? 'Cheap-side close-soon take' : 'Cheap-side stop';
                  await post(`🎯 ${label}: ${sold} ${pos.side.toUpperCase()} ${coinOf(m.ticker)} @ ${c(execBid)}¢ (in ${c(pos.entry)}¢, ${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)})`);
                  if (sold >= pos.count - 0.005) { delete st.open[m.ticker]; st.cooldown[m.ticker] = t; st.entered[m.ticker] = t; } else pos.count = Math.round((pos.count - sold) * 100) / 100;
                } else if (r?.sent && sold === 0) {
                  pos.sellFails = (pos.sellFails ?? 0) + 1; pos.lastSellFailAt = t;
                } else if ((r?.blocked ?? []).some(b => /cannot sell|you hold 0/.test(b))) delete st.open[m.ticker];
              } catch (e) { st.lastError = { at: new Date(t).toISOString(), ticker: m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; pos.sellFails = (pos.sellFails ?? 0) + 1; pos.lastSellFailAt = t; }
            }
          }
        }
        continue;
      }
      const R1 = trader.rules(), maxAsk = num(R1.swingMaxAsk) ?? O.maxAsk, isMajor = MAJOR_SERIES.has(series);
      const coin = coinOf(m.ticker), coinSkipped = (num(T.skipCoins[coin]) ?? 0) > t || !!blockedPrefix(m.ticker);
      const cheapMaxLeft = isMajor ? O.cheapMaxLeft : T.smallCheapMaxLeft;
      if (!pos && !coinSkipped && !st.entered[m.ticker] && R1.swingCheap !== false && left > 30_000 && left <= cheapMaxLeft * 60_000 && t - (st.cooldown[m.ticker] ?? 0) >= O.cooldownMs && !(st.lost ?? {})[m.ticker]) {
        const minute = Math.ceil(left / 60_000);
        for (const [side, ask] of [['yes', ya], ['no', na]]) {
          if (ask < O.cheapMin || ask > Math.min(O.cheapMax, maxAsk)) continue;
          // History check: the live store (backfill + recorder) once it has 20+ similar crypto markets, else the backtest priors.
          let sc = cheapScore(coin, minute, st.history ?? []);
          try { const w = worth({ ticker: m.ticker, side, ask, minutesLeft: left / 60_000, pathSoFar: paths.get(m.ticker) ?? [], home }); if (w.n[2] >= 20) sc = { score: w.cents, prior: w.cents, own: w.n[2], shape: w.shape }; } catch {}
          if (sc.score >= O.cheapMinScore) cands.push({ mode: 'cheap', m, series, side, ask, fair: null, edge: sc.score / 100, left, minute, sc });
        }
      }
      if (!SPOT[series]) continue;
      const enterMinLeft = num(R1.swingEnterMin) ?? (isMajor ? O.enterMinLeft : O.smallEnterMinLeft);
      const enterMaxLeft = num(R1.swingEnterMax) ?? (isMajor ? O.enterMaxLeft : T.smallEnterMaxLeft);
      let pUp = null;
      if (prod && (pos || st.paper?.[m.ticker] || (!coinSkipped && (isMajor || !T.smallFairDisabled) && left <= enterMaxLeft * 60_000))) try { const [spot, open, sig] = await Promise.all([(R1.swingExit === 'fair' ? spotSmooth : spotNow)(prod), (Number(m.floor_strike) > 0 ? Number(m.floor_strike) : openPrice(prod, closeMs - 15 * 60_000)), sigma(prod)]); pUp = fairUp({ spot, open, sigmaPerMin: sig, minutesLeft: left / 60_000 }); } catch {}
      { const pp = st.paper?.[m.ticker]; // pretend trade while paused: same exit as the real fair swing
        if (pp && pUp !== null) { const b = pp.side === 'yes' ? yb : nb, fair = pp.side === 'yes' ? pUp : 1 - pUp;
          if (b > 0 && (b >= fair - 0.01 || (left <= (num(trader.rules().swingExitLeftSec) ?? 120) * 1000 && !(num(trader.rules().swingHoldWin) && fair >= num(trader.rules().swingHoldWin) && b >= (num(trader.rules().swingHoldStop) ?? 0))))) paperClose(st, m.ticker, pp, b, t, 'paper'); } }
      if (pos) { // manage
        const bid0 = pos.side === 'yes' ? yb : nb, fair = pUp === null ? null : pos.side === 'yes' ? pUp : 1 - pUp;
        if (bid0 > 0 && bid0 > (pos.peakBid ?? pos.entry)) pos.peakBid = bid0;
        if (sellBackoffActive(pos, t, T.sellRetryMs)) continue;
        // One decision for gains and losses (backtest fv3.py): hold value = fair − λ·fair·(1−fair) (no fee at settlement, penalised
        // while the outcome is still uncertain); sell value = bid − fee. Profit-takes must clear a real profit floor (minTakeProfit)
        // or reach fair-value (stops 2-second +0.8¢ flips); losing exits still cut promptly once fair actually drops >= minFairDrop.
        const R0 = trader.rules(), lam = Number.isFinite(Number(R0.swingRisk)) ? Number(R0.swingRisk) : O.risk;
        const heldMs = t - (pos.at ?? 0);
        const evalFair = (b) => {
          if (!(b > 0)) return null;
          const pk = Math.max(pos.peakBid ?? pos.entry, b), rf = fee(pos.entry) + fee(b), pg = pk - pos.entry;
          const tr = Math.max(pos.entry + rf + 0.02, pk - Math.max(O.trailDrop, pg * O.trailFrac));
          if (R0.swingExit === 'fair') { // owner's swing: take it when Kalshi catches up to fair; out with a minute left; no stop
            if (fair !== null && b >= fair - 0.01) return { why: `swing: ${c(b)}¢ caught up to fair ~${c(fair)}¢`, urgent: false };
            // Backstop (owner Dec 24: "I need a stop loss no matter what"): bid swingStopCents under the buy → sell (backtest 40¢: +10.6 vs +10.3¢).
            { const sc = num(R0.swingStopCents); if (sc && b <= pos.entry - sc) return { why: `stop-loss: ${c(b)}¢ is ${c(pos.entry - b)}¢ under the ${c(pos.entry)}¢ buy`, urgent: true }; }
            // Percent stop (owner Dec 24: "a buy losing 100% should never happen"): out once the bid is swingStopPct under the buy,
            // so a 45¢ buy stops near 27¢, not 5¢ (backtest without BNB: +13.0¢ vs +12.5¢ with the cents stop alone).
            { const sp = num(R0.swingStopPct); if (sp && b <= pos.entry * (1 - sp)) return { why: `stop-loss: ${c(b)}¢ is ${Math.round(100 * (1 - b / pos.entry))}% under the ${c(pos.entry)}¢ buy`, urgent: true }; }
            const holdWin = num(R0.swingHoldWin); // owner Dec 23: hold winners to the close (backtest: 70%+ fair beats the 2-min sale)
            const inClose = left <= (num(R0.swingExitLeftSec) ?? 120) * 1000 && b >= 0.01, holding = holdWin && fair !== null && fair >= holdWin;
            // Hold stop (owner Dec 24: "since we hold till close, I need stop loss"): a held bet whose bid falls under swingHoldStop sells now (backtest 60¢: +9.8 vs +8.8¢).
            if (inClose && holding && b < (num(R0.swingHoldStop) ?? 0)) return { why: `hold stop: bid ${c(b)}¢ under ${c(num(R0.swingHoldStop))}¢`, urgent: true };
            // Owner's 3-stage hold (Dec 24): the bid when it chose to hold is the anchor. (1) went above it and came back → sell at the
            // anchor; (2) dipped under it and came back → sell at the anchor; (3) fell swingHoldDrop under it → sell now.
            if (pos.anchor != null && b >= 0.01) {
              const a = pos.anchor, drop = num(R0.swingHoldDrop);
              if (drop && b <= a - drop) return { why: `hold stop: ${c(b)}¢ fell ${c(a - b)}¢ under the ${c(a)}¢ hold price`, urgent: true };
              if (R0.swingHoldBack === true && pos.wentAbove && b <= a + 0.01) return { why: `hold: rose past ${c(a)}¢ and came back, cash out`, urgent: true };
              if (R0.swingHoldBack === true && pos.wentBelow && b >= a - 0.01) return { why: `hold: back to the ${c(a)}¢ hold price after a dip, cash out`, urgent: true };
              if (b > a + 0.01) pos.wentAbove = true; if (b < a - 0.01) pos.wentBelow = true;
            } else if (inClose && holding && (num(R0.swingHoldDrop) || R0.swingHoldBack === true)) pos.anchor = b;
            if (inClose && !holding && pos.anchor == null) return { why: 'closing soon', urgent: true }; // 2 min: buyers leave in the last minute
            return null;
          }
          if (fair !== null) {
            const hold = fair - lam * fair * (1 - fair), sellV = b - fee(b);
            const netProfit = b - pos.entry - rf;
            const isProfit = netProfit > 0;
            const atFair = b >= fair - fee(b);
            const takeOk = isProfit && (atFair || (heldMs >= O.minHoldMs ? netProfit >= O.minTakeProfit : netProfit >= O.minQuickTake));
            const fairDrop = (pos.fairAtEntry ?? pos.entry) - fair;
            if (sellV >= hold && takeOk) return { why: `take: ${c(b)}¢ beats holding (worth ~${c(hold)}¢)`, urgent: false };
            if (sellV >= hold && !isProfit && fairDrop >= O.minFairDrop) return { why: `protector: ${c(b)}¢ now beats a likely loss (fair dropped ${c(fairDrop)}¢ to ~${c(fair)}¢, hold ~${c(hold)}¢)`, urgent: true };
            if (isProfit && pg >= O.trailStart && fair < 0.85 && b <= tr + 1e-9) return { why: `profit lock: ${c(b)}¢ faded from ${c(pk)}¢ peak (fair ~${c(fair)}¢)`, urgent: false };
          } else if (left <= O.exitBeforeCloseMs && b >= O.salvageMinBid) return { why: 'closing (no live price)', urgent: true };
          return null;
        };
        if (!evalFair(bid0)) continue;
        const fm = await freshQuote(m.ticker, m);
        if (fm.status && fm.status !== 'active') continue;
        const bid = num(pos.side === 'yes' ? fm.yes_bid_dollars : fm.no_bid_dollars);
        const ev = evalFair(bid);
        if (!ev) continue;
        if (bid > (pos.peakBid ?? pos.entry)) pos.peakBid = bid;
        const sellPx = ev.urgent && (pos.sellFails ?? 0) > 0 && bid >= 0.02
          ? Math.max(0.01, Math.round((bid - T.urgentSlip) * 100) / 100) : bid;
        try {
          const r = await order({ action: 'sell', outcome: pos.side, ticker: m.ticker, count: pos.count, price: sellPx, confirm: true, owner: true, by: 'swing' });
          if (r?.sent) {
            const sold = Number(r.filled ?? 0);
            if (sold > 0) {
              pos.sellFails = 0; pos.lastSellFailAt = 0;
              const execBid = fillSidePrice(r, pos.side, sellPx);
              const cents = (execBid - pos.entry - fee(pos.entry) - fee(execBid)) * 100;
              const pnl = Math.round(sold * cents) / 100;
              record(st, pos, m.ticker, cents, 'sell'); st.stats.trades++; st.stats.pnl = Math.round((st.stats.pnl + pnl) * 100) / 100;
              await post(`🎢 Fair-value sell (${ev.why}): ${sold} ${pos.side.toUpperCase()} ${series.replace(/^KX|15M$/g, '')} @ ${c(execBid)}¢ (in ${c(pos.entry)}¢, fair ${fair === null ? '?' : c(fair) + '¢'}, ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)} after fees)${await acctNote()}`);
              if (sold >= pos.count - 0.005) { delete st.open[m.ticker]; st.cooldown[m.ticker] = t; st.entered[m.ticker] = t; } else pos.count = Math.round((pos.count - sold) * 100) / 100;
            } else {
              pos.sellFails = (pos.sellFails ?? 0) + 1; pos.lastSellFailAt = t;
            }
          } else if ((r?.blocked ?? []).some(b => /cannot sell|you hold 0/.test(b))) delete st.open[m.ticker];
        } catch (e) { st.lastError = { at: new Date(t).toISOString(), ticker: m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; pos.sellFails = (pos.sellFails ?? 0) + 1; pos.lastSellFailAt = t; }
        continue;
      }
      if (coinSkipped || (!isMajor && T.smallFairDisabled) || st.entered[m.ticker] || pUp === null || left < enterMinLeft * 60_000 || left > enterMaxLeft * 60_000 || t - (st.cooldown[m.ticker] ?? 0) < O.cooldownMs) continue;
      for (const [side, ask, fair] of [['yes', ya, pUp], ['no', na, 1 - pUp]]) {
        const edge = fair - ask - fee(ask);
        const hk = m.ticker + ':' + side, held = (st.edgeSince ??= {})[hk];
        if (R1.swingExit === 'fair') { if (edge >= edgeMin(R1, T)) st.edgeSince[hk] = held ?? t; else delete st.edgeSince[hk]; }
        const steady = R1.swingExit !== 'fair' || (st.edgeSince[hk] != null && t - st.edgeSince[hk] >= (num(R1.swingHoldSec) ?? 60) * 1000);
        if (steady && ask >= (num(R1.swingMinAsk) ?? O.minAsk) && ask <= maxAsk && edge >= edgeMin(R1, T)) cands.push({ mode: 'fair', m, series, side, ask, fair, edge, left });
      }
    }
    // Intelligent supervisor check-off: after a loss streak (or periodic check while active), ask Antigravity before opening new swings.
    const sup = (st.supervisor ??= { pauseUntil: 0, checkedLen: 0, checkedAt: 0 });
    // New swing settings = a new trial (owner, Dec 23): the AI check judges only trades made under them, and any pause is lifted.
    { const fp = JSON.stringify(Object.keys(R).filter(k => /^swing/.test(k) && !['swing', 'swingPaper'].includes(k)).sort().map(k => [k, R[k]]));
      if (st.settingsFp !== fp) { st.epochAt = new Date(t).toISOString(); st.settingsFp = fp; Object.assign(sup, { pauseUntil: 0, checkedAt: 0, firstAt: 0, checkedLen: 0 }); } }
    const hist = (st.history ?? []).filter(h => !st.epochAt || String(h.at) >= st.epochAt);
    if (supervisor && !supBusy && R.swingPaper !== true && (hist.length > sup.checkedLen || (sup.pauseUntil ?? 0) > 0)) {
      let streak = 0;
      for (let i = hist.length - 1; i >= sup.checkedLen; i--) { if (hist[i].cents < 0) streak++; else break; }
      const streakHit = streak >= O.supervisorLossStreak;
      const periodicHit = t - (sup.checkedAt || sup.firstAt || (sup.firstAt = t)) >= O.supervisorEveryMs;
      if (streakHit || periodicHit) {
        supBusy = true;
        const reason = streakHit ? `${streak} consecutive losing swing exits` : '15-minute check-in: is the swing working for the next 15?';
        try {
          const res = await supervisor({ open: st.open, recent: hist.slice(-10), paper: (st.paperHist ?? []).filter(h => !st.epochAt || String(h.at) >= st.epochAt).slice(-10), paused: (sup.pauseUntil ?? 0) > 0, stats: { trades: hist.length, pnl: st.stats.pnl, since: st.epochAt }, reason });
          sup.checkedLen = hist.length;
          sup.checkedAt = now();
          sup.lastVerdict = { at: new Date(sup.checkedAt).toISOString(), action: res?.action ?? 'continue', mins: res?.mins ?? 0, note: res?.note ?? '' };
          if (res?.action === 'pause') sup.pauseUntil = sup.checkedAt + (R.swingExit === 'fair' ? 15 : Math.max(10, Number(res.mins) || 30)) * 60_000; // fair swing: 15 min, then check again
          else sup.pauseUntil = 0;
          save(st);
        } catch {} finally { supBusy = false; }
      }
    }
    const paperMode = R.swingPaper === true, paused = paperMode || !!st.calibBad || (sup.pauseUntil ?? 0) > now() || (st.lossPauseUntil ?? 0) > now(); // swingPaper: live prices, pretend orders only
    if (paused && R.swingExit === 'fair') { st.paper ??= {};
      for (const k of cands) if (k.mode === 'fair' && !st.paper[k.m.ticker] && !st.open[k.m.ticker] && !(st.paperIn ??= {})[k.m.ticker]) {
        st.paper[k.m.ticker] = { side: k.side, entry: k.ask, fairAtEntry: k.fair, at: t, minute: Math.ceil(k.left / 60_000) }; st.paperIn[k.m.ticker] = t;
        st.calib.push({ v: 2, tk: k.m.ticker, side: k.side, prob: k.fair, price: k.ask, close: Date.parse(k.m.close_time), paper: true }); } }
    for (const k of Object.keys(st.paperIn ?? {})) if (t - st.paperIn[k] > 3600_000) delete st.paperIn[k];
    // BTC/ETH first (owner Dec 24: the big coins are steadier and should get the money first), then the biggest edge.
    cands.sort((a, b) => (MAJOR_SERIES.has(b.series) - MAJOR_SERIES.has(a.series)) || b.edge - a.edge);
    let bought = 0;
    for (const k of paused ? [] : cands) {
      if (bought >= O.buysPerStep || Object.keys(st.open).length >= O.maxOpen || st.open[k.m.ticker] || st.entered[k.m.ticker]) continue;
      if (k.mode === 'fair' && !(Number(k.m.floor_strike) > 0)) continue; // real money only against Kalshi's own line
      const way = k.side === 'yes' ? 'up' : 'down';
      if (Object.values(st.open).filter(p => (p.side === 'yes' ? 'up' : 'down') === way).length >= O.sameWayMax) continue; // coins move together
      // Re-verify fresh single-market ask right before ordering: kills crashing-knife fills (1.5¢/8¢/15¢) from stale batch quotes.
      const R2 = trader.rules(), maxAsk2 = num(R2.swingMaxAsk) ?? O.maxAsk;
      const fm = await freshQuote(k.m.ticker, k.m);
      if (fm.status && fm.status !== 'active') { st.cooldown[k.m.ticker] = now(); continue; }
      const liveAsk = num(k.side === 'yes' ? fm.yes_ask_dollars : fm.no_ask_dollars);
      if (liveAsk === null || liveAsk < (k.mode === 'fair' ? (num(R2.swingMinAsk) ?? O.minAsk) : O.minAsk) || liveAsk > maxAsk2 || Math.abs(liveAsk - k.ask) > T.maxBuyDrift) { st.cooldown[k.m.ticker] = now(); continue; }
      if (k.mode === 'cheap' && (liveAsk < O.cheapMin || liveAsk > Math.min(O.cheapMax, maxAsk2))) { st.cooldown[k.m.ticker] = now(); continue; }
      const liveEdge = k.mode === 'fair' ? (k.fair - liveAsk - fee(liveAsk)) : k.edge;
      if (k.mode === 'fair' && liveEdge < edgeMin(R2, T)) { st.cooldown[k.m.ticker] = now(); continue; }
      let dep; try { dep = await trader.deployed(); } catch { break; }
      // Size by risk: fair-value buys bet half-Kelly ((fair − ask − fee) ÷ (1 − ask) ÷ 2), capped at swingTradePct; cheap-side buys a flat
      // swingCheapPct (4%) until our own bets give a reliable win rate.
      const capPct = MAJOR_SERIES.has(k.series) ? (Number(R2.swingTradePct) || O.perTradePct) : Math.min(Number(R2.swingTradePct) || O.perTradePct, num(R2.swingSmallPct) ?? O.smallFairPct); // swingSmallPct (owner Dec 24: half of BTC/ETH) for the riskier alt coins
      // swingFlat (owner Dec 24): every fair buy stakes the same amount (the swingTradePct cap) instead of scaling with the edge.
      const pct = k.mode === 'cheap' ? (num(R2.swingCheapPct) ?? O.cheapPct) : R2.swingFlat === true ? capPct : Math.min(capPct, 100 * liveEdge / (1 - liveAsk) / 2);
      const per = dep.valueUSD * pct / 100 * 0.95, /* 5% under the cap: the account guard values the account a bit lower and counts the limit price (Gabriel, Dec 24: $4.83 vs a $4.76 cap) */ room = dep.valueUSD * (Number(R2.maxTotalPct) || 40) / 100 - dep.inPlayUSD;
      const budget = Math.min(per, room); if (budget < per * O.minTradeFrac) break;
      // Buy leniency (owner Dec 24, +1¢): fair buys may fill up to swingBuySlip over the ask when the ask seller vanishes; still fills at the ask when it's there.
      const slip = k.mode === 'fair' ? Math.max(0, Math.min(0.03, num(R2.swingBuySlip) ?? 0)) : 0, limit = Math.round((liveAsk + slip) * 100) / 100;
      const count = Math.floor(budget / (limit + fee(limit) + 0.005) * 100) / 100; if (count < 1) break;
      const coin = k.series.replace(/^KX|15M$/g, ''), t2 = now();
      const why = k.mode === 'cheap' ? `Cheap-side ${coin}: ${k.side.toUpperCase()} at ${c(liveAsk)}c with ${k.minute} min left; this coin/minute slot is worth ${k.sc.score}c per contract in history (${k.sc.own} similar)` : `Fair-value ${coin}: ${k.side.toUpperCase()} asks ${c(liveAsk)}c but the live ${coin} price puts it at ${c(k.fair)}c (${Math.round(liveEdge * 100)}c edge after fee); ${Math.round(k.left / 60000)} min left`;
      try {
        await sleep(1200); // Kalshi allows ~1 balance read per second and deployed() just used it
        const r = await order({ action: 'buy', outcome: k.side, ticker: k.m.ticker, count, price: limit, confirm: true, owner: true, by: 'swing', prob: k.mode === 'cheap' ? Math.min(0.99, liveAsk + fee(liveAsk) + liveEdge) : Math.min(0.99, k.fair), why });
        if (r?.sent && Number(r.filled) > 0) {
          const actualEntry = fillSidePrice(r, k.side, liveAsk);
          bought++; st.calib.push({ v: 2, tk: k.m.ticker, side: k.side, prob: k.fair, price: actualEntry, close: Date.parse(k.m.close_time) }); st.entered[k.m.ticker] = t2; st.open[k.m.ticker] = { mode: k.mode, minute: k.minute ?? Math.ceil(k.left / 60_000), side: k.side, count: Number(r.filled), entry: actualEntry, peakBid: actualEntry, fairAtEntry: k.fair, at: t2 }; save(st);
          if (k.mode === 'cheap') await post(`🎯 Cheap-side buy: ${r.filled} ${k.side.toUpperCase()} ${coin} @ ${c(actualEntry)}¢ ($${(Number(r.filled) * actualEntry).toFixed(2)}), ${k.minute} min left, slot worth ${k.sc.score}¢`);
          else await post(`🎢 Fair-value buy: ${r.filled} ${k.side.toUpperCase()} ${coin} @ ${c(actualEntry)}¢ ($${(Number(r.filled) * actualEntry).toFixed(2)}) — fair ${c(k.fair)}¢, ${Math.round(liveEdge * 100)}¢ edge`); }
        else if (r?.blocked?.length) { st.entered[k.m.ticker] = t2; st.lastBlocked = { at: new Date(t2).toISOString(), ticker: k.m.ticker, why: String(r.blocked[0]).slice(0, 200) }; } // a rule said no: skip this market, don't retry every 20s
        else st.cooldown[k.m.ticker] = t2;
      } catch (e) { st.lastError = { at: new Date(t2).toISOString(), ticker: k.m.ticker, msg: String(e?.message ?? e).slice(0, 200) }; st.cooldown[k.m.ticker] = t2; }
    }
    for (const k of Object.keys(st.cooldown)) if (t - st.cooldown[k] > 3600_000) delete st.cooldown[k];
    for (const k of Object.keys(st.edgeSince ?? {})) if (t - st.edgeSince[k] > 1800_000) delete st.edgeSince[k];
    for (const k of Object.keys(st.entered)) if (t - st.entered[k] > 3600_000) delete st.entered[k];
    for (const k of paths.keys()) if (!tickers.includes(k)) paths.delete(k);
    save(st); return 'ok';
  }
  async function loop() { if (stopped) return; if (!busy) { busy = true; try { await step(); } catch {} finally { busy = false; } } timer = setTimer(loop, O.pollMs); }
  return { start() { if (!stopped) return; stopped = false; timer = setTimer(loop, 5_000); }, stop() { stopped = true; if (timer) clearTimeout(timer); }, step, state: load };
}
