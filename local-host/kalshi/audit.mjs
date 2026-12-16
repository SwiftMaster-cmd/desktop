// 15-minute Kalshi log auditor & adaptive swing tuner.
// Runs right after every 15-minute crypto window closes (:01, :16, :31, :46), inspects trades.jsonl + kalshi-swing.json
// for repeated mistakes (zero-fill sell loops, adverse crashing-knife fills, cold coins, early small-coin stops, negative
// fair-value drift), and writes bounded tactical adjustments for the next 15m window to dataDir/kalshi-swing-tuning.json.
// Never modifies owner-approved rules.json caps; all overrides clamp to safe bounds and auto-decay back to defaults.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

const MAJOR_COINS = new Set(['BTC', 'ETH']);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round2 = v => Math.round(v * 100) / 100;
const round1 = v => Math.round(v * 10) / 10;
const num = v => (v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export const TUNING_DEFAULTS = Object.freeze({
  minEdge: 0.05,
  smallEnterMaxLeft: 6,
  smallCheapMaxLeft: 6,
  maxBuyDrift: 0.03,
  sellRetryMs: 4_000,
  urgentSlip: 0.01,
});

export const TUNING_BOUNDS = Object.freeze({
  minEdge: [0.05, 0.09],
  smallEnterMaxLeft: [4, 6],
  smallCheapMaxLeft: [4, 6],
  maxBuyDrift: [0.02, 0.03],
  sellRetryMs: [4_000, 8_000],
  urgentSlip: [0.01, 0.02],
});

export const tuningFile = dataDir => path.join(dataDir, 'kalshi-swing-tuning.json');
export const auditFile = dataDir => path.join(dataDir, 'kalshi-audit.json');
export const tradesLogFile = (home = homedir()) => path.join(home, '.local/state/kalshi-bot/trades.jsonl');

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(obj), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

/** Read only the tail of trades.jsonl and parse entries inside [sinceMs, untilMs]. */
export function readRecentOrders(home = homedir(), sinceMs = 0, untilMs = Infinity) {
  const f = tradesLogFile(home);
  let raw = '';
  try {
    const st = fs.statSync(f);
    const bytes = Math.min(st.size, 512 * 1024);
    const fd = fs.openSync(f, 'r');
    try {
      const buf = Buffer.alloc(bytes);
      fs.readSync(fd, buf, 0, bytes, st.size - bytes);
      raw = buf.toString('utf8');
      if (bytes < st.size) raw = raw.slice(raw.indexOf('\n') + 1);
    } finally { fs.closeSync(fd); }
  } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try {
      const e = JSON.parse(line);
      const ms = Date.parse(e.at ?? '');
      if (Number.isFinite(ms) && ms >= sinceMs && ms <= untilMs) out.push(e);
    } catch {}
  }
  return out;
}

