// Watchdog review: works through ALL tracked data one chunk at a time (a source × a day, then weekly roll-ups),
// asks the Local AI what a bigger model or the owner should look at, and marks the chunk checked so it moves on.
// Each night before the overnight run it writes brief.md and queues ONE overnight item for Claude/Codex to review
// the flags and decide what to change (they record a decision per flag). Owner items go to the morning report.
// Called from scripts/local-watchdog.mjs each tick; state in ~/.local/state/local-watchdog/.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOME = os.homedir();
const TZ = "America/Chicago";
const localDay = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });
const localHour = (t = Date.now()) => Number(new Date(t).toLocaleString("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }));
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return d; } };
const lines = (p) => { try { return fs.readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
// Anything that looks like a secret never leaves the laptop: keys, tokens, recovery codes, long IDs, emails, private IPs.
export const redact = (t) => String(t ?? "")
  .replace(/[A-Za-z0-9+/_=-]{20,}/g, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? "[redacted]" : m))
  .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[redacted]")
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/gi, "[email]")
  .replace(/\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, "[ip]");
const cap = (o, n = 3500) => { const s = JSON.stringify(o); return s.length > n ? s.slice(0, n) + "…(cut)" : s; };

// One owner message + the assistant's final text reply, per turn (tool calls and thinking skipped).
const turnCache = new Map();
function chatTurns(file) {
  let mtime = 0; try { mtime = fs.statSync(file).mtimeMs; } catch {}
  const hit = turnCache.get(file); if (hit && hit.mtime === mtime) return hit.turns;
  const turns = []; let cur = null;
  for (const e of lines(file)) {
    const c = e.message?.content;
    if (e.type === "user" && (typeof c === "string" || (Array.isArray(c) && c.some((b) => b.type === "text")))) {
      const text = typeof c === "string" ? c : c.filter((b) => b.type === "text").map((b) => b.text).join(" ");
      if (/^\[Request interrupted|^<command-|^Caveat:/.test(text.trim())) continue;
      cur = { user: text.replace(/\s+/g, " ").trim(), reply: "" }; turns.push(cur);
    } else if (e.type === "assistant" && cur && Array.isArray(c)) { const t = c.filter((b) => b.type === "text").map((b) => b.text).join(" "); if (t.trim()) cur.reply = t.replace(/\s+/g, " ").trim(); }
  }
  turnCache.set(file, { mtime, turns });
  return turns;
}

/** Every reviewable source: which days exist, and a compact (small-model-sized) summary of one day. */
export function sources({ data, state, base = "http://127.0.0.1:3000" }) {
  const days = (xs) => [...new Set(xs)].sort();
  const files = (dir, re) => { try { return fs.readdirSync(dir).map((f) => f.match(re)?.[1]).filter(Boolean); } catch { return []; } };
  return {
    usage: {
      label: "App usage (taps, screens, errors, chat views)",
      days: () => days(files(path.join(data, "view-store"), /^ux-(\d{4}-\d{2}-\d{2})(?:-\d)?\.json$/)),
      day: (d) => { const r = spawnSync(process.execPath, ["scripts/ux-digest.mjs", "--date", d, "--json", "--dir", path.join(data, "view-store")], { cwd: REPO, encoding: "utf8", timeout: 60_000 }); try { const x = JSON.parse(r.stdout);
        return { sessions: x.sessions, taps: x.taps, most: x.elements?.most?.slice(0, 8), least: x.elements?.least?.slice(0, 5), screens: x.screens?.slice(0, 6), neverUsed: x.neverUsed?.length, errors: x.errors?.slice(0, 5), rage: x.rage?.slice(0, 4), dead: x.dead?.slice(0, 4), turns: x.turns && { count: x.turns.count, slow: x.turns.slow?.length, ended: x.turns.slow?.slice(0, 4).map((t) => t.end) }, kit: x.kit && { renders: x.kit.renders, fails: x.kit.renderFails, pieces: x.kit.pieces } }; } catch { return null; } },
    },
    server: {
      label: "Laptop server requests (routes, errors, speed)",
      days: () => days(files(path.join(data, "server-log"), /^requests-(\d{4}-\d{2}-\d{2})\.jsonl$/)),
      day: (d) => { const rows = new Map(); for (const e of lines(path.join(data, "server-log", `requests-${d}.jsonl`))) { const k = `${e.m} ${e.r}`, r = rows.get(k) ?? { n: 0, err: {}, ms: [] }; r.n++; r.ms.push(e.ms ?? 0); if (e.e) r.err[e.e] = (r.err[e.e] ?? 0) + 1; rows.set(k, r); }
        return { routes: [...rows].sort((a, b) => b[1].n - a[1].n).slice(0, 18).map(([k, r]) => ({ route: k, n: r.n, errors: r.err, p95: r.ms.sort((a, b) => a - b)[Math.floor(r.ms.length * .95)] ?? 0 })) }; },
    },
    health: {
      label: "Owner health (sleep, heart, steps, food) vs the week",
      days: () => { const w = readJson(path.join(state, "health-cache.json"), null); return w ? days(w.days.map((x) => x.date)) : []; },
      day: (d) => { const w = readJson(path.join(state, "health-cache.json"), null); const row = w?.days.find((x) => x.date === d); return row ? { day: row, weekAverage: w.mean, goals: w.goals } : null; },
    },
    localai: {
      label: "Local AI replies and uptime",
      days: () => days(lines(path.join(data, "llm-stats.jsonl")).map((r) => localDay(r.at))),
      day: (d) => { const r = lines(path.join(data, "llm-stats.jsonl")).filter((x) => localDay(x.at) === d), h = lines(path.join(data, "llm-health.jsonl")).filter((x) => localDay(x.at) === d);
        return { replies: r.length, failed: r.filter((x) => !x.ok).map((x) => x.error), tokPerSec: r.map((x) => x.tokPerSec), firstTokenMs: r.map((x) => x.firstTokenMs), gpuShare: r.map((x) => x.vram), healthChecks: h.length, up: h.filter((x) => x.up).length }; },
    },
    overnight: {
      label: "Overnight development runs (what was built, why runs stopped)",
      days: () => days(readJson(path.join(HOME, ".local/state/claude-overnight/nights.json"), []).map((n) => localDay(n.start))),
      day: (d) => ({ nights: readJson(path.join(HOME, ".local/state/claude-overnight/nights.json"), []).filter((n) => localDay(n.start) === d).map((n) => ({ stop: n.stopReason, items: (n.items ?? []).map((i) => ({ id: i.id, provider: i.provider, status: i.status, summary: i.summary })) })) }),
    },
    trading: {
      label: "Alpaca trading bot activity (orders, blocks)",
      days: () => days(lines(path.join(HOME, ".local/state/alpaca-bot/trades.jsonl")).map((r) => localDay(r.at))),
      day: (d) => ({ events: lines(path.join(HOME, ".local/state/alpaca-bot/trades.jsonl")).filter((r) => localDay(r.at) === d).map(({ type, side, symbol, usd, why, reason, status }) => ({ type, side, symbol, usd, why, reason, status })).slice(0, 30) }),
    },
    watchdog: {
      label: "The watchdog's own quick checks",
      days: () => days(lines(path.join(state, "log.jsonl")).map((r) => localDay(r.at))),
      day: (d) => { const r = lines(path.join(state, "log.jsonl")).filter((x) => localDay(x.at) === d); return { runs: r.length, fresh: [...new Set(r.flatMap((x) => x.fresh))], queued: r.flatMap((x) => x.queued), aiDecided: r.filter((x) => x.llm).length }; },
    },
    code: {
      label: "Desktop app source code", undated: true,
      hint: "Review this code for REAL bugs only: wrong logic, unhandled errors that would crash, security holes (auth checks, path traversal, secrets), data loss, race conditions. Do not flag style, naming, length or missing comments.",
      units: () => { const out = spawnSync("git", ["ls-files", "-s", "--", "*.mjs", "*.js"], { cwd: REPO, encoding: "utf8" }).stdout.split("\n").filter(Boolean);
        const units = []; for (const l of out) { const [, sha, , file] = l.split(/\s+/); if (!file || /^(test|dist|node_modules)\//.test(file) || /\.min\./.test(file)) continue;
          let n = 0; try { n = fs.readFileSync(path.join(REPO, file), "utf8").split("\n").length; } catch { continue; } for (let p = 0; p * 120 < n; p++) units.push(`${file}@${sha.slice(0, 8)}#${p + 1}`); } return units; },
      unit: (u) => { const [, file, p] = u.match(/^(.*)@[0-9a-f]+#(\d+)$/) ?? []; if (!file) return null; const all = fs.readFileSync(path.join(REPO, file), "utf8").split("\n"), s0 = (Number(p) - 1) * 120;
        return { file, lines: `${s0 + 1}-${Math.min(all.length, s0 + 120)} of ${all.length}`, code: all.slice(s0, s0 + 120).map((l, i) => `${s0 + i + 1}: ${redact(l).slice(0, 200)}`).join("\n") }; },
    },
    chats: {
      label: "The owner's conversations with Claude", undated: true,
      hint: "Look for: things the owner asked for that never got done, promises the assistant made without follow-through, the owner correcting the assistant or getting frustrated, questions left unanswered. Use owner \"claude\" for app/assistant follow-ups, \"owner\" for decisions only they can make.",
      units: () => { const dir = path.join(HOME, ".claude/projects/-home-misha"), units = [];
        let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")); } catch {}
        for (const f of files) { const full = path.join(dir, f), st = fs.statSync(full), turns = chatTurns(full), done = Date.now() - st.mtimeMs > 6 * 3600e3;
          for (let w = 0; w * 12 < turns.length; w++) if ((w + 1) * 12 <= turns.length || done) units.push(`${f.slice(0, 8)}#${w + 1}`); }
        return units; },
      unit: (u) => { const [id, w] = u.split("#"), dir = path.join(HOME, ".claude/projects/-home-misha"), f = fs.readdirSync(dir).find((x) => x.startsWith(id) && x.endsWith(".jsonl")); if (!f) return null;
        const turns = chatTurns(path.join(dir, f)).slice((Number(w) - 1) * 12, Number(w) * 12); return { conversation: id, part: Number(w), turns: turns.map((t) => ({ owner: redact(t.user).slice(0, 280), assistant: redact(t.reply).slice(0, 320) })) }; },
    },
    builds: {
      label: "Overnight build logs (what the developer models actually did)", undated: true,
      hint: "Did the run do what was asked? Look for skipped or failing tests, errors it ignored, risky shortcuts, or a summary that overstates what was done.",
      units: () => { try { return fs.readdirSync(path.join(HOME, ".local/state/claude-overnight/runs")).filter((f) => /\.jsonl$/.test(f)); } catch { return []; } },
      unit: (f) => { const evs = lines(path.join(HOME, ".local/state/claude-overnight/runs", f)), res = evs.filter((e) => e.type === "result").at(-1);
        const errs = evs.flatMap((e) => (e.message?.content ?? []).filter?.((b) => b.type === "tool_result" && b.is_error).map((b) => String(Array.isArray(b.content) ? b.content.map((x) => x.text ?? "").join(" ") : b.content).slice(0, 160)) ?? []);
        const tools = evs.flatMap((e) => (e.type === "assistant" ? (e.message?.content ?? []).filter((b) => b.type === "tool_use").map((b) => b.name + (b.input?.command ? ": " + String(b.input.command).slice(0, 80) : "")) : [])).slice(-25);
        return { run: f, final: redact(String(res?.result ?? "").slice(-1500)), toolErrors: errs.slice(0, 8).map(redact), lastSteps: tools.map(redact) }; },
    },
  };
}

const REVIEW = `You review ONE slice of measured data from the owner's personal desktop app and life-tracking. Your job: catch real misses the owner can't see.
Flag ONLY clear, evidenced problems: errors or failures, something broken or stopped, things measurably getting worse (slower, more errors, less sleep), a feature nobody uses that costs effort, a money or health pattern worth acting on.
Do NOT flag: normal activity, growth, code size, naming or style, missing data you weren't given, or guesses. When in doubt, don't flag. Most slices should have ZERO flags.
Severity: "high" = broken or harmful now; "med" = clearly getting worse or failing repeatedly; "low" = minor but real.
owner: "claude" or "codex" = an app/automation problem for a developer model; "owner" = only the person can act (habits, logins, decisions).
Reply ONLY with JSON: {"summary":"1-2 plain sentences of what this slice shows","flags":[{"title","why":"the numbers that show it","severity","owner","kind":"fix|investigate|manage"}]}`;

async function ask(model, content, fetchImpl = fetch) {
  const r = await fetchImpl(model.ollama.replace(/\/$/, "") + "/api/chat", { method: "POST", signal: AbortSignal.timeout(150_000), headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: model.model, stream: false, think: false, format: "json", options: { num_ctx: 4096 }, messages: [{ role: "system", content: REVIEW }, { role: "user", content }] }) });
  if (!r.ok) throw new Error("model " + r.status);
  const j = JSON.parse((await r.json()).message?.content ?? "{}");
  const ok = (f) => f && typeof f.title === "string" && ["low", "med", "high"].includes(f.severity) && ["claude", "codex", "owner"].includes(f.owner);
  return { summary: String(j.summary ?? "").slice(0, 400), flags: (Array.isArray(j.flags) ? j.flags : []).filter(ok).slice(0, 5).map((f) => ({ title: f.title.slice(0, 120), why: String(f.why ?? "").slice(0, 300), severity: f.severity, owner: f.owner, kind: ["fix", "investigate", "manage"].includes(f.kind) ? f.kind : "investigate" })) };
}

/** Review as many unchecked chunks as fit in the time budget. Oldest first, round-robin across sources; weekly roll-ups once 7 days are checked. */
export async function reviewTick({ data, state, model, budgetMs = 240_000, maxSlices = Infinity, now = Date.now(), askImpl = ask, srcs } = {}) {
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  // Health comes from the laptop server; cache it so past days stay reviewable after they leave the 7-day window.
  try { const r = await fetch("http://127.0.0.1:3000/local/health/api/week", { signal: AbortSignal.timeout(8000) }); if (r.ok) { const w = await r.json(), f = path.join(state, "health-cache.json"), old = readJson(f, { days: [] });
    const byDate = new Map(old.days.map((x) => [x.date, x])); for (const x of w.days ?? []) byDate.set(x.date, x); fs.writeFileSync(f, JSON.stringify({ ...w, days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-120) }), { mode: 0o600 }); } } catch {}
  const S = srcs ?? sources({ data, state }), cursorFile = path.join(state, "review.json"), cur = readJson(cursorFile, { done: {}, rolled: {} });
  const today = localDay(now), started = Date.now(), reviewed = [];
  const notesFile = path.join(state, "notes.jsonl");
  const next = () => {
    const todo = [];
    for (const [id, s] of Object.entries(S)) {
      if (s.undated) { const u = s.units().find((x) => !cur.done[`${id}:${x}`]); if (u) todo.push({ kind: "unit", id, d: "~" + u, u }); continue; } // after all dated work
      const ds = s.days().filter((d) => d < today && !cur.done[`${id}:${d}`]);
      if (ds.length) todo.push({ kind: "day", id, d: ds[0] });
      const checked = Object.keys(cur.done).filter((k) => k.startsWith(id + ":")).map((k) => k.slice(id.length + 1)).sort(), unrolled = checked.filter((d) => !cur.rolled[`${id}:${d}`]);
      if (unrolled.length >= 7) todo.push({ kind: "week", id, d: unrolled.slice(0, 7) });
    }
    const first = todo.sort((x, y) => (x.kind === "unit") - (y.kind === "unit") || (String(x.d) < String(y.d) ? -1 : String(x.d) > String(y.d) ? 1 : 0))[0]; // dated data first, then code/chats/builds
    if (first) return first;
    // Caught up: look at today-so-far, each source at most every 2 hours, so it keeps moving on fresh data.
    for (const [id, s] of Object.entries(S)) if (!s.undated && s.days().includes(today) && now - (cur.live?.[id] ?? 0) > 2 * 3600e3 && !liveDone.has(id)) return { kind: "live", id, d: today };
    return null;
  };
  const liveDone = new Set();
  for (let t = next(), guard = 0; t && guard < 500; t = next(), guard++) {
    if (Date.now() - started > budgetMs || reviewed.length >= maxSlices) break;
    const s = S[t.id];
    let content, chunk;
    if (t.kind === "live") { const x = s.day(t.d); liveDone.add(t.id); (cur.live ??= {})[t.id] = now; if (!x) continue; chunk = `${t.id}:${t.d}:so-far@${new Date(now).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" })}`; content = `Source: ${s.label}. TODAY so far (${t.d}, partial day — don't flag low totals just because the day isn't over).\nData: ${cap(x)}`; }
    else if (t.kind === "unit") { let x = null; try { x = s.unit(t.u); } catch {} chunk = `${t.id}:${t.u}`; if (!x) { cur.done[chunk] = now; continue; } content = `Source: ${s.label}.${s.hint ? "\n" + s.hint : ""}\nData: ${cap(x, 6000)}`; }
    else if (t.kind === "day") { const x = s.day(t.d); chunk = `${t.id}:${t.d}`; content = `Source: ${s.label}. Day: ${t.d}.\nData: ${cap(x)}`; if (!x) { cur.done[chunk] = now; continue; } }
    else { const past = lines(notesFile).filter((n) => t.d.some((d) => n.chunk === `${t.id}:${d}`)); chunk = `${t.id}:week:${t.d[0]}..${t.d.at(-1)}`; content = `Source: ${s.label}. Weekly roll-up ${t.d[0]} to ${t.d.at(-1)}: look for TRENDS across these daily reviews (slow drifts, repeats, things that stopped).\nDaily reviews: ${cap(past.map((n) => ({ chunk: n.chunk, summary: n.summary, flags: n.flags.map((f) => f.title) })), 3800)}`; }
    try {
      const r = await askImpl(model, content);
      const note = { id: `n${now.toString(36)}${reviewed.length}`, at: new Date().toISOString(), chunk, source: t.id, ...r, flags: r.flags.map((f, i) => ({ ...f, id: `n${now.toString(36)}${reviewed.length}f${i}`, status: "open" })) };
      fs.appendFileSync(notesFile, JSON.stringify(note) + "\n", { mode: 0o600 });
      if (t.kind === "day" || t.kind === "unit") cur.done[chunk] = now; else if (t.kind === "week") for (const d of t.d) cur.rolled[`${t.id}:${d}`] = now;
      reviewed.push(chunk);
    } catch { break; } // model unavailable: try again next tick, nothing marked
  }
  fs.writeFileSync(cursorFile, JSON.stringify(cur), { mode: 0o600 });
  const total = Object.entries(S).reduce((n, [id, s]) => n + (s.undated ? s.units().filter((u) => !cur.done[`${id}:${u}`]).length : s.days().filter((d) => d < today && !cur.done[`${id}:${d}`]).length), 0), done = Object.keys(cur.done).length;
  return { reviewed, backlog: total, checked: done };
}

