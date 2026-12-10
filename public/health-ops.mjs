// Automation and data health over time: one row per day in /local/store (ns "health-ops", key YYYY-MM-DD).
// Writers merge their part into today's row: the app (hourly while it is open, e.g. the TV), scripts/health-ops.mjs
// (laptop-only files: overnight runner, check-ins) and scripts/safe-reload.mjs (its own result). The last write of
// the day holds the end-of-day quota. Pure functions here are shared by the app, the scripts and the Usage board.
//
// Row: { at, src: {id: {t, s}}, job: {id: {t, ok, r}}, ins: {outdated}, q: {claude: {h5, wk}, codex: {h5, wk, lim}} }
//   t = epoch ms of the last success / run, s = status word, ok = true|false|null (null = running/unknown), r = short result,
//   off = switched off on purpose (never flagged).
export const NS = "health-ops";
const H = 36e5;
export const SOURCES = { onepay: "OnePay", health: "Health ring", icloud: "iCloud", hub: "Laptop hub" };
export const JOBS = { overnight: "Overnight runner", codex: "Codex hourly review", checkins: "Check-ins", reload: "Safe reload" };
// Age limits in hours: [warn, bad]. A job without a limit only flags a bad result.
const SOURCE_AGE = { onepay: [26, 50], health: [12, 36], icloud: [26, 72], hub: [1, 6] };
const JOB_AGE = { overnight: [30, 54], codex: [3, 26], checkins: [26, 50] };
const BAD_STATUS = /reauth|error|fail|denied|expired|rejected|unreach|not.connected|offline|missing/i;

