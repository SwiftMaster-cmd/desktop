// Kalshi bet history check (owner, 2026-12-14: "every bet should be checked against history to see if it's worth placing;
// it should always be looking at all the info it can"). Two parts:
//  1. Records: one line per settled market with its minute-by-minute price path (bid/ask in ¢, minutes before expected end).
//     Filled by a backfill (scripts/kalshi-backtest/backfill.mjs) and, from then on, by the in-service recorder below, which
//     follows every live market (crypto, sports, everything ending within a few hours) and writes it once the result is known.
//  2. worth(): for a candidate buy (ticker, side, ask, minutes left, price path so far) find the same situation in past markets —
//     same price band and time-left band, then the same sport, then the same series, then the same swing shape — and average what
//     buying there and holding to the result actually paid after fees. Coarse levels are shrunk toward zero and finer levels toward
//     the coarser ones, so thin evidence can't produce a big number.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

export const historyDir = (home = homedir()) => path.join(home, '.local/state/kalshi-bot/history');
export const recordsFile = (home = homedir()) => path.join(historyDir(home), 'records.jsonl');
const fee = c => 7 * (c / 100) * (1 - c / 100); // taker fee in ¢ per contract at price c¢
const CRYPTO = /^KX(BTC|ETH|SOL|XRP|DOGE|HYPE|BNB|NEAR|ADA|AVAX|LINK|LTC|SHIB|SUI|DOT|BCH)/;
export const groupOf = ticker => { const s = String(ticker).split('-')[0]; if (CRYPTO.test(s)) return 'CRYPTO'; const m = /^KX([A-Z]+?)(GAME|MATCH|FIGHT|SPREAD|TOTAL|15M|D|$)/.exec(s); return m ? m[1] : s; };
export const seriesOf = ticker => String(ticker).split('-')[0];
const TL = [2, 4, 6, 8, 10, 13, 20, 40, 80, 160, 1e9];
export const tlBand = min => TL.findIndex(e => min <= e);
export const priceBand = c => Math.min(19, Math.max(0, Math.floor(c / 5)));
/** Swing shape of a path so far (array of [minLeft, bid, ask]): 0 still (no 3¢ reversal), 1 moderate, 2 wide (range ≥35¢). */
export function swingShape(p) {
  const mids = p.map(([, b, a]) => (b + a) / 2); if (mids.length < 3) return 0;
  const rng = Math.max(...mids) - Math.min(...mids); let rev = 0;
  for (let i = 2; i < mids.length; i++) { const d1 = mids[i - 1] - mids[i - 2], d2 = mids[i] - mids[i - 1]; if (d1 * d2 < 0 && Math.abs(d2) >= 3) rev++; }
  return rev === 0 ? 0 : rng >= 35 ? 2 : 1;
}

let cache = { mtime: 0, size: 0, recs: [], index: new Map() };
/** Settled records plus an index: "side|priceBand|timeBand" → first matching moment of each market [{tk, grp, ser, shape, pnl}]. */
export function loadRecords(home = homedir()) { return load(home).recs; }
function load(home) {
  const f = recordsFile(home); let st; try { st = fs.statSync(f); } catch { return { recs: [], index: new Map() }; }
  if (st.mtimeMs === cache.mtime && st.size === cache.size && cache.home === home) return cache;
  const recs = [], seen = new Set(), index = new Map();
  for (const l of fs.readFileSync(f, 'utf8').split('\n')) { if (!l) continue; try { const r = JSON.parse(l); if (r.tk && !seen.has(r.tk) && (r.result === 'yes' || r.result === 'no') && Array.isArray(r.p)) { seen.add(r.tk); recs.push(r); } } catch {} }
  for (const r of recs) {
    const grp = groupOf(r.tk), ser = seriesOf(r.tk);
    for (const sd of ['yes', 'no']) {
      const done = new Set();
      for (let i = 0; i < r.p.length; i++) {
        const [ml, b, a] = r.p[i], sa = sd === 'yes' ? a : 100 - b; if (!(sa > 0 && sa < 100)) continue;
        const k = sd + '|' + priceBand(sa) + '|' + tlBand(ml); if (done.has(k)) continue; done.add(k);
        const L = index.get(k) ?? []; L.push({ tk: r.tk, grp, ser, shape: swingShape(r.p.slice(Math.max(0, i - 30), i + 1)), pnl: (r.result === sd ? 100 : 0) - sa - fee(sa) }); index.set(k, L);
      }
    }
  }
  cache = { mtime: st.mtimeMs, size: st.size, home, recs, index }; return cache;
}
export function appendRecords(list, home = homedir()) {
  if (!list.length) return; fs.mkdirSync(historyDir(home), { recursive: true });
  fs.appendFileSync(recordsFile(home), list.map(r => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 });
}

/** What buying `side` at `ask` (¢ or $) with `minutesLeft` to go has paid in similar past markets, in ¢ per contract after fees.
 *  Both sides of a market count (a 30¢ YES and a 30¢ NO are the same bet shape); one sample per market, side and band. */
