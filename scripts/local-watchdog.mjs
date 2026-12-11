#!/usr/bin/env node
// Watchdog: every 15 minutes (user timer), cheap checks on the laptop; the Local AI (Ollama on the shared GPU PC)
// is only asked when something is NEW or WORSE. It decides per finding: queue a fix for the overnight builders,
// keep watching, or ignore. Fixes are built and tested by Claude/Codex — the watchdog itself never changes anything.
//   node scripts/local-watchdog.mjs [--dry] [--json]
// State/log: ~/.local/state/local-watchdog/. Reads members.json "_owner" for the model.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.resolve(process.env.DESKTOP_DATA ?? path.join(REPO, "../desktop-local"));
const STATE_DIR = path.join(os.homedir(), ".local/state/local-watchdog");
const BASE = process.env.WATCHDOG_BASE ?? "http://127.0.0.1:3000";
const CFG = { maxQueuedPerDay: 3, cooldownDays: 7, forgetAfterH: 24 };
const SEV = { info: 0, warn: 1, bad: 2 };

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const day = (t = Date.now()) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
async function get(p) { try { const r = await fetch(BASE + p, { signal: AbortSignal.timeout(10_000) }); return r.ok ? await r.json() : null; } catch { return null; } }

/** Every notable thing right now, as stable keys. No AI involved. */
export async function collect({ run = spawnSync } = {}) {
  const out = [], add = (key, severity, text) => out.push({ key, severity, text: String(text).slice(0, 300) });
  // Server errors from today's request log, minus "ClientAborted" (a phone closing a stream early is not a failure).
  const logDir = path.join(DATA, "server-log"), files = (() => { try { return fs.readdirSync(logDir).filter((f) => /^requests-.*\.jsonl$/.test(f)).sort(); } catch { return []; } })();
  const routes = new Map();
  for (const line of (files.length ? fs.readFileSync(path.join(logDir, files.at(-1)), "utf8") : "").split("\n")) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (Date.now() - e.t > 864e5) continue;
    const k = `${e.m} ${e.r}`, row = routes.get(k) ?? { count: 0, errors: 0, kinds: new Map() }; row.count++;
    if (e.e && e.e !== "ClientAborted") { row.errors++; row.kinds.set(e.e, (row.kinds.get(e.e) ?? 0) + 1); }
    routes.set(k, row);
  }
  for (const [k, r] of routes) if (r.errors >= 5 && r.errors / r.count > 0.02) add(`route:${k}`, r.errors / r.count > 0.2 ? "bad" : "warn", `${k}: ${r.errors} errors in ${r.count} requests today (${[...r.kinds].map(([x, n]) => `${x} ×${n}`).join(", ")})`);
  const ux = run(process.execPath, ["scripts/ux-digest.mjs", "--json", "--dir", path.join(DATA, "view-store")], { cwd: REPO, encoding: "utf8", timeout: 60_000 });
  let d = null; try { d = JSON.parse(ux.stdout); } catch {}
  if (d) {
    if ((d.kit?.renderFails ?? 0) >= 2) add("kit-render-fails", "warn", `${d.kit.renderFails} of ${d.kit.renders} chat views failed to render today`);
    for (const e of (d.errors ?? []).filter((e) => e.isNew)) add(`error:${e.name ?? e.id ?? e.key}`, "bad", `New app error today: ${JSON.stringify(e).slice(0, 200)}`);
    for (const x of [...(d.rage ?? []), ...(d.dead ?? [])].filter((x) => x.n >= 2)) add(`tap:${x.id}`, "warn", `Repeated or dead taps on "${x.id}": ${x.n} today`);
    for (const i of d.ops?.issues ?? []) add(`ops:${i.id}`, i.tone === "bad" ? "bad" : "warn", `${i.label}: ${i.text}${i.days > 1 ? ` (${i.days} days)` : ""}`);
  }
  const L = await get("/local/ollama/stats?days=1");
  if (L && L.up === false) add("local-ai-down", "info", `Local AI unreachable; last seen up ${L.lastSeenUp ?? "never"}`);
  const failed = run("systemctl", ["--user", "--failed", "--no-legend", "--plain"], { encoding: "utf8", timeout: 10_000 }).stdout ?? "";
  for (const line of failed.split("\n").filter(Boolean)) { const unit = line.trim().split(/\s+/)[0]; if (unit && !unit.startsWith("desktop-safe-reload-")) add(`unit:${unit}`, "bad", `Background service failed: ${unit}`); }
  const df = run("df", ["-P", "/"], { encoding: "utf8" }).stdout?.trim().split("\n")[1]?.split(/\s+/);
  if (df && Number(String(df[4]).replace("%", "")) >= 90) add("disk", "bad", `Disk ${df[4]} full`);
  return out;
}

