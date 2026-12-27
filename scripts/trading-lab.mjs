// Trading lab (owner, Dec 26: "Methods that work go to [Dan], tests go to others, you have a couple to play with approaches and see
// what works and what doesn't during what type of market"). Pieces used by trading-check --manage:
//  - regimeAt: market type for a moment, from settled BTC/ETH/SOL/XRP 15-min markets in the 3h before it — how often the side that
//    led (≥80¢) with 5–8 min left went on to lose. calm < 4%, normal < 10%, choppy ≥ 10% (7-day 3h windows: median 5%, 90th pct 17%).
//  - ledger: every live hunt buy on every book, tagged with the method that book ran then (changes.jsonl) and the market type then;
//    realized ¢/contract (sold → sell − buy, held → result), fee included. One cell per method × market type.
//  - verdict: proven (15+ live buys, ≥ +1¢ avg), failed (10+ buys, < 0¢), else testing.
//  - danRanked / testerRanked: Dan only switches to a method proven live in the current market type; his current method stays while it
//    isn't failed there. Testers explore replay-positive methods that have the least live data for this market type, skipping failed
//    ones; Claude can pin an experiment per tester in experiments.json ({ gabe: { name, plan, until } }).
import fs from "node:fs";
import { join } from "node:path";
import { closeGapMin } from "./trading-methods.mjs";

export const PROVEN_N = 15, PROVEN_AVG = 1, FAILED_N = 10;
const BIG = /^KX(BTC|ETH|SOL|XRP)15M-/;
const fee = (p) => 0.07 * p * (1 - p) * 100;

/** Market type at `at` from records that settled in the prior windowH hours. */
export function regimeAt(records, at, windowH = 3) {
  let n = 0, f = 0;
  for (const r of records) {
    if (!BIG.test(r.tk) || r.exp > at || r.exp < at - windowH * 3600e3) continue;
    const gap = closeGapMin(r), lead = r.p.map(([m, b, a]) => [m - gap, b, a]).filter((x) => x[0] >= 5 && x[0] <= 8).sort((a, b) => a[0] - b[0])[0];
    if (!lead) continue; const mid = (lead[1] + lead[2]) / 2; if (mid > 20 && mid < 80) continue;
    n++; if ((mid >= 80 ? "yes" : "no") !== r.result) f++;
  }
  if (n < 10) return { label: "unknown", flip: null, n };
  const flip = f / n;
  return { label: flip < 0.04 ? "calm" : flip < 0.10 ? "normal" : "choppy", flip, n };
}

// Market type v2 (owner, Dec 26: "the patterns… don't switch every minute dramatically — usually a day is a day with that type or
// for a little while"). Late flips turned out too rare to persist (next-window correlation ≈ 0), but how far the odds move inside
// BTC/ETH/SOL/XRP 15-min markets does: median |Δmid| ¢/min, next-window correlation 0.29 at 1h → 0.43 at 6h → 0.59 at 12h. Trailing 6h
// median, cut at the 7-day terciles: calm < 8.8, normal < 9.8, wild ≥ 9.8 ¢/min. Replayed per type, favorites (88–95¢) earn when calm
// and lose when wild; 35–50¢ late sides earn only when wild — so methods are ranked on markets of the current type.
export const CUTS = [8.8, 9.8], TYPE_H = 6;
export function movement(r) {
  const g = closeGapMin(r), p = r.p.map(([m, b, a]) => [m - g, (b + a) / 2]).sort((a, b) => b[0] - a[0]);
  let s = 0, t = 0;
  for (let i = 1; i < p.length; i++) { const dt = p[i - 1][0] - p[i][0]; if (dt <= 0 || dt > 3 || p[i - 1][1] < 5 || p[i - 1][1] > 95) continue; s += Math.abs(p[i][1] - p[i - 1][1]); t += dt; }
  return t >= 3 ? s / t : null;
}
const movCache = new WeakMap();
function movPoints(records) {
  if (!movCache.has(records)) movCache.set(records, records.filter((r) => BIG.test(r.tk)).map((r) => [r.exp, movement(r)]).filter((x) => x[1] != null).sort((a, b) => a[0] - b[0]));
  return movCache.get(records);
}
/** Market type at `at`: trailing TYPE_H-hour median movement. prev = last label (sticky: needs to clear a cut by 0.3¢/min to change). */
export function marketType(records, at, prev = null) {
  const w = movPoints(records).filter((x) => x[0] < at && x[0] >= at - TYPE_H * 3600e3).map((x) => x[1]).sort((a, b) => a - b);
  if (w.length < 6) return { label: "unknown", move: null, n: w.length };
  const v = w[Math.floor(w.length / 2)], raw = v < CUTS[0] ? "calm" : v < CUTS[1] ? "normal" : "wild";
  const near = CUTS.some((c) => Math.abs(v - c) < 0.3);
  return { label: near && prev && prev !== "unknown" ? prev : raw, move: Math.round(10 * v) / 10, n: w.length };
}
/** Records of one market type (by the type at their settle time) — the replay set for that type. */
export function recordsOfType(records, label, typeSource = records) {
  const cache = new Map(), at = (t) => { const k = Math.floor(t / 1800e3); if (!cache.has(k)) cache.set(k, marketType(typeSource, t).label); return cache.get(k); };
  return records.filter((r) => at(r.exp) === label);
}

