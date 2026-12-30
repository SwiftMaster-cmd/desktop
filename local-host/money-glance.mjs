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

// One line for the island pill: cash now, and the next thing that matters (a dip below zero, else the next money event).
export function glanceLine(g, now = Date.now()) {
  if (!g) return { text: "", tone: "" };
  const usd = (n) => `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(Math.abs(n) >= 100 ? 0 : 2).replace(/\.00$/, "")}`;
  const day = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });
  const low = g.forecast?.low, next = g.forecast?.upcoming?.find((x) => Date.parse(x.at) > now);
  let tail = "";
  if (low && low.cash < 0 && Date.parse(low.at) > now) tail = `low ${usd(low.cash)} ${day(low.at)}`;
  else if (next) tail = `${next.amount > 0 ? "+" : ""}${usd(next.amount)} ${day(next.at)}`;
  const tone = g.overLimit || (low && low.cash < 0) ? "bad" : g.spending && g.spending.have < g.spending.need ? "warn" : g.stale ? "warn" : "ok";
  return { text: [`${usd(g.cash ?? 0)} cash`, tail, g.stale ? "stale" : ""].filter(Boolean).join(" · "), tone };
}