/** Inspect one 15-minute window of orders + completed swing history for repeated mistakes. */
export function analyzeWindow({ orders = [], history = [], windowStartMs = 0, windowEndMs = Infinity } = {}) {
  let buys = 0, sells = 0, filledBuys = 0, filledSells = 0, zeroFillBuys = 0, zeroFillSells = 0;
  let adverseBuys = 0, errors = 0, blockedCount = 0;
  const sellFailRun = new Map();
  let sellFailMax = 0, sellFailTicker = null;

  for (const e of orders) {
    if (e.type !== 'order') continue;
    if (e.error) errors++;
    if (Array.isArray(e.blocked) && e.blocked.length) { blockedCount++; continue; }
    if (e.dry) continue;
    const filled = Number(e.fillCount ?? 0);
    if (e.action === 'buy') {
      buys++;
      if (filled > 0) {
        filledBuys++;
        const avgYes = num(e.avgYesFillPrice);
        const execPx = avgYes !== null ? (e.outcome === 'yes' ? avgYes : 1 - avgYes) : num(e.price);
        const reqPx = num(e.price);
        if (execPx !== null && reqPx !== null && reqPx - execPx >= 0.04) adverseBuys++;
      } else {
        zeroFillBuys++;
      }
    } else if (e.action === 'sell') {
      sells++;
      const tk = e.ticker ?? '?';
      if (filled > 0) {
        filledSells++;
        sellFailRun.set(tk, 0);
      } else {
        zeroFillSells++;
        const run = (sellFailRun.get(tk) ?? 0) + 1;
        sellFailRun.set(tk, run);
        if (run > sellFailMax) { sellFailMax = run; sellFailTicker = tk; }
      }
    }
  }

  const recent = history.filter(h => {
    const ms = Date.parse(h.at ?? '');
    return Number.isFinite(ms) && ms >= windowStartMs && ms <= windowEndMs;
  });
  let wins = 0, losses = 0, netCents = 0, fairCents = 0, fairLosses = 0;
  let smallFairCents = 0, smallFairLosses = 0, smallEarlyStops = 0;
  const perCoin = {};

  for (const h of recent) {
    const cents = Number(h.cents ?? 0);
    const coin = h.coin ?? String(h.ticker ?? '').split('-')[0].replace(/^KX|15M$/g, '');
    const isSmall = coin && !MAJOR_COINS.has(coin);
    netCents += cents;
    if (cents > 0) wins++; else if (cents < 0) losses++;
    if (h.mode === 'fair') {
      fairCents += cents;
      if (cents < 0) fairLosses++;
      if (isSmall) {
        smallFairCents += cents;
        if (cents < 0) smallFairLosses++;
      }
    }
    if (isSmall && h.how === 'stop' && Number(h.minute ?? 0) >= 5) smallEarlyStops++;
    const c = (perCoin[coin] ??= { trades: 0, wins: 0, losses: 0, cents: 0 });
    c.trades++;
    if (cents > 0) c.wins++; else if (cents < 0) c.losses++;
    c.cents = round1(c.cents + cents);
  }

  const anomalyParts = [];
  if (sellFailMax >= 5) anomalyParts.push(`${sellFailMax} consecutive zero-fill sells on ${sellFailTicker}`);
  if (adverseBuys >= 2) anomalyParts.push(`${adverseBuys} crashing-knife fills (≥4¢ below ask)`);
  if (losses >= 4 && netCents <= -30) anomalyParts.push(`${losses} losses (${round1(netCents)}¢) in 15m`);

  return {
    totalOrders: buys + sells,
    buys, sells, filledBuys, filledSells, zeroFillBuys, zeroFillSells,
    sellFailMax, sellFailTicker, adverseBuys, errors, blockedCount,
    trades: recent.length, wins, losses,
    netCents: round1(netCents),
    fairCents: round1(fairCents), fairLosses,
    smallFairCents: round1(smallFairCents), smallFairLosses,
    smallEarlyStops, perCoin, recent,
    severe: anomalyParts.length > 0,
    anomalyReason: anomalyParts.length ? `15m log audit anomaly: ${anomalyParts.join('; ')}` : null,
  };
}

