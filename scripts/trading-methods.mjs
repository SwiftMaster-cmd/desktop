// Method picker (owner, Dec 26: "determine what's best based on what's working… switch between or adjust them as you go to keep
// with the market changes. Not one will just work forever"). Replays every saved Kalshi setup (rule-mode hunt lanes) plus a small
// grid of adjusted crypto lanes on recorded minute paths of settled markets (history records.jsonl, refreshed by backfill.mjs),
// with the same entry rule as member-hunt rulePicks (first minute a side's ask is in range, one buy per market), taker fee, and the
// book's risk-scaled stop-loss. A method must earn on BOTH halves of the window to qualify; otherwise the book sits out.
import fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const H = homedir();
export const RECORDS = join(H, ".local/state/kalshi-bot/history/records.jsonl");
export const SETUPS = join(H, ".local/state/desktop-members/_setups.json");
const CRYPTO = /^KX(BTC|ETH|SOL|XRP|DOGE|HYPE|BNB)15M-/;
const fee = (p) => 0.07 * p * (1 - p);
const MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
/** Crypto 15M tickers carry their close (US Eastern): KXBTC15M-26DEC222145-45 → Dec 22 2026 21:45 ET. Records count minutes to the
 * later expected expiration, the hunter counts minutes to close — this is the gap, in minutes. */
