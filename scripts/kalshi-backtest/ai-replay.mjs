// AI replay (owner, Dec 27: "Using ai to get there not just bots on a loop"; "you have over a week of data… This is 15 minutes stuff").
// Tests an AI trader on recorded 15-min crypto markets: at a moment 3–12 min before close it sees ONLY what was known then (odds path
// so far, spot vs open, 60-min vol, market type, recent flip rate) and returns its own P(up) and BUY YES / BUY NO / PASS.
// Scored held to the result with taker fee + 1¢ slip, and its chances vs the market's own price (Brier).
// Usage: node scripts/kalshi-backtest/ai-replay.mjs [N=200] [model=haiku] [days=8]
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import fs from "node:fs";
import { loadRecords, closeGapMin } from "../trading-methods.mjs";
import { loadSpot, COINS } from "./spot-cache.mjs";
import { regimeAt } from "../trading-lab.mjs";

const fee = (p) => 0.07 * p * (1 - p);
const CRYPTO = /^KX([A-Z]+)15M-/;

export function snapshot(r, left, { spot, regime }) {
  const coin = CRYPTO.exec(r.tk)[1], gap = closeGapMin(r), closeMs = r.exp - gap * 60e3, at = closeMs - left * 60e3;
  const path = [...r.p].map(([m, b, a]) => [m - gap, b, a]).filter(([m]) => m >= left && m <= 15).sort((a, b) => b[0] - a[0]);
  const now = path.at(-1); if (!now || now[0] - left > 1.5) return null;
  const sp = spot[coin], sec = (ms) => Math.floor(ms / 60e3) * 60 - 60, s = sp?.get(sec(at)), o = sp?.get(sec(closeMs - 15 * 60e3));
  const rets = []; if (sp) for (let t = sec(at) - 3600; t < sec(at); t += 60) { const a = sp.get(t), b = sp.get(t + 60); if (a && b) rets.push(Math.log(b / a)); }
  const vol = rets.length > 30 ? Math.sqrt(rets.reduce((x, y) => x + y * y, 0) / rets.length) : null;
  const spotPath = sp ? [15, 12, 9, 6, 3, 0].map((k) => sp.get(sec(at) - k * 60)).filter(Boolean) : [];
  return {
    id: r.tk, coin, minutesLeft: Math.round(left), yesBid: now[1], yesAsk: now[2],
    oddsPath: path.filter((_, i) => i % 2 === 0 || i === path.length - 1).map(([m, b, a]) => `${Math.round(m)}m:${b}/${a}`).join(" "),
    spotVsOpenPct: s && o ? Math.round(10000 * (s / o - 1)) / 100 : null, vol1mPct: vol ? Math.round(10000 * vol) / 100 : null,
    spotLast15m: spotPath.map((x) => Math.round(x * 100) / 100).join(" → "), marketType: regime.label, recentFlipRatePct: regime.flip != null ? Math.round(1000 * regime.flip) / 10 : null,
    _result: r.result,
  };
}

const PROMPT = (snaps) => `You are a careful trader on Kalshi 15-minute crypto markets: "Will <coin> be higher at close than at the open?" YES pays $1 if up.
For each market below you see only what was known at that moment: minutes left, YES bid/ask in cents, the odds path (minutes-left:bid/ask), spot price change vs the open (%), typical 1-minute volatility (%), spot over the last 15 minutes, the market type (calm/normal/choppy) and how often leaders recently flipped late.
Taker fee is 7%·p·(1−p) per contract and you pay the ask (+1¢ slippage). Prices are usually already fair; only buy when you have a concrete reason the market is mispriced right now. PASS is fine.
Reply with ONE line per market, exactly: <id> | P_up=<0-1> | BUY YES or BUY NO or PASS | <reason under 15 words>
Markets:
${snaps.map((x) => `${x.id} | ${x.coin} | ${x.minutesLeft} min left | YES ${x.yesBid}/${x.yesAsk}¢ | odds ${x.oddsPath} | spot vs open ${x.spotVsOpenPct ?? "?"}% | vol1m ${x.vol1mPct ?? "?"}% | spot ${x.spotLast15m || "?"} | ${x.marketType}, flips ${x.recentFlipRatePct ?? "?"}%`).join("\n")}`;

