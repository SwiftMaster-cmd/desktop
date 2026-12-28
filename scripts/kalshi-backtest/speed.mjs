// Market-speed regimes (owner, Dec 27: "watching to see changes… 5 min of chaos or a whole day… changing approaches based on how quick
// or slow the market moves"; "calm or chaos prediction changes the approach and the amount it's sure of… how much per bet";
// "all minutes… available"; "make sure it's profitable, don't just do -1c options").
// speed(t, N) = average |Δ mid| per minute across all 15-min crypto markets in the N minutes BEFORE t (past only).
// Approaches at any minute 1–14: FAV (buy the leader 65–95¢), DOG (buy the trailer 10–35¢), MID (35–65¢ side with momentum), or none.
// Walk-forward: per day, learn from earlier days which approach pays in each (speed bucket × minutes-left band); trade only cells whose
// lower confidence bound is > 0 after fees, sized by that confidence.
import { closeGapMin } from "../trading-methods.mjs";

const CRYPTO = /^KX([A-Z]+)15M-/, fee = (p) => 0.07 * p * (1 - p), MIN = 60e3;

/** Per-minute market-wide movement index from records: Map(minuteMs → { move, n }). */
export function movementIndex(records) {
  const idx = new Map();
  for (const r of records) {
    if (!CRYPTO.test(r.tk)) continue; const gap = closeGapMin(r), close = r.exp - gap * MIN;
    const path = [...r.p].map(([m, b, a]) => [close - (m - gap) * MIN, (b + a) / 2]).sort((x, y) => x[0] - y[0]);
    for (let i = 1; i < path.length; i++) { const t = Math.floor(path[i][0] / MIN) * MIN, d = Math.abs(path[i][1] - path[i - 1][1]); const e = idx.get(t) ?? { move: 0, n: 0 }; e.move += d; e.n++; idx.set(t, e); }
  }
  return idx;
}
/** Average ¢ moved per market-minute over the N minutes before t (excluding t's own minute). */
export function speedAt(idx, t, N) { let m = 0, n = 0; for (let k = 1; k <= N; k++) { const e = idx.get(Math.floor(t / MIN) * MIN - k * MIN); if (e) { m += e.move; n += e.n; } } return n >= 5 ? m / n : null; }

export const LOOKBACKS = [5, 15, 60];
const tBand = (m) => (m < 3 ? 0 : m < 6 ? 1 : m < 10 ? 2 : 3);

/** Candidate trades in one market at one minute: { approach, side, px }. mom = mid change over the last 2 minutes (¢). */
export function approachesAt(bid, ask, mom) {
  const yes = ask / 100, no = (100 - bid) / 100, out = [];
  const lead = yes >= no ? ["yes", yes] : ["no", no], trail = yes >= no ? ["no", no] : ["yes", yes];
  if (lead[1] >= 0.65 && lead[1] <= 0.95) out.push({ approach: "FAV", side: lead[0], px: lead[1] });
  if (trail[1] >= 0.10 && trail[1] <= 0.35) out.push({ approach: "DOG", side: trail[0], px: trail[1] });
  if (mom != null && Math.abs(mom) >= 3) { const s = mom > 0 ? ["yes", yes] : ["no", no]; if (s[1] >= 0.35 && s[1] < 0.65) out.push({ approach: "MID", side: s[0], px: s[1] }); }
  return out;
}