/** What's new or worse since the last run; updates the remembered state. */
export function diff(state, findings, now = Date.now()) {
  const seen = state.seen ?? {}, fresh = [];
  for (const f of findings) {
    const prev = seen[f.key];
    if (!prev || SEV[f.severity] > SEV[prev.severity]) fresh.push(f);
    seen[f.key] = { severity: f.severity, text: f.text, firstAt: prev?.firstAt ?? now, lastAt: now, count: (prev?.count ?? 0) + 1 };
  }
  for (const [k, v] of Object.entries(seen)) if (now - v.lastAt > CFG.forgetAfterH * 3600e3) delete seen[k];
  state.seen = seen;
  return fresh;
}

const SYSTEM = `You are the watchdog for a personal desktop app on the owner's laptop. You get findings from automatic checks. For EACH finding decide:
- "queue": a real problem in the app or its services that developers should fix tonight (errors, failures, broken features, things getting worse).
- "watch": might be noise or a one-off; keep an eye on it.
- "ignore": expected or harmless.
External account logins (e.g. a bank needing re-authorization) can't be fixed by developers: use "watch" and say what the owner must do.
For "queue", write "task": 1-3 plain sentences for a developer: what is wrong, the evidence, and what "fixed" looks like.
Reply ONLY with JSON: {"decisions":[{"key":"<finding key>","action":"queue|watch|ignore","task":"...","note":"<short reason>"}]}`;

async function decide(fresh, { fetchImpl = fetch } = {}) {
  const o = readJson(path.join(DATA, "members.json"), {})._owner ?? {};
  if (!o.ollama) return null;
  try {
    const r = await fetchImpl(String(o.ollama).replace(/\/$/, "") + "/api/chat", { method: "POST", signal: AbortSignal.timeout(180_000), headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: o.model ?? "qwen3.5:4b", stream: false, think: false, format: "json", messages: [{ role: "system", content: SYSTEM }, { role: "user", content: JSON.stringify(fresh.map(({ key, severity, text }) => ({ key, severity, text }))) }] }) });
    if (!r.ok) return null;
    const j = JSON.parse((await r.json()).message?.content ?? "{}");
    const keys = new Set(fresh.map((f) => f.key));
    return (j.decisions ?? []).filter((x) => keys.has(x.key) && ["queue", "watch", "ignore"].includes(x.action));
  } catch (e) { if (process.env.WATCHDOG_DEBUG) console.error("decide failed:", e.message); return null; }
}

export async function runOnce({ dry = false, findings, decideImpl = decide, queueImpl, now = Date.now() } = {}) {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const stateFile = path.join(STATE_DIR, "state.json"), state = readJson(stateFile, {});
  const all = findings ?? await collect();
  const fresh = diff(state, all, now);
  let decisions = [], llm = false;
  if (fresh.length) {
    const t0 = Date.now(), d = await decideImpl(fresh);
    llm = !!d; decisions = d ?? fresh.map((f) => ({ key: f.key, action: f.severity === "bad" ? "queue" : "watch", task: `${f.text}. Find the cause and fix it so this check passes.`, note: "rule (Local AI unavailable)" }));
    state.lastLlmMs = llm ? Date.now() - t0 : null;
  }
  // Queue: only warn/bad findings, one per key per cooldown, a few per day.
  const queued = [], qlog = state.queued ?? {}, today = day(now);
  const todayCount = () => Object.values(qlog).filter((t) => day(t) === today).length;
  for (const x of decisions.filter((x) => x.action === "queue")) {
    const f = fresh.find((f) => f.key === x.key);
    if (!f || f.severity === "info" || /^ops:(src|q):/.test(f.key)) continue; // account logins and plan limits aren't code fixes
    if (qlog[x.key] && now - qlog[x.key] < CFG.cooldownDays * 864e5) continue;
    if (todayCount() >= CFG.maxQueuedPerDay) break;
    const text = `From the watchdog (${f.severity}): ${String(x.task || f.text).slice(0, 800)} Evidence: ${f.text}`;
    if (!dry) { const ok = queueImpl ? await queueImpl(text) : spawnSync(path.join(os.homedir(), ".local/bin/overnight"), ["add", text], { encoding: "utf8" }).status === 0; if (!ok) continue; }
    qlog[x.key] = now; queued.push(x.key);
  }
  state.queued = qlog; state.lastRunAt = now;
  if (!dry) fs.writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
  const entry = { at: new Date(now).toISOString(), findings: all.length, fresh: fresh.map((f) => f.key), llm, decisions: decisions.map(({ key, action, note }) => ({ key, action, note })), queued, dry };
  if (!dry) fs.appendFileSync(path.join(STATE_DIR, "log.jsonl"), JSON.stringify(entry) + "\n", { mode: 0o600 });
  return entry;
}

