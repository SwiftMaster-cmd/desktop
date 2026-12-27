// Guarded Kalshi trading: every order passes guard() against owner-approved rules before it is signed.
// Rules:  ~/.local/share/kalshi-bot/rules.json  (approved=false until the owner agrees to the numbers in chat; a null cap = no cap, owner's choice)
// Stop:   ~/.local/state/kalshi-bot/STOP        (present = no new orders; cancels still work)
// Log:    ~/.local/state/kalshi-bot/trades.jsonl
// Buys preview by default; --confirm sends. Sells (reduce-only) and resting orders are owner-only unless rules.agentsAct=true. No funding, withdrawals or key changes exist.
import { blockedPrefix } from './blocked.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { swingOwned } from './swing.mjs';
import { worth, worthLine, historyDir } from './history.mjs';
import { effectiveRules, buildSplits, savePreset, getPreset, listPresets, deletePreset, presetsFile } from './rulesets.mjs';

// agentsAct: agents (Claude/Codex/Local AI) may sell and leave resting orders on their own, no --owner needed.
// wakeActs: the live watch's Local AI wake may buy/sell/cancel/stop, not just report.
// stopLossPct / takeProfitPct: the live watch itself sells a whole position when its bid falls/rises that far from the average cost (null = off).
export const DEFAULT_RULES = Object.freeze({ approved: false, mode: 'live', maxOrderUSD: 10, maxDayUSD: 25, maxWeekUSD: 100, maxContracts: 100, feeRate: 0.07,
  agentsAct: false, wakeActs: false, aiProvider: 'antigravity', stopLossPct: null, takeProfitPct: null, exitMode: 'risk', stopHoldPct: 60, // stopHoldPct: no stop-loss sell while the held side still bids at or above this % (owner, Dec 20: an 86¢ BTC Down was stopped at 79¢ and won)
  maxLongshotUSD: null, maxTossupUSD: null, maxFavoriteUSD: null, // stake per market by the odds you buy at: <35¢, 35–65¢, >65¢ (null = no cap)
  maxLongshotPct: null, maxTossupPct: null, maxFavoritePct: null, // same, as % of account value (cash + positions) at order time
  maxParlayPct: null, parlayMaxPremiumPct: 10, parlayMaxLegs: 7, // parlays (multi-leg combos): own stake cap, max legs (up to 7), block if priced too far above legs multiplied
  preReview: ['longshot', 'parlay'], // tiers where a second, independent Claude must research and agree before a buy is sent
  stopReview: ['longshot'], // tiers where a stop-loss hit asks Claude (hold a winner in a losing position, sell a loser) instead of selling blind
  requireThesis: false, minEdgePct: null, categories: null, // buys need --prob (your own win chance) and --why (who/what/history); edge = prob - all-in price; categories = allowed Kalshi categories
  historyGate: true, historyMinCents: 0, historyMinN: 30, // buys must not have lost money in similar past markets (same price, time left, sport, series, swing shape) once there are historyMinN of them
  swing: false, // crypto swing trader (kalshi/swing.mjs) on/off
  minPrice: null, // no single-market buys priced under this (lottery tickets); parlays exempt
  requireFacts: false, // --why must carry concrete facts: 80+ characters with at least two numbers (records, rankings, stats, score, odds)
  forceDeploy: false, // hunter must fill the deploy target even without an edge (owner choice); stop-loss still cuts losers
  deployTargetPct: null, // the hunter keeps about this much of the account in play (re-hunts whenever below it, e.g. after a game settles)
  maxPerSeries: null, // at most this many markets held at once in one sport/series (variety)
  allowWeather: false, // owner: no weather markets (temperature, rain, snow, storms) for anyone
  maxOpenMarkets: null, maxTotalPct: null, // how many markets at once (held or resting), and all of them together as % of account value
  note: 'Owner must agree to these numbers in chat before approved=true. Caps count worst-case cost (contracts x price + estimated fee).' });
const usd = n => '$' + (Math.round(n * 100) / 100).toFixed(2);
// Sport of a market from its series ticker (KXNBAPTS -> NBA, KXBTC15M -> CRYPTO, KXESOCCERGAME -> ESOCCER); game = the shared game code (26DEC13NOPSAC).
const SPORTS = ['NCAAMB', 'NCAAWB', 'NCAAF', 'NBA', 'WNBA', 'NFL', 'NHL', 'MLB', 'EUROLEAGUE', 'ESOCCER', 'EPL', 'UCL', 'LALIGA', 'SERIEA', 'BUNDESLIGA', 'LIGAMX', 'MLS', 'ATP', 'WTA', 'ITF', 'UFC', 'BOXING', 'VOLLEYBALL', 'DOTA2', 'LOL', 'CS2', 'VALORANT', 'EBASKETBALL', 'EFOOTBALL', 'T20', 'CRICKET'];
const CRYPTO = /^KX(BTC|ETH|SOL|XRP|BCH|DOGE|LTC|ADA|AVAX|LINK|SHIBA|HYPE|BNB|ZEC|NEAR|CRYPTOLEAD)/, FX = /^KX(EURUSD|EURJPY|EURGBP|USD|GBP|AUD|JPY|CAD|MXN|CNH)/, COMMOD = /^KX(GOLD|SILVER|WTI|BRENT|NATGAS|COPPER|PLATINUM|PALLADIUM)/, WEATHER = /^(KX)?(TEMP|HIGH|LOW|RAIN|SNOW|YEARLOW|AVGT|WINDSPEED|WEEKHT|CDD|HDD|FIRSTSNOW|HUR|TROPSTORM|DROUGHT|MSPDAILYSNOW|SLCSNOW|USCLIMATE)/;
export const sportOf = ticker => { const s = String(ticker).split('-')[0]; if (/^KXMVE/.test(s)) return 'PARLAY'; if (CRYPTO.test(s)) return 'CRYPTO'; if (FX.test(s)) return 'FX'; if (COMMOD.test(s)) return 'COMMOD'; if (WEATHER.test(s)) return 'WEATHER'; const hit = SPORTS.find(x => s.startsWith('KX' + x)); return hit ?? s; };
export const gameOf = ticker => String(ticker).split('-')[1] ?? null;
export const oddsTier = p => p < 0.35 ? 'longshot' : p <= 0.65 ? 'tossup' : 'favorite';
const fixed4 = n => (Math.round(n * 10000) / 10000).toFixed(4);
const num = v => v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const chicagoDay = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
function weekStart(ms) { const day = chicagoDay(ms), d = new Date(day + 'T12:00:00Z'), dow = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - dow); return d.toISOString().slice(0, 10); }
export const estimateFee = (count, price, rate) => Math.ceil(rate * count * price * (1 - price) * 100 - 1e-9) / 100; // Kalshi general fee schedule, rounded up to the cent