/** Compute bounded, auto-decaying tactical tuning for the next 15-minute window. */
export function computeNextTuning(prev = {}, report = {}, nowMs = Date.now()) {
  const cur = {
    minEdge: clamp(num(prev.minEdge) ?? TUNING_DEFAULTS.minEdge, ...TUNING_BOUNDS.minEdge),
    smallEnterMaxLeft: clamp(num(prev.smallEnterMaxLeft) ?? TUNING_DEFAULTS.smallEnterMaxLeft, ...TUNING_BOUNDS.smallEnterMaxLeft),
    smallCheapMaxLeft: clamp(num(prev.smallCheapMaxLeft) ?? TUNING_DEFAULTS.smallCheapMaxLeft, ...TUNING_BOUNDS.smallCheapMaxLeft),
    maxBuyDrift: clamp(num(prev.maxBuyDrift) ?? TUNING_DEFAULTS.maxBuyDrift, ...TUNING_BOUNDS.maxBuyDrift),
    sellRetryMs: clamp(num(prev.sellRetryMs) ?? TUNING_DEFAULTS.sellRetryMs, ...TUNING_BOUNDS.sellRetryMs),
    urgentSlip: clamp(num(prev.urgentSlip) ?? TUNING_DEFAULTS.urgentSlip, ...TUNING_BOUNDS.urgentSlip),
    smallFairDisableUntil: (num(prev.smallFairDisableUntil) ?? 0) > nowMs ? num(prev.smallFairDisableUntil) : 0,
    skipCoins: {},
  };
  for (const [coin, until] of Object.entries(prev.skipCoins ?? {})) {
    if (Number(until) > nowMs) cur.skipCoins[coin] = Number(until);
  }

  const next = { ...cur, skipCoins: { ...cur.skipCoins } };
  const changes = [];
  const nextWindowUntil = nowMs + 16 * 60_000;

  // 1. Fair-value edge threshold: tighten on losses, relax back toward 5¢ on profitable/clean windows.
  if (report.fairLosses >= 2 || report.fairCents <= -10) {
    const v = round2(clamp(cur.minEdge + 0.01, ...TUNING_BOUNDS.minEdge));
    if (v !== cur.minEdge) { next.minEdge = v; changes.push(`minEdge ${Math.round(cur.minEdge * 100)}¢→${Math.round(v * 100)}¢`); }
  } else if (report.fairCents > 0 || (report.trades === 0 && cur.minEdge > TUNING_DEFAULTS.minEdge)) {
    const v = round2(clamp(cur.minEdge - 0.01, ...TUNING_BOUNDS.minEdge));
    if (v !== cur.minEdge) { next.minEdge = v; changes.push(`minEdge ${Math.round(cur.minEdge * 100)}¢→${Math.round(v * 100)}¢`); }
  }

  // 2. Small-coin entry timing: if early 5–6m stops fire, push small coins later (≤4–5m left).
  if (report.smallEarlyStops >= 2) {
    const v = clamp(cur.smallCheapMaxLeft - 1, ...TUNING_BOUNDS.smallCheapMaxLeft);
    if (v !== cur.smallCheapMaxLeft) {
      next.smallCheapMaxLeft = v;
      next.smallEnterMaxLeft = v;
      changes.push(`small coins ≤${v}m`);
    }
  } else if (report.smallEarlyStops === 0 && (report.netCents > 0 || report.trades === 0) && cur.smallCheapMaxLeft < TUNING_DEFAULTS.smallCheapMaxLeft) {
    const v = clamp(cur.smallCheapMaxLeft + 1, ...TUNING_BOUNDS.smallCheapMaxLeft);
    next.smallCheapMaxLeft = v;
    next.smallEnterMaxLeft = v;
    changes.push(`small coins ≤${v}m`);
  }

  // 3. Zero-fill sell loop damping: increase retry backoff & urgent slip when fills miss.
  if (report.sellFailMax >= 3 || report.zeroFillSells >= 4) {
    const retry = clamp(cur.sellRetryMs + 1_000, ...TUNING_BOUNDS.sellRetryMs);
    const slip = round2(clamp(cur.urgentSlip + 0.01, ...TUNING_BOUNDS.urgentSlip));
    if (retry !== cur.sellRetryMs) { next.sellRetryMs = retry; changes.push(`sellRetry ${retry / 1000}s`); }
    if (slip !== cur.urgentSlip) { next.urgentSlip = slip; changes.push(`urgentSlip ${Math.round(slip * 100)}¢`); }
  } else if (report.zeroFillSells === 0 && (cur.sellRetryMs > TUNING_DEFAULTS.sellRetryMs || cur.urgentSlip > TUNING_DEFAULTS.urgentSlip)) {
    const retry = clamp(cur.sellRetryMs - 1_000, ...TUNING_BOUNDS.sellRetryMs);
    const slip = round2(clamp(cur.urgentSlip - 0.01, ...TUNING_BOUNDS.urgentSlip));
    if (retry !== cur.sellRetryMs) { next.sellRetryMs = retry; changes.push(`sellRetry ${retry / 1000}s`); }
    if (slip !== cur.urgentSlip) { next.urgentSlip = slip; changes.push(`urgentSlip ${Math.round(slip * 100)}¢`); }
  }

  // 4. Adverse crashing-knife fill guard: tighten maxBuyDrift to 2¢ if any buy slipped ≥4¢ below ask.
  if (report.adverseBuys >= 1) {
    const v = TUNING_BOUNDS.maxBuyDrift[0];
    if (v !== cur.maxBuyDrift) { next.maxBuyDrift = v; changes.push(`maxBuyDrift ${Math.round(v * 100)}¢`); }
  } else if (report.adverseBuys === 0 && cur.maxBuyDrift < TUNING_DEFAULTS.maxBuyDrift) {
    next.maxBuyDrift = TUNING_DEFAULTS.maxBuyDrift;
    changes.push(`maxBuyDrift ${Math.round(next.maxBuyDrift * 100)}¢`);
  }

  // 5. Cool down individual cold coins for the next 15m window (2+ losses or ≤-20¢ net in one window).
  for (const [coin, c] of Object.entries(report.perCoin ?? {})) {
    if (!coin) continue;
    if (c.losses >= 2 || c.cents <= -20) {
      next.skipCoins[coin] = nextWindowUntil;
      changes.push(`skip ${coin} (15m)`);
    }
  }

  // 6. Small-coin fair-value circuit breaker: if small-coin fair mode lost ≥2 trades & ≤-15¢, pause small-coin fair for 1 window (cheap-side stays on).
  if (report.smallFairLosses >= 2 && report.smallFairCents <= -15) {
    next.smallFairDisableUntil = nextWindowUntil;
    changes.push('small fair off (15m)');
  }

  // Track expired overrides that naturally cleared
  for (const coin of Object.keys(prev.skipCoins ?? {})) {
    if (Number(prev.skipCoins[coin]) <= nowMs && !next.skipCoins[coin]) changes.push(`unskip ${coin}`);
  }
  if ((num(prev.smallFairDisableUntil) ?? 0) > 0 && (num(prev.smallFairDisableUntil) ?? 0) <= nowMs && !next.smallFairDisableUntil) {
    changes.push('small fair resumed');
  }

  return {
    tuning: { ...next, updatedAt: new Date(nowMs).toISOString() },
    changes,
  };
}

