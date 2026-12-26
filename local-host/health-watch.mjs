// Galaxy Watch → Samsung Health → Health Connect (phone) → HC Webhook app → this laptop.
// The phone posts JSON on its own schedule; nothing to open after setup. Owner-only: the request must come over the
// owner's Tailscale login (or from the laptop itself) and carry X-Desktop-Source, a header browsers can't add cross-site.
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const WATCH_SOURCE_HEADER = "x-desktop-source";
const KEEP_DAYS = 45, MAX_BODY = 8_000_000;
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const ms = (t) => { const v = Date.parse(t ?? ""); return Number.isFinite(v) ? v : null; };
const origin = (r) => String(r?.metadata?.data_origin ?? r?.metadata?.dataOrigin ?? "unknown").slice(0, 80);
const keyOf = (r, t) => String(r?.metadata?.id ?? `${t}`).slice(0, 120);
const r1 = (x) => Math.round(x * 10) / 10;

export function watchAccessError(req, owner) {
  if (req.headers["cf-ray"] || req.headers["cf-connecting-ip"]) return "Watch sync works only over your private Tailscale address.";
  const a = String(req.socket?.remoteAddress ?? "");
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(a)) return "Local access only.";
  if (req.headers["x-forwarded-for"] && (!owner || String(req.headers["tailscale-user-login"] ?? "").toLowerCase() !== owner.toLowerCase())) return "Only the owner's Tailscale login can sync a watch.";
  // HC Webhook's QR setup can only add X-Api-Key, so that header works too. It isn't a secret: identity comes from Tailscale.
  if (![req.headers[WATCH_SOURCE_HEADER], req.headers["x-api-key"]].some((v) => String(v ?? "").toLowerCase() === "samsung-health")) return `Add the header ${WATCH_SOURCE_HEADER}: samsung-health in the HC Webhook app.`;
  return null;
}

// Fold one HC Webhook payload into per-day buckets. Same record id (or same time) overwrites, so re-sent or edited records never double count.
export function ingest(store, payload, now = Date.now()) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw Object.assign(new Error("Expected a JSON object."), { status: 400 });
  store.days ??= {};
  // The app's Test button sends made-up numbers flagged "test": true. Note that the link works; keep none of it.
  if (payload.test === true) { store.lastTestAt = new Date(now).toISOString(); return 0; }
  let added = 0;
  const day = (t) => (store.days[localDay(t)] ??= {});
  const put = (t, bucket, key, value) => { const d = day(t); (d[bucket] ??= {})[key] = value; added++; };
  const list = (k) => (Array.isArray(payload[k]) ? payload[k].slice(0, 50_000) : []);
  // Totals without a record id (daily-total / bucket mode) are keyed by start: each sync's growing total replaces the last.
  for (const r of list("steps")) { const t = ms(r.start_time), c = num(r.count); if (t != null && c != null && c >= 0) put(t, "steps", keyOf(r, `${origin(r)}|${t}`), [origin(r), c]); }
  for (const [k, b, f] of [["active_calories", "kcal", "calories"], ["distance", "dist", "meters"]])
    for (const r of list(k)) { const t = ms(r.start_time ?? r.time), v = num(r[f]); if (t != null && v != null && v >= 0) put(t, b, keyOf(r, `${origin(r)}|${t}`), [origin(r), v]); }
  for (const r of list("heart_rate")) {
    const t = ms(r.time), avg = num(r.avg ?? r.bpm);
    if (t == null || avg == null || avg < 20 || avg > 250) continue;
    put(t, "hr", String(t), [avg, num(r.min) ?? avg, num(r.max) ?? avg]);
  }
  for (const [k, b, f] of [["resting_heart_rate", "rhr", "bpm"], ["heart_rate_variability", "hrv", "rmssd_millis"], ["oxygen_saturation", "spo2", "percentage"], ["respiratory_rate", "resp", "rate"]])
    for (const r of list(k)) { const t = ms(r.time ?? r.start_time), v = num(r[f]); if (t != null && v != null) put(t, b, keyOf(r, r.time ?? r.start_time), v); }
  for (const r of list("sleep")) {
    const end = ms(r.session_end_time ?? r.end_time); if (end == null) continue;
    const stages = (Array.isArray(r.stages) ? r.stages : []).slice(0, 2000).map((s) => [ms(s.start_time), ms(s.end_time), String(s.stage ?? "").toLowerCase().slice(0, 30)]).filter((s) => s[0] != null && s[1] != null && s[1] > s[0]);
    const start = ms(r.session_start_time ?? r.start_time) ?? (stages.length ? Math.min(...stages.map((s) => s[0])) : num(r.duration_seconds) != null ? end - num(r.duration_seconds) * 1000 : null);
    put(end, "sleep", keyOf(r, r.session_end_time ?? r.end_time), { start, end, durationSec: num(r.duration_seconds), stages, origin: origin(r) });
  }
  for (const r of list("exercise")) { const t = ms(r.start_time); if (t != null) put(t, "exercise", keyOf(r, r.start_time), { type: String(r.type ?? "exercise").slice(0, 40), start: t, end: ms(r.end_time), durationSec: num(r.duration_seconds) }); }
  for (const d of Array.isArray(payload.deleted) ? payload.deleted.slice(0, 5000) : []) {
    const id = String(d?.id ?? ""); if (!id) continue;
    for (const v of Object.values(store.days)) for (const b of Object.values(v)) if (b && typeof b === "object" && Object.hasOwn(b, id)) delete b[id];
  }
  for (const v of Object.values(store.days)) for (const b of ["steps", "kcal", "dist"]) { // older start|end keys → latest end per start
    const bucket = v[b]; if (!bucket) continue; const keep = {};
    for (const [k, val] of Object.entries(bucket)) { const m = /^(.+?)\|(.+)$/.exec(k); if (!m || !ms(m[1])) continue; const nk = `${val[0]}|${ms(m[1])}`, end = ms(m[2]) ?? 0; if (!keep[nk] || end > keep[nk][0]) keep[nk] = [end, k]; }
    for (const [nk, [, k]] of Object.entries(keep)) { if (!(nk in bucket)) bucket[nk] = bucket[k]; }
    for (const k of Object.keys(bucket)) { const m = /^(.+?)\|(.+)$/.exec(k); if (m && ms(m[1]) && !/^\d+$/.test(m[2])) delete bucket[k]; }
  }
  const cutoff = localDay(now - KEEP_DAYS * 864e5);
  for (const k of Object.keys(store.days)) if (k < cutoff) delete store.days[k];
  store.lastSyncAt = new Date(now).toISOString();
  store.lastPayloadAt = typeof payload.timestamp === "string" ? payload.timestamp.slice(0, 40) : null;
  store.appVersion = typeof payload.app_version === "string" ? payload.app_version.slice(0, 20) : null;
  return added;
}

