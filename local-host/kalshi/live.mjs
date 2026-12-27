// Kalshi live watch: plain code polls the owner's account every 3 seconds while anything is in play, turns changes into
// events, and keeps a tiny digest the Local AI can hold in its 4k-token window. The model is never polled: it is only
// woken for events that matter, one run at a time, coalesced, with a minimum gap and an hourly cap.
//   dataDir/kalshi-live.json   current digest + recent events (read by Local AI chats and the kalshi_live tool)
//   dataDir/kalshi-watch.json  extra tickers to watch { TICKER: untilMs }
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { swingOwned } from './swing.mjs';

const CRYPTO_SPOT = { KXBTC15M: 'BTC-USD', KXETH15M: 'ETH-USD', KXSOL15M: 'SOL-USD', KXXRP15M: 'XRP-USD', KXDOGE15M: 'DOGE-USD', KXHYPE15M: 'HYPE-USD', KXBNB15M: 'BNB-USD', KXNEAR15M: 'NEAR-USD' };
async function coinbaseSpot(prod) {
  const r = await fetch(`https://api.exchange.coinbase.com/products/${prod}/ticker`, { signal: AbortSignal.timeout(4_000), headers: { 'User-Agent': 'desktop-kalshi' } });
  return Number((await r.json())?.price);
}

const num = v => v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const money = n => n === null || n === undefined ? '?' : (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2);
const cents = n => n === null ? '?' : Math.round(n * 100) + '¢';
const qty = r => num(r.remaining_count_fp) ?? num(r.remaining_count) ?? num(r.count_fp) ?? num(r.count) ?? 0;
const clock = ms => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const short = t => String(t ?? '').length > 26 ? '…' + String(t).slice(-25) : String(t ?? '');
export const LIVE_LIMITS = Object.freeze({ activeMs: 3_000, balanceMs: 15_000, idleMs: 60_000, maxBackoffMs: 60_000, maxMarkets: 25, digestChars: 900, events: 20,
  wakeGapMs: 45_000, wakesPerHour: 30, watchGapMs: 60_000, watchBeatMs: 60_000, watchPerHour: 60, reviewEveryMs: 600_000, moveWake: 0.05, moveNote: 0.02, closeSoonMs: 15 * 60_000, recentOrderMs: 2 * 3600_000, accessTtlMs: 5 * 60_000 });

