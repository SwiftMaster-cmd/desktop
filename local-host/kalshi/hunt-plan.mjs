// Hunt plans: every hunter knob lives in a file Claude reads and edits, one per account
// (owner: ~/.local/share/kalshi-bot/hunt-plan.json; member: their home's same path). The code has no strategy of its own:
// a missing key means "no hunter limit". Account caps (rules.json, enforced by the guarded kalshi CLI) are separate and still apply.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";

export const planFile = (home = homedir()) => join(home, ".local/share/kalshi-bot/hunt-plan.json");
const KEYS = { on: "boolean", everyMin: "number", maxRunsPerDay: "number", maxPicks: "number", minEdge: "number", maxPerBetUSD: "number", maxPerRunUSD: "number", hours: "number", minVolume: "number", minPrice: "number", maxPrice: "number", parlays: "boolean", minCloseMin: "number", maxCloseMin: "number", onlySports: "list", excludeTickers: "list", excludeSports: "list", lanes: "lanes", model: "string", mode: "string", sleeve: "string", slipCents: "number", playbook: "string" };

export function readPlan(home) { try { return JSON.parse(readFileSync(planFile(home), "utf8")); } catch { return {}; } }

/** Merge a patch (only known keys, right types; null clears a key). Returns the new plan. */
export function writePlan(home, patch = {}) {
  const plan = readPlan(home);
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (!(k in KEYS)) continue;
    if (v === null || v === "") { delete plan[k]; continue; }
    const t = KEYS[k], val = t === "number" ? Number(v) : t === "boolean" ? v === true || v === "true" : t === "lanes" ? (Array.isArray(v) ? v.filter((x) => x && typeof x === "object").slice(0, 6).map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k === "name" || (k in KEYS && k !== "lanes")))) : null) : t === "list" ? (Array.isArray(v) ? v : String(v).split(",")).map((x) => String(x).trim().toUpperCase()).filter(Boolean).slice(0, 20) : String(v).slice(0, 8000);
    if (t === "number" && !Number.isFinite(val)) continue;
    plan[k] = val;
  }
  plan.updatedAt = new Date().toISOString();
  mkdirSync(dirname(planFile(home)), { recursive: true, mode: 0o700 });
  writeFileSync(planFile(home), JSON.stringify(plan, null, 1), { mode: 0o600 });
  return plan;
}

export const PLAN_HELP = `Hunt plan keys (all optional; missing = no hunter limit): on, everyMin (minutes between runs), maxRunsPerDay, maxPicks, minEdge (0.05 = your prob must beat the price by 5 points), maxPerBetUSD, maxPerRunUSD, hours (how far ahead to look), minCloseMin/maxCloseMin (only markets closing within this many minutes; no model call otherwise), onlySports (e.g. ["CRYPTO"]), excludeSports, lanes (array of sub-plans run separately, e.g. [{name:"crypto",onlySports:["CRYPTO"],sleeve:"crypto"},{name:"sports",excludeSports:["CRYPTO"],sleeve:"sports"}]; each lane overrides the base keys), minVolume, minPrice, maxPrice, parlays, model (haiku|sonnet), mode ("rule" = no AI: buy the favored side priced minPrice..maxPrice inside the close window; otherwise the AI follows the playbook), sleeve (split name for caps, e.g. crypto), playbook (free text: the strategy the hunter follows, in your words). Account caps in rules.json still apply on top. excludeTickers (list of ticker prefixes never to buy, e.g. ["KXDOGE","KXTEMP"]; enforced in code).`;
