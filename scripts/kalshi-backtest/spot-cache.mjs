// Minute spot prices for the crypto 15-min coins (owner, Dec 27: "build all 5 stages" of the Kalshi research; "15 min not 1 hour").
// Coinbase 1-minute candle closes, cached per coin in ~/.local/state/kalshi-bot/history/spot/<COIN>.json ({ "<unix sec>": close }).
// Used by the method replay (fair-value edge, Kelly sizing) and by the live hunter's fair-value gate.
import fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const SPOT_DIR = join(homedir(), ".local/state/kalshi-bot/history/spot");
export const COINS = ["BTC", "ETH", "SOL", "XRP", "DOGE"];
const Phi = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };

export function loadSpot(coin, dir = SPOT_DIR) { try { return new Map(Object.entries(JSON.parse(fs.readFileSync(join(dir, `${coin}.json`), "utf8"))).map(([k, v]) => [Number(k), v])); } catch { return new Map(); } }

/** Fill the last `hours` of 1-minute closes for each coin (300 candles per request; skips minutes already cached). */
export async function refreshSpot({ hours = 72, coins = COINS, dir = SPOT_DIR, fetchImpl = fetch, now = Date.now() } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  for (const coin of coins) {
    const have = loadSpot(coin, dir); let added = 0;
    const endSec = Math.floor(now / 60e3) * 60, startSec = endSec - hours * 3600;
    for (let s = startSec; s < endSec; s += 300 * 60) {
      const e = Math.min(endSec, s + 300 * 60);
      let missing = false; for (let t = s; t < e; t += 60) if (!have.has(t)) { missing = true; break; }
      if (!missing) continue;
      try {
        const r = await fetchImpl(`https://api.exchange.coinbase.com/products/${coin}-USD/candles?granularity=60&start=${new Date(s * 1000).toISOString()}&end=${new Date(e * 1000).toISOString()}`, { headers: { "User-Agent": "desktop-kalshi" }, signal: AbortSignal.timeout(10_000) });
        const rows = await r.json(); if (Array.isArray(rows)) for (const [t, , , , close] of rows) if (close > 0 && !have.has(t)) { have.set(t, close); added++; }
      } catch {}
      await new Promise((ok) => setTimeout(ok, 150));
    }
    const keep = [...have].filter(([t]) => t >= endSec - 21 * 86400).sort((a, b) => a[0] - b[0]);
    fs.writeFileSync(join(dir, `${coin}.json`), JSON.stringify(Object.fromEntries(keep)));
    out[coin] = { minutes: keep.length, added };
  }
  return out;
}

/** Fair P(price up) for a 15-min market that opened at openMs, as seen at atMs: Φ(ln(spot/open) / (σ_min·√min_left)).
 * σ_min = stdev of 1-min log returns over the 60 minutes before atMs. Null when the cache has gaps. */
export function fairUpAt(spot, openMs, atMs, closeMs) {
  // candles are keyed by their START minute and close 60s later: only use candles that had CLOSED by atMs (no look-ahead)
  const at = Math.floor(atMs / 60e3) * 60 - 60, op = Math.floor(openMs / 60e3) * 60 - 60;
  const s = spot.get(at) ?? spot.get(at - 60), o = spot.get(op) ?? spot.get(op - 60); if (!(s > 0 && o > 0)) return null;
  const rets = []; for (let t = at - 3600; t < at; t += 60) { const a = spot.get(t), b = spot.get(t + 60); if (a > 0 && b > 0) rets.push(Math.log(b / a)); }
  if (rets.length < 40) return null;
  const mean = rets.reduce((x, y) => x + y, 0) / rets.length, sigma = Math.sqrt(rets.reduce((x, y) => x + (y - mean) ** 2, 0) / (rets.length - 1));
  if (!(sigma > 0)) return null;
  const minLeft = Math.max(0.25, (closeMs - atMs) / 60e3);
  return Phi(Math.log(s / o) / (sigma * Math.sqrt(minLeft)));
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(await refreshSpot({ hours: Number(process.argv[2]) || 72 })));