// Phone and watch can both write steps; take the single source with the most for the day instead of adding them.
const bestOrigin = (bucket) => {
  const by = {}; for (const [o, v] of Object.values(bucket ?? {})) by[o] = (by[o] ?? 0) + v;
  const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0];
  return top ? { origin: top[0], total: top[1] } : null;
};
const stageKind = (s) => (/deep/.test(s) ? "deep" : /rem/.test(s) ? "rem" : /awake|out_of_bed|out of bed/.test(s) ? "awake" : /light|sleep|unknown/.test(s) ? "light" : "light");

export function summarizeWatch(store, date, now = Date.now()) {
  const d = store?.days?.[date];
  const lastSyncAt = store?.lastSyncAt ?? null;
  const stale = !lastSyncAt || now - Date.parse(lastSyncAt) > 3 * 3600e3;
  if (!d) return { date, connected: Boolean(lastSyncAt), lastSyncAt, lastTestAt: store?.lastTestAt ?? null, stale, empty: true };
  const steps = bestOrigin(d.steps), kcal = bestOrigin(d.kcal), dist = bestOrigin(d.dist);
  const hr = Object.entries(d.hr ?? {}).map(([t, v]) => [Number(t), ...v]).sort((a, b) => a[0] - b[0]);
  const vals = (b) => Object.values(d[b] ?? {}).filter((x) => typeof x === "number");
  const avg = (a) => (a.length ? r1(a.reduce((x, y) => x + y, 0) / a.length) : null);
  const sessions = Object.values(d.sleep ?? {}).sort((a, b) => b.end - a.end);
  const s = sessions[0];
  let sleep = null;
  if (s) {
    const mins = { deep: 0, light: 0, rem: 0, awake: 0 };
    for (const [a, b, k] of s.stages) mins[stageKind(k)] += (b - a) / 60000;
    for (const k in mins) mins[k] = Math.round(mins[k]);
    const total = s.durationSec != null ? Math.round(s.durationSec / 60) : s.start != null ? Math.round((s.end - s.start) / 60000) : null;
    sleep = { start: s.start != null ? new Date(s.start).toISOString() : null, end: new Date(s.end).toISOString(), inBedMin: total,
      asleepMin: s.stages.length ? mins.deep + mins.light + mins.rem : total, stages: mins,
      segments: s.stages.map(([a, b, k]) => [new Date(a).toISOString(), new Date(b).toISOString(), stageKind(k)]) };
  }
  const step = Math.max(1, Math.ceil(hr.length / 288)); // ≤ 288 points (5-min) for charts
  return {
    date, connected: true, lastSyncAt, stale, empty: false, source: "Galaxy Watch via Samsung Health",
    steps: steps ? Math.round(steps.total) : null, activeKcal: kcal ? Math.round(kcal.total) : null, distanceKm: dist ? r1(dist.total / 1000) : null,
    hrAvg: hr.length ? Math.round(hr.reduce((x, h) => x + h[1], 0) / hr.length) : null, hrMin: hr.length ? Math.min(...hr.map((h) => h[2])) : null, hrMax: hr.length ? Math.max(...hr.map((h) => h[3])) : null,
    hrLast: hr.length ? hr[hr.length - 1][1] : null, hrLastAt: hr.length ? new Date(hr[hr.length - 1][0]).toISOString() : null,
    hrSeries: hr.filter((_, i) => i % step === 0).map((h) => [new Date(h[0]).toISOString(), h[1]]),
    restingHr: vals("rhr").length ? Math.min(...vals("rhr")) : null, hrv: avg(vals("hrv")), spo2: avg(vals("spo2")), respRate: avg(vals("resp")),
    sleep, exercise: Object.values(d.exercise ?? {}).sort((a, b) => a.start - b.start).map((e) => ({ type: e.type, start: new Date(e.start).toISOString(), minutes: e.durationSec != null ? Math.round(e.durationSec / 60) : null })),
  };
}

