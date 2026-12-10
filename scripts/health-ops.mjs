#!/usr/bin/env node
// Records the laptop-only part of today's health-ops row (see public/health-ops.mjs), or prints the stale/broken list.
//   node scripts/health-ops.mjs record   overnight runner (nights.json), check-ins (notifier state), ring sync, quotas
//   node scripts/health-ops.mjs [show]   what's stale or broken, from the stored rows
// Writes go through the running Desktop server's /local/store (DESKTOP_URL, default http://127.0.0.1:3000).
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NS, collectLocal, writePart, opsDigest, opsText, dayKey } from "../public/health-ops.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = async (f) => { try { return JSON.parse(await fs.readFile(f, "utf8")); } catch { return null; } };

// Latest overnight night: when it ran and how it ended.
export function overnightJob(nights, now = Date.now()) {
  const n = Array.isArray(nights) ? nights.at(-1) : null;
  if (!n) return { t: null, ok: null, r: "no nights yet" };
  const items = Array.isArray(n.items) ? n.items : [], count = (s) => items.filter((x) => x.status === s).length;
  if (!n.end) return Date.parse(n.start) > now - 12 * 36e5 ? { t: Date.parse(n.start), ok: null, r: "running" } : { t: Date.parse(n.start), ok: false, r: "never finished" };
  const parts = [["shipped", count("shipped")], ["blocked", count("blocked")], ["failed", count("failed")]].filter(([, k]) => k).map(([s, k]) => `${k} ${s}`);
  const r = (parts.length ? parts.join(", ") : `${items.length} tasks`) + (n.stopReason ? ` · ${n.stopReason}` : "");
  return { t: Date.parse(n.end), ok: count("failed") ? false : true, r };
}

// Check-ins: last one the notifier sent, and how many of today's slots went out.
export function checkinsJob(state, cfg, now = new Date()) {
  const times = Array.isArray(cfg?.times) ? cfg.times : [];
  if (!times.length) return { t: null, ok: null, off: true, r: cfg?.retiredTimes?.length ? "turned off" : "none scheduled" };
  const sent = Object.entries(state?.sent ?? {}).filter(([k]) => /^checkin:\d{4}-\d\d-\d\d:\d{1,2}:\d\d$/.test(k));
  const last = sent.reduce((m, [, at]) => Math.max(m, Date.parse(at) || 0), 0) || null;
  const today = dayKey(now), due = times.filter((t) => { const [h, m] = t.split(":").map(Number); return now.getHours() * 60 + now.getMinutes() >= h * 60 + m + 15; });
  const sentToday = sent.filter(([k]) => k.startsWith(`checkin:${today}:`)).length;
  return { t: last, ok: due.length && !sentToday ? false : true, r: `${sentToday} of ${due.length} due today` };
}

async function main() {
  const base = process.env.DESKTOP_URL ?? "http://127.0.0.1:3000", cmd = process.argv[2] ?? "show";
  if (cmd === "record") {
    const dataDir = process.env.DATA_DIR ?? process.env.DESKTOP_DATA ?? path.join(root, "../desktop-local");
    const stateDir = process.env.OVERNIGHT_STATE ?? path.join(os.homedir(), ".local/state/claude-overnight");
    const [nights, notify, cfg, local] = await Promise.all([readJson(path.join(stateDir, "nights.json")), readJson(path.join(dataDir, "notify/state.json")), readJson(path.join(dataDir, "notify/checkins.json")), collectLocal(fetch, base)]);
    const part = { ...local, job: { overnight: overnightJob(nights), checkins: checkinsJob(notify, cfg) } };
    const row = await writePart(part, { base });
    console.log(`health-ops: recorded ${dayKey()} (${Object.keys(row.src ?? {}).length} sources, ${Object.keys(row.job ?? {}).length} automations)`);
  } else if (cmd === "show") {
    const r = await fetch(`${base}/local/store?ns=${NS}`, { cache: "no-store" });
    if (!r.ok) throw new Error("store " + r.status);
    console.log(opsText(opsDigest((await r.json()).data)));
  } else { console.error("usage: health-ops.mjs [record|show]"); process.exitCode = 2; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error("health-ops: " + e.message); process.exitCode = 1; });
