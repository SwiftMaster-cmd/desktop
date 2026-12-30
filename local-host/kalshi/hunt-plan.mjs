// Hunt plans: every hunter knob lives in a file Claude reads and edits, one per account
// (owner: ~/.local/share/kalshi-bot/hunt-plan.json; member: their home's same path). The code has no strategy of its own:
// a missing key means "no hunter limit". Account caps (rules.json, enforced by the guarded kalshi CLI) are separate and still apply.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";

export const planFile = (home = homedir()) => join(home, ".local/share/kalshi-bot/hunt-plan.json");
// A list may arrive as a JSON array string ('["KXDOGE","KXGOLD"]'); parse it instead of splitting it into bracketed junk.
const listOf = (v) => { const s = String(v).trim(); if (s.startsWith("[")) { try { const a = JSON.parse(s); if (Array.isArray(a)) return a; } catch {} } return s.replace(/^\[|\]$/g, "").split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")); };
const KEYS = { on: "boolean", everyMin: "number", maxRunsPerDay: "number", maxPicks: "number", minEdge: "number", maxPerBetUSD: "number", maxPerBetPct: "number", floorUSD: "number", maxOpenPct: "number", flipPrice: "number", splitFree: "boolean", maxReentries: "number", dayLossPct: "number", activeHours: "hours", maxPerRunUSD: "number", hours: "number", minVolume: "number", minPrice: "number", maxPrice: "number", parlays: "boolean", minCloseMin: "number", maxCloseMin: "number", onlySports: "list", excludeTickers: "list", priceByMin: "steps", excludeSports: "list", lanes: "lanes", model: "string", mode: "string", sleeve: "string", slipCents: "number", playbook: "string", profile: "string" };

export function readPlan(home) { try { return JSON.parse(readFileSync(planFile(home), "utf8")); } catch { return {}; } }

/** Merge a patch (only known keys, right types; null clears a key). Returns the new plan. */
export function writePlan(home, patch = {}) {
  const plan = readPlan(home);
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (!(k in KEYS)) continue;
    if (v === null || v === "") { delete plan[k]; continue; }
    const t = KEYS[k], val = t === "hours" ? (Array.isArray(v) && v.length === 2 && v.every((x) => Number.isInteger(Number(x)) && Number(x) >= 0 && Number(x) <= 24) ? v.map(Number) : null) : t === "steps" ? (Array.isArray(v) ? v.map((x) => Array.isArray(x) ? { min: Number(x[0]), price: Number(x[1]), max: Number(x[2]) } : { min: Number(x?.min), price: Number(x?.price), max: Number(x?.max) }).map(({ max, ...x }, i) => ({ ...x, ...(max >= x.price && max <= 0.99 ? { max } : {}), ...(v[i]?.allIn === true ? { allIn: true } : {}) })).filter((x) => x.min > 0 && x.price >= 0.5 && x.price <= 0.99).sort((a, b) => a.min - b.min).slice(0, 8) : null) : t === "number" ? Number(v) : t === "boolean" ? v === true || v === "true" : t === "lanes" ? (Array.isArray(v) ? v.filter((x) => x && typeof x === "object").slice(0, 6).map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k === "name" || (k in KEYS && k !== "lanes")))) : null) : t === "list" ? (Array.isArray(v) ? v : listOf(v)).map((x) => String(x).trim().toUpperCase()).filter(Boolean).slice(0, 20) : String(v).slice(0, 8000);
    if (t === "number" && !Number.isFinite(val)) continue;
    if (t === "steps" && !val?.length) continue;
    plan[k] = val;
  }
  plan.updatedAt = new Date().toISOString();
  mkdirSync(dirname(planFile(home)), { recursive: true, mode: 0o700 });
  writeFileSync(planFile(home), JSON.stringify(plan, null, 1), { mode: 0o600 });
  return plan;
}

export const PLAN_HELP = `Hunt plan keys (all optional; missing = no hunter limit): on, everyMin (minutes between runs), maxRunsPerDay, maxPicks, minEdge (0.05 = your prob must beat the price by 5 points), maxPerBetUSD, maxPerBetPct (each bet at most this % of cash, e.g. 25 for a smaller small-coin lane), maxPerRunUSD, floorUSD (never spend cash below this, e.g. 50), activeHours ([start,end] Central 24h, e.g. [8,24]: no new bets outside), dayLossPct (no new bets for the rest of the day once the account is down N% from its start-of-day value), maxOpenPct (per lane: money open in that lane's price band stays under N% of the account), hours (how far ahead to look), minCloseMin/maxCloseMin (only markets closing within this many minutes; no model call otherwise), onlySports (e.g. ["CRYPTO"]), excludeSports, lanes (array of sub-plans run separately, e.g. [{name:"crypto",onlySports:["CRYPTO"],sleeve:"crypto"},{name:"sports",excludeSports:["CRYPTO"],sleeve:"sports"}]; each lane overrides the base keys), minVolume, minPrice, maxPrice, parlays, model (haiku|sonnet), mode ("rule" = no AI: buy the favored side priced minPrice..maxPrice inside the close window; otherwise the AI follows the playbook), sleeve (split name for caps, e.g. crypto), playbook (free text: the strategy the hunter follows, in your words). Account caps in rules.json still apply on top. excludeTickers (list of ticker prefixes never to buy, e.g. ["KXDOGE","KXTEMP"]; enforced in code). priceByMin (rule mode: [{min,price}] steps; a market closing in N min needs the favored side at the first step with N <= min, e.g. [{"min":2,"price":0.7},{"min":5,"price":0.8},{"min":10,"price":0.88}]; a step may add "max" for its own top price, e.g. {"min":1,"price":0.77,"max":0.95} = 89–95¢ only in the last minute; "allIn":true on a step spends the cash left after other picks, split over its picks, a lone pick at most half). flipPrice (rule mode, e.g. 0.65): after a stop-loss, buy the other side of that market once it reaches this price (up to maxPrice), or the original side again once back in minPrice..maxPrice; maxReentries (default 2) per market. splitFree (rule mode, true/false): split each check's free cash over the picks found instead of a fixed % per bet (a lone pick at most half).`;