const pad = (n) => String(n).padStart(2, "0");
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const ms = (v) => { if (v == null || v === "") return null; const n = typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : Date.parse(v); return Number.isFinite(n) ? n : null; };
export const ago = (h) => h == null ? "never" : h < 1 ? `${Math.max(1, Math.round(h * 60))}m` : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`;

// Merge a writer's part into the stored row (two levels deep, so each writer only replaces its own entries).
export function mergeRow(old, part) {
  const out = { ...(old ?? {}) };
  for (const [k, v] of Object.entries(part ?? {})) out[k] = v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" ? { ...out[k], ...v } : v;
  out.at = Math.max(old?.at ?? 0, part?.at ?? 0) || Date.now();
  return out;
}

// Every check for one row, judged at time `now` (defaults to when the row was written). Tone: ok | warn | bad.
export function checkRow(row, now = row?.at ?? Date.now()) {
  const out = [];
  const tone = (age, lim) => !lim ? "ok" : age == null || age > lim[1] ? "bad" : age > lim[0] ? "warn" : "ok";
  const worse = (a, b) => (a === "bad" || b === "bad" ? "bad" : a === "warn" || b === "warn" ? "warn" : "ok");
  for (const [id, label] of Object.entries(SOURCES)) {
    const x = row?.src?.[id]; if (!x) continue;
    const t = ms(x.t), age = t == null ? null : Math.max(0, (now - t) / H);
    const t1 = worse(tone(age, SOURCE_AGE[id]), x.s && BAD_STATUS.test(x.s) ? "bad" : "ok");
    out.push({ id: "src:" + id, label, tone: t1, age, text: `${t == null ? "no sync yet" : ago(age) + " since sync"}${x.s && t1 !== "ok" ? " · " + String(x.s).replaceAll("-", " ") : ""}` });
  }
  for (const [id, label] of Object.entries(JOBS)) {
    const x = row?.job?.[id]; if (!x) continue;
    if (x.off) { out.push({ id: "job:" + id, label, tone: "ok", age: null, text: x.r ?? "off" }); continue; } // switched off on purpose
    const t = ms(x.t), age = t == null ? null : Math.max(0, (now - t) / H);
    const t1 = worse(JOB_AGE[id] ? tone(age, JOB_AGE[id]) : "ok", x.ok === false ? "bad" : "ok");
    out.push({ id: "job:" + id, label, tone: t1, age, text: `${t == null ? "never ran" : "ran " + ago(age) + " ago"}${x.r ? " · " + x.r : ""}` });
  }
  if (row?.ins && Number.isFinite(row.ins.outdated)) out.push({ id: "ins", label: "Insights", tone: row.ins.outdated > 0 ? "warn" : "ok", age: null, text: `${row.ins.outdated} outdated` });
  for (const [id, label] of [["claude", "Claude quota"], ["codex", "Codex quota"]]) {
    const x = row?.q?.[id]; if (!x) continue;
    const top = Math.max(x.h5 ?? 0, x.wk ?? 0), t1 = x.lim || top >= 100 ? "bad" : top >= 85 ? "warn" : "ok";
    out.push({ id: "q:" + id, label, tone: t1, age: null, text: `week ${x.wk ?? "–"}% · 5h ${x.h5 ?? "–"}%${x.lim ? " · limit reached" : ""}` });
  }
  return out;
}

// rows: the health-ops store object ({YYYY-MM-DD: row}). Judges the latest row at `now`; each flagged item says
// for how many recorded days in a row it has been flagged. The log itself going quiet is flagged too.
export function opsDigest(store, now = Date.now()) {
  const days = Object.keys(store ?? {}).filter((k) => /^\d{4}-\d\d-\d\d$/.test(k) && store[k] && typeof store[k] === "object").sort();
  if (!days.length) return null;
  const last = days.at(-1), row = store[last], checks = checkRow(row, now);
  const flagged = days.map((d) => new Set(checkRow(store[d]).filter((c) => c.tone !== "ok").map((c) => c.id)));
  for (const c of checks) {
    if (c.tone === "ok") continue;
    let n = 0; for (let i = days.length - 1; i >= 0; i--) { if (i < days.length - 1 && !flagged[i].has(c.id)) break; n++; }
    c.days = n;
  }
  const quiet = (now - (row.at ?? 0)) / H;
  if (quiet > 6) checks.unshift({ id: "log", label: "Health log", tone: quiet > 30 ? "bad" : "warn", age: quiet, days: 1, text: `last recorded ${ago(quiet)} ago` });
  const rank = { bad: 0, warn: 1, ok: 2 };
  const issues = checks.filter((c) => c.tone !== "ok").sort((a, b) => (b.id === "log") - (a.id === "log") || rank[a.tone] - rank[b.tone] || (b.days ?? 0) - (a.days ?? 0));
  return { date: last, at: row.at ?? null, recorded: days.length, issues, ok: checks.filter((c) => c.tone === "ok"), bad: issues.filter((c) => c.tone === "bad").length };
}

const settle = async (p) => { try { return await p; } catch { return undefined; } };
const getJson = async (fetchImpl, url) => { const r = await fetchImpl(url, { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };

// Laptop endpoints (work for the app on the laptop/tailnet and for scripts on the laptop): ring sync, quotas.
export async function collectLocal(fetchImpl = fetch, base = "") {
  const part = { at: Date.now() };
  const [health, res] = await Promise.all([settle(getJson(fetchImpl, base + "/local/health/api/summary")), settle(getJson(fetchImpl, base + "/local/resources"))]);
  if (health) part.src = { health: health.ring?.syncedAt ? { t: ms(health.ring.syncedAt) } : { t: null, s: health.ring?.error ?? health.error ?? "no data" } };
  const q = res?.quota;
  if (q) {
    part.q = {};
    if (q.claude) part.q.claude = { h5: q.claude.primary?.usedPercent ?? null, wk: q.claude.secondary?.usedPercent ?? null };
    if (q.codex) part.q.codex = { h5: q.codex.primary?.usedPercent ?? null, wk: q.codex.secondary?.usedPercent ?? null, lim: q.codex.status === "rejected" || !!q.codex.limitReached };
  }
  return part;
}

// Signed-in app data (Firebase through the app's api()): OnePay + laptop hub, iCloud, Codex review, stale insights.
// A call that fails is left out, so a signed-out or offline client never records a false alarm.
export async function collectApi(api) {
  const part = { at: Date.now(), src: {}, job: {} };
  const [hub, icloud, review, dash] = await Promise.all([
    settle(api("/api/data-hub?args=" + encodeURIComponent(JSON.stringify({ includeSystemReport: false })))),
    settle(api("/api/icloud")),
    settle(api("/api/development?action=get_development_review")),
    settle(api("/api/intelligence?action=get_living_context_dashboard&args=%7B%7D")),
  ]);
  const onepay = hub?.sources?.find?.((s) => s.id === "onepay");
  if (onepay) part.src.onepay = { t: ms(onepay.lastSuccessAt), s: onepay.status };
  if (hub?.hub) part.src.hub = { t: ms(hub.hub.lastSeenAt), s: hub.hub.online === false ? "offline" : hub.hub.state };
  if (icloud) part.src.icloud = icloud.connected ? { t: ms(icloud.verifiedAt ?? icloud.checkedAt) ?? Date.now(), s: "connected" } : { t: null, s: "not connected" };
  if (review) { const l = review.lastRun; part.job.codex = l ? { t: ms(l.recordedAt), ok: ["blocked", "failed", "attention"].includes(l.outcome) ? false : true, r: String(l.outcome ?? "").replaceAll("-", " ") } : { t: null, ok: null, r: "no review yet" }; }
  const outdated = dash?.mode?.outdatedCount ?? dash?.outdatedCount;
  if (Number.isFinite(outdated)) part.ins = { outdated };
  return part;
}

// Read-merge-write today's row through /local/store. Scripts pass base and send its Origin (the server's CSRF check);
// the browser adds its own.
export async function writePart(part, { fetchImpl = fetch, base = "", day = dayKey() } = {}) {
  const cur = (await getJson(fetchImpl, `${base}/local/store?ns=${NS}`)).data?.[day];
  const value = mergeRow(cur, part);
  const r = await fetchImpl(base + "/local/store", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", ...(base ? { origin: new URL(base).origin } : {}) }, body: JSON.stringify({ ns: NS, op: "set", key: day, value }) });
  if (!r.ok) throw new Error("store " + r.status);
  return value;
}

export function opsText(o) {
  if (!o) return "Stale or broken\n  not recorded yet";
  const L = [`Stale or broken (${o.issues.length}; ${o.recorded} day${o.recorded === 1 ? "" : "s"} recorded, latest ${o.date})`];
  if (!o.issues.length) L.push("  nothing");
  for (const c of o.issues) L.push(`  ${c.tone === "bad" ? "BAD " : "    "}${c.label}: ${c.text}${c.days > 1 ? ` (${c.days} days)` : ""}`);
  if (o.ok.length) L.push("  ok: " + o.ok.map((c) => c.label).join(", "));
  return L.join("\n");
}