/** Every (market, minute, approach) sample with its speed buckets, held to the result. thresholds: { N: [q1, q2] } → calm/normal/chaos. */
export function samples(records, idx, thresholds, { slip = 1, from = 0, to = Infinity } = {}) {
  const out = [];
  for (const r of records) {
    if (!CRYPTO.test(r.tk) || r.exp < from || r.exp >= to || (r.result !== "yes" && r.result !== "no")) continue;
    const gap = closeGapMin(r), close = r.exp - gap * MIN, path = [...r.p].map(([m, b, a]) => [m - gap, b, a]).sort((x, y) => y[0] - x[0]);
    for (let i = 0; i < path.length; i++) {
      const [left, bid, ask] = path[i]; if (left < 1 || left > 14) continue;
      const t = close - left * MIN, prev = path.slice(0, i).reverse().find((x) => x[0] - left >= 2), mom = prev ? (bid + ask) / 2 - (prev[1] + prev[2]) / 2 : null;
      const sp = Object.fromEntries(LOOKBACKS.map((N) => { const s = speedAt(idx, t, N); const [a, b] = thresholds[N] ?? [Infinity, Infinity]; return [N, s == null ? null : s < a ? "calm" : s < b ? "normal" : "chaos"]; }));
      for (const c of approachesAt(bid, ask, mom)) { const px = Math.min(0.99, c.px + slip / 100); out.push({ tk: r.tk, t, left, tb: tBand(left), sp, ...c, px, cents: 100 * ((r.result === c.side ? 1 : 0) - px - fee(px)) }); }
    }
  }
  return out;
}

/** Speed thresholds = 33rd / 67th percentile of past speeds per lookback. */
export function thresholdsFrom(idx, from, to) {
  const out = {};
  for (const N of LOOKBACKS) { const v = []; for (let t = from; t < to; t += 5 * MIN) { const s = speedAt(idx, t, N); if (s != null) v.push(s); } v.sort((a, b) => a - b); out[N] = v.length ? [v[Math.floor(v.length / 3)], v[Math.floor(2 * v.length / 3)]] : [Infinity, Infinity]; }
  return out;
}

/** Learn cells (N, speed label, approach, time band) → mean, sd, n. One sample per market per cell (first minute) to avoid counting a market 14×. */
export function learn(sams, N) {
  const cells = new Map(), seen = new Set();
  for (const s of sams) { const lab = s.sp[N]; if (!lab) continue; const k = `${lab}|${s.approach}|${s.tb}`, u = k + s.tk; if (seen.has(u)) continue; seen.add(u); const e = cells.get(k) ?? { n: 0, sum: 0, sq: 0 }; e.n++; e.sum += s.cents; e.sq += s.cents ** 2; cells.set(k, e); }
  for (const e of cells.values()) { e.mean = e.sum / e.n; e.sd = Math.sqrt(Math.max(0, e.sq / e.n - e.mean ** 2)); e.lcb = e.mean - 1.64 * e.sd / Math.sqrt(e.n); }
  return cells;
}

/** Walk-forward over `days`: for each day, thresholds + cells from the prior trainDays only; trade the day's first qualifying minute per market. */
export function walkForward(records, { days = 7, trainDays = 7, now = Date.now(), N = 15, minN = 40 } = {}) {
  const idx = movementIndex(records), DAY = 864e5, out = [];
  for (let d = days; d >= 1; d--) {
    const start = now - d * DAY, end = start + DAY, tr0 = start - trainDays * DAY;
    const th = thresholdsFrom(idx, tr0, start), cells = learn(samples(records, idx, th, { from: tr0, to: start }), N);
    const test = samples(records, idx, th, { from: start, to: end }).sort((a, b) => a.t - b.t);
    const done = new Set(); let n = 0, cents = 0, staked = 0, pnl = 0;
    for (const s of test) {
      if (done.has(s.tk)) continue; const c = cells.get(`${s.sp[N]}|${s.approach}|${s.tb}`);
      if (!c || c.n < minN || !(c.lcb > 0)) continue;
      done.add(s.tk); n++; cents += s.cents;
      const size = Math.min(1, c.lcb / 5); staked += size * s.px; pnl += size * s.cents / 100; // "amount it's sure of" → stake
    }
    out.push({ day: new Date(start).toISOString().slice(0, 10), n, avg: n ? cents / n : 0, roiSized: staked ? pnl / staked : 0 });
  }
  const n = out.reduce((a, x) => a + x.n, 0), tot = out.reduce((a, x) => a + x.avg * x.n, 0);
  return { N, days: out, n, avg: n ? tot / n : 0, upDays: out.filter((x) => x.n && x.avg > 0).length, tradedDays: out.filter((x) => x.n).length };
}