/** Once a night (00:45–01:25) before the overnight run: write brief.md and queue one review item for Claude/Codex. */
export function nightlyBrief({ state, now = Date.now(), queue = (text) => spawnSync(path.join(HOME, ".local/bin/overnight"), ["add", text], { encoding: "utf8" }).status === 0, force = false } = {}) {
  const h = localHour(now), stamp = path.join(state, "brief-sent.json"), sent = readJson(stamp, {});
  if (!force && (h !== 0 && h !== 1 || (h === 1 && new Date(now).getMinutes() > 25) || (h === 0 && new Date(now).getMinutes() < 45))) return null;
  if (!force && sent.day === localDay(now)) return null;
  const notesFile = path.join(state, "notes.jsonl"), notes = lines(notesFile);
  const open = notes.flatMap((n) => n.flags.filter((f) => f.status === "open").map((f) => ({ ...f, chunk: n.chunk })));
  const dev = open.filter((f) => f.owner !== "owner" && f.severity !== "low"), mine = open.filter((f) => f.owner === "owner");
  const sev = { high: 0, med: 1, low: 2 }, byS = (a, b) => sev[a.severity] - sev[b.severity];
  const md = [`# Watchdog brief · ${localDay(now)}`, "", `Reviewed so far: ${notes.length} slices of data. Open flags: ${dev.length} for developers, ${mine.length} for the owner.`, "",
    "## For Claude/Codex: review each, decide, and record the decision", "", ...dev.sort(byS).slice(0, 15).map((f) => `- [${f.id}] (${f.severity}, ${f.kind}, ${f.owner}) **${f.title}** — ${f.why} _(from ${f.chunk})_`), dev.length ? "" : "_Nothing for developers._", "",
    "## For the owner (goes in the morning report)", "", ...mine.sort(byS).slice(0, 10).map((f) => `- [${f.id}] (${f.severity}) **${f.title}** — ${f.why}`), mine.length ? "" : "_Nothing._", ""].join("\n");
  fs.writeFileSync(path.join(state, "brief.md"), md, { mode: 0o600 });
  let queued = false;
  if (dev.length) queued = queue(`Watchdog review brief (${dev.length} flags from the Local AI's review of tracked data). Read ~/.local/state/local-watchdog/brief.md. For EACH developer flag decide: change needed (build it through the nine-stage flow, one focused change), investigate only, or no action (false alarm). The Local AI is small and can be wrong; verify against the real data/code first. Append one JSON line per flag to ~/.local/state/local-watchdog/decisions.jsonl: {"id","decision":"changed|investigated|no-action","why","commit":sha|null}.`);
  // Mark what was handed over so the next brief only carries new or unanswered flags.
  const handed = new Set(dev.slice(0, 15).map((f) => f.id).concat(mine.slice(0, 10).map((f) => f.id)));
  if (handed.size) fs.writeFileSync(notesFile, notes.map((n) => JSON.stringify({ ...n, flags: n.flags.map((f) => (handed.has(f.id) ? { ...f, status: "handed", handedAt: new Date(now).toISOString() } : f)) })).join("\n") + "\n", { mode: 0o600 });
  fs.writeFileSync(stamp, JSON.stringify({ day: localDay(now), at: new Date(now).toISOString(), dev: dev.length, owner: mine.length, queued }), { mode: 0o600 });
  return { dev: dev.length, owner: mine.length, queued };
}