export function createKalshiLive({ connection, trader = null, dataDir, mode = 'live', home = homedir(), now = () => Date.now(), push = async () => {}, wake = async () => null, watch = null, watcherName = 'Claude',
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, limits = {}, spotPrice = coinbaseSpot } = {}) {
  const L = { ...LIVE_LIMITS, ...limits };
  const OUT = path.join(dataDir, 'kalshi-live.json'), WATCH = path.join(dataDir, 'kalshi-watch.json'), TRADES = path.join(home, '.local/state/kalshi-bot/trades.jsonl');
  let access = null, accessAt = 0, balanceAt = 0, balanceVal = null, timer = null, stopped = true, backoff = 0, primed = false;
  let prev = { fills: new Set(), resting: new Map(), positions: new Map(), markets: new Map(), balance: null }, reported = new Map(), closeWarned = new Set();
  const exiting = new Map(); // ticker -> ms of the last auto-exit attempt
  const coinHeld = new Map(); // ticker -> ms of the last "coin still on our side" hold note
  const peaks = new Map(); // ticker -> { side, entryAvg, peakBid, peakAt }
  const reviewed = new Map(); let forceWatch = null; // situational exit reviews: ticker:kind -> ms; next watch's forced reason
  const watchPending = []; let watchBusy = false, lastWatch = 0, watchTimes = [];
  const events = [], pending = []; let wakeBusy = false, lastWake = 0, wakeTimes = [], lastDigest = '', lastActive = false;

  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const writeOut = o => { fs.mkdirSync(dataDir, { recursive: true }); const tmp = OUT + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(o), { mode: 0o600 }); fs.renameSync(tmp, OUT); };
  const watched = () => { const w = readJson(WATCH, {}), t = now(); return Object.keys(w).filter(k => Number(w[k]) > t); };
  const recentOrder = () => { try { const lines = fs.readFileSync(TRADES, 'utf8').trim().split('\n').slice(-20); return lines.some(l => { try { const e = JSON.parse(l); return e.type === 'order' && !e.dry && (e.accepted || e.uncertain) && now() - Date.parse(e.at) < L.recentOrderMs; } catch { return false; } }); } catch { return false; } };
  async function getAccess() { if (!access || now() - accessAt > L.accessTtlMs) { access = await connection.tradeAccess(mode); accessAt = now(); if (access.balanceUSD != null) { balanceVal = access.balanceUSD; balanceAt = now(); } } return access; }
  const list = async (a, name, limit) => { const d = await a.reader.read(`/portfolio/${name}?` + new URLSearchParams({ subaccount: String(a.subaccount), limit: String(limit) })); return d[name === 'positions' ? 'market_positions' : name] ?? []; };

  function add(sev, text, t = now()) { const e = { at: new Date(t).toISOString(), sev, text: text.slice(0, 260) }; events.push(e); if (events.length > L.events) events.shift(); if (sev !== 'low') { pending.push(e); if (pending.length > 20) pending.shift(); if (watch) { watchPending.push(e); if (watchPending.length > 20) watchPending.shift(); } } return e; }

  async function sample(full) {
    const a = await getAccess(), [orders, positions] = await Promise.all([list(a, 'orders', 100), list(a, 'positions', 100)]);
    const resting = new Map(orders.filter(o => o.status === 'resting').map(o => [o.order_id, o]));
    const held = new Map(positions.map(p => [p.ticker, p]).filter(([, p]) => (num(p.position_fp) ?? num(p.position) ?? 0) !== 0));
    const active = resting.size > 0 || held.size > 0 || watched().length > 0 || recentOrder();
    if (!full && !active) return { active, resting, held, fills: null, balance: null, markets: new Map() };
    const fills = await list(a, 'fills', 20);
    // Balance has its own 1-per-second bucket at Kalshi: read it at most every 15s (and never right after the access check).
    if (now() - balanceAt >= L.balanceMs) { const bal = await a.reader.read('/portfolio/balance?subaccount=' + a.subaccount); balanceVal = num(bal.balance_dollars) ?? (Number.isSafeInteger(bal.balance) ? bal.balance / 100 : balanceVal); balanceAt = now(); }
    const tickers = [...new Set([...held.keys(), ...[...resting.values()].map(o => o.ticker), ...watched()])].slice(0, L.maxMarkets), markets = new Map();
    for (let i = 0; i < tickers.length; i += 20) for (const m of (await a.writer.markets(tickers.slice(i, i + 20))).markets ?? []) if (m?.ticker) markets.set(m.ticker, m); // ≤20 per request
    return { active, resting, held, fills, balance: balanceVal, markets };
  }

  function diff(s) {
    const t = now();
    if (s.fills) for (const f of s.fills) {
      const id = f.fill_id ?? f.trade_id; if (!id || prev.fills.has(id)) continue; prev.fills.add(id);
      if (!primed) continue;
      const side = f.side ?? f.outcome_side ?? '', p = side === 'no' ? num(f.no_price_dollars) : num(f.yes_price_dollars);
      add('high', `Filled: ${f.action ?? ''} ${qty(f)} ${side.toUpperCase()} ${String(f.ticker)} @ ${cents(p)}`, t);
    }
    if (primed) {
      for (const [id, o] of prev.resting) if (!s.resting.has(id)) { const filled = s.fills?.some(f => f.order_id === id); if (!filled) add('med', `Order ended (canceled/expired): ${o.action ?? ''} ${(o.side ?? '').toUpperCase()} ${String(o.ticker)}`, t); }
      for (const [id, o] of s.resting) if (!prev.resting.has(id)) add('low', `Resting: ${o.action ?? ''} ${qty(o)} ${(o.side ?? '').toUpperCase()} ${String(o.ticker)} @ ${cents(num(o.side === 'no' ? o.no_price_dollars : o.yes_price_dollars))}`, t);
      for (const tk of prev.positions.keys()) if (!s.held.has(tk)) add('med', `Position closed: ${String(tk)}`, t);
      if (s.balance !== null && prev.balance !== null && Math.abs(s.balance - prev.balance) >= 0.01) add('low', `Cash ${money(prev.balance)} → ${money(s.balance)}`, t);
    }
    for (const [tk, m] of s.markets) {
      const old = prev.markets.get(tk);
      if (primed && old && old.status !== m.status && m.result && (prev.positions.has(tk) || s.held.has(tk))) {
        const p = prev.positions.get(tk) ?? s.held.get(tk), n = num(p?.position_fp) ?? num(p?.position) ?? 0, cost = Math.abs(num(p?.market_exposure_dollars) ?? 0);
        if (n) { const side = n > 0 ? 'yes' : 'no', won = String(m.result).toLowerCase() === side, pay = won ? Math.abs(n) : 0; add('high', `${won ? 'Won' : 'Lost'}: ${String(tk)} ${side.toUpperCase()} ${Math.abs(n)} · cost ${money(cost)} → ${money(pay)} (${pay - cost >= 0 ? '+' : '-'}${money(Math.abs(pay - cost))})`, t); }
      }
      if (primed && old && old.status !== m.status && m.status) add(['closed', 'determined', 'finalized', 'settled'].includes(m.status) ? 'high' : 'med', `${short(tk)} is now ${m.status}${m.result ? ' (result ' + m.result + ')' : ''}`, t);
      const close = Date.parse(m.close_time ?? ''); if (s.held.has(tk) && close && close - t > 0 && close - t <= L.closeSoonMs && !closeWarned.has(tk)) { closeWarned.add(tk); add('high', `${String(tk)} closes in ${Math.round((close - t) / 60000)} min`, t); }
      const p = s.held.get(tk), side = p ? ((num(p.position_fp) ?? num(p.position)) > 0 ? 'yes' : 'no') : 'yes';
      const bid = num(m[side + '_bid_dollars']), ask = num(m[side + '_ask_dollars']), mid = bid !== null && ask !== null ? (bid + ask) / 2 : bid ?? ask;
      if (mid !== null) { const r = reported.get(tk); if (r === undefined) reported.set(tk, mid); else if (Math.abs(mid - r) >= L.moveNote) { const big = Math.abs(mid - r) >= L.moveWake; add(big && p ? 'med' : 'low', `${short(tk)} ${side.toUpperCase()} ${cents(r)} → ${cents(mid)}`, t); reported.set(tk, mid); } }
    }
    prev = { fills: prev.fills, resting: s.resting, positions: s.held, markets: s.markets.size ? s.markets : prev.markets, balance: s.balance ?? prev.balance };
    if (prev.fills.size > 500) prev.fills = new Set([...prev.fills].slice(-200));
    primed = true;
  }

  function updatePeaks(s, t = now()) {
    for (const tk of [...peaks.keys()]) if (!s.held.has(tk)) peaks.delete(tk);
    for (const [tk, p] of s.held) {
      const m = s.markets.get(tk), n = num(p.position_fp) ?? num(p.position), cost = Math.abs(num(p.market_exposure_dollars) ?? NaN);
      if (!m || !n || !Number.isFinite(cost) || cost <= 0) continue;
      const side = n > 0 ? 'yes' : 'no', avg = cost / Math.abs(n), bid = num(m[side + '_bid_dollars']);
      if (bid === null || bid <= 0 || bid >= 1) continue;
      const cur = peaks.get(tk);
      if (!cur || cur.side !== side) peaks.set(tk, { side, entryAvg: avg, peakBid: Math.max(avg, bid), peakAt: t, firstBid: bid, firstAt: t });
      else { cur.entryAvg = avg; if (bid > cur.peakBid) { cur.peakBid = bid; cur.peakAt = t; } }
    }
  }

  function digest(s) {
    const t = now(), sw = swingOwned(home), lines = [`Kalshi ${mode} ${clock(t)} · cash ${money(prev.balance)} · ${s.held.size} position${s.held.size === 1 ? '' : 's'} · ${s.resting.size} resting`];
    for (const [tk, p] of s.held) {
      const n = num(p.position_fp) ?? num(p.position), side = n > 0 ? 'YES' : 'NO', m = prev.markets.get(tk) ?? {}, k = side.toLowerCase();
      const count = Math.abs(n), cost = num(p.market_exposure_dollars), close = Date.parse(m.close_time ?? '');
      const bid = num(m[k + '_bid_dollars']), ask = num(m[k + '_ask_dollars']), avg = cost && count ? cost / count : null;
      const pk = peaks.get(tk)?.peakBid ?? null;
      const pnlStr = avg !== null && bid !== null ? ` (${bid >= avg ? '+' : '-'}$${Math.abs((bid - avg) * count).toFixed(2)}${pk !== null && pk >= avg + 0.05 ? ` pk ${cents(pk)}` : ''})` : '';
      const tag = sw.has(tk) ? ' [swing]' : '';
      lines.push(`• ${short(tk)} ${side} ${count} cost ${money(cost)} now ${cents(bid)}/${cents(ask)}${pnlStr}${tag}${close ? ' closes ' + (close - t < 86400_000 ? Math.max(0, Math.round((close - t) / 60000)) + 'm' : new Date(close).toISOString().slice(5, 10)) : ''}`);
    }
    for (const o of s.resting.values()) lines.push(`◦ resting ${o.action ?? ''} ${qty(o)} ${(o.side ?? '').toUpperCase()} ${short(o.ticker)} @ ${cents(num(o.side === 'no' ? o.no_price_dollars : o.yes_price_dollars))}`);
    for (const [tk, m] of prev.markets) if (!s.held.has(tk) && watched().includes(tk)) lines.push(`👁 ${short(tk)} YES ${cents(num(m.yes_bid_dollars))}/${cents(num(m.yes_ask_dollars))} ${m.status ?? ''}`);
    const recent = events.slice(-6).reverse().map(e => `${clock(Date.parse(e.at))} ${e.text}`);
    let out = lines.join('\n'); if (recent.length) out += '\nRecent: ' + recent.join(' | ');
    return out.length > L.digestChars ? out.slice(0, L.digestChars - 1) + '…' : out;
  }

  // Owner-set exits (rules.stopLossPct / takeProfitPct) + situational profit-pullback reviews.
  // When an AI watcher covers the tier, ups AND downs go to situational review instead of blind sells.
  async function autoExits(s) {
    if (!trader || !s.held.size) return;
    let R; try { R = trader.rules(); } catch { return; }
    const sl = num(R.stopLossPct), tp = num(R.takeProfitPct); if (!R.approved || (!(sl > 0) && !(tp > 0) && !Array.isArray(R.stopByMin) && !R.swingExits)) return;
    const t = now();
    for (const [tk, p] of s.held) {
      const m = s.markets.get(tk), n = num(p.position_fp) ?? num(p.position), cost = Math.abs(num(p.market_exposure_dollars) ?? NaN);
      if (!m || m.status !== 'active' || !n || !Number.isFinite(cost) || cost <= 0) continue;
      if (t - (exiting.get(tk) ?? 0) < (num(R.sellSlipCents ?? R.swingExits?.sellSlipCents) !== null ? 10_000 : 60_000) || swingOwned(home).has(tk)) continue; // tight sells retry every 10s // swing positions exit on the swing trader's own rules
      // holdCrypto (owner, Dec 27 "Run it"): crypto price markets are held to the result. Dan's replay: 67 crypto stop sells
      // got $802.97, holding would have paid $926.00 (+$123); early exits pay a 2nd fee + the spread. Sports exits unchanged.
      if (R.holdCrypto === true && /^KX(BTC|ETH|SOL|XRP|DOGE|BNB|HYPE)/.test(tk)) continue;
      const side = n > 0 ? 'yes' : 'no', count = Math.abs(n), avg = cost / count, bid = num(m[side + '_bid_dollars']);
      // swingExits: positions bought under swingMaxAvg (default 60¢) exit on their own rules (e.g. 5% stop + trailing take),
      // so favorites and swing bets can run side by side on one account. Other positions use the account rules.
      const Rp = R.swingExits && typeof R.swingExits === 'object' && avg < (num(R.swingMaxAvg) ?? 0.6) ? { ...R, ...R.swingExits } : R;
      const sl = num(Rp.stopLossPct), tp = num(Rp.takeProfitPct);
      if (bid === null || bid <= 0 || bid >= 1) continue;
      // stopByMin: [{min, pct}] — the stop tightens as the close nears (first step with minutes left <= min); otherwise stopLossPct.
      const minsToClose = (Date.parse(m.close_time ?? '') - t) / 60_000, stepSl = Array.isArray(Rp.stopByMin) && Number.isFinite(minsToClose) ? [...Rp.stopByMin].sort((x, y) => x.min - y.min).find(x => minsToClose <= x.min)?.pct : undefined;
      const slx = num(stepSl) ?? sl;
      // flat: % of the price paid. risk (default): stop = lose sl% of the room to the nearer edge (min(avg, 1-avg)), so a 70¢ favorite
      // gets a tight stop and a 30¢ longshot a proportionate one; take-profit = capture tp% of the remaining upside (1-avg), always reachable.
      const risk = Rp.exitMode !== 'flat', room = Math.min(avg, 1 - avg);
      // Spread-aware stop (Dec 20: six crypto buys were stopped out 8–41s after filling because the bid sat 5–30¢ under the price paid):
      // measure from the first bid seen after entry (not the ask paid), keep the line at least 5¢ under it, and give a new position 60s.
      // Opt-in (rules.smartStop = true); off = the standard stop measured from the price paid.
      const smart = Rp.smartStop === true, pk0 = peaks.get(tk), base = smart || Rp.stopFrom === 'bid' ? Math.min(avg, pk0?.firstBid ?? avg) : avg, graceMs = smart ? 60_000 : Math.max(0, Number(Rp.stopGraceSec) || 0) * 1000, young = graceMs > 0 && pk0 && t - pk0.firstAt < graceMs; // stopGraceSec: no stop-loss sell this soon after a buy
      const stopRaw = risk ? base - room * slx / 100 : base * (1 - slx / 100), stopAt = smart ? Math.min(stopRaw, base - 0.05) : stopRaw, takeAt = risk ? avg + (1 - avg) * tp / 100 : avg * (1 + tp / 100);
      const tierOf = avg < 0.35 ? 'longshot' : avg <= 0.65 ? 'tossup' : 'favorite';
      const reviewTiers = Rp.stopReview === undefined ? ['longshot'] : Rp.stopReview === 'all' ? ['longshot', 'tossup', 'favorite'] : Array.isArray(Rp.stopReview) ? Rp.stopReview : [];
      const tierReviewed = watch && (reviewTiers.includes(tierOf) || reviewTiers.includes('all'));
      const pk = Math.max(peaks.get(tk)?.peakBid ?? avg, bid);
      const peakGainC = pk - avg, peakGainUSD = peakGainC * count, curGainUSD = (bid - avg) * count, dropFromPeak = pk - bid;
      const hadRealGain = peakGainC >= 0.08 || peakGainUSD >= 1.5;
      const pulledBack = tierReviewed && hadRealGain && dropFromPeak >= Math.max(0.05, peakGainC * 0.30) && bid >= avg - 0.02;
      const hitProfitFloor = tierReviewed && (peakGainC >= 0.12 || peakGainUSD >= 2.0) && bid <= avg + 0.03 && bid >= avg - 0.02;
      // trailPct: once a position is up at least trailMinPct% of the price paid (min 2¢), sell when the bid gives back trailPct% of
      // the best gain it reached (peak 50¢ on a 40¢ buy, trail 30 → sells at 47¢). Code sells; no review.
      const trail = num(Rp.trailPct), trailed = trail > 0 && peakGainC >= Math.max(0.02, avg * (num(Rp.trailMinPct) ?? 0) / 100) - 1e-9 && dropFromPeak >= peakGainC * trail / 100 - 1e-9 && bid > avg;
      const why = slx > 0 && !young && bid <= stopAt + 1e-9 ? 'stop-loss'
        : tp > 0 && bid >= takeAt - 1e-9 ? 'take-profit'
        : trailed ? 'trail-profit'
        : hitProfitFloor ? 'profit-floor'
        : pulledBack ? 'profit-pullback'
        : null;
      if (!why) continue;
      // Still a likely winner (owner, Dec 20: "it was still above 60%"): a stop-loss doesn't sell while the held side bids at or
      // above rules.stopHoldPct (default 60). Below that line the stop works as before. null/0 = off.
      { const hold = num(Rp.stopHoldPct); if (why === 'stop-loss' && hold > 0 && bid >= hold / 100 - 1e-9) continue; }
      // 15-min crypto: the contract price swings with every tick, but the bet only pays on where the coin ends vs its target.
      // While the live coin price is still on our side of the target, a stop-loss is noise (Dec 20: BTC Up and HYPE Down were
      // stopped out for -$109 and both settled our way) — hold. Once the coin crosses the target, the stop applies as usual.
      if (why === 'stop-loss' && Rp.smartStop === true) {
        const prod = CRYPTO_SPOT[String(tk).split('-')[0]], target = num(m.floor_strike) ?? num(String(m.yes_sub_title ?? '').replace(/[^0-9.]/g, ''));
        if (prod && target > 0) {
          let spot = null; try { spot = num(await spotPrice(prod)); } catch {}
          if (spot > 0 && (side === 'yes' ? spot >= target : spot < target)) {
            if (t - (coinHeld.get(tk) ?? 0) >= 60_000) { coinHeld.set(tk, t); add('low', `Holding ${String(tk)}: ${side.toUpperCase()} bid ${cents(bid)} is past the stop, but ${prod.split('-')[0]} $${spot} is still ${side === 'yes' ? 'above' : 'below'} the $${target} target`, t); }
            continue;
          }
        }
      }
      // Situational review for stops, profit pullbacks, and take-profit zones on covered tiers.
      const reviewTake = why === 'take-profit' && tierReviewed && Rp.takeReview !== false;
      const reviewStop = why === 'stop-loss' && tierReviewed;
      const reviewGain = (why === 'profit-pullback' || why === 'profit-floor') && tierReviewed;
      if (reviewStop || reviewTake || reviewGain) {
        const revKey = `${tk}:${why}`;
        const gapMs = why === 'stop-loss' ? L.reviewEveryMs : Math.min(L.reviewEveryMs, 300_000);
        if (t - (reviewed.get(revKey) ?? 0) < gapMs) continue;
        reviewed.set(revKey, t);
        const thesis = thesisFor(tk), ask = num(m[side + '_ask_dollars']), closeMs = Date.parse(m.close_time ?? '');
        const minsLeft = Number.isFinite(closeMs) ? Math.max(0, Math.round((closeMs - t) / 60_000)) : null;
        const byTag = watcherName.toLowerCase();
        const peakNote = pk > avg + 0.01 ? ` (peaked ${cents(pk)}, +${money(peakGainUSD)}; now ${curGainUSD >= 0 ? '+' : ''}${money(curGainUSD)})` : '';
        const ctx = `${tk} (${tierOf}): you hold ${count} ${side.toUpperCase()} at avg ${cents(avg)}, bid/ask now ${cents(bid)}/${cents(ask)}${peakNote}${minsLeft !== null ? `, closes in ${minsLeft}m` : ''}. ${thesis ? 'Original reason: "' + thesis + '". ' : ''}`;
        if (reviewStop) {
          add('high', `Stop hit on ${String(tk)} (${tierOf}): ${side.toUpperCase()} ${cents(bid)} vs avg ${cents(avg)} — ${watcherName} reviewing, not auto-selling`, t);
          forceWatch = `STOP-LOSS REVIEW for ${ctx}(past the ${sl}% stop). Re-research live facts now (live spot price vs strike, score, game state, news). If the facts still say this side can win (a winner in a losing position or noisy dip), HOLD. Only if live facts clearly show it loses, SELL all ${count} at the bid (kalshi sell ${tk} ${side} ${count} <bid> --confirm --by=${byTag}). Say which and why`;
        } else if (reviewTake) {
          add('high', `Take-profit zone on ${String(tk)} (${tierOf}): ${side.toUpperCase()} ${cents(bid)} vs avg ${cents(avg)} — ${watcherName} reviewing`, t);
          forceWatch = `TAKE-PROFIT REVIEW for ${ctx}(reached ${tp}% take-profit zone). Weigh the gain already on the table against the risk of holding to close. If live facts make this a near-certainty worth riding to $1, HOLD. If momentum can still swing or the remaining upside is not worth risking this profit, SELL (all or partial) at the bid (kalshi sell ${tk} ${side} ${count} <bid> --confirm --by=${byTag}). Say which and why`;
        } else {
          const kind = why === 'profit-floor' ? 'PROFIT-FLOOR REVIEW' : 'PROFIT-PROTECT REVIEW';
          add('high', `Gain pulling back on ${String(tk)}: ${side.toUpperCase()} peaked ${cents(pk)}, now ${cents(bid)} (avg ${cents(avg)}) — ${watcherName} reviewing`, t);
          forceWatch = `${kind} for ${ctx}This position was solidly up and is giving back gains. Check live facts right now: is the remaining upside worth risking the profit left on the table, or could this turn into a loss? If risk is high or close is a coin-flip, SELL now to lock in profit (kalshi sell ${tk} ${side} ${count} <bid> --confirm --by=${byTag}); only HOLD if live facts strongly favor winning. Say which and why`;
        }
        continue;
      }
      exiting.set(tk, t);
      try {
        // Exits must fill: an IOC at the exact bid misses whenever the price is falling (0/54 sold on Dec 20). The limit is a floor;
        // Kalshi still fills at the best bids available, so the room below is only used if the book really is that low.
        const slipC = num(Rp.sellSlipCents); // sellSlipCents: sell within N¢ of the best bid only; unfilled → retried 10s later at the new bid
        const floor = slipC !== null ? Math.max(0.01, Math.round((bid - slipC / 100) * 100) / 100) : Math.max(0.01, Math.round((bid - (why === 'stop-loss' ? (Rp.smartStop === true ? Math.max(0.05, bid * 0.08) : Math.max(0.10, bid * 0.15)) : 0.03)) * 100) / 100);
        const r = await trader.order({ action: 'sell', outcome: side, ticker: tk, count, price: floor, mode, confirm: true, owner: true, by: 'auto-' + why });
        add('high', r.sent ? `Auto ${why}: sold ${r.filled ?? 0}/${count} ${side.toUpperCase()} ${String(tk)} @ ${cents(bid)} (floor ${cents(floor)}, avg ${cents(avg)})` : `Auto ${why} blocked on ${String(tk)}: ${(r.blocked ?? []).join('; ')}`, t);
      } catch (e) { add('high', `Auto ${why} failed on ${String(tk)}: ${String(e?.message ?? e)}`, t); }
    }
  }

  const thesisFor = tk => { try { const l = fs.readFileSync(TRADES, 'utf8').trim().split('\n').reverse(); for (const x of l) { try { const e = JSON.parse(x); if (e.ticker === tk && e.action === 'buy' && e.accepted && e.thesis) return String(e.thesis).slice(0, 300); } catch {} } } catch {} return null; };

  async function maybeWake() {
    if (wakeBusy || !pending.length) return;
    const t = now(); wakeTimes = wakeTimes.filter(x => t - x < 3600_000);
    if (t - lastWake < L.wakeGapMs || wakeTimes.length >= L.wakesPerHour) return;
    const batch = pending.splice(0, pending.length); wakeBusy = true; lastWake = t; wakeTimes.push(t);
    try { const r = await wake({ digest: lastDigest, events: batch }); if (r === 'busy') { pending.unshift(...batch); lastWake = t - L.wakeGapMs + 15_000; } }
    catch { /* a failed wake never stops the watch */ }
    finally { wakeBusy = false; }
  }

  // Claude on watch: wakes on events (gap watchGapMs) and on a heartbeat while in play, independent of the Local AI.
  async function maybeWatch(active) {
    if (!watch || watchBusy || !active) return;
    const t = now(); watchTimes = watchTimes.filter(x => t - x < 3600_000);
    const due = forceWatch || (watchPending.length ? t - lastWatch >= L.watchGapMs : t - lastWatch >= L.watchBeatMs);
    if (!due || (!forceWatch && watchTimes.length >= L.watchPerHour)) return;
    const batch = watchPending.splice(0, watchPending.length), reason = forceWatch ?? (batch.length ? 'account events' : 'routine check while a market is in play'); forceWatch = null;
    watchBusy = true; lastWatch = t; watchTimes.push(t);
    try { await watch({ digest: lastDigest, events: batch, reason }); }
    catch { /* a failed watch never stops the poller */ }
    finally { watchBusy = false; }
  }

  async function tick() {
    let next = L.idleMs;
    try {
      const s = await sample(!primed); diff(s); updatePeaks(s); if (primed) await autoExits(s);
      if (s.active || lastActive) {
        lastDigest = digest(s);
        writeOut({ at: new Date(now()).toISOString(), active: s.active, mode, digest: lastDigest, events: events.slice(-L.events), limits: { pollMs: L.activeMs, wakeGapMs: L.wakeGapMs, wakesPerHour: L.wakesPerHour } });
        const highs = pending.filter(e => e.sev === 'high' && !e.pushed); for (const e of highs) { e.pushed = true; push(`🎯 Kalshi: ${e.text}`).catch?.(() => {}); }
        maybeWake(); maybeWatch(s.active);
      }
      lastActive = s.active; next = s.active ? L.activeMs : L.idleMs; backoff = 0;
    } catch (e) {
      if (e.status === 429) backoff = Math.min(L.maxBackoffMs, backoff ? backoff * 2 : 10_000);
      else if (e.status === 401 || e.status === 403 || e.status === 409) { access = null; backoff = L.maxBackoffMs; }
      else backoff = Math.min(L.maxBackoffMs, backoff ? backoff * 2 : 15_000);
      next = backoff;
    }
    if (!stopped) timer = setTimer(tick, next);
    return next;
  }

  return {
    start() { if (!stopped) return; stopped = false; timer = setTimer(tick, 1_000); },
    stop() { stopped = true; if (timer) clearTimeout(timer); },
    tick, events: () => events.slice(), digest: () => lastDigest,
  };
}