// --loop: always on. Review one slice after another with no fixed timer; quick checks every 5 minutes; when everything is
// checked (and today's live slices are fresh) it waits a minute for new data. Backs off while the Local AI is unreachable.
async function loop() {
  const { reviewTick, nightlyBrief } = await import("./watchdog-review.mjs");
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  let lastChecks = 0, backoff = 0;
  for (;;) {
    try {
      if (Date.now() - lastChecks > 5 * 60e3) { const r = await runOnce({}); lastChecks = Date.now(); if (r.fresh.length || r.queued.length) console.log(`checks: ${r.findings} flagged · ${r.fresh.length} new · queued ${r.queued.length}`); }
      const b = nightlyBrief({ state: STATE_DIR }); if (b) console.log(`brief: ${b.dev} for developers, ${b.owner} for you, queued ${b.queued}`);
      const o = readJson(path.join(DATA, "members.json"), {})._owner;
      if (!o?.ollama) { await sleep(60e3); continue; }
      const busy = readJson(path.join(DATA, "llm-busy.json"), {}); // someone is chatting with Local: give them the GPU
      if (busy.active > 0 || Date.now() - (busy.at ?? 0) < 90e3) { await sleep(15e3); continue; }
      const rv = await reviewTick({ data: DATA, state: STATE_DIR, model: { ollama: o.ollama, model: o.model ?? "qwen3.5:4b" }, maxSlices: 1 }); // one slice, then loop
      if (rv.reviewed.length) { backoff = 0; console.log(`reviewed ${rv.reviewed[0]} · ${rv.backlog} left`); continue; }
      if (rv.backlog > 0) { backoff = Math.min(300e3, (backoff || 15e3) * 2); console.log(`Local AI unavailable; retrying in ${Math.round(backoff / 1000)}s`); await sleep(backoff); continue; }
      await sleep(60e3); // caught up
    } catch (e) { console.error("watchdog:", e.message); await sleep(60e3); }
  }
}

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes("--loop")) await loop();
else if (import.meta.url === `file://${process.argv[1]}`) {
  const dry = process.argv.includes("--dry");
  const r = await runOnce({ dry });
  // Then the slow part: review tracked data chunk by chunk with the leftover time, and the nightly brief for Claude/Codex.
  if (!dry && !process.argv.includes("--no-review")) {
    const { reviewTick, nightlyBrief } = await import("./watchdog-review.mjs");
    const o = readJson(path.join(DATA, "members.json"), {})._owner;
    if (o?.ollama) { const rv = await reviewTick({ data: DATA, state: STATE_DIR, model: { ollama: o.ollama, model: o.model ?? "qwen3.5:4b" }, budgetMs: Number(process.env.WATCHDOG_REVIEW_MS ?? 180_000) }); r.review = rv; }
    const b = nightlyBrief({ state: STATE_DIR }); if (b) r.brief = b;
  }
  if (r.review) console.log(`review: ${r.review.reviewed.length} slices checked now · ${r.review.checked} total · ${r.review.backlog} left`);
  if (r.brief) console.log(`brief: ${r.brief.dev} for developers, ${r.brief.owner} for you, queued ${r.brief.queued}`);
  console.log(process.argv.includes("--json") ? JSON.stringify(r, null, 1) : `${r.findings} checks flagged · ${r.fresh.length} new · ${r.llm ? "Local AI decided" : r.fresh.length ? "rules decided" : "nothing to decide"} · queued ${r.queued.length}`);
}
