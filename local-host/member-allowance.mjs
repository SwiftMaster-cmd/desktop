// A member's weekly AI allowance: a share (default 10%) of the owner's weekly Claude plan window.
// The owner pays for the plan, so a member's runs are counted here and stop once the share is used.
// Units are the same notional cents the resource tracker uses for every run.
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";

export const MEMBER_SHARE_PCT = 10;
const DAY = 864e5;
export const weekOf = (t) => { const d = new Date(t), day = (d.getUTCDay() + 6) % 7; d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - day); return d.toISOString().slice(0, 10); };
const nextWeek = (t) => new Date(Date.parse(weekOf(t)) + 7 * DAY).toISOString();
// Grok reports tokens, not cost. Rough list prices per million tokens (estimate): input $2, cached $0.50, output $10.
export const grokCents = (u = {}) => ((u.inputTokens ?? 0) * 2 + (u.cacheReadTokens ?? 0) * 0.5 + (u.outputTokens ?? 0) * 10) / 1e4;

export function createMemberAllowance({ file, tracker = () => null, sharePct = MEMBER_SHARE_PCT, now = Date.now, floorCents = 100 } = {}) {
  let writes = Promise.resolve();
  const load = async () => { try { const v = JSON.parse(await readFile(file, "utf8")); return v && typeof v.weeks === "object" ? v : { weeks: {} }; } catch { return { weeks: {} }; } };

  // 10% of the weekly window, in cents: cents spent so far this window ÷ percent of the window used × share.
  async function budgetCents() {
    const r = tracker();
    if (!r) return floorCents;
    try {
      const w = (await r.status())?.quota?.claude?.secondary, resets = Date.parse(w?.resetsAt ?? "");
      if (w?.usedPercent >= 3 && Number.isFinite(resets)) {
        const u = await r.usage({ sinceMs: Math.max(3600e3, now() - (resets - 7 * DAY)), recent: 0 });
        if (u?.totals?.cents > 0) return Math.max(floorCents, Math.round(u.totals.cents / w.usedPercent * sharePct));
      }
      const u = await r.usage({ sinceMs: 7 * DAY, recent: 0 });
      return Math.max(floorCents, Math.round((u?.totals?.cents ?? 0) * sharePct / 100));
    } catch { return floorCents; }
  }
  async function spent(member) { return (await load()).weeks[weekOf(now())]?.[member] ?? 0; }
  async function check(member) {
    const [used, budget] = await Promise.all([spent(member), budgetCents()]);
    return { ok: used < budget, used: Math.round(used * 100) / 100, budget, resetsAt: nextWeek(now()) };
  }
  function add(member, cents) {
    if (!member || !(cents > 0)) return writes;
    writes = writes.then(async () => {
      const d = await load(), wk = weekOf(now());
      d.weeks = Object.fromEntries(Object.entries(d.weeks).filter(([k]) => k >= weekOf(now() - 35 * DAY)));
      d.weeks[wk] ??= {}; d.weeks[wk][member] = (d.weeks[wk][member] ?? 0) + cents;
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file + ".tmp", JSON.stringify(d), { mode: 0o600 }); await rename(file + ".tmp", file);
    }).catch(() => {});
    return writes;
  }
  const blocked = (name, gate) => `${name}, your weekly AI allowance is used up (${sharePct}% of the plan the owner pays for). It resets ${new Date(gate.resetsAt).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}. Local AI still works.`;
  return { check, add, spent, budgetCents, blocked };
}