/** For chats and tools: the current digest if the watch is active and fresh, else null. */
export function readLive(dataDir, { now = Date.now(), maxAgeMs = 90_000 } = {}) {
  try { const o = JSON.parse(fs.readFileSync(path.join(dataDir, 'kalshi-live.json'), 'utf8')); return o.active && now - Date.parse(o.at) <= maxAgeMs ? o : null; } catch { return null; }
}
export function watchTicker(dataDir, ticker, minutes = 120, now = Date.now()) {
  if (!/^[A-Z0-9][A-Z0-9._-]{0,99}$/i.test(String(ticker ?? ''))) throw new Error('Invalid Kalshi ticker.');
  const f = path.join(dataDir, 'kalshi-watch.json'); let w = {}; try { w = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
  for (const k of Object.keys(w)) if (Number(w[k]) <= now) delete w[k];
  const mins = Math.max(0, Math.min(24 * 60, Number(minutes) || 0));
  if (mins === 0) delete w[ticker]; else { if (!w[ticker] && Object.keys(w).length >= 6) throw new Error('Already watching 6 markets; stop one first.'); w[ticker] = now + mins * 60_000; }
  fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(f, JSON.stringify(w), { mode: 0o600 });
  return { watching: Object.fromEntries(Object.entries(w).map(([k, v]) => [k, new Date(v).toISOString()])) };
}
