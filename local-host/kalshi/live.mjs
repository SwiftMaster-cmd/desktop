// Kalshi live watch: plain code polls the owner's account every 3 seconds while anything is in play, turns changes into
// events, and keeps a tiny digest the Local AI can hold in its 4k-token window. The model is never polled: it is only
// woken for events that matter, one run at a time, coalesced, with a minimum gap and an hourly cap.
//   dataDir/kalshi-live.json   current digest + recent events (read by Local AI chats and the kalshi_live tool)
//   dataDir/kalshi-watch.json  extra tickers to watch { TICKER: untilMs }
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { swingOwned } from './swing.mjs';

const num = v => v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const money = n => n === null || n === undefined ? '?' : (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2);
const cents = n => n === null ? '?' : Math.round(n * 100) + '¢';
const qty = r => num(r.remaining_count_fp) ?? num(r.remaining_count) ?? num(r.count_fp) ?? num(r.count) ?? 0;
const clock = ms => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const short = t => String(t ?? '').length > 26 ? '…' + String(t).slice(-25) : String(t ?? '');
export const LIVE_LIMITS = Object.freeze({ activeMs: 3_000, balanceMs: 15_000, idleMs: 60_000, maxBackoffMs: 60_000, maxMarkets: 25, digestChars: 900, events: 20,
  wakeGapMs: 45_000, wakesPerHour: 30, watchGapMs: 60_000, watchBeatMs: 60_000, watchPerHour: 60, reviewEveryMs: 600_000, moveWake: 0.05, moveNote: 0.02, closeSoonMs: 15 * 60_000, recentOrderMs: 2 * 3600_000, accessTtlMs: 5 * 60_000 });

