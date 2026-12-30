// Island money glance (owner, Dec 30: "the Dynamic Island visual doesn't show anything accurate — fix that and maintainable").
// The envelope engine (~/.local/share/agent-tools/envelopes.mjs, synced every 15 min) writes context/envelope-glance.json:
// live cash, spending need/have until the next guaranteed pay, bill cushions, bankroll split and the forecast. The island
// only reads that file, so money numbers have one source and never drift from the simulator or check-ins.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const STALE_MS = 45 * 60e3; // the engine writes every 15 min; three missed syncs = stale

export async function readMoneyGlance(dataDir, now = Date.now(), read = (f) => readFile(f, "utf8")) {
  try {
    const g = JSON.parse(await read(join(dataDir, "context", "envelope-glance.json")));
    const built = Date.parse(g.builtAt), liveAt = Date.parse(g.live?.at ?? "");
    return { ...g, age: Number.isFinite(built) ? now - built : null, stale: !Number.isFinite(built) || now - built > STALE_MS || !Number.isFinite(liveAt) || now - liveAt > 2 * 3600e3 };
  } catch { return null; }
}

// Hours until a moment, kept short so the pill and every opened layer can share it.
export function formatRemain(ms) {
  if (ms <= 0) return "now";
  const h = Math.floor(ms / 36e5);
  if (h < 1) return `${Math.max(1, Math.floor(ms / 6e4))}m`;
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24), rest = h % 24;
  return rest ? `${d}d ${rest}h` : `${d}d`;
}

// The one countdown every money surface shows: next income marked stable (nextPayAt), else the next money in.
export function payCountdown(g, now = Date.now()) {
  const upcoming = g?.forecast?.upcoming ?? [];
  const at = Date.parse(g?.nextPayAt || "");
  const hit = Number.isFinite(at)
    ? upcoming.find((x) => Date.parse(x.at) === at) || upcoming.find((x) => x.amount > 0)
    : upcoming.find((x) => x.amount > 0 && Date.parse(x.at) > now);
  const when = Number.isFinite(at) ? at : Date.parse(hit?.at || "");
  if (!Number.isFinite(when)) return null;
  const what = hit?.what || "Stable pay";
  const amt = Number.isFinite(+hit?.amount) ? Math.round(+hit.amount) : null;
  const who = amt == null ? what : `${what} +$${amt}`;
  const low = g?.forecast?.low;
  const dips = !!(low && low.cash < 0 && Date.parse(low.at) > now && Date.parse(low.at) <= when);
  const short = !!(g?.spending && g.spending.have < g.spending.need);
  const tone = g?.overLimit || dips ? "bad" : short ? "warn" : "ok";
  const ms = when - now;
  return { text: ms <= 0 ? `${who} is in` : `${formatRemain(ms)} to ${who}`, tone, what, amount: hit?.amount ?? null, at: new Date(when).toISOString() };
}

// Island pill: cash, then the same countdown the opened layers keep on screen. Color is the tone.
export function glanceLine(g, now = Date.now()) {
  if (!g) return { text: "", tone: "" };
  const usd = (n) => `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(Math.abs(n) >= 100 ? 0 : 2).replace(/\.00$/, "")}`;
  const pay = payCountdown(g, now);
  const tone = g.stale && pay?.tone !== "bad" ? "warn" : (pay?.tone || (g.stale ? "warn" : "ok"));
  return { text: [`${usd(g.cash ?? 0)}`, pay?.text, g.stale ? "stale" : ""].filter(Boolean).join(" · "), tone };
}