/** Run one 15-minute audit cycle: read logs, adjust kalshi-swing-tuning.json, save history, notify if active. */
export async function runKalshiAudit({
  dataDir,
  home = homedir(),
  now = () => Date.now(),
  post = async () => {},
  onAnomaly = null,
  windowMs = 15 * 60_000,
} = {}) {
  const t = now(), sinceMs = t - windowMs;
  const orders = readRecentOrders(home, sinceMs, t);
  const swingState = readJson(path.join(dataDir, 'kalshi-swing.json'), { history: [], stats: { trades: 0, pnl: 0 } });
  const prevTuning = readJson(tuningFile(dataDir), {});
  const report = analyzeWindow({ orders, history: swingState.history ?? [], windowStartMs: sinceMs, windowEndMs: t });
  const { tuning, changes } = computeNextTuning(prevTuning, report, t);

  const hadActivity = report.trades > 0 || report.totalOrders > 0 || report.errors > 0 || changes.length > 0;
  if (changes.length > 0 || !fs.existsSync(tuningFile(dataDir))) {
    writeAtomic(tuningFile(dataDir), tuning);
  }
  if (!hadActivity) return { ok: true, skipped: true, report, tuning, changes };

  const log = readJson(auditFile(dataDir), { runs: [] });
  const summary = {
    at: new Date(t).toISOString(),
    trades: report.trades,
    wins: report.wins,
    losses: report.losses,
    netCents: report.netCents,
    zeroFillSells: report.zeroFillSells,
    sellFailMax: report.sellFailMax,
    adverseBuys: report.adverseBuys,
    errors: report.errors,
    changes,
    severe: report.severe,
  };
  log.last = summary;
  log.runs = [...(Array.isArray(log.runs) ? log.runs : []), summary].slice(-48);
  writeAtomic(auditFile(dataDir), log);

  const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' }).format(new Date(t));
  const perf = report.trades ? `${report.trades} trades (${report.wins}W/${report.losses}L, ${report.netCents >= 0 ? '+' : ''}${report.netCents}¢)` : `${report.totalOrders} orders`;
  const issues = [];
  if (report.sellFailMax >= 3) issues.push(`sell-loop max ${report.sellFailMax}`);
  if (report.adverseBuys) issues.push(`${report.adverseBuys} adverse fills`);
  if (report.errors) issues.push(`${report.errors} errors`);
  const adj = changes.length ? `adjusted: ${changes.join(', ')}` : 'no adjustment needed';
  await post(`🔍 15m log audit (${clock}): ${perf}${issues.length ? ' · ' + issues.join(', ') : ''} · ${adj}`);

  if (report.severe && typeof onAnomaly === 'function') {
    try { await onAnomaly({ ...report, stats: swingState.stats ?? {} }); } catch {}
  }
  return { ok: true, skipped: false, report, tuning, changes, summary };
}

/** Milliseconds until the next :01, :16, :31, or :46 mark (1 minute after each 15m window closes). */
export function msUntilNextQuarter(nowMs = Date.now(), offsetMs = 60_000) {
  const Q = 15 * 60_000;
  const next = Math.floor((nowMs - offsetMs) / Q + 1) * Q + offsetMs;
  return Math.max(5_000, next - nowMs);
}

/** Background scheduler: checks Kalshi logs every 15 minutes right after each crypto window settles. */
export function startKalshiAudit({
  dataDir,
  home = homedir(),
  post = async () => {},
  onAnomaly = null,
  now = () => Date.now(),
  setTimer = (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h; },
} = {}) {
  let stopped = false, timer = null, busy = false;
  const run = async () => {
    if (busy) return { ok: false, busy: true };
    busy = true;
    try { return await runKalshiAudit({ dataDir, home, now, post, onAnomaly }); }
    finally { busy = false; }
  };
  const arm = () => {
    if (stopped) return;
    timer = setTimer(async () => {
      if (stopped) return;
      try { await run(); } catch {}
      arm();
    }, msUntilNextQuarter(now()));
  };
  arm();
  return { run, stop() { stopped = true; if (timer) clearTimeout(timer); } };
}