function ask(prompt, model) {
  return new Promise((done) => {
    const p = spawn(join(homedir(), ".local/bin/claude"), ["-p", "--model", model, "--output-format", "text", "--disallowedTools", "Bash", "Edit", "Write", "Read", "WebSearch", "WebFetch", "Glob", "Grep", "Task", "--strict-mcp-config"], { cwd: "/tmp", stdio: ["pipe", "pipe", "ignore"] });
    let out = ""; const t = setTimeout(() => p.kill(), 240e3);
    p.stdout.on("data", (d) => (out += d)); p.on("close", () => { clearTimeout(t); done(out); }); p.stdin.end(prompt);
  });
}

export function parse(text) {
  const out = new Map();
  for (const l of String(text).split("\n")) { const m = /^\s*(KX\S+)\s*\|\s*P_up\s*=\s*([\d.]+)\s*\|\s*(BUY YES|BUY NO|PASS)/i.exec(l); if (m) out.set(m[1], { pUp: Math.min(1, Math.max(0, Number(m[2]))), act: m[3].toUpperCase() }); }
  return out;
}

export function score(snaps, answers) {
  let bets = 0, cents = 0, won = 0, n = 0, brierAi = 0, brierMkt = 0;
  for (const x of snaps) {
    const a = answers.get(x.id); if (!a) continue; const up = x._result === "yes" ? 1 : 0, mid = (x.yesBid + x.yesAsk) / 200;
    n++; brierAi += (a.pUp - up) ** 2; brierMkt += (mid - up) ** 2;
    if (a.act === "PASS") continue;
    const side = a.act === "BUY YES" ? "yes" : "no", px = Math.min(0.99, (side === "yes" ? x.yesAsk : 100 - x.yesBid) / 100 + 0.01), win = x._result === side;
    bets++; won += win; cents += 100 * ((win ? 1 : 0) - px - fee(px));
  }
  return { answered: n, bets, won, cents: Math.round(cents), avg: bets ? cents / bets : 0, brierAi: n ? brierAi / n : null, brierMkt: n ? brierMkt / n : null };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const N = Number(process.argv[2]) || 200, model = process.argv[3] || "haiku", days = Number(process.argv[4]) || 8, now = Date.now();
  const recs = loadRecords({ since: now - days * 864e5 }).filter((r) => CRYPTO.test(r.tk) && COINS.includes(CRYPTO.exec(r.tk)[1]));
  const spot = Object.fromEntries(COINS.map((c) => [c, loadSpot(c)]));
  let seed = Number(process.env.SEED) || 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pool = [...recs].sort(() => rnd() - 0.5), snaps = [];
  for (const r of pool) { if (snaps.length >= N) break; const left = 3 + Math.floor(rnd() * 10); const gap = closeGapMin(r); const s = snapshot(r, left, { spot, regime: regimeAt(recs, r.exp - gap * 60e3 - 15 * 60e3) }); if (s && s.spotVsOpenPct !== null) snaps.push(s); }
  const batches = []; for (let i = 0; i < snaps.length; i += 10) batches.push(snaps.slice(i, i + 10));
  const answers = new Map(); let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < batches.length) { const b = batches[i++]; for (const [k, v] of parse(await ask(PROMPT(b.map(({ _result, ...x }) => x)), model))) answers.set(k, v); } }));
  const res = score(snaps, answers), byType = {};
  for (const t of ["calm", "normal", "choppy", "unknown"]) { const sub = snaps.filter((x) => x.marketType === t); if (sub.length) byType[t] = score(sub, answers); }
  const outFile = join(homedir(), ".local/state/kalshi-bot/history", `ai-replay-${model}-${now}.json`);
  fs.writeFileSync(outFile, JSON.stringify({ model, N: snaps.length, res, byType, answers: [...answers] }, null, 1));
  console.log(JSON.stringify({ model, snaps: snaps.length, ...res, byType, file: outFile }, null, 1));
}