export function createKalshiLive({ connection, trader = null, dataDir, mode = 'live', home = homedir(), now = () => Date.now(), push = async () => {}, wake = async () => null, watch = null,
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; }, limits = {} } = {}) {
  const L = { ...LIVE_LIMITS, ...limits };
  const OUT = path.join(dataDir, 'kalshi-live.json'), WATCH = path.join(dataDir, 'kalshi-watch.json'), TRADES = path.join(home, '.local/state/kalshi-bot/trades.jsonl');
  let access = null, accessAt = 0, balanceAt = 0, balanceVal = null, timer = null, stopped = true, backoff = 0, primed = false;
  let prev = { fills: new Set(), resting: new Map(), positions: new Map(), markets: new Map(), balance: null }, reported = new Map(), closeWarned = new Set();
  const exiting = new Map(); // ticker -> ms of the last auto-exit attempt
  const reviewed = new Map(); let forceWatch = null; // stop-loss reviews: ticker -> ms; the next watch run's forced reason
  const watchPending = []; let watchBusy = false, lastWatch = 0, watchTimes = [];
  const events = [], pending = []; let wakeBusy = false, lastWake = 0, wakeTimes = [], lastDigest = '', lastActive = false;

  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const writeOut = o => { fs.mkdirSync(dataDir, { recursive: true }); const tmp = OUT + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(o), { mode: 0o600 }); fs.renameSync(tmp, OUT); };
  const watched = () => { const w = readJson(WATCH, {}), t = now(); return Object.keys(w).filter(k => Number(w[k]) > t); };
  const recentOrder = () => { try { const lines = fs.readFileSync(TRADES, 'utf8').trim().split('\n').slice(-20); return lines.some(l => { try { const e = JSON.parse(l); return e.type === 'order' && !e.dry && (e.accepted || e.uncertain) && now() - Date.parse(e.at) < L.recentOrderMs; } catch { return false; } }); } catch { return false; } };
  async function getAccess() { if (!access || now() - accessAt > L.accessTtlMs) { access = await connection.tradeAccess(mode); accessAt = now(); if (access.balanceUSD != null) { balanceVal = access.balanceUSD; balanceAt = now(); } } return access; }
  const list = async (a, name, limit) => { const d = await a.reader.read(`/portfolio/${name}?` + new URLSearchParams({ subaccount: String(a.subaccount), limit: String(limit) })); return d[name === 'positions' ? 'market_positions' : name] ?? []; };

  function add(sev, text, t = now()) { const e = { at: new Date(t).toISOString(), sev, text: text.slice(0, 160) }; events.push(e); if (events.length > L.events) events.shift(); if (sev !== 'low') { pending.push(e); if (pending.length > 20) pending.shift(); if (watch) { watchPending.push(e); if (watchPending.length > 20) watchPending.shift(); } } return e; }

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
      add('high', `Filled: ${f.action ?? ''} ${qty(f)} ${side.toUpperCase()} ${short(f.ticker)} @ ${cents(p)}`, t);
    }
    if (primed) {
      for (const [id, o] of prev.resting) if (!s.resting.has(id)) { const filled = s.fills?.some(f => f.order_id === id); if (!filled) add('med', `Order ended (canceled/expired): ${o.action ?? ''} ${(o.side ?? '').toUpperCase()} ${short(o.ticker)}`, t); }
      for (const [id, o] of s.resting) if (!prev.resting.has(id)) add('low', `Resting: ${o.action ?? ''} ${qty(o)} ${(o.side ?? '').toUpperCase()} ${short(o.ticker)} @ ${cents(num(o.side === 'no' ? o.no_price_dollars : o.yes_price_dollars))}`, t);
      for (const tk of prev.positions.keys()) if (!s.held.has(tk)) add('med', `Position closed: ${short(tk)}`, t);
      if (s.balance !== null && prev.balance !== null && Math.abs(s.balance - prev.balance) >= 0.01) add('low', `Cash ${money(prev.balance)} → ${money(s.balance)}`, t);
    }
    for (const [tk, m] of s.markets) {
      const old = prev.markets.get(tk);
      if (primed && old && old.status !== m.status && m.status) add(['closed', 'determined', 'finalized', 'settled'].includes(m.status) ? 'high' : 'med', `${short(tk)} is now ${m.status}${m.result ? ' (result ' + m.result + ')' : ''}`, t);
      const close = Date.parse(m.close_time ?? ''); if (s.held.has(tk) && close && close - t > 0 && close - t <= L.closeSoonMs && !closeWarned.has(tk)) { closeWarned.add(tk); add('high', `${short(tk)} closes in ${Math.round((close - t) / 60000)} min`, t); }
      const p = s.held.get(tk), side = p ? ((num(p.position_fp) ?? num(p.position)) > 0 ? 'yes' : 'no') : 'yes';
      const bid = num(m[side + '_bid_dollars']), ask = num(m[side + '_ask_dollars']), mid = bid !== null && ask !== null ? (bid + ask) / 2 : bid ?? ask;
      if (mid !== null) { const r = reported.get(tk); if (r === undefined) reported.set(tk, mid); else if (Math.abs(mid - r) >= L.moveNote) { const big = Math.abs(mid - r) >= L.moveWake; add(big && p ? 'med' : 'low', `${short(tk)} ${side.toUpperCase()} ${cents(r)} → ${cents(mid)}`, t); reported.set(tk, mid); } }
    }
    prev = { fills: prev.fills, resting: s.resting, positions: s.held, markets: s.markets.size ? s.markets : prev.markets, balance: s.balance ?? prev.balance };
    if (prev.fills.size > 500) prev.fills = new Set([...prev.fills].slice(-200));
    primed = true;
  }

  function digest(s) {
    const t = now(), lines = [`Kalshi ${mode} ${clock(t)} · cash ${money(prev.balance)} · ${s.held.size} position${s.held.size === 1 ? '' : 's'} · ${s.resting.size} resting`];
    for (const [tk, p] of s.held) {
      const n = num(p.position_fp) ?? num(p.position), side = n > 0 ? 'YES' : 'NO', m = prev.markets.get(tk) ?? {}, k = side.toLowerCase();
      const cost = num(p.market_exposure_dollars), close = Date.parse(m.close_time ?? '');
      lines.push(`• ${short(tk)} ${side} ${Math.abs(n)} cost ${money(cost)} now ${cents(num(m[k + '_bid_dollars']))}/${cents(num(m[k + '_ask_dollars']))}${close ? ' closes ' + (close - t < 86400_000 ? Math.max(0, Math.round((close - t) / 60000)) + 'm' : new Date(close).toISOString().slice(5, 10)) : ''}`);
    }
    for (const o of s.resting.values()) lines.push(`◦ resting ${o.action ?? ''} ${qty(o)} ${(o.side ?? '').toUpperCase()} ${short(o.ticker)} @ ${cents(num(o.side === 'no' ? o.no_price_dollars : o.yes_price_dollars))}`);
    for (const [tk, m] of prev.markets) if (!s.held.has(tk) && watched().includes(tk)) lines.push(`👁 ${short(tk)} YES ${cents(num(m.yes_bid_dollars))}/${cents(num(m.yes_ask_dollars))} ${m.status ?? ''}`);
    const recent = events.slice(-6).reverse().map(e => `${clock(Date.parse(e.at))} ${e.text}`);
    let out = lines.join('\n'); if (recent.length) out += '\nRecent: ' + recent.join(' | ');
    return out.length > L.digestChars ? out.slice(0, L.digestChars - 1) + '…' : out;
  }

  // Owner-set exits (rules.stopLossPct / takeProfitPct): plain code sells the whole position at the current bid, no model involved.
  async function autoExits(s) {
    if (!trader || !s.held.size) return;
    let R; try { R = trader.rules(); } catch { return; }
    const sl = num(R.stopLossPct), tp = num(R.takeProfitPct); if (!R.approved || (!(sl > 0) && !(tp > 0))) return;
    const t = now();
    for (const [tk, p] of s.held) {
      const m = s.markets.get(tk), n = num(p.position_fp) ?? num(p.position), cost = Math.abs(num(p.market_exposure_dollars) ?? NaN);
      if (!m || m.status !== 'active' || !n || !Number.isFinite(cost) || cost <= 0) continue;
      if (t - (exiting.get(tk) ?? 0) < 60_000 || swingOwned(home).has(tk)) continue; // swing positions exit on the swing trader's own rules
      const side = n > 0 ? 'yes' : 'no', count = Math.abs(n), avg = cost / count, bid = num(m[side + '_bid_dollars']);
      if (bid === null || bid <= 0 || bid >= 1) continue;
      // flat: % of the price paid. risk (default): stop = lose sl% of the room to the nearer edge (min(avg, 1-avg)), so a 70¢ favorite
      // gets a tight stop and a 30¢ longshot a proportionate one; take-profit = capture tp% of the remaining upside (1-avg), always reachable.
      const risk = R.exitMode !== 'flat', room = Math.min(avg, 1 - avg);
      const stopAt = risk ? avg - room * sl / 100 : avg * (1 - sl / 100), takeAt = risk ? avg + (1 - avg) * tp / 100 : avg * (1 + tp / 100);
      const why = sl > 0 && bid <= stopAt + 1e-9 ? 'stop-loss' : tp > 0 && bid >= takeAt - 1e-9 ? 'take-profit' : null;
      if (!why) continue;
      // Risky tiers: a stop hit asks Claude to judge instead of selling blind — hold a winner in a losing position, sell a loser.
      const tierOf = avg < 0.35 ? 'longshot' : avg <= 0.65 ? 'tossup' : 'favorite', reviewTiers = R.stopReview === undefined ? ['longshot'] : Array.isArray(R.stopReview) ? R.stopReview : [];
      if (why === 'stop-loss' && watch && reviewTiers.includes(tierOf)) {
        if (t - (reviewed.get(tk) ?? 0) < L.reviewEveryMs) continue;
        reviewed.set(tk, t);
        const thesis = thesisFor(tk);
        add('high', `Stop hit on ${short(tk)} (${tierOf}): ${side.toUpperCase()} ${cents(bid)} vs avg ${cents(avg)} — Claude reviewing, not auto-selling`, t);
        forceWatch = `STOP-LOSS REVIEW for ${tk}: you hold ${count} ${side.toUpperCase()} at avg ${cents(avg)}, bid now ${cents(bid)} (past the ${sl}% stop). ${thesis ? 'Original reason: "' + thesis + '". ' : ''}Re-research it now (score, game state, news). If the facts still say this side wins (a winner in a losing position), HOLD. If they now say it loses, SELL all ${count} at the bid (kalshi sell ${tk} ${side} ${count} <bid> --confirm --by=claude). Say which and why`;
        continue;
      }
      exiting.set(tk, t);
      try {
        const r = await trader.order({ action: 'sell', outcome: side, ticker: tk, count, price: bid, mode, confirm: true, owner: true, by: 'auto-' + why });
        add('high', r.sent ? `Auto ${why}: sold ${r.filled ?? 0}/${count} ${side.toUpperCase()} ${short(tk)} @ ${cents(bid)} (avg ${cents(avg)})` : `Auto ${why} blocked on ${short(tk)}: ${(r.blocked ?? []).join('; ')}`, t);
      } catch (e) { add('high', `Auto ${why} failed on ${short(tk)}: ${String(e?.message ?? e)}`, t); }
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
      const s = await sample(!primed); diff(s); if (primed) await autoExits(s);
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
