// Kalshi note enrichment: ticker -> human market name (public market data, cached), so chat notes read in plain language.
const API = "https://api.elections.kalshi.com/trade-api/v2/markets/";
const cache = new Map(); // ticker -> { title, sub, close, at }
export async function marketNames(text, { fetchImpl = fetch, max = 6 } = {}) {
  const tickers = [...new Set(String(text ?? "").match(/\bKX[A-Z0-9][A-Z0-9._-]{4,80}/g) ?? [])].slice(0, max), out = {};
  await Promise.all(tickers.map(async (t) => {
    let m = cache.get(t);
    if (!m || Date.now() - m.at > 6 * 3600_000) {
      try { const r = await fetchImpl(API + encodeURIComponent(t), { signal: AbortSignal.timeout(4000) }); if (!r.ok) return; const d = (await r.json())?.market ?? {};
        m = { title: String(d.title ?? "").slice(0, 140), sub: String(d.yes_sub_title ?? d.subtitle ?? "").slice(0, 80), at: Date.now() }; cache.set(t, m); } catch { return; }
    }
    if (m.title) out[t] = { title: m.title, sub: m.sub };
  }));
  return out;
}