export function closeGapMin(r) {
  const m = /^KX[A-Z]+15M-(\d\d)([A-Z]{3})(\d\d)(\d\d)(\d\d)/.exec(r.tk); if (!m) return 0;
  const utc = Date.UTC(2000 + Number(m[1]), MON[m[2]], Number(m[3]), Number(m[4]), Number(m[5]));
  const etOffsetH = Number(new Date(utc).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" })) - new Date(utc).getUTCHours();
  const close = utc - ((etOffsetH > 12 ? etOffsetH - 24 : etOffsetH) * 3600e3);
  const gap = (r.exp - close) / 60e3; return gap > 0 && gap < 60 ? gap : 0;
}

export function loadRecords({ file = RECORDS, since = 0 } = {}) {
  const out = [];
  for (const l of fs.readFileSync(file, "utf8").split("\n")) {
    if (!l) continue; let r; try { r = JSON.parse(l); } catch { continue; }
    if ((r.result === "yes" || r.result === "no") && r.exp >= since && Array.isArray(r.p) && r.p.length >= 3) out.push(r);
  }
  const seen = new Map(); for (const r of out) { const o = seen.get(r.tk); if (!o || r.p.length > o.p.length) seen.set(r.tk, r); }
  return [...seen.values()];
}

const stepFor = (steps, m, lo, hi) => {
  if (!Array.isArray(steps) || !steps.length) return { price: lo, max: hi };
  const s = [...steps].sort((a, b) => a.min - b.min).find((x) => m <= x.min);
  return s ? { price: s.price, max: Number(s.max) > 0 ? s.max : hi } : null;
};
const ctHour = (ms) => Number(new Date(ms).toLocaleString("en-US", { timeZone: "America/Chicago", hour: "numeric", hourCycle: "h23" }));

/** Does lane lp want market r? (sport/ticker filters — same meaning as member-hunt) */
function wants(lp, tk) {
  const tag = CRYPTO.test(tk) ? "CRYPTO" : /^KXTEMP|^KXHIGH|^KXRAIN/.test(tk) ? "WEATHER" : "SPORT";
  if (Array.isArray(lp.onlySports) && lp.onlySports.length) { const w = lp.onlySports.map((x) => String(x).toUpperCase()); if (!(w.includes(tag) || (tag === "SPORT" && !w.includes("CRYPTO") && !w.includes("WEATHER")))) return false; }
  if (Array.isArray(lp.excludeSports) && lp.excludeSports.map((x) => String(x).toUpperCase()).includes(tag)) return false;
  if (tag === "WEATHER" && !(lp.onlySports ?? []).map(String).map((x) => x.toUpperCase()).includes("WEATHER")) return false;
  const ex = (lp.excludeTickers ?? []).map((x) => String(x).toUpperCase());
  return !ex.some((x) => tk.startsWith(x));
}

/** Replay one lane on one market → null or { side, price, pnl (¢/contract) }. stop = risk-scaled stop % (exitMode risk). */
export function replayLane(lp, r, { stopPct = 35, slip = 1 } = {}) {
  if (!wants(lp, r.tk)) return null;
  const lo = Number(lp.minPrice ?? 0.6), hi = Number(lp.maxPrice ?? 0.99);
  const gap = closeGapMin(r), path = [...r.p].map(([m, b, a]) => [m - gap, b, a]).sort((a, b) => b[0] - a[0]); // minutes to close, earliest first
  for (let i = 0; i < path.length; i++) {
    const [m, bid, ask] = path[i], mins = Math.round(m);
    if (lp.minCloseMin != null && mins < Number(lp.minCloseMin)) continue;
    if (lp.maxCloseMin != null && mins > Number(lp.maxCloseMin)) continue;
    if (Array.isArray(lp.activeHours) && lp.activeHours.length === 2) { const h = ctHour(r.exp - m * 60e3), [a, b] = lp.activeHours.map(Number); if (!(a <= b ? h >= a && h < b : h >= a || h < b)) continue; }
    const st = stepFor(lp.priceByMin, mins, lo, hi); if (!st) continue;
    const yesAsk = ask / 100, noAsk = (100 - bid) / 100;
    const side = yesAsk >= st.price && yesAsk <= st.max ? "yes" : noAsk >= st.price && noAsk <= st.max ? "no" : null;
    if (!side) continue;
    const px = Math.min(0.99, (side === "yes" ? ask : 100 - bid) / 100 + slip / 100);
    // risk-scaled stop, measured from the entry, 1 min grace, 5¢ cushion (fdf308d)
    const stopAt = px - (stopPct / 100) * Math.min(px, 1 - px) - 0.05;
    for (let j = i + 1; j < path.length; j++) {
      const [m2, b2, a2] = path[j]; if (m - m2 < 1) continue;
      const sideBid = side === "yes" ? b2 / 100 : (100 - a2) / 100;
      if (stopPct > 0 && sideBid <= stopAt) return { side, price: px, stopped: true, pnl: 100 * (sideBid - px - fee(px) - fee(sideBid)) };
    }
    const win = r.result === side;
    return { side, price: px, stopped: false, pnl: 100 * ((win ? 1 : 0) - px - fee(px)) };
  }
  return null;
}

/** Score a hunt plan (lanes or single) over records: per-contract cents and per-dollar return, plus first/second-half split. */
export function scorePlan(plan, records, { stopPct = 0, mid } = {}) {
  const lanes = Array.isArray(plan.lanes) && plan.lanes.length ? plan.lanes.map((l) => ({ ...plan, ...l, lanes: undefined })) : [plan];
  const acc = { n: 0, cents: 0, cost: 0, halves: [{ n: 0, cents: 0, cost: 0 }, { n: 0, cents: 0, cost: 0 }], lanes: {} };
  for (const lp of lanes) {
    if (lp.on === false || (lp.mode && lp.mode !== "rule")) continue;
    for (const r of records) {
      const t = replayLane(lp, r, { stopPct }); if (!t) continue;
      const h = acc.halves[r.exp < mid ? 0 : 1];
      for (const a of [acc, h]) { a.n++; a.cents += t.pnl; a.cost += 100 * t.price; }
      const L = (acc.lanes[lp.name ?? "lane"] ??= { n: 0, cents: 0 }); L.n++; L.cents += t.pnl;
    }
  }
  const roi = (a) => (a.cost > 0 ? a.cents / a.cost : 0);
  return { n: acc.n, avg: acc.n ? acc.cents / acc.n : 0, roi: roi(acc), roiHalves: acc.halves.map(roi), nHalves: acc.halves.map((x) => x.n), lanes: acc.lanes };
}

/** The adjusted crypto lanes the picker may try (price band × time window). Bands start at 35¢ so the longshot second opinion never vetoes them. */
export function gridPlans(base) {
  const crypto = (base.lanes ?? []).find((l) => (l.onlySports ?? []).includes("CRYPTO") || l.sleeve === "crypto") ?? { sleeve: "crypto" };
  const out = [];
  for (const [lo, hi] of [[0.35, 0.5], [0.5, 0.65], [0.65, 0.77], [0.77, 0.88], [0.88, 0.95]])
    for (const [a, b] of [[1, 3], [3, 6], [6, 10]])
      out.push({ name: `auto crypto ${Math.round(lo * 100)}-${Math.round(hi * 100)}¢ ${a}-${b}min`, plan: { ...base, lanes: [{ ...crypto, name: "auto crypto", onlySports: ["CRYPTO"], excludeSports: undefined, minPrice: lo, maxPrice: hi, minCloseMin: a, maxCloseMin: b, priceByMin: undefined, on: true }] } });
  return out;
}

export function savedSetups(file = SETUPS) {
  try { const s = JSON.parse(fs.readFileSync(file, "utf8")); return (s.setups ?? s).filter((x) => x.plan && x.plan.mode === "rule").map((x) => ({ name: x.name, plan: x.plan, saved: true })); } catch { return []; }
}

/** Rank every method for a book. Qualify: n ≥ minN, overall return ≥ +1% per $, both halves > 0, each half ≥ minN/4 bets. */
export function rank({ current, records, stopPct = 0, now = Date.now(), windowH = 72, minN = 40 }) {
  const mid = now - (windowH / 2) * 3600e3;
  const methods = [{ name: "current", plan: current }, ...savedSetups(), ...gridPlans(current)];
  const scored = methods.map((m) => ({ ...m, s: scorePlan(m.plan, records, { stopPct, mid }) }));
  for (const m of scored) {
    const s = m.s; m.ok = s.n >= minN && s.roi >= 0.01 && s.roiHalves.every((x) => x > 0) && s.nHalves.every((x) => x >= minN / 4);
    m.score = s.n ? s.roi * Math.sqrt(s.n) : -Infinity; // favors returns that hold over more bets
  }
  return scored.sort((a, b) => (b.ok - a.ok) || (b.score - a.score));
}