/** Method a book was running at `at` (last change before it), or null. */
export function methodAt(changes, book, at) {
  let m = null;
  for (const c of changes) if (c.book === book && c.at <= at) m = c.method ?? String(c.what ?? "").split(": ")[0];
  return m;
}

/** Realized ¢ per contract for each filled hunt buy. */
export function liveBuys(trades, settlements = []) {
  const res = new Map(settlements.map((s) => [s.ticker, s.market_result]));
  const out = [];
  trades.forEach((t, i) => {
    if (t.type !== "order" || t.by !== "member-hunt" || t.action !== "buy" || !(Number(t.fillCount) > 0) || t.dry) return;
    const p = Number(t.price), at = Date.parse(t.at); if (!(p > 0)) return;
    const sell = trades.slice(i + 1).find((x) => x.type === "order" && x.action === "sell" && x.ticker === t.ticker && x.outcome === t.outcome && Number(x.fillCount) > 0);
    let c;
    if (sell) c = (Number(sell.price) - p) * 100 - fee(p) - fee(Number(sell.price));
    else if (res.get(t.ticker) === "yes" || res.get(t.ticker) === "no") c = (res.get(t.ticker) === t.outcome ? (1 - p) * 100 : -p * 100) - fee(p);
    else return; // still open
    out.push({ at, ticker: t.ticker, cents: c });
  });
  return out;
}

/** Live results per "method|regime" across books. books: [{ id, trades, settlements }] */
export function ledger({ books, changes, records, typeFn = regimeAt }) {
  const cells = {}, cache = new Map();
  const reg = (at) => { const k = Math.floor(at / 1800e3); if (!cache.has(k)) cache.set(k, typeFn(records, at).label); return cache.get(k); };
  for (const b of books) for (const t of liveBuys(b.trades ?? [], b.settlements ?? [])) {
    const m = methodAt(changes, b.id, t.at); if (!m || m === "sit out") continue;
    const key = `${m}|${reg(t.at)}`, c = cells[key] ??= { method: m, regime: reg(t.at), n: 0, sum: 0, books: [] };
    c.n++; c.sum += t.cents; if (!c.books.includes(b.id)) c.books.push(b.id);
  }
  for (const c of Object.values(cells)) c.avg = Math.round(10 * c.sum / c.n) / 10;
  return cells;
}

export function verdict(cell) {
  if (!cell) return "untested";
  if (cell.n >= PROVEN_N && cell.avg >= PROVEN_AVG) return "proven";
  if (cell.n >= FAILED_N && cell.avg < 0) return "failed";
  return "testing";
}

/** Ranked list for Dan: proven methods first (best live avg); his current method only while it isn't failed here. */
export function danRanked({ ranked, cells, regime, current }) {
  const cell = (n) => cells[`${n}|${regime}`];
  const proven = ranked.filter((m) => m.name !== "current" && verdict(cell(m.name)) === "proven")
    .map((m) => ({ ...m, ok: true, live: cell(m.name) })).sort((a, b) => b.live.avg - a.live.avg);
  const curRow = ranked.find((m) => m.name === "current");
  const curOk = curRow && curRow.s.roi > 0 && current && current !== "sit out" && verdict(cell(current)) !== "failed" && (proven.length === 0 || proven.some((m) => m.name === current));
  return [...(curOk ? [{ ...curRow, ok: true }] : []), ...proven];
}

/** Ranked list for a tester: replay-positive, not taken, not failed here; least live data first. */
export function testerRanked({ ranked, cells, regime, taken }) {
  const live = (n) => cells[`${n}|${regime}`]?.n ?? 0;
  return ranked.filter((m) => m.name !== "current" && !taken.has(m.name) && verdict(cells[`${m.name}|${regime}`]) !== "failed")
    .map((m) => ({ ...m, ok: m.s.n >= 20 && m.s.roi > 0 && live(m.name) < PROVEN_N }))
    .sort((a, b) => (b.ok - a.ok) || (live(a.name) - live(b.name)) || (b.score - a.score));
}

/** Claude's pinned experiment for a tester, if still running. */
export function experimentFor(file, id, now = Date.now()) {
  try { const e = JSON.parse(fs.readFileSync(file, "utf8"))[id]; return e && e.plan && e.name && Date.parse(e.until) > now ? e : null; } catch { return null; }
}

/** Short table for the report: top cells by live buys. */
export function labLines(cells, regime) {
  const rows = Object.values(cells).sort((a, b) => (b.regime === regime) - (a.regime === regime) || b.n - a.n).slice(0, 6);
  return rows.map((c) => `${verdict(c) === "proven" ? "✅" : verdict(c) === "failed" ? "❌" : "🧪"} ${c.method} · ${c.regime}: ${c.avg > 0 ? "+" : ""}${c.avg}¢ (${c.n})`);
}

export const EXPERIMENTS = (state) => join(state, "experiments.json");