export function worth({ ticker, side, ask, minutesLeft, pathSoFar = [], home = homedir(), K0 = 30, K = 15 } = {}) {
  const c = ask <= 1 ? Math.round(ask * 100) : Math.round(ask), pb = priceBand(c), tb = tlBand(minutesLeft), grp = groupOf(ticker), ser = seriesOf(ticker), shape = swingShape(pathSoFar.slice(-31));
  const { index } = load(home), lv = [[0, 0], [0, 0], [0, 0], [0, 0]]; // [n, sum¢]: all, group, series, series+swing shape
  for (const sd of ['yes', 'no']) for (const x of index.get(sd + '|' + pb + '|' + tb) ?? []) {
    if (x.tk === ticker) continue;
    lv[0][0]++; lv[0][1] += x.pnl;
    if (x.grp !== grp) continue; lv[1][0]++; lv[1][1] += x.pnl;
    if (x.ser !== ser) continue; lv[2][0]++; lv[2][1] += x.pnl;
    if (x.shape === shape) { lv[3][0]++; lv[3][1] += x.pnl; }
  }
  let est = lv[0][1] / (lv[0][0] + K0);
  for (let k = 1; k < 4; k++) if (lv[k][0] >= 5) est = (lv[k][1] + K * est) / (lv[k][0] + K); // a level needs 5+ examples to move the estimate
  return { cents: Math.round(est * 10) / 10, n: lv.map(l => l[0]), shape, side, ask: c, minutesLeft: Math.round(minutesLeft) };
}
export const worthLine = w => `history ${w.cents >= 0 ? '+' : ''}${w.cents}¢ (${w.n[2]} in series, ${w.n[1]} in group, ${w.n[0]} overall)`;

/** In-service recorder: every 15 min find live markets (ending within `hours`, quoted, traded); every minute batch-read their prices;
 *  once a market stops trading, poll for its result and append the full path as a record. State survives restarts. */
export function startRecorder({ home = homedir(), fetchImpl = fetch, now = () => Date.now(), hours = 4, minVol = 200, everyMs = 60_000, scanMs = 15 * 60_000, maxTracked = 600 } = {}) {
  const STATE = path.join(historyDir(home), 'recorder.json'), API = 'https://api.elections.kalshi.com/trade-api/v2';
  let st = { live: {}, pending: {}, scanAt: 0 }; try { st = { ...st, ...JSON.parse(fs.readFileSync(STATE, 'utf8')) }; } catch {}
  const get = async u => (await fetchImpl(API + u, { signal: AbortSignal.timeout(20_000) })).json();
  const save = () => { fs.mkdirSync(historyDir(home), { recursive: true }); fs.writeFileSync(STATE + '.tmp', JSON.stringify(st)); fs.renameSync(STATE + '.tmp', STATE); };
  const exp = m => Date.parse(m.expected_expiration_time ?? m.close_time ?? '');
  async function scan() {
    const t = now(); let cursor = '';
    for (let page = 0; page < 80; page++) {
      let d; try { d = await get(`/markets?limit=1000&status=open&mve_filter=exclude${cursor ? '&cursor=' + cursor : ''}`); } catch { break; }
      for (const m of d.markets ?? []) {
        const e = exp(m), ask = Number(m.yes_ask_dollars), bid = Number(m.yes_bid_dollars);
        if (!(e > t && e - t < hours * 3600_000) || !(ask > 0.02 && ask < 0.98 && bid > 0) || (Number(m.volume_24h_fp) || 0) < minVol) continue;
        if (!st.live[m.ticker] && Object.keys(st.live).length < maxTracked) st.live[m.ticker] = { exp: e, p: [] };
      }
      cursor = d.cursor || ''; if (!cursor) break;
    }
    st.scanAt = t;
  }
  async function poll() {
    const t = now(), tks = Object.keys(st.live);
    for (let i = 0; i < tks.length; i += 100) {
      let d; try { d = await get(`/markets?tickers=${tks.slice(i, i + 100).join(',')}`); } catch { continue; }
      const seen = new Set();
      for (const m of d.markets ?? []) {
        const L = st.live[m.ticker]; if (!L) continue; seen.add(m.ticker);
        const b = Math.round(Number(m.yes_bid_dollars) * 100), a = Math.round(Number(m.yes_ask_dollars) * 100), e = exp(m) || L.exp;
        if (m.status === 'active' && a > 0 && a < 100) { const ml = Math.round((e - t) / 6000) / 10; if (!L.p.length || L.p.at(-1)[0] !== ml) L.p.push([ml, b, a]); if (L.p.length > 600) L.p.splice(0, L.p.length - 600); }
        else if (m.status !== 'active') { st.pending[m.ticker] = { ...L, since: t }; delete st.live[m.ticker]; }
      }
      for (const tk of tks.slice(i, i + 100)) if (!seen.has(tk) && now() - (st.live[tk]?.exp ?? 0) > 6 * 3600_000) delete st.live[tk];
    }
  }
  async function resolve() {
    const out = [];
    for (const [tk, P] of Object.entries(st.pending)) {
      if (now() - P.since > 48 * 3600_000) { delete st.pending[tk]; continue; }
      let m; try { m = (await get(`/markets/${tk}`)).market; } catch { continue; }
      if (m && (m.result === 'yes' || m.result === 'no')) { if (P.p.length >= 3) out.push({ tk, result: m.result, exp: P.exp, src: 'live', p: P.p }); delete st.pending[tk]; }
    }
    appendRecords(out, home); return out.length;
  }
  let busy = false, n = 0;
  const tick = async () => { if (busy) return; busy = true; try { if (now() - st.scanAt > scanMs) await scan(); await poll(); if (n++ % 3 === 0) await resolve(); save(); } catch {} finally { busy = false; } };
  const iv = setInterval(tick, everyMs); iv.unref?.(); setTimeout(tick, 5_000).unref?.();
  return { tick, stop: () => clearInterval(iv), state: () => st };
}
