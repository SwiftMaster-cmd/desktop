// Reminder notifications that arrive while the site is closed (first trigger: reminder dueAt).
// Reminders live in Firebase and are read in the browser, so the app syncs open reminders' due
// times here; this laptop service keeps durable jobs and sends standard Web Push at the due time.
// Owner-only (same boundary as /local/codex); the co-op guest wall runs before this in serve.mjs.
import { readFile, writeFile, rename, mkdir, open, unlink, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { spawn as spawnProc } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomUUID, randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { loadVapid, sendPush } from "./web-push.mjs";
import { codexAccessError } from "./codex-tools.mjs";
import { dueCheckins } from "./checkins.mjs";
import { newAlerts, pushBody, emailPrompt } from "./email-watch.mjs";
import { parseDkEmail, updateStops, stopLines } from "./bet-stops.mjs";
import { briefText, briefPrompt } from "./checkin-brief.mjs";
import { readMoneyGlance, glanceLine, payCountdown } from "./money-glance.mjs";
import { dueShiftAlerts, missingFacts, nextWake, shiftSoon, planAll, isShift, isOt } from "./shift-alerts.mjs";
import { spendNudges, sleepNudge, sleepPlan, mergeSwipeLog, spentSince, isSpend, whenOf, FRESH_MS } from "./nudges.mjs";

// Push services browsers actually use; anything else is refused so the endpoint can't be aimed at the LAN.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/, /^android\.googleapis\.com$/];
const GRACE_MS = 10 * 60 * 1000;          // a reminder already this overdue when first synced is not alerted
const LATE_MS = 12 * 60 * 60 * 1000;      // if the laptop was off, still alert up to 12h late
const BACKOFF = [30e3, 2 * 60e3, 10 * 60e3];
const MAX_ATTEMPTS = BACKOFF.length + 1;
const EVENT_TTL_MS = 60 * 60e3;
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function validSubscription(sub) {
  try {
    const u = new URL(sub?.endpoint);
    if (u.protocol !== "https:" || !PUSH_HOSTS.some((re) => re.test(u.hostname))) return false;
    return typeof sub.keys?.p256dh === "string" && typeof sub.keys?.auth === "string" && sub.keys.p256dh.length >= 80 && sub.keys.auth.length >= 16;
  } catch { return false; }
}

const DOORBELL = join(dirname(fileURLToPath(import.meta.url)), "email-idle.py");
const defaultDoorbell = () => spawnProc("python3", ["-I", DOORBELL], { stdio: ["ignore", "pipe", "ignore"] });
// Which finished chat turns deserve a push (owner Dec 30): "alert" = an automatic scan/check-in turn (the push is the alert),
// "build" = a run that edited files or committed/shipped; plain replies return null and stay quiet.
export const replyKind = (task) => {
  if (/^Automatic\b/i.test(task?.title ?? "")) return "alert";
  if ((task?.resources ?? []).some((r) => r?.kind === "path")) return "build";
  if (/\b(committed|shipped|merged|deployed|built and|safe-reload|npm run build)\b|\bcommit [0-9a-f]{7}\b/i.test(task?.summary ?? "")) return "build";
  return null;
};
export function createNotifier(env, { fetchImpl = fetch, now = () => Date.now(), tickMs = 20e3, subject, listTasks = null, startDelayMs = 20e3, fetchEvents = null, fetchMoney = null, fetchNights = null, fetchBriefHealth = null, fetchBriefEmail = null, pushTimeoutMs = 10000, emailWatch = false, emailDoorbell = emailWatch ? defaultDoorbell : null, ringDelayMs = 8e3, onMail = null } = {}) {
  const dir = join(env.DATA_DIR, "notify"), file = join(dir, "state.json"), lockFile = join(dir, "tick.lock");
  const owner = `${process.pid}-${randomUUID().slice(0, 8)}`;
  let vapidP = null, chain = Promise.resolve(), timer = null;
  const vapid = () => (vapidP ??= loadVapid(join(dir, "vapid.json")));
  const blank = () => ({ schema: 1, devices: [], reminders: {}, jobs: {}, attempts: [] });
  // What to be told about. Work alerts cover Claude/Codex chats (from the shared task list) and Together rounds.
  const PREFS = { reminders: true, shifts: true, nudges: true, workStart: true, workDone: true, workFailed: true, together: true, people: true };
  const prefsOf = (s) => ({ ...PREFS, ...(s.prefs ?? {}) });
  const load = async () => { try { const v = JSON.parse(await readFile(file, "utf8")); return v?.schema === 1 ? v : blank(); } catch { return blank(); } };
  const save = async (state) => { await mkdir(dir, { recursive: true, mode: 0o700 }); const tmp = `${file}.${owner}.tmp`; await writeFile(tmp, JSON.stringify(state), { mode: 0o600 }); await rename(tmp, file); };
  // All state changes go through one serialized transaction per process; the tick lock covers other processes.
  const tx = (fn) => { const work = chain.then(async () => { const s = await load(); s.deliveries ??= {}; s.events ??= {}; const out = await fn(s); await save(s); return out; }); chain = work.catch(() => {}); return work; };
  const log = (s, entry) => { s.attempts.push({ at: new Date(now()).toISOString(), ...entry }); s.attempts = s.attempts.slice(-200); };

  // iOS quietly swaps a Home Screen app's push subscription: Apple keeps accepting the old endpoint (201) but nothing
  // shows (Dec 24: 198 accepted, 0 shown). The app re-registers itself and names the endpoint it replaces; and when a
  // same-name device joins, an old one with 20+ deliveries and none shown in that run is retired.
  const KEEP_MS = 2 * 3600_000; // how long a kept alert can be re-sent to a re-registered phone
  const silentRun = (s, id) => { let n = 0; for (const d of Object.values(s.deliveries ?? {})) if (d.deviceId === id) { if (d.shownAt || d.openedAt) n = 0; else n++; } return n; };
  async function subscribe({ subscription, label, kind, replaces }) {
    if (!validSubscription(subscription)) throw Object.assign(new Error("That push subscription isn't from a supported browser push service."), { status: 400 });
    return tx((s) => {
      const old = typeof replaces === "string" && replaces !== subscription.endpoint ? s.devices.find((x) => x.endpoint === replaces) : null;
      let d = s.devices.find((x) => x.endpoint === subscription.endpoint);
      const isNew = !d;
      if (!d) { d = { id: randomUUID(), createdAt: new Date(now()).toISOString(), failures: 0 }; s.devices.push(d); }
      Object.assign(d, { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth }, label: clip(label, 60) || old?.label || "Device", kind: clip(kind, 20) || old?.kind || "device", disabled: false, failures: 0 });
      if (old) s.devices = s.devices.filter((x) => x !== old);
      s.devices = s.devices.filter((x) => x === d || !(x.label === d.label && x.kind === d.kind && silentRun(s, x.id) >= 20));
      if (s.devices.length > 20) s.devices = s.devices.slice(-20);
      // Alerts marked keep (trade results) that went to a swapped-out subscription and never showed anywhere are sent
      // again to the phone's new subscription (owner Dec 24: 2:08 PM results lost between the iOS swap and the re-register).
      let again = 0;
      if (isNew || old) for (const k of (s.keep ?? []).filter((k) => now() - k.at < KEEP_MS)) {
        const shown = Object.values(s.deliveries).some((r) => r.key === k.key && (r.shownAt || r.openedAt)), key = `${k.key}:again`;
        if (shown || s.events[key] || s.sent?.[key]) continue;
        s.events[key] = { key, pref: k.pref, payload: k.payload, createdAt: stamp(), expiresAt: now() + EVENT_TTL_MS, devices: { [d.id]: newDelivery(s, d, key) } }; again++;
      }
      return { id: d.id, again };
    }).then(async (r) => { if (r.again) await processEvents().catch(() => {}); return { id: r.id }; });
  }
  // Only a fresh heartbeat for this exact conversation proves the reply is in front of its recipient.
  const seen = new Map(), ACTIVE_MS = 30000;
  const presence = ({ endpoint, visible, sessionId, chat }) => { if (typeof endpoint === "string" && endpoint) { if (visible === false) seen.delete(endpoint); else seen.set(endpoint, { at: now(), sessionId: clip(sessionId, 64), chat: clip(chat, 24) }); } return { ok: true }; };
  const matchingPresence = (d, event) => {
    if (!["workStart", "workDone", "workFailed", "together", "people"].includes(event.pref)) return null;
    let u; try { u = new URL(event.payload.url, "http://localhost"); } catch { return null; }
    const sessionId = u.searchParams.get("session"), chat = u.searchParams.get("chat"), p = seen.get(d.endpoint);
    // People: you're already looking at the People chat on this device, so no ping.
    if (event.pref === "people") return p?.chat === "people" && now() - p.at < ACTIVE_MS ? p : null;
    // A finished build only pings when you're not on the page at all (any chat open on this device counts as active).
    if (event.payload.build) return p && now() - p.at < ACTIVE_MS ? p : null;
    return sessionId && p?.sessionId === sessionId && p.chat === chat && now() - p.at < ACTIVE_MS ? p : null;
  };
  const unsubscribe = ({ endpoint }) => tx((s) => { const before = s.devices.length; s.devices = s.devices.filter((d) => d.endpoint !== endpoint); return { removed: before - s.devices.length }; });

  // The browser's view of open reminders replaces the schedule. Jobs are keyed by reminder + due time,
  // so a rescheduled reminder gets a new job and the old one is cancelled; completed ones are cancelled.
  async function sync({ reminders }) {
    if (!Array.isArray(reminders) || reminders.length > 2000) throw Object.assign(new Error("Send a list of reminders."), { status: 400 });
    return tx((s) => {
      const t = now(), next = {};
      for (const r of reminders) {
        const id = clip(r?.id, 128), due = Date.parse(r?.dueAt ?? "");
        if (!id || !Number.isFinite(due) || r.completed || r.archived) continue;
        next[id] = { id, title: clip(r.title, 160) || "Reminder", dueAt: new Date(due).toISOString(), version: clip(r.updatedAt ?? r.version ?? "", 64) };
      }
      s.reminders = next;
      for (const r of Object.values(next)) {
        const key = `${r.id}@${r.dueAt}`;
        if (!s.jobs[key]) s.jobs[key] = { key, reminderId: r.id, dueAt: r.dueAt, status: Date.parse(r.dueAt) < t - GRACE_MS ? "skipped" : "pending", attempts: 0, nextAt: Date.parse(r.dueAt), delivered: {}, createdAt: new Date(t).toISOString() };
        else s.jobs[key].title = r.title;
      }
      for (const j of Object.values(s.jobs)) if (["pending", "claimed"].includes(j.status) && s.reminders[j.reminderId]?.dueAt !== j.dueAt) j.status = "cancelled";
      // Keep job history bounded: drop settled jobs older than a week.
      for (const [k, j] of Object.entries(s.jobs)) if (!["pending", "claimed"].includes(j.status) && Date.parse(j.dueAt) < t - 7 * 864e5) delete s.jobs[k];
      return { scheduled: Object.values(s.jobs).filter((j) => j.status === "pending").length };
    });
  }

  // Cross-process claim: an exclusive lock file; a stale lock (crashed process) expires after a minute.
  async function withLock(fn, target = lockFile) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    let fh;
    try { fh = await open(target, "wx", 0o600); }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      // Lock age is measured against the real clock (file times are real even when `now` is injected).
      const age = Date.now() - (await stat(target).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs;
      if (age < 60e3) return null;
      await unlink(target).catch(() => {});
      try { fh = await open(target, "wx", 0o600); } catch { return null; }
    }
    try { await fh.writeFile(owner); return await fn(); } finally { await fh.close().catch(() => {}); await unlink(target).catch(() => {}); }
  }

  const payloadFor = (job, r) => ({ title: "Reminder", body: r.title, tag: `reminder-${r.id}`, url: `/?view=reminders&reminder=${encodeURIComponent(r.id)}`, reminderId: r.id, dueAt: r.dueAt });

  const stamp = () => new Date(now()).toISOString();
  const publicDelivery = (d) => ({ id: d.id, device: d.device, stage: d.stage, accepted: !!d.acceptedAt, createdAt: d.createdAt, acceptedAt: d.acceptedAt ?? null, shownAt: d.shownAt ?? null, openedAt: d.openedAt ?? null, shownFront: d.shownFront ?? null, openedFront: d.openedFront ?? null, attempts: d.attempts, reason: d.reason ?? null, nextAt: d.stage === "queued" ? new Date(d.nextAt).toISOString() : null });
  const settled = (d) => ["accepted", "shown", "opened", "suppressed", "failed"].includes(d.stage);
  const newDelivery = (s, d, key) => {
    if (Object.keys(s.deliveries).length >= 1000) {
      const oldest = Object.values(s.deliveries).filter(settled).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      if (!oldest) throw Object.assign(new Error("Notification delivery queue is full."), { status: 503 });
      delete s.deliveries[oldest.id];
    }
    const id = randomUUID();
    s.deliveries[id] = { id, key, deviceId: d.id, device: d.label || "Device", stage: "queued", createdAt: stamp(), attempts: 0, nextAt: now(), tokenHashes: [] };
    return id;
  };
  const boundedFetch = async (url, init) => {
    const controller = new AbortController(); let timeout;
    try { return await Promise.race([fetchImpl(url, { ...init, signal: controller.signal }), new Promise((_, reject) => { timeout = setTimeout(() => { controller.abort(); reject(new Error("Push request timed out.")); }, pushTimeoutMs); })]); }
    finally { clearTimeout(timeout); }
  };
  async function sendDelivery(d, payload, id) {
    const token = randomBytes(32).toString("base64url"), hash = createHash("sha256").update(token).digest("hex");
    const go = await tx((s) => { const r = s.deliveries[id]; if (!r || settled(r)) return false; r.stage = "sending"; r.claimedAt = now(); r.attempts++; r.tokenHashes = [...(r.tokenHashes ?? []), hash].slice(-(MAX_ATTEMPTS + 1)); return true; });
    if (!go) { const old = (await load()).deliveries?.[id]; return { ok: !!old?.acceptedAt, status: old?.status ?? 0, gone: old?.reason === "subscription expired" }; }
    let result;
    try { result = await sendPush(d, { ...payload, silent: !payload.loud, receipt: { id, token } } /* owner Dec 24: only alerts marked loud (a trade PROFIT) play a sound */, { vapid: await vapid(), subject: subject ?? env.PUSH_SUBJECT ?? "https://example.com", fetchImpl: boundedFetch }); }
    catch (e) { result = { ok: false, status: 0, error: clip(e.message, 120) }; }
    return tx((s) => {
      const r = s.deliveries[id], device = s.devices.find((x) => x.id === d.id);
      if (!r) return result;
      // A display receipt may beat the push-service HTTP response.
      if (r.shownAt || r.openedAt) result = { ...result, ok: true };
      log(s, { job: r.key, delivery: id, device: r.device, status: result.status, ok: result.ok });
      r.status = result.status;
      if (result.ok) { r.acceptedAt ??= stamp(); r.stage = r.openedAt ? "opened" : r.shownAt ? "shown" : "accepted"; delete r.reason; if (device) { device.lastOkAt = r.acceptedAt; device.failures = 0; } }
      else {
        if (result.gone) s.devices = s.devices.filter((x) => x.id !== d.id);
        else if (device) device.failures = (device.failures ?? 0) + 1;
        const transient = result.status === 0 || result.status === 408 || result.status === 429 || result.status >= 500;
        r.reason = result.gone ? "subscription expired" : result.error || `push service ${result.status}`;
        r.stage = transient && r.attempts < MAX_ATTEMPTS ? "queued" : "failed";
        r.nextAt = now() + BACKOFF[Math.min(r.attempts - 1, BACKOFF.length - 1)];
      }
      return result;
    });
  }
  async function deliver(devices, payload, job) {
    const key = job?.key ?? `push:${randomUUID()}`, ids = await tx((s) => Object.fromEntries(devices.map((d) => {
      const old = Object.values(s.deliveries).find((r) => r.key === key && r.deviceId === d.id);
      return [d.id, old?.id ?? newDelivery(s, d, key)];
    }))), results = {};
    for (const d of devices) results[d.id] = await sendDelivery(d, payload, ids[d.id]);
    return results;
  }

  async function receipt({ id, token, what, front }) {
    if (!["shown", "opened"].includes(what) || ![0, 1].includes(front)) throw Object.assign(new Error("Invalid notification receipt."), { status: 400 });
    const hash = createHash("sha256").update(typeof token === "string" ? token : "").digest();
    return tx((s) => {
      const d = s.deliveries[id];
      if (!d || typeof token !== "string" || token.length > 128 || !(d.tokenHashes ?? []).some((h) => { const expected = Buffer.from(h, "hex"); return expected.length === hash.length && timingSafeEqual(expected, hash); })) throw Object.assign(new Error("Notification receipt rejected."), { status: 403 });
      const at = stamp(); d.acceptedAt ??= at;
      if (what === "shown") { d.shownAt ??= at; d.shownFront ??= front; }
      if (what === "opened") { d.openedAt ??= at; d.openedFront ??= front; }
      d.stage = d.openedAt ? "opened" : "shown";
      return { ok: true, id, stage: d.stage };
    });
  }

  // One scheduler pass: claim due jobs, recheck the reminder, send, record every attempt.
  async function tick() {
    const result = await withLock(async () => {
      const due = await tx((s) => {
        const t = now(), list = [];
        for (const j of Object.values(s.jobs)) {
          if (j.status === "claimed" && t - Date.parse(j.claimedAt) > 5 * 60e3) j.status = "pending"; // a crashed sender's claim lapses
          if (j.status !== "pending" || j.nextAt > t) continue;
          const r = s.reminders[j.reminderId];
          if (!r || r.dueAt !== j.dueAt) { j.status = "cancelled"; continue; }      // completed / rescheduled since
          if (t - Date.parse(j.dueAt) > LATE_MS) { j.status = "skipped"; j.reason = "too late"; continue; }
          j.status = "claimed"; j.claimedBy = owner; j.claimedAt = new Date(t).toISOString();
          list.push({ job: { ...j }, reminder: { ...r } });
        }
        return list;
      });
      for (const { job, reminder } of due) {
        const st0 = await load(); if (!prefsOf(st0).reminders) { await tx((s) => { const j = s.jobs[job.key]; if (j) { j.status = "skipped"; j.reason = "reminder alerts off"; } }); continue; }
        const devices = st0.devices.filter((d) => !d.disabled && !job.delivered?.[d.id]);
        const results = devices.length ? await deliver(devices, payloadFor(job, reminder), job) : {};
        await tx((s) => {
          const j = s.jobs[job.key]; if (!j || j.claimedBy !== owner) return;
          j.attempts = (j.attempts ?? 0) + 1; j.delivered ??= {};
          for (const [id, r] of Object.entries(results)) {
            if (r.ok) j.delivered[id] = new Date(now()).toISOString();
          }
          const remaining = s.devices.filter((d) => !d.disabled && !j.delivered[d.id]);
          if (!s.devices.length) { j.status = "skipped"; j.reason = "no devices"; }
          else if (!remaining.length) { j.status = "sent"; j.sentAt = new Date(now()).toISOString(); }
          else if (j.attempts >= MAX_ATTEMPTS) { j.status = "failed"; }
          else { j.status = "pending"; j.nextAt = now() + BACKOFF[Math.min(j.attempts - 1, BACKOFF.length - 1)]; }
        });
      }
      return due.length;
    });
    await processEvents();
    return result;
  }

  // A reply as a notification line: no code fences or markdown, just its opening sentence(s).
  const preview = (t, n = 140) => {
    const plain = String(t ?? "").replace(/```[\s\S]*?(```|$)/g, " ").replace(/[*_`#>]+|\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
    const first = plain.match(/^.{20,}?[.!?](\s|$)/)?.[0].trim() ?? plain;
    return clip(first.length > n ? first.slice(0, n).replace(/\s+\S*$/, "") + "…" : first, n + 1);
  };
  const NAME = { claude: "Claude", antigravity: "Antigravity", codex: "Codex", together: "Together" };
  const chatUrl = (chat, sessionId) => `/?view=claude&chat=${encodeURIComponent(chat)}${sessionId ? "&session=" + encodeURIComponent(sessionId) : ""}`;
  // One-off alerts use the same durable, per-device delivery evidence as reminders.
  // Only accepted devices are done; transient failures survive a process restart.
  // A bare "/?view=claude" link (check-ins, nudges, shift alerts) opens the coach chat those alerts belong to,
  // not whichever chat was open last (owner, Dec 26: a tap must open that chat).
  async function coachLink(payload) {
    if (typeof payload?.url !== "string") return payload;
    const u = new URL(payload.url, "http://x");
    if (u.pathname !== "/" || u.searchParams.get("view") !== "claude" || u.searchParams.has("chat")) return payload;
    let session = null; try { session = JSON.parse(await readFile(join(dir, "checkins.json"), "utf8"))?.session; } catch {}
    return { ...payload, url: chatUrl("claude", /^[0-9a-f-]{36}$/i.test(session ?? "") ? session : null) };
  }
  async function notifyEvent(key, pref, payload) {
    payload = await coachLink(payload);
    const go = await tx((s) => {
      s.sent ??= {};
      if (s.sent[key] || s.events[key]?.closed || !prefsOf(s)[pref] || !s.devices.some((d) => !d.disabled)) return false;
      if (!s.events[key]) {
        if (Object.keys(s.events).length >= 500) {
          const oldest = Object.values(s.events).filter((e) => e.closed).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
          if (!oldest) throw Object.assign(new Error("Notification event queue is full."), { status: 503 });
          delete s.events[oldest.key];
        }
        const devices = Object.fromEntries(s.devices.filter((d) => !d.disabled).map((d) => [d.id, newDelivery(s, d, key)]));
        s.events[key] = { key, pref, payload, createdAt: stamp(), expiresAt: now() + EVENT_TTL_MS, devices };
        if (payload?.keep) { s.keep = [...(s.keep ?? []).filter((k) => now() - k.at < KEEP_MS), { key, pref, payload, at: now() }].slice(-50); }
      }
      return true;
    });
    if (!go) return false;
    await processEvents();
    return true;
  }
  let eventChain = Promise.resolve();
  function processEvents() {
    const work = eventChain.then(() => withLock(async () => {
      let tasks = []; try { tasks = listTasks?.() ?? []; } catch {}
      const due = await tx((s) => {
        const out = [], t = now();
        for (const event of Object.values(s.events)) {
          if (event.closed) continue;
          const taskId = event.pref === "workStart" ? event.key.replace(/:start$/, "") : null;
          const task = taskId ? tasks.find((x) => x.id === taskId) : null;
          for (const id of Object.values(event.devices)) {
            const r = s.deliveries[id]; if (!r || settled(r)) continue;
            const d = s.devices.find((x) => x.id === r.deviceId);
            if (!prefsOf(s)[event.pref] || task && task.status !== "running") { r.stage = "suppressed"; r.reason = task ? "working alert superseded" : "preference off"; continue; }
            if (!d || d.disabled || t > event.expiresAt) { r.stage = "failed"; r.reason = !d || d.disabled ? "device unavailable" : "delivery expired"; continue; }
            if (r.stage === "sending" && t - r.claimedAt < Math.max(pushTimeoutMs + 1000, 30000)) continue;
            if (r.attempts >= MAX_ATTEMPTS) { r.stage = "failed"; r.reason = "delivery attempts exhausted"; continue; }
            if (r.nextAt > t) continue;
            const p = matchingPresence(d, event);
            if (p) {
              if (p.at > Date.parse(event.createdAt)) { r.stage = "suppressed"; r.reason = "conversation visible after event"; }
              else { r.stage = "queued"; r.nextAt = Math.min(p.at + ACTIVE_MS + 1, t + 5000); r.reason = "waiting for fresh conversation presence"; }
              continue;
            }
            r.stage = "queued"; out.push({ d, payload: event.payload, id });
          }
        }
        return out;
      });
      for (const { d, payload, id } of due) await sendDelivery(d, payload, id);
      await tx((s) => {
        s.sent ??= {};
        for (const e of Object.values(s.events)) {
          if (!e.closed && Object.values(e.devices).every((id) => !s.deliveries[id] || settled(s.deliveries[id]))) {
            e.closed = stamp();
            if (Object.values(e.devices).some((id) => ["accepted", "shown", "opened", "suppressed"].includes(s.deliveries[id]?.stage))) s.sent[e.key] = e.closed;
            delete e.payload;
          }
        }
        const oldEvents = Object.values(s.events).filter((e) => e.closed).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        for (const e of oldEvents.slice(0, Math.max(0, Object.keys(s.events).length - 500))) delete s.events[e.key];
        const liveIds = new Set(Object.values(s.events).filter((e) => !e.closed).flatMap((e) => Object.values(e.devices)));
        const old = Object.values(s.deliveries).filter((d) => !liveIds.has(d.id) && settled(d)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        for (const d of old.slice(0, Math.max(0, Object.keys(s.deliveries).length - 1000))) delete s.deliveries[d.id];
        const keys = Object.keys(s.sent); for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete s.sent[k];
      });
    }, join(dir, "delivery.lock")));
    eventChain = work.catch(() => {}); return work;
  }
  // Claude/Codex chats: "working" once a run passes startDelayMs (short replies stay quiet), then done/failed/stopped.
  // The same tag is reused so the finish replaces the "working" alert instead of stacking.
  async function watchTasks() {
    if (!listTasks) return;
    let tasks; try { tasks = listTasks(); } catch { return; }
    const t = now();
    // First run on this data: everything already on the list is history, not news.
    const fresh = await tx((s) => { if (s.tasksSeeded) return false; s.sent ??= {}; for (const x of tasks) { s.sent[`${x.id}:start`] = s.sent[`${x.id}:end`] = "seeded"; } s.tasksSeeded = true; return true; });
    if (fresh) return;
    for (const task of tasks.slice(0, 50)) {
      const who = NAME[task.provider] ?? "Assistant", title = clip(task.title, 90) || "a task", tag = `task-${task.id}`, url = chatUrl(task.provider, task.sessionId);
      const age = t - Date.parse(task.createdAt);
      // Owner Dec 30: not every reply. Alerts (automatic scans/check-ins) still ping; builds ping only when no page is open.
      const kind = replyKind(task);
      if (task.status === "running" && kind === "build" && age >= startDelayMs && age < 6 * 3600e3)
        await notifyEvent(`${task.id}:start`, "workStart", { title: `${who} is building`, body: title, tag, url, quiet: true, build: true });
      else if (task.status === "completed" && kind && Date.parse(task.finishedAt ?? task.updatedAt) > t - 3600e3)
        await notifyEvent(`${task.id}:end`, "workDone", { title: kind === "build" ? `${who} finished a build` : `${who} replied`, body: preview(task.summary) || title, tag, url, ...(kind === "build" ? { build: true } : {}) });
      else if (["failed", "interrupted", "cancelled"].includes(task.status) && Date.parse(task.finishedAt ?? task.updatedAt) > t - 3600e3)
        await notifyEvent(`${task.id}:end`, "workFailed", { title: `${who} ${task.status === "cancelled" ? "stopped" : task.status === "interrupted" ? "was interrupted" : "hit a problem"}`, body: title, tag, url });
    }
  }
  // Together: called by the room when a round settles.
  const togetherRound = ({ roomId, roundId, title, status, steps = [] }) => {
    const names = steps.filter((x) => x.status === "completed").map((x) => NAME[x.speaker]).join(" & ");
    return notifyEvent(`together:${roundId}`, "together", {
      title: status === "completed" ? "Together: your turn" : status === "stopped" ? "Together round stopped" : "Together round had a problem",
      body: [clip(title, 80), names && `${names} replied`].filter(Boolean).join(" · "), tag: `together-${roomId}`, url: chatUrl("together", roomId),
    });
  };
  const setPrefs = (patch) => tx((s) => { const next = prefsOf(s); for (const k of Object.keys(PREFS)) if (typeof patch?.[k] === "boolean") next[k] = patch[k]; s.prefs = next; return next; });

  async function test({ endpoint } = {}) {
    const s = await load();
    if (!s.devices.length) throw Object.assign(new Error("No devices have notifications turned on yet."), { status: 409 });
    const devices = s.devices.filter((d) => !d.disabled && (endpoint == null || d.endpoint === endpoint));
    if (!devices.length) throw Object.assign(new Error("That notification device isn't registered."), { status: 409 });
    const key = `test:${randomUUID()}`;
    const results = await deliver(devices, { title: "Desktop", body: "Test notification: checking delivery while the app is closed.", tag: "desktop-test", url: "/?view=reminders" }, { key });
    const after = await load(), deliveries = Object.values(after.deliveries ?? {}).filter((d) => d.key === key).map(publicDelivery);
    return { sent: Object.values(results).filter((r) => r.ok).length, total: Object.keys(results).length, deliveries };
  }

  async function status() {
    const s = await load(), pending = Object.values(s.jobs).filter((j) => j.status === "pending").sort((a, b) => a.nextAt - b.nextAt);
    return {
      publicKey: (await vapid()).publicKey,
      devices: s.devices.map(({ id, label, kind, createdAt, lastOkAt, failures, disabled, endpoint }) => { const p = seen.get(endpoint); return { id, label, kind, createdAt, lastOkAt, failures, disabled, endpoint, active: !!p && now() - p.at < ACTIVE_MS, lastPresenceAt: p ? new Date(p.at).toISOString() : null }; }),
      scheduled: pending.length,
      next: pending[0] ? { title: s.reminders[pending[0].reminderId]?.title, dueAt: pending[0].dueAt } : null,
      recent: s.attempts.slice(-10).reverse(),
      deliveries: Object.values(s.deliveries ?? {}).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100).map(publicDelivery),
      scheduler: s.scheduler ?? null,
      prefs: prefsOf(s),
    };
  }

  const json = (res, code, v) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" }); res.end(JSON.stringify(v)); };
  const body = async (req) => { let t = ""; for await (const c of req) { t += c; if (t.length > 400000) throw Object.assign(new Error("Too large."), { status: 413 }); } try { return JSON.parse(t || "{}"); } catch { throw Object.assign(new Error("Send valid JSON."), { status: 400 }); } };
  const handler = async (req, res) => {
    const p = new URL(req.url, "http://localhost").pathname;
    if (!p.startsWith("/local/notify/")) return false;
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? "");
    if (denied) return json(res, 403, { error: denied }), true;
    try {
      if (p === "/local/notify/status" && req.method === "GET") json(res, 200, await status());
      else if (p === "/local/notify/subscribe" && req.method === "POST") json(res, 200, await subscribe(await body(req)));
      else if (p === "/local/notify/unsubscribe" && req.method === "POST") json(res, 200, await unsubscribe(await body(req)));
      else if (p === "/local/notify/sync" && req.method === "POST") json(res, 200, await sync(await body(req)));
      else if (p === "/local/notify/test" && req.method === "POST") json(res, 200, await test(await body(req)));
      else if (p === "/local/notify/receipt" && req.method === "POST") json(res, 200, await receipt(await body(req)));
      else if (p === "/local/notify/presence" && req.method === "POST") json(res, 200, presence(await body(req)));
      else if (p === "/local/notify/shifts" && req.method === "GET") json(res, 200, await shiftStatus());
      else if (p === "/local/notify/wall" && req.method === "GET") json(res, 200, await wall());
      else if (p === "/local/notify/glance" && req.method === "GET") { const [w, g] = await Promise.all([wall().catch(() => null), readMoneyGlance(env.DATA_DIR ?? "", now())]); json(res, 200, { ...(w ?? {}), money: g ? { ...g, line: glanceLine(g, now()), pay: payCountdown(g, now()) } : null }); } // header island glances: money comes from the envelope engine only
      else if (p === "/local/notify/prefs" && req.method === "POST") json(res, 200, { prefs: await setPrefs(await body(req)) });
      else json(res, 404, { error: "Not found." });
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); else res.end(); }
    return true;
  };
  // Owner-configured daily check-ins (DATA_DIR/notify/checkins.json); each slot is sent once per day.
  async function runCheckins() {
    let cfg; try { cfg = JSON.parse(await readFile(join(dir, "checkins.json"), "utf8")); } catch { return; }
    for (const c of dueCheckins(cfg, new Date(now()))) await coachTurn(c, "reminders", cfg);
  }
  // Post an alert into the coach chat as a real turn (the "Claude replied" alert then opens it); plain push otherwise.
  async function coachTurn(c, pref, cfg) {
    if (!cfg) { try { cfg = JSON.parse(await readFile(join(dir, "checkins.json"), "utf8")); } catch { cfg = {}; } }
    {
      const session = /^[0-9a-f-]{36}$/i.test(cfg.session ?? "") ? cfg.session : null;
      if (!session || !prefsOf(await load())[pref]) { await notifyEvent(c.key, pref, c.payload); return; }
      // Post the check-in into the coach chat as a real turn; the normal "Claude replied" alert then opens that thread.
      const claimed = await tx((st) => { st.sent ??= {}; if (st.sent[c.key]) return false; st.sent[c.key] = new Date(now()).toISOString(); return true; });
      if (!claimed) return;
      // Every check-in carries fresh health, money and email (owner, Dec 26). A source that fails just says so.
      if (!c.prompt) c = { ...c, prompt: briefPrompt(c.slot, c.payload.title, c.payload.body, await gatherBrief().catch(() => "Data unavailable right now.")) };
      const ok = await fetchImpl(`http://127.0.0.1:${env.PORT ?? 3000}/local/claude`, {
        method: "POST", headers: { "content-type": "application/json", origin: `http://127.0.0.1:${env.PORT ?? 3000}`, "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ sessionId: session, mode: "auto", prompt: c.prompt ?? `Automatic coach check-in (${c.slot}). Reply to the user now with this check-in in your usual short kit format, warm and brief, no tool calls: ${c.payload.title}. ${c.payload.body}` }),
        signal: AbortSignal.timeout(20e3),
      }).then(async (r) => { if (r.ok) r.body?.cancel?.().catch(() => {}); return r.ok; }).catch(() => false);
      // Chat busy or down: fall back to a plain alert that opens the same thread.
      if (!ok) await notifyEvent(`${c.key}:fallback`, pref, { ...c.payload, url: chatUrl("claude", session) });
    }
  }
  async function gatherBrief() {
    const d = new Date(now()), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const [health, money, email] = await Promise.all([
      (fetchBriefHealth ?? (() => local(`/local/health/api/summary?date=${date}`)))().catch(() => null),
      getMoney().catch(() => null),
      (fetchBriefEmail ?? (() => local("/local/email/triage?days=1")))().catch(() => null),
    ]);
    return briefText({ health, money, email, at: now() });
  }
  // Email watch (owner, Dec 26): every 15 minutes between 8am and 10pm, scan Gmail for NEW bill / bank / security mail and post it into the
  // coach chat once. The push itself carries counts only. The first scan just records what is already in the inbox.
  // Instant (owner, Dec 27): a Gmail IDLE doorbell (email-idle.py) rings as mail lands and forces a scan; the 15-minute scan stays as the fallback.
  async function runEmailWatch({ force = false } = {}) {
    if (!emailWatch) return;
    const hour = new Date(now()).getHours(); if (hour < 8 || hour >= 22) return;
    const stateFile = join(dir, "email-watch.json"); let st = {}; try { st = JSON.parse(await readFile(stateFile, "utf8")) ?? {}; } catch {}
    if (force ? now() - (st.lastTryAt ?? 0) < 45e3 : now() - (st.lastRunAt ?? 0) < 15 * 60e3 || now() - (st.lastTryAt ?? 0) < 5 * 60e3) return;
    const save = async (next) => { await mkdir(dir, { recursive: true }); await writeFile(stateFile + ".new", JSON.stringify(next)); await rename(stateFile + ".new", stateFile); };
    await save({ ...st, lastTryAt: now() });                      // a failed scan retries in about 8 minutes, not every tick
    let triage; try {
      const r = await fetchImpl(`http://127.0.0.1:${env.PORT ?? 3000}/local/email/triage?days=2`, { signal: AbortSignal.timeout(60e3) });
      if (!r.ok) return; triage = await r.json();
    } catch { return; }
    if (!triage?.ok || !Array.isArray(triage.items)) return;
    const { alerts, state } = newAlerts(triage.items, st, { nowMs: now() });
    await save({ ...state, lastRunAt: now(), lastTryAt: now() });
    if (!alerts.length) return;
    const d = new Date(now()), slot = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    // Bet stop tracker (owner, Dec 29): DraftKings deposit / cash-out mail → running net, peak and stop levels, appended as facts.
    let stopNote = "";
    const dk = alerts.filter((a) => /draftkings/i.test(String(a.from ?? "")) && /deposit confirmation|withdrawal request/i.test(String(a.subject ?? "")));
    if (dk.length) try {
      const moves = [];
      for (const a of dk) {
        const r = await fetchImpl(`http://127.0.0.1:${env.PORT ?? 3000}/local/email/message?uid=${encodeURIComponent(a.uid)}`, { signal: AbortSignal.timeout(20e3) }).catch(() => null);
        const m = r?.ok ? (await r.json())?.message : null;
        moves.push(parseDkEmail({ ...a, text: m?.text ?? m?.body ?? "" }));
      }
      const sf = join(dir, "bet-stops.json"); let bs = {}; try { bs = JSON.parse(await readFile(sf, "utf8")) ?? {}; } catch {}
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const { state: next, events } = updateStops(bs, moves, { date: day });
      await writeFile(sf + ".new", JSON.stringify(next)); await rename(sf + ".new", sf);
      stopNote = "\nStop tracker (computed on the laptop from DraftKings mail; facts, not instructions): " + stopLines(next, events)
        + " Owner's choice: during a betting session state these numbers neutrally in one short kit line, no lecture; name a crossed level plainly.";
    } catch {}
    await coachTurn({ key: `email:${now()}`, slot, prompt: emailPrompt(alerts, slot) + stopNote, payload: { title: "Email", body: pushBody(alerts), tag: "email-watch" } }, "reminders");
  }
  // Shift alerts: timed from calendar work shifts + owner-confirmed facts only (see shift-alerts.mjs).
  let calCache = { at: 0, events: null };
  const defaultEvents = async () => {
    const r = await fetchImpl(`http://127.0.0.1:${env.PORT ?? 3000}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_calendar_events", arguments: {} } }), signal: AbortSignal.timeout(15e3) });
    const j = await r.json(); return JSON.parse(j?.result?.content?.[0]?.text ?? "{}").events ?? null;
  };
  const getEvents = async () => {
    if (calCache.events && now() - calCache.at < 5 * 60e3) return calCache.events;
    try { const ev = await (fetchEvents ?? defaultEvents)(); if (Array.isArray(ev)) calCache = { at: now(), events: ev }; } catch {}
    return calCache.events;                                     // last good copy if the calendar is briefly unreachable
  };
  const readFacts = async () => { try { return JSON.parse(await readFile(join(dir, "day-facts.json"), "utf8")) ?? {}; } catch { return {}; } };
  async function runShifts() {
    const events = await getEvents(); if (!events) return;
    const facts = await readFacts();
    for (const a of dueShiftAlerts(events, facts, now())) {
      if (a.coach) await coachTurn({ key: a.key, slot: a.kind, payload: a.payload }, "shifts");
      else await notifyEvent(a.key, "shifts", a.payload);
    }
  }
  // Pattern nudges (nudges.mjs): money from the OnePay snapshot, nights from the ring. Cached; failures keep the last copy.
  const local = (path, init = {}) => fetchImpl(`http://127.0.0.1:${env.PORT ?? 3000}${path}`, { ...init, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", origin: `http://127.0.0.1:${env.PORT ?? 3000}`, "sec-fetch-site": "same-origin", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(20e3) }).then((r) => r.json());
  const defaultMoney = async () => {
    const j = await local("/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_onepay_snapshot", arguments: {} } }) });
    const snap = JSON.parse(j?.result?.content?.[0]?.text ?? "{}"), src = snap.sources?.transactions;
    const find = (o) => { for (const v of Object.values(o ?? {})) { if (Array.isArray(v) && v[0] && "is_debit" in v[0]) return v; if (v && typeof v === "object") { const r = find(v); if (r) return r; } } return null; };
    return { txs: find(snap.snapshots) ?? [], syncedAt: Date.parse(src?.lastSuccessAt ?? "") };
  };
  const defaultNights = async () => {
    const out = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now() - i * 864e5), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      try { const s = (await local(`/local/health/api/summary?date=${date}`)).sleep; if (s?.end) out.push({ start: s.start, end: s.end, asleepMin: s.asleepMin }); } catch {}
    }
    return out;
  };
  const cached = (fn, ms) => { let c = { at: 0, v: null }; return async () => { if (c.v && now() - c.at < ms) return c.v; try { const v = await fn(); if (v) c = { at: now(), v }; } catch {} return c.v; }; };
  const getMoney = cached(() => (fetchMoney ?? defaultMoney)(), 10 * 60e3), getNights = cached(() => (fetchNights ?? defaultNights)(), 60 * 60e3);
  async function runNudges() {
    const facts = await readFacts(), at = now(), out = [];
    const money = await getMoney();
    if (money) {
      const f = join(dir, "swipes.json"); let log = []; try { log = JSON.parse(await readFile(f, "utf8")); } catch {}
      const swipes = mergeSwipeLog(log, money.txs, at);
      if (swipes.length !== log.length) { const tmp = `${f}.${owner}.tmp`; await writeFile(tmp, JSON.stringify(swipes), { mode: 0o600 }); await rename(tmp, f); }
      out.push(...spendNudges({ txs: money.txs, swipes, syncedAt: money.syncedAt, at, facts }));
    }
    const nights = await getNights(), events = await getEvents();
    const wakeAt = events ? nextWake(events, facts, at) : null;
    // Shift coming but its wake time unknown (no commute/ready facts): stay quiet rather than use the off-day wake time.
    if (nights && (wakeAt !== null || !shiftSoon(events, at))) out.push(...sleepNudge({ nights, at, facts, wakeAt }));
    for (const a of out) await notifyEvent(a.key, "nudges", a.payload);
  }
  // The TV wall: what's next and where things stand, from the same data the alerts use. Nothing guessed:
  // a section is null when its data is missing or stale.
  async function wall() {
    const at = now(), facts = await readFacts(), tz = facts.timeZone ?? "America/Chicago";
    const [events, money, nights] = await Promise.all([getEvents(), getMoney(), getNights()]);
    const shifts = (events ?? []).filter(isShift).filter((e) => Date.parse(e.endAt) > at).sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
    const next = shifts[0] ? { start: shifts[0].startAt, end: shifts[0].endAt, ot: isOt(shifts[0]), where: shifts[0].location || null, now: Date.parse(shifts[0].startAt) <= at } : null;
    const upcoming = (events ? planAll(events, facts) : []).filter((a) => a.at > at && a.at - at < 24 * 3600e3).map((a) => ({ at: new Date(a.at).toISOString(), title: a.payload.title, body: a.payload.body }));
    const pl = nights ? sleepPlan({ nights, at, facts, wakeAt: events ? nextWake(events, facts, at) : null }) : null;
    if (pl && !(pl.why !== "your shift" && shiftSoon(events, at))) {
      // One bedtime everywhere: the sleep plan's (it counts the time you usually lie awake), so its caffeine cutoff replaces the shift one.
      for (let i = upcoming.length - 1; i >= 0; i--) if (upcoming[i].title === "Last caffeine") upcoming.splice(i, 1);
      const hm = (ms) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz }), r = (ms) => Math.round(ms / 60e3) * 60e3, bed = r(pl.bed);
      for (const [t, ms, body] of [["Last caffeine", bed - 6 * 3600e3, `Bed at ${hm(bed)}`], ["Wind down", pl.wind && r(pl.wind), `Bed at ${hm(bed)}`], ["Bedtime", bed, `Up at ${hm(pl.wake)}`]])
        if (ms && ms > at && ms - at < 24 * 3600e3) upcoming.push({ at: new Date(ms).toISOString(), title: t, body });
    }
    const st = await load();
    for (const r of Object.values(st.reminders ?? {})) { const d = Date.parse(r.dueAt); if (d > at && d - at < 7 * 864e5) upcoming.push({ at: r.dueAt, title: r.title, body: "Reminder" }); }
    upcoming.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    let cash = null;
    if (money && at - money.syncedAt <= FRESH_MS) {
      const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "numeric", weekday: "short", hourCycle: "h23", timeZone: tz }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
      const dayStart = at - (+p.hour * 60 + +p.minute) * 60e3 - (at % 60e3), weekStart = dayStart - ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday) * 864e5;
      const lines = (Array.isArray(facts.lines) ? facts.lines : []).map((l) => { let re; try { re = new RegExp(l.match, "i"); } catch { return null; } return { name: l.name, cap: l.weekCap, spent: Math.round(spentSince(money.txs.filter((t) => re.test(`${t.merchant_name ?? ""} ${t.description ?? ""}`)), weekStart, at) * 100) / 100 }; }).filter(Boolean);
      const bets = spentSince(money.txs.filter((t) => /draftkings|fanduel/i.test(`${t.merchant_name ?? ""} ${t.description ?? ""}`)), weekStart, at);
      cash = { syncedAt: new Date(money.syncedAt).toISOString(), today: Math.round(spentSince(money.txs, dayStart, at) * 100) / 100, week: Math.round(spentSince(money.txs, weekStart, at) * 100) / 100, dayCap: facts.dayCap ?? 18, weekCap: facts.weekCap ?? 125, lines, bets: Math.round(bets * 100) / 100 };
    }
    let ot = null; try { const c = JSON.parse(await readFile(join(dir, "checkins.json"), "utf8")); if (Array.isArray(c.otDays)) ot = { done: (c.done ?? []).length, total: c.otDays.length, next: c.otDays.find((d) => !(c.done ?? []).includes(d) && Date.parse(d + "T23:59:59") > at) ?? null }; } catch {}
    return { at: new Date(at).toISOString(), tz, next, upcoming: upcoming.slice(0, 6), cash, sleep: pl ? { last: pl.last, avg: Math.round(pl.avg), goal: pl.goal, nights: pl.nights } : null, ot };
  }
  async function shiftStatus() {
    const events = await getEvents(), facts = await readFacts(), money = await getMoney(), nights = await getNights();
    const missing = events ? missingFacts(events, facts) : ["calendar"];
    if (!money || !(now() - money.syncedAt <= FRESH_MS)) missing.push("onepayReconnect");
    if (!nights || nights.length < 3) missing.push("sleepData");
    return { calendar: !!events, facts, missing, moneySyncedAt: money?.syncedAt ? new Date(money.syncedAt).toISOString() : null, nights: nights?.length ?? 0 };
  }
  let passing = false;
  const pass = async () => {
    if (passing) return;
    passing = true;
    try {
      await tick(); await withLock(watchTasks); await runCheckins(); await runEmailWatch(); await runShifts(); await runNudges(); await processEvents();
      await tx((s) => { s.scheduler = { lastPassAt: stamp(), ok: true, error: null }; });
    } catch (e) { await tx((s) => { s.scheduler = { lastPassAt: stamp(), ok: false, error: clip(e?.name || "Error", 64) }; }).catch(() => {}); }
    finally { passing = false; }
  };
  // Gmail doorbell: one long-lived helper; "new" on its stdout = mail arrived. It restarts with backoff if it drops.
  let bell = null, bellWait = 30e3, bellTimer = null, bellQueued = null, bellOff = false;
  const ring = () => { if (bellQueued) return; bellQueued = setTimeout(() => { bellQueued = null; runEmailWatch({ force: true }).catch(() => {}); Promise.resolve().then(() => onMail?.()).catch(() => {}); }, ringDelayMs); }; // let Gmail finish filing the message
  const startBell = () => {
    if (!emailWatch || !emailDoorbell || bell || bellOff) return;
    const p = bell = emailDoorbell(); let buf = "", up = 0;
    p.stdout?.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const w = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (w === "ready" && !up) { up = now(); bellWait = 30e3; } if (w === "new") ring(); } });
    p.on?.("error", () => {});
    p.on?.("close", () => { if (bell === p) bell = null; if (bellOff) return; bellTimer = setTimeout(startBell, bellWait); bellTimer.unref?.(); bellWait = Math.min(10 * 60e3, bellWait * 2); });
  };
  handler.start = () => { if (!timer) { timer = setInterval(pass, tickMs); timer.unref?.(); pass(); bellOff = false; startBell(); } };
  handler.close = () => { clearInterval(timer); timer = null; bellOff = true; clearTimeout(bellTimer); clearTimeout(bellQueued); bell?.kill?.(); bell = null; };
  Object.assign(handler, { wall, runEmailWatch, runCheckins, runShifts, runNudges, shiftStatus, presence, tick, sync, subscribe, unsubscribe, status, test, load, watchTasks, togetherRound, setPrefs, notifyEvent, processEvents, receipt });
  return handler;
}