export function createWatchStore(dataDir, { now = Date.now } = {}) {
  const dir = join(dataDir, "health"), file = join(dir, "watch.json");
  let chain = Promise.resolve();
  const load = async () => { try { const v = JSON.parse(await readFile(file, "utf8")); return v?.schema === 1 ? v : { schema: 1, days: {} }; } catch { return { schema: 1, days: {} }; } };
  const save = async (s) => { await mkdir(dir, { recursive: true, mode: 0o700 }); const tmp = `${file}.${randomUUID().slice(0, 6)}.tmp`; await writeFile(tmp, JSON.stringify(s), { mode: 0o600 }); await rename(tmp, file); };
  return {
    load,
    async add(payload) { const job = chain.then(async () => { const s = await load(); const n = ingest(s, payload, now()); await save(s); return n; }); chain = job.catch(() => {}); return job; },
    async day(date) { return summarizeWatch(await load(), date, now()); },
  };
}

export async function readJsonBody(req, max = MAX_BODY) {
  const c = []; let n = 0;
  for await (const x of req) { n += x.length; if (n > max) throw Object.assign(new Error("Payload too large."), { status: 413 }); c.push(x); }
  try { return JSON.parse(Buffer.concat(c).toString("utf8") || "{}"); } catch { throw Object.assign(new Error("Invalid JSON."), { status: 400 }); }
}

// The watch is the main source (owner's choice, 2026-12-26). These reshape its day into the same fields the
// Ultrahuman adapter returns (unix seconds, Ultrahuman stage names), so every existing reader keeps working.
const sec = (iso) => (iso ? Math.round(Date.parse(iso) / 1000) : null);
const UH_STAGE = { deep: "deep_sleep", light: "light_sleep", rem: "rem_sleep", awake: "awake" };
export function watchAsRing(w) {
  if (!w || w.empty) return null;
  return { source: "watch", steps: w.steps, hrLast: w.hrLast, hrAvg: w.hrAvg, hrMin: w.hrMin, hrMax: w.hrMax, hrv: w.hrv, tempC: null, restingHr: w.restingHr,
    recovery: null, movement: null, activeMinutes: null, vo2: null, spo2: w.spo2, activeKcal: w.activeKcal, sleepScored: false, syncedAt: sec(w.lastSyncAt), stale: w.stale };
}
export function watchAsSleep(w, hrSeries = []) {
  const s = w?.sleep; if (!s?.end) return null;
  const a = sec(s.start), b = sec(s.end);
  const hr = hrSeries.map(([t, v]) => [sec(t), v]).filter(([t]) => a != null && t >= a && t <= b);
  return { source: "watch", start: a, end: b, score: null, asleepMin: s.asleepMin, inBedMin: s.inBedMin,
    efficiency: s.inBedMin ? Math.round((s.asleepMin / s.inBedMin) * 100) : null, hr: hr.length ? Math.round(hr.reduce((x, p) => x + p[1], 0) / hr.length) : null, hrv: null, toss: null,
    stages: s.stages, segments: (s.segments ?? []).map(([x, y, k]) => [sec(x), sec(y), UH_STAGE[k] ?? "light_sleep"]), hrSeries: hr, hrvSeries: [] };
}