export function createKalshiTrader({ connection, home = homedir(), now = () => Date.now(), reviewer = null, sleepMs = 1100, presets = presetsFile() } = {}) {
  const ruleDir = path.join(home, '.local/share/kalshi-bot'), stateDir = path.join(home, '.local/state/kalshi-bot');
  const RULES = path.join(ruleDir, 'rules.json'), STOP = path.join(stateDir, 'STOP'), LOG = path.join(stateDir, 'trades.jsonl'), LOCK = path.join(stateDir, '.order.lock');
  const ensure = () => {
    fs.mkdirSync(ruleDir, { recursive: true, mode: 0o700 }); fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(RULES)) fs.writeFileSync(RULES, JSON.stringify(DEFAULT_RULES, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  };
  const rules = () => { ensure(); const r = JSON.parse(fs.readFileSync(RULES, 'utf8')); return { ...DEFAULT_RULES, ...r, approved: r.approved === true }; };
  const entries = () => { try { return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
  const log = e => { ensure(); fs.appendFileSync(LOG, JSON.stringify({ at: new Date(now()).toISOString(), ...e }) + '\n', { mode: 0o600 }); };
  function spent(mode, sleeve = null) {
    const t = now(), day = chicagoDay(t), week = weekStart(t); let d = 0, w = 0;
    for (const e of entries()) {
      if (e.type !== 'order' || e.dry || e.mode !== mode || e.action !== 'buy' || !e.at || !(e.accepted || e.uncertain)) continue;
      if (sleeve && (e.sleeve ?? null) !== sleeve) continue; // a split counts only its own spend
      const ms = Date.parse(e.at), cost = Number(e.countedUSD ?? e.maxCostUSD) || 0;
      if (chicagoDay(ms) === day) d += cost; if (weekStart(ms) >= week && ms <= t) w += cost;
    }
    return { day: d, week: w };
  }
  function withLock(fn) {
    ensure(); let fd;
    try { fd = fs.openSync(LOCK, 'wx', 0o600); }
    catch { const age = now() - fs.statSync(LOCK).mtimeMs; if (age < 60_000) throw new Error('Another Kalshi order is in progress. Try again in a minute.'); fs.unlinkSync(LOCK); fd = fs.openSync(LOCK, 'wx', 0o600); }
    const release = () => { fs.closeSync(fd); try { fs.unlinkSync(LOCK); } catch {} };
    return Promise.resolve().then(fn).finally(release);
  }
  // Whole book: signed size per market (+ YES / - NO) and cost basis; resting buys only when a portfolio-wide rule needs them.
  async function book(reader, subaccount, withResting) {
    const held = new Map(); let exposure = 0, cursor = '';
    for (let page = 0; ; page++) {
      if (page === 5) throw new Error('Too many positions to verify; no order sent.');
      const q = new URLSearchParams({ subaccount: String(subaccount), limit: '100' }); if (cursor) q.set('cursor', cursor);
      const data = await reader.read('/portfolio/positions?' + q), list = data.market_positions;
      if (!Array.isArray(list)) throw new Error('Kalshi positions were unreadable; no order sent.');
      for (const row of list) { const v = num(row.position_fp) ?? num(row.position); if (v === null) throw new Error('Position size unreadable; no order sent.'); if (v) { held.set(row.ticker, v); exposure += Math.abs(num(row.market_exposure_dollars) ?? 0); } }
      cursor = data.cursor || ''; if (!cursor) break;
    }
    const resting = new Map();
    if (withResting) {
      let oc = '', list = [];
      for (let page = 0; page < 5; page++) { // the account reader allows only subaccount/limit(≤100)/cursor, so filter resting here
        const q = new URLSearchParams({ subaccount: String(subaccount), limit: '100' }); if (oc) q.set('cursor', oc);
        const data = await reader.read('/portfolio/orders?' + q); if (!Array.isArray(data.orders)) throw new Error('Kalshi resting orders were unreadable; no order sent.');
        list.push(...data.orders); oc = data.cursor || ''; if (!oc) break;
      }
      for (const o of list) { if (o.status !== 'resting') continue; const n = num(o.remaining_count_fp) ?? num(o.remaining_count) ?? 0, pr = num(o.side === 'no' ? o.no_price_dollars : o.yes_price_dollars) ?? 0; resting.set(o.ticker, (resting.get(o.ticker) ?? 0) + (o.action === 'sell' ? 0 : n * pr)); }
    }
    return { held, exposure, resting };
  }
  const onTick = (m, yesPrice) => {
    const ranges = Array.isArray(m.price_ranges) ? m.price_ranges : [];
    if (!ranges.length) return Math.abs(yesPrice * 100 - Math.round(yesPrice * 100)) < 1e-6;
    return ranges.some(r => { const s = num(r.start), e = num(r.end), st = num(r.step); if (s === null || e === null || !st) return false; if (yesPrice < s - 1e-9 || yesPrice > e + 1e-9) return false; const k = (yesPrice - s) / st; return Math.abs(k - Math.round(k)) < 1e-6; });
  };

  // action buy|sell, outcome yes|no, price = price of the chosen outcome in dollars (0-1).
  async function order({ action, outcome, ticker, count, price, mode, confirm = false, owner = false, rest = false, by = 'agent', prob = null, why: thesis = null, legs: legProbs = null, sleeve = null }) {
    // Swing orders size against the whole account (owner, Dec 23: 20% per bet), not a split's share; splits budget the hunters.
    const R = by === 'swing' && !sleeve ? rules() : effectiveRules(rules(), sleeve); mode ??= R.mode; const why = [], warn = [];
    if (!['buy', 'sell'].includes(action) || !['yes', 'no'].includes(outcome)) throw new Error('Use buy|sell yes|no.');
    count = Number(count); price = Number(price);
    if (!/^[A-Z0-9][A-Z0-9._-]{0,99}$/i.test(ticker ?? '')) throw new Error('Invalid market ticker.');
    if (!Number.isFinite(count) || count <= 0 || Math.abs(count * 100 - Math.round(count * 100)) > 1e-6) throw new Error('Count must be a positive number of contracts (up to 2 decimals).');
    if (!Number.isFinite(price) || price <= 0 || price >= 1) throw new Error('Price is the ' + outcome.toUpperCase() + ' price in dollars, between 0 and 1 (e.g. 0.42).');
    if (!R.approved) why.push('trading rules are not approved by the owner yet');
    if (fs.existsSync(STOP)) why.push('trading is stopped (kalshi resume to undo)');
    if (mode !== R.mode) why.push(`rules are for ${R.mode} mode, not ${mode}`);
    const agentOk = owner || R.agentsAct === true;
    if (action === 'sell' && !agentOk) why.push('selling is owner-only (rules agentsAct=false; --owner when the owner asks for this sale)');
    if (rest && !agentOk) why.push('resting (good-till-canceled) orders are owner-only (rules agentsAct=false)');
    if (rest && action === 'sell') why.push('sells are immediate-or-cancel only');
    // The swing trader times its own exits (sell when up; hold losers while they still bounce). Stop-losses and other agents keep off its positions; owner and Antigravity supervisor may exit them.
    if (action === 'sell' && !['swing', 'owner', 'antigravity'].includes(by) && swingOwned(home).has(ticker)) why.push('the swing trader manages this position (owner can still sell with --by=owner)');
    if (R.maxContracts != null && count > R.maxContracts) why.push(`${count} contracts is over the ${R.maxContracts}-contract cap`);
    const yesPrice = outcome === 'yes' ? price : 1 - price, side = (action === 'buy') === (outcome === 'yes') ? 'bid' : 'ask';
    const fee = estimateFee(count, price, R.feeRate), maxCost = action === 'buy' ? count * price + fee : 0;
    const access = await connection.tradeAccess(mode), market = (await access.writer.market(ticker)).market;
    if (!market || typeof market !== 'object') throw new Error('Market unreadable; no order sent.');
    if (market.status !== 'active') why.push(`market is ${market.status ?? 'not active'}`);
    if (market.market_type && market.market_type !== 'binary') why.push('only yes/no (binary) markets are supported');
    if (!onTick(market, yesPrice)) why.push(`price ${fixed4(price)} is not on this market's price grid`);
    let category = null, edge = null, parlay = null;
    const legList = Array.isArray(market.mve_selected_legs) ? market.mve_selected_legs.filter(l => l && typeof l.market_ticker === 'string') : [];
    if (action === 'buy' && legList.length) {
      // Parlay: value comes from the legs. Your chance = your leg chances multiplied (all must hit); the price must not be a big premium over the legs' own prices.
      parlay = { legs: legList.map(l => ({ ticker: l.market_ticker, side: l.side === 'no' ? 'no' : 'yes' })) };
      if (outcome !== 'yes') why.push('parlays: buy YES (all legs hit) only');
      if (R.parlayMaxLegs != null && parlay.legs.length > R.parlayMaxLegs) why.push(`parlay has ${parlay.legs.length} legs; max ${R.parlayMaxLegs}`);
      if (num(market.allowed_leg_misses) > 0) why.push('parlays that allow missed legs are not supported yet');
      const own = typeof legProbs === 'string' ? legProbs.split(',').map(Number) : Array.isArray(legProbs) ? legProbs.map(Number) : null;
      if (!own || own.length !== parlay.legs.length || own.some(x => !(x > 0 && x < 1))) why.push(`parlay needs --legs with your chance for each of its ${parlay.legs.length} legs, in order (e.g. --legs=0.7,0.65,...)`);
      else { parlay.ownLegs = own; parlay.ownProb = Math.round(own.reduce((a, b) => a * b, 1) * 10000) / 10000; prob = parlay.ownProb; }
      try {
        const got = new Map(); for (let i = 0; i < parlay.legs.length; i += 20) for (const m of (await access.writer.markets(parlay.legs.slice(i, i + 20).map(l => l.ticker))).markets ?? []) got.set(m.ticker, m);
        parlay.legPrices = parlay.legs.map(l => { const m = got.get(l.ticker); return m ? num(m[l.side + '_ask_dollars']) : null; });
        if (parlay.legPrices.some(x => !(x > 0))) why.push('a parlay leg has no live price; cannot value it');
        else {
          parlay.legsImplied = Math.round(parlay.legPrices.reduce((a, b) => a * b, 1) * 10000) / 10000;
          const premium = Math.round((price / parlay.legsImplied - 1) * 1000) / 10; parlay.premiumPct = premium;
          if (R.parlayMaxPremiumPct != null && premium > R.parlayMaxPremiumPct) why.push(`parlay costs ${premium}% more than its legs multiplied (${(parlay.legsImplied * 100).toFixed(1)}¢); max ${R.parlayMaxPremiumPct}%`);
          own?.forEach((x, i) => { if (own.length === parlay.legs.length && x < parlay.legPrices[i]) why.push(`leg ${i + 1} (${parlay.legs[i].ticker}): your ${Math.round(x * 100)}% is below its own price ${Math.round(parlay.legPrices[i] * 100)}¢ — a parlay only adds value when every leg is a good bet`); });
        }
      } catch { why.push('parlay legs unreadable; cannot value it'); }
    }
    if (action === 'buy') { const bp = blockedPrefix(ticker); if (bp) why.push(`${bp.replace(/^KX/, '')} markets are blocked on every account by the owner (paper watch only)`); }
    if (action === 'buy') {
      const pr = prob === null || prob === undefined || prob === '' ? null : Number(prob), allIn = price + fee / count;
      if (!parlay && R.minPrice != null && price < R.minPrice) why.push(`${Math.round(price * 100)}¢ is under the ${Math.round(R.minPrice * 100)}¢ floor — no lottery tickets`);
      if (R.requireFacts && (typeof thesis !== 'string' || thesis.trim().length < 80 || (thesis.match(/\d+(?:\.\d+)?/g) ?? []).length < 2)) why.push('--why needs concrete researched facts: 80+ characters with at least two numbers (form, record, ranking, stat rate, score, injury count)');
      if (R.requireThesis) {
        if (!(pr > 0 && pr < 1)) why.push('needs --prob: your own chance this side wins (0-1), from research, not the market price');
        if (typeof thesis !== 'string' || thesis.trim().length < 40) why.push('needs --why: who/what this is, recent form or history, and why the market is wrong (40+ characters)');
      }
      if (pr > 0 && pr < 1) { edge = Math.round((pr - allIn) * 1000) / 10; if (R.minEdgePct != null && edge < R.minEdgePct) why.push(`edge ${edge} pts (your ${Math.round(pr * 100)}% vs ${(allIn * 100).toFixed(1)}¢ all-in) is under the ${R.minEdgePct}-pt minimum`); }
      if (Array.isArray(R.categories) && R.categories.length) {
        try { category = (await access.writer.event(market.event_ticker)).event?.category ?? null; } catch { category = null; }
        if (!category) why.push('market category unreadable; categories rule cannot be checked');
        else if (!R.categories.some(c => c.toLowerCase() === category.toLowerCase())) why.push(`${category} is not an allowed category (${R.categories.join(', ')})`);
      }
    }
    const wide = action === 'buy' && (R.maxOpenMarkets != null || R.maxTotalPct != null);
    const B = await book(access.reader, access.subaccount, wide), held = B.held.get(ticker) ?? 0; // + = YES contracts, - = NO contracts
    if (action === 'buy' && market.event_ticker) { // never bet both sides of one game: another market in the same event already held
      const ev = String(market.event_ticker), other = [...B.held.keys()].find(t => t !== ticker && t.startsWith(ev + '-'));
      if (other) why.push(`you already hold ${other} in this same game; buying ${ticker} would bet against yourself`);
    }
    if (action === 'buy' && (outcome === 'yes' ? held < 0 : held > 0)) why.push(`you hold ${Math.abs(held)} ${held > 0 ? 'YES' : 'NO'} here; this would close it instead of buying ${outcome.toUpperCase()} — sell first`);
    if (action === 'sell' && (outcome === 'yes' ? held < count : -held < count)) why.push(`you hold ${outcome === 'yes' ? Math.max(held, 0) : Math.max(-held, 0)} ${outcome.toUpperCase()}; cannot sell ${count}`);
    if (action === 'buy' && !R.allowWeather && sportOf(ticker) === 'WEATHER') why.push(`${ticker} is a weather market; weather betting is off`);
    if (action === 'buy') {
      const s = spent(mode, R.sleeve ?? null);
      const tier = parlay ? 'parlay' : oddsTier(price), T = tier[0].toUpperCase() + tier.slice(1), tierPct = R['max' + T + 'Pct'];
      const value = access.balanceUSD != null && access.portfolioValueUSD != null ? access.balanceUSD + access.portfolioValueUSD : null;
      if (tierPct != null && value === null) why.push('account value unreadable, so the ' + tier + ' % cap cannot be checked');
      const capPct = by === 'swing' && R.swingTradePct != null ? R.swingTradePct : tierPct; // swings size by their own % (owner: 20%)
      const caps = [by === 'swing' ? null : R['max' + T + 'USD'], capPct != null && value !== null ? Math.floor(value * capPct) / 100 : null].filter(c => c != null), tierCap = caps.length ? Math.min(...caps) : null;
      const capNote = capPct != null && value !== null ? ` (${capPct}% of ${usd(value)} account)` : '';
      const sameSide = outcome === 'yes' ? Math.max(held, 0) : Math.max(-held, 0), stake = maxCost + sameSide * price;
      if (tierCap != null && stake > tierCap) why.push(`${usd(stake)} in this market (${sameSide ? 'incl. ' + sameSide + ' held, ' : ''}${tier} at ${Math.round(price * 100)}¢) is over the ${tier} cap ${usd(tierCap)}${capNote}`);
      const open = new Set([...B.held.keys(), ...B.resting.keys()]);
      const sport = sportOf(ticker), sameSport = [...open].filter(t => sportOf(t) === sport && t !== ticker).length;
      if (R.maxPerSeries != null && by !== 'swing' && !open.has(ticker) && sameSport >= R.maxPerSeries) why.push(`already ${sameSport} bets in ${sport}; the limit is ${R.maxPerSeries} per sport — pick another sport`);
      const game = gameOf(ticker), sameGame = !['CRYPTO', 'FX', 'COMMOD'].includes(sport) && game ? [...B.held.keys()].find(t => t !== ticker && sportOf(t) === sport && gameOf(t) === game) : null;
      if (sameGame) why.push(`already betting this game via ${sameGame}; one bet per game so not everything rides on one result`);
      if (R.maxOpenMarkets != null && !open.has(ticker) && open.size >= R.maxOpenMarkets) why.push(`already in ${open.size} markets; the limit is ${R.maxOpenMarkets} at once`);
      if (R.maxTotalPct != null) {
        const restingCost = [...B.resting.values()].reduce((a, b) => a + b, 0), total = B.exposure + restingCost + maxCost, lim = value === null ? null : Math.floor(value * R.maxTotalPct) / 100;
        if (lim === null) why.push('account value unreadable, so the total cap cannot be checked');
        else if (total > lim) why.push(`all bets together would be ${usd(total)}, over ${R.maxTotalPct}% of the ${usd(value)} account (${usd(lim)})`);
      }
      if (R.maxOrderUSD != null && maxCost > R.maxOrderUSD) why.push(`${usd(maxCost)} is over the per-order cap ${usd(R.maxOrderUSD)}`);
      if (R.maxDayUSD != null && s.day + maxCost > R.maxDayUSD) why.push(`would make today ${usd(s.day + maxCost)}, over the daily cap ${usd(R.maxDayUSD)}`);
      if (R.maxWeekUSD != null && s.week + maxCost > R.maxWeekUSD) why.push(`would make this week ${usd(s.week + maxCost)}, over the weekly cap ${usd(R.maxWeekUSD)}`);
      if (access.balanceUSD === null || access.balanceUSD < maxCost) why.push(`cash ${access.balanceUSD === null ? 'unreadable' : usd(access.balanceUSD)} is below the worst-case cost ${usd(maxCost)}`);
    }
    const ask = num(outcome === 'yes' ? market.yes_ask_dollars : market.no_ask_dollars), bid = num(outcome === 'yes' ? market.yes_bid_dollars : market.no_bid_dollars);
    if (action === 'buy' && !rest && ask !== null && price < ask) warn.push(`limit ${fixed4(price)} is below the ask ${fixed4(ask)}; an immediate order will likely not fill`);
    // History check (owner: every bet is checked against what the same situation paid before). Swing runs its own check.
    let history = null;
    if (action === 'buy' && !legList.length && by !== 'swing') {
      try {
        const expMs = Date.parse(market.expected_expiration_time ?? market.close_time ?? ''), minutesLeft = Math.max(0, (expMs - now()) / 60_000);
        let pathSoFar = []; try { pathSoFar = JSON.parse(fs.readFileSync(path.join(historyDir(home), 'recorder.json'), 'utf8')).live?.[ticker]?.p ?? []; } catch {}
        history = worth({ ticker, side: outcome, ask: price, minutesLeft, pathSoFar, home });
        const enough = history.n[1] >= (R.historyMinN ?? 30); // judged on the sport/group level or finer
        if (R.historyGate !== false && by !== 'owner' && enough && history.cents < (R.historyMinCents ?? 0)) why.push(`similar past bets lost money: ${worthLine(history)} — pick a better spot`);
        else if (!enough) warn.push(`little history for this kind of bet yet (${history.n[1]} similar in this sport)`);
      } catch { /* history unavailable: no block */ }
    }
    const tif = rest ? 'good_till_canceled' : 'immediate_or_cancel';
    const body = { ticker, side, count: count.toFixed(2), price: fixed4(yesPrice), time_in_force: tif, self_trade_prevention_type: 'taker_at_cross', client_order_id: 'desk-' + randomUUID(), subaccount: access.subaccount, ...(Number.isSafeInteger(market.exchange_index) ? { exchange_index: market.exchange_index } : {}), ...(action === 'sell' ? { reduce_only: true } : {}) }; // route to the market's shard explicitly
    const summary = { mode, action, outcome, ticker, title: typeof market.title === 'string' ? market.title.slice(0, 200) : null, count, price, yesPrice: Number(fixed4(yesPrice)), side, timeInForce: tif,
      estFeeUSD: fee, maxCostUSD: Math.round(maxCost * 100) / 100, prob: prob === null || prob === undefined || prob === '' ? null : Number(prob), edgePts: edge, category, parlay, thesis: typeof thesis === 'string' ? thesis.slice(0, 500) : null, market: { status: market.status, bid, ask, closeTime: market.close_time ?? null }, heldBefore: held, history };
    const entry = { type: 'order', by, ...summary, ...(R.sleeve ? { sleeve: R.sleeve } : {}), clientOrderId: body.client_order_id };
    if (why.length) { log({ ...entry, dry: true, blocked: why }); return { ok: false, sent: false, blocked: why, warnings: warn, ...summary }; }
    const tierNow = parlay ? 'parlay' : oddsTier(price), preTiers = R.preReview === undefined ? ['longshot'] : Array.isArray(R.preReview) ? R.preReview : [];
    if (action === 'buy' && by !== 'swing' && preTiers.includes(tierNow)) { // swing trades are code-timed in seconds; a minutes-long review would miss them
      if (!confirm) warn.push(`${tierNow}: on --confirm an independent Claude reviews this bet first and must agree`);
      else {
        let rv; try { rv = reviewer ? await reviewer({ market, outcome, price, prob: Number(prob), thesis, tier: tierNow, parlay }) : { ok: false, note: 'no reviewer available' }; } catch (e) { rv = { ok: false, note: String(e?.message ?? e) }; }
        summary.review = rv;
        const allIn = price + fee / count, rEdge = rv.prob != null ? Math.round((rv.prob - allIn) * 1000) / 10 : null;
        if (!rv.ok) why.push(`second-opinion review failed (${rv.note}); not sent`);
        // Force deploy requires real facts first; block clear losers (>4¢ below all-in on longshots/parlays, >3¢ on toss-ups)
        // instead of blocking fair-value ~1-3¢ vig PASSes on liquid sports underdogs.
        else if (R.forceDeploy === true && rv.info === false) why.push(`second opinion found no solid information on this event: ${rv.note}`);
        else if (R.forceDeploy === true && rv.prob != null) {
          const tol = ['longshot', 'parlay'].includes(tierNow) ? 0.04 : 0.03;
          if (rv.prob < allIn - tol) why.push(`second opinion: clear loser — its ${Math.round(rv.prob * 100)}% vs ${(allIn * 100).toFixed(1)}¢ all-in: ${rv.note}`);
        }
        else if (rv.verdict !== 'BUY') why.push(`second opinion says PASS at ${Math.round(rv.prob * 100)}%: ${rv.note}`);
        else if (R.minEdgePct != null && rEdge < R.minEdgePct) why.push(`second opinion agrees but its ${Math.round(rv.prob * 100)}% gives only ${rEdge} pts edge (min ${R.minEdgePct})`);
        if (why.length) { log({ ...entry, dry: true, blocked: why, review: rv }); return { ok: false, sent: false, blocked: why, warnings: warn, ...summary }; }
        entry.review = rv;
      }
    }
    if (!confirm) { log({ ...entry, dry: true }); return { ok: true, sent: false, preview: true, warnings: warn, next: 'Re-run with --confirm to send this exact order.', ...summary }; }
    return withLock(async () => {
      // Fund the market's exchange shard from the account's other shards if needed (Kalshi's app does this automatically; the API does not).
      if (action === 'buy' && Number.isSafeInteger(market.exchange_index) && access.writer.shardBalances) {
        try {
          const shard = market.exchange_index, need = Math.ceil((maxCost + 0.02) * 100) / 100;
          const readBal = async () => { for (let i = 0; ; i++) { try { return await access.writer.shardBalances(access.subaccount); } catch (e) { if (e.status !== 429 || i >= 4) throw e; await new Promise(r => setTimeout(r, 1200)); } } }; // balance reads: ~1/s at Kalshi
          await new Promise(r => setTimeout(r, sleepMs));
          let bal = await readBal(), have = bal.get(shard) ?? 0;
          if (have < need) {
            const donors = [...bal.entries()].filter(([i, v]) => i !== shard && v > 0).sort((a, b) => b[1] - a[1]);
            let short = Math.round((need - have) * 100) / 100;
            for (const [from, v] of donors) { if (short <= 0) break; const amt = Math.min(v, short); await access.writer.moveBetweenShards({ fromShard: from, toShard: shard, usd: amt, subaccount: access.subaccount, id: randomUUID() }); log({ type: 'shard-transfer', by, from, to: shard, usd: amt, ticker }); short = Math.round((short - amt) * 100) / 100; }
            for (let i = 0; i < 8 && have < need; i++) { await new Promise(r => setTimeout(r, sleepMs)); try { bal = await readBal(); have = bal.get(shard) ?? 0; } catch {} } // transfers are async; balance reads allow ~1/s
          }
        } catch (e) { log({ type: 'shard-transfer', by, ticker, error: String(e?.message ?? e).slice(0, 200) }); }
      }
      if (action === 'sell') { const now2 = (await book(access.reader, access.subaccount, false)).held.get(ticker) ?? 0, have = outcome === 'yes' ? Math.max(now2, 0) : Math.max(-now2, 0); if (have < count) return { ok: false, sent: false, blocked: [`another sale just ran; you now hold ${have} ${outcome.toUpperCase()}`], ...summary }; }
      if (action === 'buy') { const s = spent(mode, R.sleeve ?? null); if (R.maxDayUSD != null && s.day + maxCost > R.maxDayUSD || R.maxWeekUSD != null && s.week + maxCost > R.maxWeekUSD) return { ok: false, sent: false, blocked: ['caps changed while waiting'], ...summary }; }
      try {
        const r = await access.writer.createOrder(body), filled = num(r.fill_count) ?? 0, remaining = num(r.remaining_count) ?? 0, avg = num(r.average_fill_price), avgFee = num(r.average_fee_paid);
        const filledCost = action === 'buy' ? (filled * (avg !== null ? (outcome === 'yes' ? avg : 1 - avg) : price) + (avgFee !== null ? avgFee * filled : estimateFee(filled, price, R.feeRate))) : 0;
        const counted = action === 'buy' ? (rest ? Math.max(maxCost, filledCost) : filledCost) : 0;
        log({ ...entry, dry: false, accepted: true, orderId: r.order_id, fillCount: filled, remainingCount: remaining, avgYesFillPrice: avg, avgFeePaid: avgFee, countedUSD: Math.round(counted * 100) / 100 });
        return { ok: true, sent: true, orderId: r.order_id, filled, resting: rest ? remaining : 0, canceledUnfilled: rest ? 0 : Math.max(count - filled, 0), avgYesFillPrice: avg, countedUSD: Math.round(counted * 100) / 100, warnings: warn, ...summary };
      } catch (e) {
        log({ ...entry, dry: false, accepted: false, uncertain: !!e.uncertain, maxCostUSD: summary.maxCostUSD, error: e.message });
        if (/insufficient_balance/.test(e.message) && Math.round(count) !== count) throw new Error(e.message + ' This market seems to refuse part-contracts (NBA takes them; NHL/NFL refused): use a whole contract that fits the caps, or pick another market.');
        throw new Error(e.uncertain ? e.message + ' Counted against caps until checked.' : e.message);
      }
    });
  }
  async function cancel({ orderId, ticker, mode, by = 'agent' }) {
    const R = rules(); mode ??= R.mode; const access = await connection.tradeAccess(mode);
    const r = await access.writer.cancelOrder(orderId, { ticker, subaccount: access.subaccount });
    log({ type: 'cancel', by, mode, orderId, ticker, reducedBy: num(r.reduced_by) });
    return { ok: true, orderId: r.order_id, canceledContracts: num(r.reduced_by) };
  }
  async function market({ ticker, mode }) {
    const R = rules(); mode ??= R.mode; const access = await connection.tradeAccess(mode);
    let m;
    try { m = (await access.writer.market(ticker)).market ?? {}; }
    catch (e) {
      // Kalshi web links end in the EVENT ticker (one game); the tradable markets are EVENT-SIDE. List them instead of failing.
      if (e?.status !== 404 && !/not.?found/i.test(String(e?.message))) throw e;
      const host = mode === 'demo' ? 'https://external-api.demo.kalshi.co' : 'https://api.elections.kalshi.com';
      const r = await fetch(`${host}/trade-api/v2/events/${encodeURIComponent(String(ticker).toUpperCase())}`).catch(() => null), d = r?.ok ? await r.json().catch(() => null) : null;
      if (!Array.isArray(d?.markets) || !d.markets.length) throw e;
      return { event: d.event?.event_ticker ?? ticker, title: d.event?.title ?? null, note: 'That ticker is a whole game (event). Pick one of these market tickers to trade.',
        markets: d.markets.map(x => ({ ticker: x.ticker, side: x.yes_sub_title ?? null, status: x.status, yes_bid_dollars: x.yes_bid_dollars, yes_ask_dollars: x.yes_ask_dollars, no_bid_dollars: x.no_bid_dollars, no_ask_dollars: x.no_ask_dollars, close_time: x.close_time })) };
    }
    const pick = ['ticker', 'event_ticker', 'title', 'subtitle', 'yes_sub_title', 'no_sub_title', 'status', 'market_type', 'yes_bid_dollars', 'yes_ask_dollars', 'no_bid_dollars', 'no_ask_dollars', 'last_price_dollars', 'volume_24h_fp', 'open_interest_fp', 'close_time', 'result', 'can_close_early', 'price_ranges', 'rules_primary', 'mve_collection_ticker', 'allowed_leg_misses', 'mve_selected_legs'];
    const out = Object.fromEntries(pick.filter(k => m[k] !== undefined).map(k => [k, m[k]]));
    const legs = Array.isArray(m.mve_selected_legs) ? m.mve_selected_legs.filter(l => l && typeof l.market_ticker === 'string') : [];
    if (legs.length && access.writer.markets) {
      try {
        const got = new Map();
        for (let i = 0; i < legs.length; i += 20) for (const lm of (await access.writer.markets(legs.slice(i, i + 20).map(l => l.market_ticker))).markets ?? []) got.set(lm.ticker, lm);
        out.parlayLegs = legs.map(l => {
          const side = l.side === 'no' ? 'no' : 'yes', lm = got.get(l.market_ticker);
          return { ticker: l.market_ticker, side, title: lm?.yes_sub_title || lm?.title || null, bid: lm ? num(lm[side + '_bid_dollars']) : null, ask: lm ? num(lm[side + '_ask_dollars']) : null };
        });
        if (out.parlayLegs.every(l => l.ask > 0)) out.legsImplied = Math.round(out.parlayLegs.reduce((a, l) => a * l.ask, 1) * 10000) / 10000;
      } catch {}
    }
    return out;
  }
  function status() {
    const R = rules(), s = spent(R.mode);
    return { mode: R.mode, approved: R.approved, stopped: fs.existsSync(STOP), judgment: { requireThesis: R.requireThesis === true, minEdgePct: R.minEdgePct, categories: R.categories }, autonomy: { aiProvider: R.aiProvider ?? 'antigravity', preReview: R.preReview, stopReview: R.stopReview, agentsAct: R.agentsAct === true, wakeActs: R.wakeActs === true, stopLossPct: R.stopLossPct, takeProfitPct: R.takeProfitPct, exitMode: R.exitMode }, caps: { swing: R.swing === true, minPrice: R.minPrice, requireFacts: R.requireFacts === true, perSeries: R.maxPerSeries, forceDeploy: R.forceDeploy === true, deployTargetPct: R.deployTargetPct, parlayPct: R.maxParlayPct, parlayMaxPremiumPct: R.parlayMaxPremiumPct, parlayMaxLegs: R.parlayMaxLegs, openMarkets: R.maxOpenMarkets, totalPct: R.maxTotalPct, longshotPct: R.maxLongshotPct, tossupPct: R.maxTossupPct, favoritePct: R.maxFavoritePct, longshotUSD: R.maxLongshotUSD, tossupUSD: R.maxTossupUSD, favoriteUSD: R.maxFavoriteUSD, perOrderUSD: R.maxOrderUSD, dayUSD: R.maxDayUSD, weekUSD: R.maxWeekUSD, contracts: R.maxContracts },
      spent: { todayUSD: Math.round(s.day * 100) / 100, weekUSD: Math.round(s.week * 100) / 100 },
      splits: (Array.isArray(R.splits) ? R.splits : []).map((x) => { const e = effectiveRules(R, x.name), sp = spent(R.mode, x.name); return { name: x.name, pct: x.pct, preset: x.preset ?? null, perOrderUSD: e.maxOrderUSD, dayUSD: e.maxDayUSD, weekUSD: e.maxWeekUSD, totalPct: e.maxTotalPct, spentTodayUSD: Math.round(sp.day * 100) / 100 }; }), recent: entries().filter(e => !e.dry).slice(-10), rulesFile: RULES };
  }
  const stop = () => { ensure(); fs.writeFileSync(STOP, new Date(now()).toISOString() + '\n', { mode: 0o600 }); return { stopped: true }; };
  const resume = () => { try { fs.unlinkSync(STOP); } catch {} return { stopped: false }; };
  // Owner-only: change one rule parameter (the owner said the number in chat). Caps/percentages take a number or null; switches take true/false.
  const SETTABLE = { holdCrypto: 'bool', swingStopPct: 'usd', swingLossPauseMin: 'usd', swingFlat: 'bool', swingSmallPct: 'pct', swingMaxAvg: 'usd', sellSlipCents: 'usd', smartStop: 'bool', allowWeather: 'bool', stopFrom: ['avg', 'bid'], trailPct: 'pct', trailMinPct: 'pct', stopGraceSec: 'usd', aiProvider: ['antigravity', 'claude', 'auto'], historyGate: 'bool', historyMinCents: 'usd', historyMinN: 'usd', swingRisk: 'usd', swingTradePct: 'pct', swing: 'bool', swingCheap: 'bool', swingCheapPct: 'pct', swingExit: ['fair', 'risk'], swingMinAsk: 'usd', swingEnterMin: 'usd', swingEnterMax: 'usd', swingCoins: 'list', swingPaper: 'bool', swingHoldSec: 'usd', swingExitLeftSec: 'usd', swingHoldWin: 'usd', swingHoldStop: 'usd', swingHoldDrop: 'usd', swingHoldBack: 'bool', swingStopCents: 'usd', swingBuySlip: 'usd', swingMinEdge: 'usd', swingMaxAsk: 'usd', minPrice: 'usd', requireFacts: 'bool', maxPerSeries: 'usd', forceDeploy: 'bool', deployTargetPct: 'pct', maxParlayPct: 'pct', parlayMaxPremiumPct: 'pct', parlayMaxLegs: 'usd', preReview: 'list', stopReview: 'list', requireThesis: 'bool', minEdgePct: 'pct', categories: 'list', maxOpenMarkets: 'usd', maxTotalPct: 'pct', maxLongshotPct: 'pct', maxTossupPct: 'pct', maxFavoritePct: 'pct', maxLongshotUSD: 'usd', maxTossupUSD: 'usd', maxFavoriteUSD: 'usd', exitMode: ['risk', 'flat'], agentsAct: 'bool', wakeActs: 'bool', approved: 'bool', stopLossPct: 'pct', stopHoldPct: 'pct', takeProfitPct: 'pct', maxOrderUSD: 'usd', maxDayUSD: 'usd', maxWeekUSD: 'usd', maxContracts: 'usd' };
  function set({ key, value, owner = false, by = 'agent' }) {
    if (!owner) throw new Error('Changing rules is owner-only (--owner, and only with numbers the owner gave in chat).');
    const kind = SETTABLE[key]; if (!kind) throw new Error('Settable: ' + Object.keys(SETTABLE).join(', '));
    let v = String(value).toLowerCase();
    if (kind === 'list') { v = ['null', 'off', 'none', 'any'].includes(v) ? null : String(value).split(',').map(x => x.trim()).filter(Boolean); if (v && (!v.length || v.some(x => x.length > 40))) throw new Error(key + ' takes a comma list or any.'); }
    else if (Array.isArray(kind)) { if (!kind.includes(v)) throw new Error(key + ' takes ' + kind.join(' or ') + '.'); }
    else if (kind === 'bool') { if (!['true', 'false'].includes(v)) throw new Error(key + ' takes true or false.'); v = v === 'true'; }
    else if (['null', 'off', 'none'].includes(v)) v = null;
    else { v = Number(v); if (!Number.isFinite(v) || v <= 0 || (kind === 'pct' && v >= 100)) throw new Error(key + ' takes a positive number' + (kind === 'pct' ? ' under 100' : '') + ' or null.'); }
    ensure(); const raw = JSON.parse(fs.readFileSync(RULES, 'utf8')), old = raw[key]; raw[key] = v;
    const tmp = RULES + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, RULES);
    log({ type: 'rules', by, key, from: old ?? null, to: v });
    return { key, from: old ?? null, to: v };
  }
  async function deployed(mode) {
    const R = rules(); mode ??= R.mode; const a = await connection.tradeAccess(mode), B = await book(a.reader, a.subaccount, true);
    const value = a.balanceUSD != null && a.portfolioValueUSD != null ? a.balanceUSD + a.portfolioValueUSD : null, inPlay = B.exposure + [...B.resting.values()].reduce((x, y) => x + y, 0);
    return { valueUSD: value, inPlayUSD: Math.round(inPlay * 100) / 100, cashUSD: a.balanceUSD, markets: B.held.size + B.resting.size };
  }
  // Presets: publish your own rules under a name; apply one (yours or someone else's) to YOUR rules only. Never approves.
  // Splits: run 2-6 rule sets side by side on this account, each on its own % share (e.g. 60/40).
  const writeRaw = (fn, by, type) => { ensure(); const raw = JSON.parse(fs.readFileSync(RULES, 'utf8')), out = fn(raw); const tmp = RULES + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n', { mode: 0o600 }); fs.renameSync(tmp, RULES); log({ type, by, ...out }); return out; };
  const ownerOnly = (owner) => { if (!owner) throw new Error('Changing rules is owner-only (--owner, and only with numbers the owner gave in chat).'); };
  function presetSave({ name, owner = false, by = 'agent' }) { ownerOnly(owner); return savePreset({ name, by, rules: rules(), settable: Object.keys(SETTABLE) }, { file: presets, now }); }
  function presetApply({ name, owner = false, by = 'agent' }) {
    ownerOnly(owner); const p = getPreset(name, { file: presets });
    return writeRaw((raw) => { const from = {}; for (const [k, v] of Object.entries(p.rules)) { if (!Object.hasOwn(SETTABLE, k)) continue; from[k] = raw[k] ?? null; raw[k] = v; } return { preset: p.name, presetBy: p.by, changed: Object.keys(from).length }; }, by, 'preset-apply');
  }
  function presetDelete({ name, by = 'agent' }) { return deletePreset(name, by, { file: presets }); }
  function setSplits({ splits, owner = false, by = 'agent' }) {
    ownerOnly(owner);
    if (splits === null || (Array.isArray(splits) && !splits.length)) return writeRaw((raw) => { delete raw.splits; return { splits: null }; }, by, 'splits');
    const built = buildSplits(splits, { settable: Object.keys(SETTABLE), file: presets });
    return writeRaw((raw) => { raw.splits = built; return { splits: built.map(({ name, pct, preset }) => ({ name, pct, preset: preset ?? null })) }; }, by, 'splits');
  }
  return { order, cancel, market, status, stop, resume, rules, set, deployed, presets: () => listPresets({ file: presets }), presetSave, presetApply, presetDelete, setSplits };
}
