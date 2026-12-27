// "Where the market is" method (owner, Dec 27: "I want the method of which way is bet to be based on where the market is. Not just
// favorites or just last 4 minutes or any of that. Test. Plan, execute. All automatic").
// For a live 15-min crypto market and each side, the STATE is: price band (5¢), minutes-left band, how far spot has moved from the
// open in volatility units toward/against that side (z), and the market type (calm/normal/choppy from trading-lab). A table built
// from settled markets says what buying that side in that state and holding to the result paid after fees, shrunk toward coarser
// states when evidence is thin. The bet is whichever side has the best positive estimate with enough evidence — or nothing.
import { closeGapMin } from "../trading-methods.mjs";
import { fairUpAt } from "./spot-cache.mjs";

const CRYPTO = /^KX([A-Z]+)15M-/;
const fee = (p) => 0.07 * p * (1 - p);
export const T_BANDS = [[1, 3], [3, 6], [6, 10], [10, 14]];
const tBand = (m) => T_BANDS.findIndex(([a, b]) => m >= a && m < b);
const pBand = (p) => Math.min(19, Math.max(0, Math.floor(p * 20)));
const zBucket = (z) => (z < -1 ? 0 : z < -0.3 ? 1 : z < 0.3 ? 2 : z < 1 ? 3 : 4);
const Phi_inv = (p) => { // Acklam approximation, enough for turning a fair probability back into z
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924], b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857], c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146317, 2.93816398269878], d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];
  const q = Math.min(Math.max(p, 1e-6), 1 - 1e-6);
  if (q < 0.02425) { const r = Math.sqrt(-2 * Math.log(q)); return (((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5]) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1); }
  if (q > 1 - 0.02425) return -Phi_inv(1 - q);
  const r = q - 0.5, s = r * r; return (((((a[0] * s + a[1]) * s + a[2]) * s + a[3]) * s + a[4]) * s + a[5]) * r / (((((b[0] * s + b[1]) * s + b[2]) * s + b[3]) * s + b[4]) * s + 1);
};

/** State keys for one side, finest first. fu = model P(up) or null (no spot) → move bucket "x". */
export function keysFor({ side, ask, minutesLeft, fu, regime }) {
  const tb = tBand(minutesLeft); if (tb < 0) return null;
  const z = fu == null ? null : (side === "yes" ? 1 : -1) * Phi_inv(fu), zb = z == null ? "x" : zBucket(z), pb = pBand(ask);
  return [`${regime}|${pb}|${tb}|${zb}`, `*|${pb}|${tb}|${zb}`, `*|${pb}|${tb}|*`];
}

/** Table from settled crypto 15M records: one sample per market × side × time band (its first minute there), held to the result. */
export function buildTable(records, { spot = {}, regimeOf = () => "normal", slip = 1 } = {}) {
  const T = new Map(), add = (k, c) => { const e = T.get(k) ?? { n: 0, sum: 0 }; e.n++; e.sum += c; T.set(k, e); };
  for (const r of records) {
    const m = CRYPTO.exec(r.tk); if (!m || (r.result !== "yes" && r.result !== "no")) continue;
    const gap = closeGapMin(r), closeMs = r.exp - gap * 60e3, sp = spot[m[1]], regime = regimeOf(closeMs - 15 * 60e3);
    const seen = new Set();
    for (const [mm, bid, ask] of [...r.p].sort((a, b) => b[0] - a[0])) {
      const left = mm - gap, tb = tBand(left); if (tb < 0) continue;
      const fu = sp ? fairUpAt(sp, closeMs - 15 * 60e3, closeMs - left * 60e3, closeMs) : null;
      for (const [side, a] of [["yes", ask / 100], ["no", (100 - bid) / 100]]) {
        if (seen.has(side + tb) || !(a > 0.02 && a < 0.98)) continue; seen.add(side + tb);
        const px = Math.min(0.99, a + slip / 100), cents = 100 * ((r.result === side ? 1 : 0) - px - fee(px));
        for (const k of keysFor({ side, ask: a, minutesLeft: left, fu, regime })) add(k, cents);
      }
    }
  }
  return T;
}

/** Shrunk estimate (¢/contract) for one side's state: coarse level shrunk to 0, finer levels shrunk toward the coarser (K pseudo-bets). */
export function estimate(T, keys, { K0 = 40, K = 20 } = {}) {
  if (!keys) return null;
  const [fine, mid, coarse] = keys.map((k) => T.get(k) ?? { n: 0, sum: 0 });
  let est = coarse.sum / (coarse.n + K0);
  est = (mid.sum + K * est) / (mid.n + K);
  est = (fine.sum + K * est) / (fine.n + K);
  return { cents: est, n: [fine.n, mid.n, coarse.n] };
}

/** Pick for one market now: best side by estimate, if ≥ minCents and the middle level has ≥ minN samples. */
export function decide(T, { yesAsk, noAsk, minutesLeft, fu, regime }, { minCents = 2, minN = 30 } = {}) {
  const opts = [["yes", yesAsk], ["no", noAsk]].filter(([, a]) => a > 0.02 && a < 0.98).map(([side, ask]) => ({ side, ask, e: estimate(T, keysFor({ side, ask, minutesLeft, fu, regime })) })).filter((x) => x.e);
  const best = opts.sort((a, b) => b.e.cents - a.e.cents)[0];
  return best && best.e.cents >= minCents && best.e.n[1] >= minN ? best : null;
}

/** Walk-forward test: for each day, build the table only from markets that settled BEFORE that day, then trade that day's markets
 * (first minute a side qualifies, held to the result). Returns per-day results and totals. */
export function walkForward(records, { spot = {}, regimeOf = () => "normal", days = 7, trainDays = 10, now = Date.now(), minCents = 2, minN = 30, slip = 1 } = {}) {
  const DAY = 864e5, out = [];
  for (let d = days; d >= 1; d--) {
    const start = now - d * DAY, end = start + DAY;
    const T = buildTable(records.filter((r) => r.exp < start && r.exp >= start - trainDays * DAY), { spot, regimeOf, slip });
    let n = 0, cents = 0, cost = 0, won = 0;
    for (const r of records) {
      if (r.exp < start || r.exp >= end) continue; const m = CRYPTO.exec(r.tk); if (!m || (r.result !== "yes" && r.result !== "no")) continue;
      const gap = closeGapMin(r), closeMs = r.exp - gap * 60e3, sp = spot[m[1]], regime = regimeOf(closeMs - 15 * 60e3);
      for (const [mm, bid, ask] of [...r.p].sort((a, b) => b[0] - a[0])) {
        const left = mm - gap; if (tBand(left) < 0) continue;
        const fu = sp ? fairUpAt(sp, closeMs - 15 * 60e3, closeMs - left * 60e3, closeMs) : null;
        const pick = decide(T, { yesAsk: ask / 100, noAsk: (100 - bid) / 100, minutesLeft: left, fu, regime }, { minCents, minN });
        if (!pick) continue;
        const px = Math.min(0.99, pick.ask + slip / 100), win = r.result === pick.side;
        n++; won += win; cost += 100 * px; cents += 100 * ((win ? 1 : 0) - px - fee(px)); break;
      }
    }
    out.push({ day: new Date(start).toISOString().slice(0, 10), n, won, cents: Math.round(cents), roi: cost ? cents / cost : 0 });
  }
  const tot = out.reduce((a, x) => ({ n: a.n + x.n, cents: a.cents + x.cents }), { n: 0, cents: 0 });
  return { days: out, n: tot.n, avg: tot.n ? tot.cents / tot.n : 0, upDays: out.filter((x) => x.cents > 0).length };
}
