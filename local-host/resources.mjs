// Resource intelligence (Together plan "Resource Intelligence", Steps 5–6).
// Step 5: an append-only ledger of what each run consumed (tokens, notional cost, time) plus live
// allowance snapshots from the providers themselves (Codex app-server account/rateLimits/read; Claude
// Code's rate_limit_event), and local machine capacity. Step 6: owner policy → allocation decisions
// and atomic leases so background work never eats the interactive reserve or silently uses paid API.
//
// Evidence rules (from the plan): evidenceKind (measured|estimated|unavailable), freshness (computed at
// read time) and attribution (direct|shared|unattributed) are separate. Quota percentages are shared
// pool state — never charged to a task. Claude total_cost_usd on a subscription is notional, not spend.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { appendFile, readFile, writeFile, mkdir, rename, statfs } from "node:fs/promises";
import { join } from "node:path";
import { homedir, loadavg, cpus, totalmem, freemem, uptime } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const FRESH_MS = 15 * 60e3;
// What you asked, short: enough to recognise the message in a cost list (stays in the private ledger).
const label = (t) => (t ? String(t).replace(/\s+/g, " ").trim().slice(0, 90) : null);
// Tokens the model had to read this turn (fresh + cached): the real driver of allowance use.
const contextOf = (u) => { const values = [u?.input_tokens,u?.cache_read_input_tokens,u?.cache_creation_input_tokens].map(num); return values.every(v=>v!==null) ? values.reduce((sum,v)=>sum+v,0) : null; };
// Rough weight per run so Claude and Codex can be compared: notional cents for Claude, token-priced for Codex.
// (Codex: list-price estimate per million tokens — $1.25 fresh in, $0.125 cached, $10 out. Not real spend either way.)
const weightOf = (r) => r.costCents ?? (r.tokens ? Math.round(((Math.max(0, (r.tokens.input ?? 0) - (r.tokens.cachedInput ?? 0))) * 1.25 + (r.tokens.cachedInput ?? 0) * 0.125 + (r.tokens.output ?? 0) * 10) / 1e4 * 100) / 100 : 0);
// What kind of work a message was, from the tools it used: edit > run > explore > chat.
const kindOf = (tools) => { const n = Object.keys(tools ?? {}); return n.some((t) => /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(t)) ? "edit" : n.some((t) => /^Bash$/.test(t)) ? "run" : n.length ? "explore" : "chat"; };
// Estimated split of a message's cost by token type (relative list-price weights, scaled to the real total). Estimated, not measured.
const splitOf = (tokens, cents) => {
  if (!tokens || cents == null) return null;
  const w = { fresh: (tokens.input ?? 0) * 1, cacheRead: (tokens.cachedInput ?? 0) * 0.1, cacheWrite: (tokens.cacheWrite ?? 0) * 1.25, output: ((tokens.output ?? 0) + 0) * 5 };
  const sum = Object.values(w).reduce((a, b) => a + b, 0); if (!sum) return null;
  return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, Math.round(v / sum * cents * 100) / 100]));
};
const cacheHit = (t) => { const all = (t?.input ?? 0) + (t?.cachedInput ?? 0) + (t?.cacheWrite ?? 0); return all ? Math.round((t.cachedInput ?? 0) / all * 100) : null; };
const num = (v) => {
  if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim() || !/^[+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim()))) return null;
  const value = Number(v); return Number.isFinite(value) && value >= 0 ? value : null;
};
// Antigravity `agy usage --json`: remaining_fraction is what is left (1 full, 0 exhausted). A disabled
// bucket is not a percent — the 5-hour window stays off while the weekly window is already exhausted.
const usedFromRemaining = (fraction) => { const rem = num(fraction); return rem === null ? null : Math.round((1 - Math.min(1, rem)) * 1000) / 10; };
const bucketSlot = (b) => { const w = String(b?.window ?? ""); if (w === "5h" || String(b?.id ?? "").endsWith("-5h")) return "primary"; if (w === "weekly" || String(b?.id ?? "").endsWith("weekly")) return "secondary"; return null; };
export function parseAntigravityUsage(payload) {
  const groups = payload?.command?.data?.groups ?? payload?.groups;
  if (!Array.isArray(groups)) return null;
  const out = [];
  for (const g of groups) {
    let primary = null, secondary = null;
    for (const b of Array.isArray(g?.buckets) ? g.buckets : []) {
      const slot = bucketSlot(b); if (!slot) continue;
      const mins = slot === "primary" ? 300 : 10080;
      const win = b?.disabled === true
        ? { disabled: true, windowMins: mins, note: "does not apply", resetsAt: b.reset_time || null }
        : (usedFromRemaining(b?.remaining_fraction) === null ? null : { usedPercent: usedFromRemaining(b.remaining_fraction), windowMins: mins, resetsAt: b.reset_time || null, status: usedFromRemaining(b.remaining_fraction) >= 100 ? "exhausted" : "allowed" });
      if (slot === "primary") primary = win; else secondary = win;
    }
    const raw = String(g?.name || "");
    const short = /gemini/i.test(raw) ? "Gemini" : /claude|gpt/i.test(raw) ? "Claude/GPT" : (raw || "Antigravity");
    out.push({ id: /gemini/i.test(raw) ? "gemini" : /claude|gpt/i.test(raw) ? "3p" : short.toLowerCase().replace(/\s+/g, "-"), name: `Antigravity · ${short}`, primary, secondary });
  }
  return out.length ? out : null;
}
// Grok plan usage is whatever `grok usage --json` prints. Session token totals are not a plan window.
export function parseGrokUsage(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const win = (x, mins) => {
    if (!x || typeof x !== "object") return null;
    let used = num(x.usedPercent ?? x.used_percent);
    if (used === null && num(x.remaining_fraction) !== null) used = usedFromRemaining(x.remaining_fraction);
    if (used === null && num(x.remaining_percent) !== null) used = Math.round((100 - num(x.remaining_percent)) * 10) / 10;
    if (used === null || used > 100) return null;
    const reset = x.resetsAt ?? x.reset_time ?? x.resetAt ?? null;
    return { usedPercent: used, windowMins: num(x.windowMins ?? x.windowDurationMins ?? x.window_mins) ?? mins, resetsAt: typeof reset === "number" ? new Date(reset * 1000).toISOString() : reset || null, status: used >= 100 ? "exhausted" : "allowed" };
  };
  const body = payload.rateLimits ?? payload.limits ?? payload;
  const primary = win(body.primary ?? body.five_hour ?? body.fiveHour, 300);
  const secondary = win(body.secondary ?? body.weekly ?? body.week, 10080);
  if (!primary && !secondary) return null;
  return { primary, secondary, plan: body.plan ?? body.planType ?? payload.plan ?? null };
}
const grokQuotaNote = (err = "") => {
  const t = String(err);
  if (t.includes("can't show your plan's usage")) return "needs Grok's background service";
  if (/not signed in/i.test(t)) return "not signed in";
  if (t.includes("managed by your team")) return "managed by your team";
  return "no reading yet";
};
// Require the windows a provider actually exposes, retaining that contract if a later
// partial event omits one. A genuinely single-window provider does not need a weekly window.
function windowCoverage(quota, at) {
  const required = quota?.requiredWindows ?? ['primary', ...(quota?.secondary ? ['secondary'] : [])];
  const missing = required.filter(key => {
    const window = quota?.[key], used = num(window?.usedPercent), reset = Date.parse(window?.resetsAt);
    return used === null || used > 100 || !Number.isFinite(reset) || reset <= at;
  });
  return { required, missing, complete: missing.length === 0 };
}
const DEFAULT_POLICY = {
  // Percent of each provider window kept free for you talking to Claude/Codex directly.
  interactiveReservePercent: 20,
  // Background development stops when the weekly window passes this.
  developmentWeeklyMaxPercent: 80,
  // Overnight automations may use the weekly window only up to here.
  overnightWeeklyMaxPercent: 60,
  maxConcurrent: { interactive: 4, development: 1, overnight: 1 },
  allowPaidApi: false, apiCeilingCents: 0,
  // Automatic saver: lower allowance use without asking. "auto" adapts to pressure; "off" leaves Claude defaults.
  saver: "auto",
  chatContextTokens: 160000,      // chats auto-compact here instead of re-reading 500k+ tokens on every step
  pressurePercent: 70,            // above this (5h or weekly), new work prefers the lighter model
  hardPressurePercent: 88,        // above this, even ongoing chats switch to the lighter model
  togetherClaudeModel: "haiku",  // Together chain stays on the cheaper models
  togetherGrokModel: "grok-4.6", togetherGrokEffort: "low",
  togetherAntigravityModel: "gemini-helium-low", togetherAntigravityEffort: "low",
  stageModels: { P: "sonnet", R: "sonnet", E: null }, // null = provider default (strongest) for execution
  // Kept free for Together planning: background stops before it, and chats lighten instead of eating it.
  togetherReservePercent: 10,
  // Model per surface. chatModel "auto" = saver decides; codexEffort "auto" = by message (quick low … heavy default).
  chatModel: "auto", codexEffort: "auto", togetherCodexEffort: "low", stageCodexEffort: { P: "high", R: "high", E: null },
  // Spend the week evenly: background may only be this far ahead of an even pace through the weekly window.
  pacing: true, paceSlackPercent: 10,
  // When background work may start (local hours, from → to; equal = any time).
  backgroundHours: { from: 0, to: 0 },
  localCpuLoadMax: 0.85, localMinFreeMemPercent: 10,
};

let singleton = null;
export const resources = () => singleton;

export function initResources(env, { spawnProcess = spawn, fetchImpl = fetch, now = () => Date.now() } = {}) {
  const dir = join(env.DATA_DIR, "resources"), ledgerFile = join(dir, "ledger.jsonl"), latestFile = join(dir, "latest.json"), policyFile = join(dir, "policy.json");
  let latest = { quota: {} }, seen = new Set(), chain = Promise.resolve(), codexReadAt = 0, codexReading = null, agyReadAt = 0, agyReading = null, grokReadAt = 0, grokReading = null;
  let db = null, queueSource = null;
  // Claude reports total_cost_usd for the whole session so far; per-message cost is the difference from the last one.
  const sessionCost = new Map(), live = new Map();
  const lazyDb = () => {
    if (db) return db;
    db = new DatabaseSync(join(dir, "leases.sqlite"));
    db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS leases (id TEXT PRIMARY KEY, provider TEXT NOT NULL, kind TEXT NOT NULL, owner_pid INTEGER NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, released_at INTEGER)");
    return db;
  };
  const serial = (fn) => { const w = chain.then(fn, fn); chain = w.catch(() => {}); return w; };
  // One shared load: concurrent callers wait for the same promise (no half-loaded state).
  let loading = null;
  const ensure = () => (loading ??= load());
  async function load() {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try { latest = JSON.parse(await readFile(latestFile, "utf8")); } catch { latest = { quota: {} }; }
    try { for (const line of (await readFile(ledgerFile, "utf8")).split("\n")) { try { const r = JSON.parse(line); seen.add(r.id); if (r.provider === "claude" && r.sessionId && r.kind === "usage") { const c = r.sessionCostCents ?? r.costCents; if (c != null) sessionCost.set(r.sessionId, Math.max(sessionCost.get(r.sessionId) ?? 0, c)); } } catch {} } } catch {}
  }
  const saveLatest = () => writeFile(latestFile + ".tmp", JSON.stringify(latest), { mode: 0o600 }).then(() => rename(latestFile + ".tmp", latestFile));

  // ----- Step 5: ledger -----
  // One row per run (id = run id) so replays never double count. Failed runs are recorded too.
  function record(row) {
    return serial(async () => {
      await ensure();
      const id = String(row.id || randomUUID());
      live.delete(id);
      if (seen.has(id)) return false;
      seen.add(id);
      const full = { id, observedAt: new Date(now()).toISOString(), evidenceKind: "measured", attribution: "direct", ...row };
      await appendFile(ledgerFile, JSON.stringify(full) + "\n", { mode: 0o600 });
      return true;
    });
  }
  // Usage from a Claude stream `result` event.
  const claudeUsage = (ev, ctx) => {
    const u = ev.usage ?? {}, models = Object.keys(ev.modelUsage ?? {});
    const sid = ev.session_id ?? ctx.sessionId ?? null, raw = num(ev.total_cost_usd) === null ? null : Math.round(num(ev.total_cost_usd) * 10000) / 100;
    let turn = raw;
    if (raw != null && sid) { const prev = sessionCost.get(sid) ?? 0; turn = raw >= prev ? Math.round((raw - prev) * 100) / 100 : raw; sessionCost.set(sid, raw); }
    if (turn != null) ev.turn_cost_usd = turn / 100;
    const tokens = { input: num(u.input_tokens), cachedInput: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens), output: num(u.output_tokens), reasoning: num(u.output_tokens_details?.thinking_tokens) };
    const extra = enrich(ctx, tokens, turn);
    live.delete(ctx.runId);
    return record({
      id: ctx.runId, kind: "usage", provider: "claude", surface: ctx.surface, model: models[0] ?? ctx.model ?? null, agent: "claude",
      sessionId: ev.session_id ?? ctx.sessionId ?? null, taskId: ctx.taskId ?? null, objective: ctx.objective ?? null, cycle: ctx.cycle ?? null, stage: ctx.stage ?? null, branch: ctx.branch ?? null, commit: ctx.commit ?? null, receipt: ctx.receipt ?? null,
      tokens: { input: num(u.input_tokens), cachedInput: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens), output: num(u.output_tokens), reasoning: num(u.output_tokens_details?.thinking_tokens) },
      evidenceKind: [u.input_tokens,u.output_tokens,u.cache_read_input_tokens,u.cache_creation_input_tokens].some(v=>num(v)!==null) ? 'measured' : 'unavailable',
      costCents: turn, sessionCostCents: raw, costKind: "notional-subscription",
      elapsedMs: num(ev.duration_ms) ?? ctx.elapsedMs ?? null, outcome: ev.is_error ? "failed" : "completed", source: "claude-code stream-json result",
      label: label(ctx.label), plan: ctx.plan ?? null, contextTokens: contextOf(u), ...extra,
    });
  };
  // Usage from a Codex exec `turn.completed` event (or a run that ended without one).
  const codexUsage = (usage, ctx) => { const tk = usage ? { input: num(usage.input_tokens), cachedInput: num(usage.cached_input_tokens), cacheWrite: num(usage.cache_write_input_tokens), output: num(usage.output_tokens), reasoning: num(usage.reasoning_output_tokens) } : null; const extra = enrich(ctx, tk, tk ? weightOf({ tokens: tk }) : null); return record({
    id: ctx.runId, kind: "usage", provider: "codex", surface: ctx.surface, model: ctx.model ?? null, agent: "codex",
    sessionId: ctx.sessionId ?? null, taskId: ctx.taskId ?? null, objective: ctx.objective ?? null, cycle: ctx.cycle ?? null, stage: ctx.stage ?? null, branch: ctx.branch ?? null, commit: ctx.commit ?? null, receipt: ctx.receipt ?? null,
    evidenceKind: usage ? "measured" : "unavailable",
    tokens: usage ? { input: num(usage.input_tokens), cachedInput: num(usage.cached_input_tokens), cacheWrite: num(usage.cache_write_input_tokens), output: num(usage.output_tokens), reasoning: num(usage.reasoning_output_tokens) } : null,
    costCents: null, costKind: "plan-allowance", elapsedMs: ctx.elapsedMs ?? null, outcome: ctx.outcome ?? (usage ? "completed" : "failed"), source: "codex exec --json turn.completed",
    label: label(ctx.label), plan: ctx.plan ?? null, contextTokens: usage ? (num(usage.input_tokens) ?? 0) : null, ...extra,
  }); };
  // Usage from an Antigravity CLI `result` event (or a run that ended without one).
  const antigravityUsage = (usage, ctx) => { const tk = usage ? { input: num(usage.input_tokens), cachedInput: num(usage.cache_read_tokens), cacheWrite: null, output: num(usage.output_tokens), reasoning: num(usage.thinking_tokens) } : null; const extra = enrich(ctx, tk, tk ? weightOf({ tokens: tk }) : null); return record({
    id: ctx.runId, kind: "usage", provider: "antigravity", surface: ctx.surface, model: ctx.model ?? null, agent: "antigravity",
    sessionId: ctx.sessionId ?? null, taskId: ctx.taskId ?? null, objective: ctx.objective ?? null, cycle: ctx.cycle ?? null, stage: ctx.stage ?? null, branch: ctx.branch ?? null, commit: ctx.commit ?? null, receipt: ctx.receipt ?? null,
    evidenceKind: usage ? "measured" : "unavailable",
    tokens: tk,
    costCents: null, costKind: "plan-allowance", elapsedMs: ctx.elapsedMs ?? null, outcome: ctx.outcome ?? (usage ? "completed" : "failed"), source: "agy stream-json result",
    label: label(ctx.label), plan: ctx.plan ?? null, contextTokens: usage ? ((num(usage.input_tokens) ?? 0) + (num(usage.cache_read_tokens) ?? 0)) : null, ...extra,
  }); };
  // What this message did, from the live tracker (tools, steps, calls, context growth) plus derived facts a small model can reason over.
  function enrich(ctx, tokens, cents) {
    const a = live.get(ctx.runId), tools = a?.tools && Object.keys(a.tools).length ? { ...a.tools } : null;
    return { work: kindOf(tools), promptChars: ctx.label ? String(ctx.label).length : null, activity: a ? { calls: a.calls || null, steps: a.steps || null, tools, toolErrors: a.errors || 0, firstContext: a.first ?? null, peakContext: a.context || null, wallMs: now() - a.startedAt } : null, cacheHitPct: cacheHit(tokens), costSplit: splitOf(tokens, cents), schema: 2 };
  }

  // Live allowance windows. Claude: rate_limit_event (sent at the start of every Claude Code stream).
  function claudeRateLimit(ev) {
    const info = ev?.rate_limit_info; if (!info) return;
    const w = info.unifiedWindows ?? {}, at = ev.written_at ? Date.parse(ev.written_at) : now();
    const win = (x, mins) => x ? { usedPercent: num(x.utilization) === null ? null : Math.round(num(x.utilization) * 1000) / 10, windowMins: mins, resetsAt: x.resetsAt ? new Date(x.resetsAt * 1000).toISOString() : null, status: x.status ?? null } : null;
    return setQuota("claude", { observedAt: new Date(at).toISOString(), source: "claude-code rate_limit_event", status: info.status, primary: win(w.five_hour, 300), secondary: win(w.seven_day, 10080), overage: info.isUsingOverage ? "in-use" : info.overageStatus ?? null, plan: null });
  }
  function setQuota(provider, snap) {
    return serial(async () => {
      await ensure();
      const prev = latest.quota[provider];
      if (prev && Date.parse(prev.observedAt) > Date.parse(snap.observedAt)) return;
      snap.requiredWindows = [...new Set(['primary', ...(prev?.requiredWindows ?? (prev?.secondary ? ['secondary'] : [])), ...(snap.secondary ? ['secondary'] : [])])];
      latest.quota[provider] = snap; await saveLatest();
      // Quota history: one row per provider per 10 minutes is plenty for trends.
      const bucket = Math.floor(Date.parse(snap.observedAt) / 600e3);
      const id = `quota:${provider}:${bucket}`;
      if (!seen.has(id)) { seen.add(id); await appendFile(ledgerFile, JSON.stringify({ id, kind: "quota", provider, attribution: "shared", evidenceKind: "measured", ...snap }) + "\n", { mode: 0o600 }); }
    });
  }
  // Codex: a short-lived app-server session, account read only (no thread, no model turn).
  async function readCodexQuota({ force = false } = {}) {
    if (!force && now() - codexReadAt < 5 * 60e3) return latest?.quota?.codex ?? null;
    if (codexReading) return codexReading;
    codexReadAt = now();
    codexReading = new Promise((resolve) => {
      const bin = env.CODEX_BIN ?? join(homedir(), ".local/bin/codex");
      let p; try { p = spawnProcess(bin, ["app-server", "--listen", "stdio://"], { stdio: ["pipe", "pipe", "ignore"] }); } catch { return resolve(null); }
      const done = (v) => { clearTimeout(timer); try { p.kill(); } catch {} resolve(v); };
      const timer = setTimeout(() => done(null), 20e3);
      const send = (m) => { try { p.stdin.write(JSON.stringify(m) + "\n"); } catch {} };
      p.on("error", () => done(null));
      createInterface({ input: p.stdout }).on("line", (line) => {
        let m; try { m = JSON.parse(line); } catch { return; }
        if (m.id === 1) { send({ method: "initialized", params: {} }); send({ id: 2, method: "account/rateLimits/read", params: {} }); }
        else if (m.id === 2) done(m.result ?? null);
      });
      send({ id: 1, method: "initialize", params: { clientInfo: { name: "desktop_resources", title: "Desktop resources", version: "1" }, capabilities: { experimentalApi: false } } });
    }).then(async (r) => {
      codexReading = null;
      const rl = r?.rateLimits; if (!rl) return null;
      const win = (x) => x ? { usedPercent: num(x.usedPercent), windowMins: num(x.windowDurationMins), resetsAt: x.resetsAt ? new Date(x.resetsAt * 1000).toISOString() : null, status: null } : null;
      const snap = { observedAt: new Date(now()).toISOString(), source: "codex app-server account/rateLimits/read", status: r.ordinaryUsageAllowed === false ? "rejected" : r.ordinaryUsageAllowed ? "allowed" : null, primary: win(rl.primary), secondary: win(rl.secondary), plan: rl.planType ?? null, credits: rl.credits ? { has: !!rl.credits.hasCredits, balance: rl.credits.balance ?? null, unit: "unverified" } : null, limitReached: rl.rateLimitReachedType ?? null };
      await setQuota("codex", snap);
      return snap;
    });
    return codexReading;
  }
  // One-shot CLI read. Stdout is the JSON; a timeout or a dead binary is an empty result, never a made-up percent.
  function runCli(bin, args, timeoutMs = 12e3) {
    return new Promise((resolve) => {
      let p, settled = false, out = "", err = "";
      const finish = (code) => { if (settled) return; settled = true; clearTimeout(timer); try { p?.kill(); } catch {} resolve({ code, out, err }); };
      let timer;
      try { p = spawnProcess(bin, args, { stdio: ["ignore", "pipe", "pipe"] }); }
      catch { return resolve({ code: 1, out: "", err: "spawn failed" }); }
      timer = setTimeout(() => finish(null), timeoutMs);
      p.stdout?.on("data", (c) => { out += c; if (out.length > 500_000) out = out.slice(0, 500_000); });
      p.stderr?.on("data", (c) => { err += c; if (err.length > 4000) err = err.slice(-4000); });
      p.on("error", () => finish(1));
      p.on("close", (code) => finish(code ?? 1));
    });
  }
  async function readAntigravityQuota({ force = false } = {}) {
    if (!force && now() - agyReadAt < 5 * 60e3 && latest?.quota?.antigravity) return latest.quota.antigravity;
    if (agyReading) return agyReading;
    agyReadAt = now();
    agyReading = (async () => {
      const bin = env.AGY_BIN ?? env.ANTIGRAVITY_BIN ?? join(homedir(), ".local/bin/agy");
      const { code, out } = await runCli(bin, ["usage", "--json"]);
      agyReading = null;
      let payload = null; try { payload = JSON.parse(out); } catch {}
      const groups = code === 0 ? parseAntigravityUsage(payload) : null;
      if (!groups) return latest?.quota?.antigravity ?? null;
      const snap = { observedAt: new Date(now()).toISOString(), source: "agy usage --json", status: groups.some((g) => g.primary?.status === "exhausted" || g.secondary?.status === "exhausted") ? "exhausted" : "allowed", plan: null, groups };
      await setQuota("antigravity", snap);
      return snap;
    })();
    return agyReading;
  }
  async function readGrokQuota({ force = false } = {}) {
    if (!force && now() - grokReadAt < 5 * 60e3 && latest?.quota?.grok) return latest.quota.grok;
    if (grokReading) return grokReading;
    grokReadAt = now();
    grokReading = (async () => {
      const bin = env.GROK_BIN ?? join(homedir(), ".local/bin/grok");
      const { code, out, err } = await runCli(bin, ["usage", "--json"]);
      grokReading = null;
      let payload = null; try { payload = JSON.parse(out); } catch {}
      const parsed = code === 0 ? parseGrokUsage(payload) : null;
      if (!parsed) {
        if (latest?.quota?.grok?.primary || latest?.quota?.grok?.secondary) return latest.quota.grok;
        const snap = { observedAt: new Date(now()).toISOString(), source: "grok usage --json", status: null, evidenceKind: "unavailable", note: grokQuotaNote(err), plan: null };
        await setQuota("grok", snap);
        return snap;
      }
      const snap = { observedAt: new Date(now()).toISOString(), source: "grok usage --json", status: (parsed.primary?.status === "exhausted" || parsed.secondary?.status === "exhausted") ? "exhausted" : "allowed", plan: parsed.plan ?? null, primary: parsed.primary, secondary: parsed.secondary };
      await setQuota("grok", snap);
      return snap;
    })();
    return grokReading;
  }

  // Local machine capacity (and a local LLM, if one is running).
  async function system() {
    let disk = null; try { const s = await statfs(homedir()); disk = { freeGb: Math.round((s.bavail * s.bsize) / 1e8) / 10, totalGb: Math.round((s.blocks * s.bsize) / 1e8) / 10 }; } catch {}
    let localLlm = { status: "unavailable", source: "ollama :11434 not reachable" };
    try { const r = await fetchImpl("http://127.0.0.1:11434/api/tags", { signal: AbortSignal.timeout(800) }); if (r.ok) { const j = await r.json(); localLlm = { status: "available", models: (j.models ?? []).map((m) => m.name).slice(0, 10), source: "ollama /api/tags" }; } } catch {}
    const cores = cpus().length;
    return { observedAt: new Date(now()).toISOString(), cpu: { cores, load1: Math.round(loadavg()[0] * 100) / 100, loadPerCore: Math.round((loadavg()[0] / cores) * 100) / 100 }, memory: { freePercent: Math.round((freemem() / totalmem()) * 100), totalGb: Math.round(totalmem() / 1e8) / 10 }, disk, uptimeH: Math.round(uptime() / 360) / 10, localLlm };
  }

  // History: totals per provider/surface over a window, plus planning-vs-execution and failures.
  async function history({ sinceMs = 24 * 3600e3 } = {}) {
    await ensure();
    const since = now() - sinceMs, out = { byProvider: {}, bySurface: {}, failedRuns: 0, runs: 0 };
    let text = ""; try { text = await readFile(ledgerFile, "utf8"); } catch {}
    for (const line of text.split("\n")) {
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (r.kind !== "usage" || Date.parse(r.observedAt) < since) continue;
      out.runs++; if (r.outcome === "failed") out.failedRuns++;
      for (const [key, map] of [[r.provider, out.byProvider], [r.surface, out.bySurface]]) {
        const a = (map[key] ??= { runs: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, notionalCents: 0, elapsedMs: 0, unmeasured: 0 });
        a.runs++; if (r.evidenceKind !== "measured") a.unmeasured++;
        a.inputTokens += r.tokens?.input ?? 0; a.cachedTokens += (r.tokens?.cachedInput ?? 0) + (r.tokens?.cacheWrite ?? 0); a.outputTokens += r.tokens?.output ?? 0;
        a.notionalCents += r.costKind === "notional-subscription" ? r.costCents ?? 0 : 0; a.elapsedMs += r.elapsedMs ?? 0;
      }
    }
    return out;
  }

  // ----- Step 6: policy, allocation, leases -----
  async function policy() { try { return { ...DEFAULT_POLICY, ...JSON.parse(await readFile(policyFile, "utf8")) }; } catch { return { ...DEFAULT_POLICY }; } }
  async function setPolicy(patch) {
    const cur = await policy(), next = { ...cur };
    for (const k of ["interactiveReservePercent", "developmentWeeklyMaxPercent", "overnightWeeklyMaxPercent", "localCpuLoadMax", "localMinFreeMemPercent"]) if (Number.isFinite(patch?.[k])) next[k] = Math.max(0, Math.min(100, patch[k]));
    if (patch?.maxConcurrent) for (const k of ["interactive", "development", "overnight"]) if (Number.isInteger(patch.maxConcurrent[k])) next.maxConcurrent = { ...next.maxConcurrent, [k]: Math.max(0, Math.min(8, patch.maxConcurrent[k])) };
    // Paid API stays off unless the owner sets both switches explicitly.
    if (["auto", "off"].includes(patch?.saver)) next.saver = patch.saver;
    if (Number.isFinite(patch?.chatContextTokens)) next.chatContextTokens = Math.max(100000, Math.min(1000000, Math.round(patch.chatContextTokens)));
    for (const k of ["pressurePercent", "hardPressurePercent"]) if (Number.isFinite(patch?.[k])) next[k] = Math.max(0, Math.min(100, patch[k]));
    if (Number.isFinite(patch?.togetherReservePercent)) next.togetherReservePercent = Math.max(0, Math.min(50, patch.togetherReservePercent));
    if (Number.isFinite(patch?.paceSlackPercent)) next.paceSlackPercent = Math.max(0, Math.min(50, patch.paceSlackPercent));
    if (typeof patch?.pacing === "boolean") next.pacing = patch.pacing;
    if (["auto", "default", "opus", "sonnet", "haiku"].includes(patch?.chatModel)) next.chatModel = patch.chatModel;
    if (["sonnet", "opus", "haiku", null].includes(patch?.togetherClaudeModel)) next.togetherClaudeModel = patch.togetherClaudeModel;
    if (["grok-4.7", "grok-4.7-build-fast", "grok-4.6", "grok-4.5", null].includes(patch?.togetherGrokModel)) next.togetherGrokModel = patch.togetherGrokModel;
    if (["minimal", "low", "medium", "high", null].includes(patch?.togetherGrokEffort)) next.togetherGrokEffort = patch.togetherGrokEffort;
    if (["gemini-helium-low", "gemini-4-hydrogen-low", "gemini-4-carbon-low", "gemini-4-neon-low", null].includes(patch?.togetherAntigravityModel)) next.togetherAntigravityModel = patch.togetherAntigravityModel;
    if (["low", "medium", "high", null].includes(patch?.togetherAntigravityEffort)) next.togetherAntigravityEffort = patch.togetherAntigravityEffort;
    const EFF = ["low", "medium", "high", "xhigh", "ultra", null];
    if (["auto", ...EFF].includes(patch?.codexEffort)) next.codexEffort = patch.codexEffort;
    if (EFF.includes(patch?.togetherCodexEffort)) next.togetherCodexEffort = patch.togetherCodexEffort;
    if (patch?.stageModels) for (const k of ["P", "R", "E"]) if (["sonnet", "opus", "haiku", null].includes(patch.stageModels[k])) next.stageModels = { ...next.stageModels, [k]: patch.stageModels[k] };
    if (patch?.stageCodexEffort) for (const k of ["P", "R", "E"]) if (EFF.includes(patch.stageCodexEffort[k])) next.stageCodexEffort = { ...next.stageCodexEffort, [k]: patch.stageCodexEffort[k] };
    if (patch?.backgroundHours) { const h = (v) => (Number.isInteger(v) && v >= 0 && v < 24 ? v : null), f = h(patch.backgroundHours.from), t = h(patch.backgroundHours.to); if (f != null && t != null) next.backgroundHours = { from: f, to: t }; }
    if (typeof patch?.allowPaidApi === "boolean") next.allowPaidApi = patch.allowPaidApi;
    if (Number.isFinite(patch?.apiCeilingCents)) next.apiCeilingCents = Math.max(0, patch.apiCeilingCents);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(policyFile, JSON.stringify(next, null, 1), { mode: 0o600 });
    return next;
  }
  const fresh = (snap) => snap && now() - Date.parse(snap.observedAt) < FRESH_MS && !(snap.primary?.resetsAt && Date.parse(snap.primary.resetsAt) < now());

  // Can work of this kind run on this provider right now? Interactive is only refused when the provider
  // itself says the window is exhausted; background kinds must leave the interactive reserve untouched.
  // Can work of this kind run on this provider right now? Interactive and Together are only refused when the
  // provider itself says the window is exhausted. Background kinds must leave both reserves (you + Together)
  // untouched, keep to the weekly pace, and respect the background hours. readyAt = when it should clear.
  const hourNow = () => new Date(now()).getHours();
  const inHours = (h) => h.from === h.to || (h.from < h.to ? hourNow() >= h.from && hourNow() < h.to : hourNow() >= h.from || hourNow() < h.to);
  const nextOpen = (h) => { const d = new Date(now()); d.setMinutes(0, 0, 0); for (let i = 0; i < 25 && !(h.from === h.to || (h.from < h.to ? d.getHours() >= h.from && d.getHours() < h.to : d.getHours() >= h.from || d.getHours() < h.to)); i++) d.setHours(d.getHours() + 1); return d.getTime(); };
  // Weekly pace: how much of the weekly window should be used by now if spread evenly (+ slack).
  function pace(q, p) {
    const w = q?.secondary; if (!w?.resetsAt || !w.windowMins) return null;
    const span = w.windowMins * 60e3, start = Date.parse(w.resetsAt) - span, f = Math.max(0, Math.min(1, (now() - start) / span));
    const budget = Math.min(100, Math.round(f * 100 + p.paceSlackPercent));
    // When the even pace catches up with what's used.
    const catchUp = w.usedPercent > budget ? start + ((w.usedPercent - p.paceSlackPercent) / 100) * span : null;
    return { budget, used: w.usedPercent, catchUp };
  }
  async function decide({ kind = "development", providers = ["claude", "codex"] } = {}) {
    await ensure();
    if (providers.includes("codex") && !fresh(latest.quota.codex)) await readCodexQuota({ force: true }).catch(() => null);
    const p = await policy(), sys = await system(), out = [];
    const background = !["interactive", "together"].includes(kind);
    const keep = p.interactiveReservePercent + p.togetherReservePercent;
    for (const provider of providers) {
      const q = latest.quota[provider], reasons = [], clears = [];
      const evidence = !q ? "unavailable" : fresh(q) ? "fresh" : "stale";
      const used5 = q?.primary?.usedPercent, usedW = q?.secondary?.usedPercent;
      const reset5 = q?.primary?.resetsAt ? Date.parse(q.primary.resetsAt) : null, resetW = q?.secondary?.resetsAt ? Date.parse(q.secondary.resetsAt) : null;
      if (q?.status === "rejected" || q?.limitReached) { reasons.push(`${provider} reports its limit is reached`); clears.push(reset5); }
      let pc = null;
      if (background) {
        const coverage = windowCoverage(q, now());
        if (!coverage.complete) { reasons.push(`${provider} allowance is incomplete: ${coverage.missing.join(', ')} usage is unknown or reset evidence is missing/expired; waiting for updated ${provider} quota evidence`); clears.push(now() + 2 * 60e3); }
        // A recent (≤2h) reading with lots of room is good enough; otherwise background work waits for evidence.
        const recentRoomy = coverage.complete && evidence === "stale" && now() - Date.parse(q.observedAt) < 2 * 3600e3 && used5 != null && used5 < 100 - keep - 30;
        if (evidence !== "fresh" && !recentRoomy) { reasons.push(`no fresh ${provider} allowance reading (${evidence}); waiting for updated ${provider} quota evidence`); clears.push(now() + 2 * 60e3); }
        if (used5 != null && used5 >= 100 - keep) { reasons.push(`5-hour window ${Math.round(used5)}% used; the last ${keep}% is kept for you (${p.interactiveReservePercent}%) and Together (${p.togetherReservePercent}%)`); clears.push(reset5); }
        const weeklyMax = kind === "overnight" ? p.overnightWeeklyMaxPercent : p.developmentWeeklyMaxPercent;
        if (usedW != null && usedW >= weeklyMax) { reasons.push(`weekly window ${Math.round(usedW)}% used (limit for ${kind}: ${weeklyMax}%)`); clears.push(resetW); }
        else if (p.pacing && (pc = pace(q, p)) && pc.used > pc.budget) { reasons.push(`ahead of the weekly pace (${Math.round(pc.used)}% used, ${pc.budget}% budgeted by now)`); clears.push(pc.catchUp); }
        if (!inHours(p.backgroundHours)) { reasons.push(`outside background hours (${p.backgroundHours.from}:00–${p.backgroundHours.to}:00)`); clears.push(nextOpen(p.backgroundHours)); }
        if (sys.cpu.loadPerCore > p.localCpuLoadMax) { reasons.push(`laptop CPU busy (${sys.cpu.loadPerCore} per core)`); clears.push(now() + 5 * 60e3); }
        if (sys.memory.freePercent < p.localMinFreeMemPercent) { reasons.push(`laptop memory low (${sys.memory.freePercent}% free)`); clears.push(now() + 5 * 60e3); }
      }
      const active = activeLeases(provider, kind), cap = p.maxConcurrent[kind] ?? (kind === "together" ? 2 : 1);
      if (active >= cap) { reasons.push(`${active} ${kind} run(s) already active on ${provider} (cap ${cap})`); clears.push(now() + 5 * 60e3); }
      const headroom = used5 == null ? null : Math.max(0, 100 - (background ? keep : 0) - used5);
      const known = clears.filter(Number.isFinite);
      const readyAt = reasons.length ? (known.length === clears.length && known.length ? new Date(Math.max(...known)).toISOString() : null) : null;
      out.push({ provider, allowed: reasons.length === 0, reasons, readyAt, evidence, windowCoverage:windowCoverage(q, now()), headroom, pace: pc ?? (background && p.pacing ? pace(q, p) : null), fiveHour: q?.primary ?? null, weekly: q?.secondary ?? null });
    }
    // Route to the allowed provider with the most headroom; unknown headroom ranks last. Never a paid API.
    out.sort((a, b) => (b.allowed - a.allowed) || ((b.headroom ?? -1) - (a.headroom ?? -1)));
    const soonest = out.map((o) => o.readyAt && Date.parse(o.readyAt)).filter(Boolean);
    return { kind, choice: out.find((x) => x.allowed)?.provider ?? null, readyAt: out.some((x) => x.allowed) ? null : soonest.length ? new Date(Math.min(...soonest)).toISOString() : null, options: out, paidApi: p.allowPaidApi && p.apiCeilingCents > 0 ? "allowed-by-owner" : "off" };
  }

  function activeLeases(provider, kind) {
    try { const d = lazyDb(); return d.prepare("SELECT COUNT(*) AS n FROM leases WHERE provider=? AND kind=? AND released_at IS NULL AND expires_at>?").get(provider, kind, now()).n; } catch { return 0; }
  }
  // Atomic: check-and-insert in one IMMEDIATE transaction so two dispatchers can't both take the last slot.
  async function acquire({ provider, kind = "development", ttlMs = 2 * 3600e3 } = {}) {
    await ensure();
    const cap = (await policy()).maxConcurrent[kind] ?? 1, d = lazyDb(), id = randomUUID();
    d.exec("BEGIN IMMEDIATE");
    try {
      // Crashed owners: a lease whose process is gone is released, not left to block forever.
      for (const r of d.prepare("SELECT id, owner_pid FROM leases WHERE released_at IS NULL").all()) { try { process.kill(r.owner_pid, 0); } catch (e) { if (e.code === "ESRCH") d.prepare("UPDATE leases SET released_at=? WHERE id=?").run(now(), r.id); } }
      const n = d.prepare("SELECT COUNT(*) AS n FROM leases WHERE provider=? AND kind=? AND released_at IS NULL AND expires_at>?").get(provider, kind, now()).n;
      if (n >= cap) { d.exec("ROLLBACK"); return null; }
      d.prepare("INSERT INTO leases (id, provider, kind, owner_pid, created_at, expires_at) VALUES (?,?,?,?,?,?)").run(id, provider, kind, process.pid, now(), now() + ttlMs);
      d.exec("COMMIT");
      return { id, release: () => { try { d.prepare("UPDATE leases SET released_at=? WHERE id=? AND released_at IS NULL").run(now(), id); } catch {} } };
    } catch (e) { try { d.exec("ROLLBACK"); } catch {} throw e; }
  }

  async function status({ refresh = false } = {}) {
    await ensure();
    await Promise.all([
      (refresh || !fresh(latest.quota.codex)) ? readCodexQuota({ force: refresh }).catch(() => null) : null,
      (refresh || !fresh(latest.quota.antigravity)) ? readAntigravityQuota({ force: refresh }).catch(() => null) : null,
      (refresh || !fresh(latest.quota.grok)) ? readGrokQuota({ force: refresh }).catch(() => null) : null,
    ]);
    const annotate = (q) => q && { ...q, freshness: fresh(q) ? "fresh" : "stale" };
    return {
      quota: {
        claude: annotate(latest.quota.claude) ?? { evidenceKind: "unavailable", note: "appears after the next Claude reply" },
        codex: annotate(latest.quota.codex) ?? { evidenceKind: "unavailable" },
        antigravity: annotate(latest.quota.antigravity) ?? { evidenceKind: "unavailable", note: "no reading yet" },
        grok: annotate(latest.quota.grok) ?? { evidenceKind: "unavailable", note: "no reading yet" },
      },
      pools: { codex: "Codex shares its allowance with ChatGPT plan-powered work (official pricing docs); ordinary ChatGPT chat mapping unverified", claude: "Claude Code chats, Together (Claude) and stages share one Claude plan" },
      system: await system(), today: await history(), policy: await policy(), saver: await savings(),
      decisions: { development: await decide({ kind: "development" }), overnight: await decide({ kind: "overnight" }) },
      queue: await (queueSource?.() ?? []),
    };
  }

  const json = (res, code, v) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" }); res.end(JSON.stringify(v)); };
  const handler = async (req, res, accessError) => {
    const url = new URL(req.url, "http://localhost"), p = url.pathname;
    if (!p.startsWith("/local/resources")) return false;
    const denied = accessError?.(req, env.TAILSCALE_OWNER ?? ""); if (denied) return json(res, 403, { error: denied }), true;
    try {
      if (p === "/local/resources" && req.method === "GET") json(res, 200, await status({ refresh: url.searchParams.get("refresh") === "1" }));
      else if (p === "/local/resources/usage" && req.method === "GET") json(res, 200, await usage({ sinceMs: Math.min(30, Math.max(1, Number(url.searchParams.get("days")) || 1)) * 86400e3 }));
      else if (p === "/local/resources/digest" && req.method === "GET") { const d = await digest({ days: Math.min(30, Math.max(1, Number(url.searchParams.get("days")) || 1)), session: url.searchParams.get("session") }); if (url.searchParams.get("format") === "text") { res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" }); res.end(d.text); } else json(res, 200, d); }
      else if (p === "/local/resources/rows" && req.method === "GET") json(res, 200, await rowsFor({ days: Math.min(30, Math.max(1, Number(url.searchParams.get("days")) || 1)), session: url.searchParams.get("session"), surface: url.searchParams.get("surface"), limit: Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50)) }));
      else if (p === "/local/resources/ask" && req.method === "POST") { let t = ""; for await (const c of req) t += c; const b = JSON.parse(t || "{}"); try { json(res, 200, await ask({ question: b.question, days: Math.min(30, Math.max(1, Number(b.days) || 1)), session: b.session ?? null })); } catch (e) { json(res, 502, { error: e.message }); } }
      else if (p === "/local/resources/queue" && req.method === "GET") json(res, 200, { queue: await (queueSource?.() ?? []) });
      else if (p === "/local/resources/decide" && req.method === "GET") json(res, 200, await decide({ kind: url.searchParams.get("kind") ?? "development" }));
      else if (p === "/local/resources/policy" && req.method === "POST") { let t = ""; for await (const c of req) t += c; json(res, 200, { policy: await setPolicy(JSON.parse(t || "{}")) }); }
      else json(res, 404, { error: "Not found." });
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); else res.end(); }
    return true;
  };
  // Strategy-engine contract (src/development-strategy.mjs allowanceFor): only what the providers reported.
  // available=false only on a fresh reading that says the window is exhausted; no reading → null (unknown).
  function allowances() {
    const out = {};
    for (const p of ["claude", "codex"]) {
      const q = latest?.quota?.[p];
      if (!q) { out[p] = { available: null, source: "not-exposed" }; continue; }
      const exhausted = q.status === "rejected" || !!q.limitReached || (q.primary?.usedPercent ?? 0) >= 100;
      out[p] = { available: fresh(q) ? exhausted ? false : windowCoverage(q, now()).complete ? true : null : null, resetAt: q.primary?.resetsAt ?? null, usedPercent: q.primary?.usedPercent ?? null, weeklyUsedPercent: q.secondary?.usedPercent ?? null, source: q.source + (fresh(q) ? "" : " (stale)") };
    }
    return out;
  }
  // ----- Automatic saver -----
  // Heavy work signals: building, fixing or long/structured requests keep the strongest model; everything else is light.
  const HEAVY = /\b(build|implement|refactor|debug|fix|rewrite|migrate|architect|design|finish|work (?:it|the plan)|code|test(?:s)?|deploy|security|review the|plan\.md|tasks? \d)/i;
  const QUICK = /^(?:ok(?:ay)?|thanks?|thank you|cool|nice|yes|no|done|hi|hey|go|continue|sounds good|got it)\b[\s.!?]*$/i;
  const sessionModels = new Map();
  function pressure(provider = "claude") {
    const q = latest?.quota?.[provider]; if (!q) return { worst: 0, five: 0, why: "" };
    const five = q.primary?.usedPercent ?? 0, week = q.secondary?.usedPercent ?? 0, why = [];
    if (five) why.push(`5h ${Math.round(five)}%`); if (week) why.push(`week ${Math.round(week)}%`);
    return { worst: Math.max(five, week), five, why: why.join(" · ") };
  }
  const MODEL = (m) => (!m || m === "default" ? null : m);
  // What to run a turn with. Never upgrades beyond the default; only lightens or caps context.
  // Surfaces: claude-chat, codex-chat, together (Claude), together-codex, stage (with stage + agent).
  async function costPlan({ surface = "claude-chat", prompt = "", sessionId = null, stage = null, agent = "claude" } = {}) {
    await ensure();
    const p = await policy(), text = String(prompt);
    // Together's model choices are explicit for that room, including when the saver is off.
    if (surface === "together" || String(surface).startsWith("together-")) {
      const plan = { model: null, effort: null, autocompact: null, reason: "together setting" };
      if (surface === "together") plan.model = MODEL(p.togetherClaudeModel);
      else if (surface === "together-codex") plan.effort = p.togetherCodexEffort ?? null;
      else if (surface === "together-grok") { plan.model = p.togetherGrokModel ?? null; plan.effort = p.togetherGrokEffort ?? null; }
      else if (surface === "together-antigravity") { plan.model = p.togetherAntigravityModel ?? null; plan.effort = p.togetherAntigravityEffort ?? null; }
      return plan;
    }
    const provider = surface.startsWith("codex") || (surface === "stage" && agent === "codex") ? "codex" : "claude";
    const pr = pressure(provider), forTogether = pr.five >= 100 - p.togetherReservePercent;
    if (p.saver === "off") return { model: null, effort: null, autocompact: null, reason: "saver off" };
    const plan = { model: null, effort: null, autocompact: surface === "claude-chat" ? p.chatContextTokens : null, reason: [] };
    const heavy = HEAVY.test(text) || text.length > 700, quick = QUICK.test(text.trim()) || (text.length < 60 && !heavy);
    if (surface === "claude-chat") {
      let prior = sessionId ? sessionModels.get(sessionId) : null;
      if (sessionId && !prior) {
        // After a restart, recover the session's model from the ledger so we don't rebuild its cache.
        try { for (const line of (await readFile(ledgerFile, "utf8")).split("\n").reverse()) { if (!line.includes(sessionId)) continue; const r = JSON.parse(line); if (r.sessionId === sessionId && r.model) { prior = /sonnet/.test(r.model) ? "sonnet" : /haiku/.test(r.model) ? "haiku" : "default"; sessionModels.set(sessionId, prior); break; } } } catch {}
      }
      if (p.chatModel !== "auto") { plan.model = MODEL(p.chatModel); plan.reason.push(`your setting: ${p.chatModel}`); }
      else if (prior) {
        // Keep a session on its model (switching rebuilds the whole cache) unless pressure is severe.
        plan.model = pr.worst >= p.hardPressurePercent || forTogether ? "sonnet" : MODEL(prior);
        if ((pr.worst >= p.hardPressurePercent || forTogether) && prior !== "sonnet") plan.reason.push(`limits ${pr.why}: switched to Sonnet`);
      } else if (!heavy || pr.worst >= p.pressurePercent) {
        plan.model = "sonnet";
        plan.reason.push(pr.worst >= p.pressurePercent ? `limits ${pr.why}: Sonnet for new chats` : "light request: Sonnet");
      }
      if (quick || forTogether) { plan.effort = "low"; plan.reason.push(forTogether ? `keeping ${p.togetherReservePercent}% for Together: low effort` : "short reply: low effort"); }
    } else if (surface === "codex-chat") {
      if (p.codexEffort !== "auto") { plan.effort = p.codexEffort; plan.reason.push(`your setting: ${p.codexEffort ?? "default"}`); }
      else if (quick || forTogether) { plan.effort = "low"; plan.reason.push(forTogether ? `keeping ${p.togetherReservePercent}% for Together: low effort` : "short reply: low effort"); }
      else if (!heavy) { plan.effort = "medium"; plan.reason.push("light request: medium effort"); }
      else if (pr.worst >= p.pressurePercent) { plan.effort = "high"; plan.reason.push(`limits ${pr.why}: high, not maximum effort`); }
    } else if (surface === "stage") { if (agent === "codex") plan.effort = p.stageCodexEffort?.[stage] ?? null; else plan.model = MODEL(p.stageModels?.[stage]); }
    plan.reason = plan.reason.join("; ") || "default";
    return plan;
  }

  // Where it went: per message (run), per conversation, per work item, per surface and model, and by hour.
  async function usage({ sinceMs = 24 * 3600e3, recent = 30 } = {}) {
    await ensure();
    const since = now() - sinceMs, conv = new Map(), work = new Map(), bySurface = {}, byModel = {}, rows = [];
    const hours = Array.from({ length: 24 }, (_, i) => ({ at: new Date(Math.floor(now() / 3600e3) * 3600e3 - (23 - i) * 3600e3).toISOString(), cents: 0 }));
    let text = ""; try { text = await readFile(ledgerFile, "utf8"); } catch {}
    const totals = { runs: 0, cents: 0, context: 0, output: 0, failed: 0 }, cum = new Map();
    for (const line of text.split("\n")) {
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (r.kind !== "usage") continue;
      // Older Claude rows stored the session's running total; turn them into this message's share.
      if (r.provider === "claude" && r.sessionId && r.costCents != null) {
        const c = r.sessionCostCents ?? r.costCents, prev = cum.get(r.sessionId);
        if (r.sessionCostCents == null && prev != null && c >= prev) r.costCents = Math.round((c - prev) * 100) / 100;
        cum.set(r.sessionId, c);
      }
      const at = Date.parse(r.observedAt); if (at < since) continue;
      const cents = weightOf(r), ctx = r.contextTokens ?? ((r.tokens?.input ?? 0) + (r.tokens?.cachedInput ?? 0) + (r.tokens?.cacheWrite ?? 0)), out = r.tokens?.output ?? 0;
      totals.runs++; totals.cents += cents; totals.context += ctx; totals.output += out; if (r.outcome === "failed") totals.failed++;
      const add = (m, k, extra) => { const a = m instanceof Map ? (m.get(k) ?? (m.set(k, { key: k, runs: 0, cents: 0, context: 0, ...extra }), m.get(k))) : (m[k] ??= { key: k, runs: 0, cents: 0, context: 0 }); a.runs++; a.cents += cents; a.context += ctx; a.lastAt = r.observedAt; return a; };
      add(bySurface, r.surface ?? "other"); add(byModel, r.model ?? (r.provider === "codex" ? "codex default" : "unknown"));
      if (r.objective || r.stage && r.surface === "development") add(work, r.objective ?? "development", { label: r.label ?? null, provider: r.provider }).stages = (work.get(r.objective ?? "development").stages ?? 0) + 1;
      else if (r.sessionId) { const c = add(conv, r.sessionId, { surface: r.surface, provider: r.provider, label: r.label ?? null, spark: [], output: 0 }); c.label ??= r.label ?? null; c.model = r.model ?? c.model; c.output += out; c.spark = [...c.spark, Math.round(cents * 100) / 100].slice(-16); c.peak = Math.max(c.peak ?? 0, cents); }
      const h = hours[23 - Math.floor((Math.floor(now() / 3600e3) * 3600e3 - Math.floor(at / 3600e3) * 3600e3) / 3600e3)]; if (h) h.cents += cents;
      rows.push({ at: r.observedAt, surface: r.surface, provider: r.provider, model: r.model, label: r.label ?? null, sessionId: r.sessionId ?? null, cents, estimated: r.costCents == null, context: ctx, output: out, plan: r.plan ?? null, outcome: r.outcome, stage: r.stage ?? null });
    }
    const top = (m, n = 8) => [...(m instanceof Map ? m.values() : Object.values(m))].sort((a, b) => b.cents - a.cents).slice(0, n).map((x) => ({ ...x, cents: Math.round(x.cents * 100) / 100 }));
    totals.cents = Math.round(totals.cents * 100) / 100;
    const liveNow = [...live.values()].filter((x) => now() - x.startedAt < 3 * 3600e3).map((x) => ({ ...x, elapsedMs: now() - x.startedAt }));
    return { at: new Date(now()).toISOString(), live: liveNow, since: new Date(since).toISOString(), totals, bySurface: top(bySurface), byModel: top(byModel), conversations: top(conv), work: top(work), byHour: hours.map((h) => ({ ...h, cents: Math.round(h.cents * 100) / 100 })), recent: rows.slice(-recent).reverse(), note: "Claude: notional list-price cents (subscription, not billed). Codex: estimated from tokens." };
  }
  // ── Digest: a compact, self-describing summary a small model can answer questions from ──────────────
  async function loadRows(sinceMs) {
    await ensure();
    let text = ""; try { text = await readFile(ledgerFile, "utf8"); } catch {}
    const since = now() - sinceMs, cum = new Map(), rows = [], started = new Set();
    for (const line of text.split("\n")) {
      let r; try { r = JSON.parse(line); } catch { continue; }
      if (r.kind !== "usage") continue;
      if (r.provider === "claude" && r.sessionId && r.costCents != null) { const c = r.sessionCostCents ?? r.costCents, prev = cum.get(r.sessionId); if (r.sessionCostCents == null && prev != null && c >= prev) r.costCents = Math.round((c - prev) * 100) / 100; cum.set(r.sessionId, c); }
      const first = r.provider === "claude" && r.sessionId && !started.has(r.sessionId); if (r.sessionId) started.add(r.sessionId);
      const at = Date.parse(r.observedAt); if (at < since) continue;
      const t = r.tokens ?? {}, ctx = r.contextTokens ?? ((t.input ?? 0) + (t.cachedInput ?? 0) + (t.cacheWrite ?? 0));
      rows.push({ id: r.id, at: r.observedAt, provider: r.provider, surface: r.surface, model: r.model ?? null, session: r.sessionId ?? r.objective ?? null, label: r.label ?? null, cents: Math.round(weightOf(r) * 100) / 100, estimated: r.costCents == null, context: ctx, output: t.output ?? 0, cacheHitPct: r.cacheHitPct ?? cacheHit(t), work: r.work ?? null, tools: r.activity?.tools ?? null, steps: r.activity?.steps ?? null, calls: r.activity?.calls ?? null, errors: r.activity?.toolErrors ?? 0, contextGrowth: r.activity?.firstContext && r.activity?.peakContext ? r.activity.peakContext - r.activity.firstContext : null, split: r.costSplit ?? splitOf(t, r.costCents), promptChars: r.promptChars ?? null, seconds: r.elapsedMs ? Math.round(r.elapsedMs / 1000) : null, outcome: r.outcome, stage: r.stage ?? null, plan: r.plan ?? null, ...(first && r.sessionCostCents == null ? { mayIncludeEarlierTurns: true } : {}) });
    }
    return rows;
  }
  const r2 = (n) => Math.round(n * 100) / 100, k = (n) => n >= 1e6 ? `${r2(n / 1e6)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n));
  const dollars = (c) => c >= 100 ? `$${r2(c / 100)}` : `${r2(c)}¢`;
  async function digest({ days = 1, session = null } = {}) {
    const rows = await loadRows(days * 86400e3), total = rows.reduce((a, x) => a + x.cents, 0) || 0.0001;
    const group = (list, keyOf) => { const m = new Map(); for (const x of list) { const key = keyOf(x); if (key == null) continue; const g = m.get(key) ?? m.set(key, { key, msgs: 0, cents: 0, context: 0, peak: 0, hits: [], tools: {}, errors: 0, split: { fresh: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, first: x.at, last: x.at, label: null, surface: x.surface, model: x.model, estimated: 0 }).get(key); g.label ??= x.label; g.msgs++; g.cents += x.cents; g.context += x.context; g.peak = Math.max(g.peak, x.cents); if (x.cacheHitPct != null) g.hits.push(x.cacheHitPct); g.errors += x.errors; g.last = x.at; g.model = x.model ?? g.model; if (x.estimated) g.estimated++; for (const [t, n] of Object.entries(x.tools ?? {})) g.tools[t] = (g.tools[t] ?? 0) + n; for (const [p, v] of Object.entries(x.split ?? {})) g.split[p] += v; } return [...m.values()].sort((a, b) => b.cents - a.cents); };
    const shape = (g) => ({ id: g.key, label: g.label, surface: g.surface, model: g.model, messages: g.msgs, cents: r2(g.cents), sharePct: Math.round(g.cents / total * 100), avgCents: r2(g.cents / g.msgs), biggestCents: r2(g.peak), avgContextRead: Math.round(g.context / g.msgs), cacheHitPct: g.hits.length ? Math.round(g.hits.reduce((a, b) => a + b, 0) / g.hits.length) : null, topTools: Object.entries(g.tools).sort((a, b) => b[1] - a[1]).slice(0, 4), toolErrors: g.errors, costSplit: Object.fromEntries(Object.entries(g.split).map(([p, v]) => [p, r2(v)])), costIsEstimated: g.estimated === g.msgs, firstAt: g.first, lastAt: g.last });
    const workloads = group(rows, (x) => x.session ?? `${x.surface}:${x.at.slice(0, 13)}`).slice(0, 10).map(shape);
    const bySurface = group(rows, (x) => x.surface ?? "other").map((g) => ({ surface: g.key, messages: g.msgs, cents: r2(g.cents), sharePct: Math.round(g.cents / total * 100) }));
    const byModel = group(rows, (x) => x.model ?? (x.provider === "codex" ? "codex default" : "unknown")).map((g) => ({ model: g.key, messages: g.msgs, cents: r2(g.cents), avgCents: r2(g.cents / g.msgs) }));
    const byWork = group(rows, (x) => x.work ?? "unknown").map((g) => ({ work: g.key, messages: g.msgs, cents: r2(g.cents), avgCents: r2(g.cents / g.msgs) }));
    const pickRows = session ? rows.filter((x) => x.session === session) : rows;
    const expensive = [...pickRows].sort((a, b) => b.cents - a.cents).slice(0, session ? 12 : 6);
    const cl = pressure("claude"), cx = pressure("codex"), p = await policy();
    const findings = [];
    const big = workloads[0]; if (big && big.sharePct >= 60 && rows.length > 2) findings.push({ tone: "warn", text: `One workload is ${big.sharePct}% of spend: "${big.label ?? big.id}" (${big.messages} messages, ${dollars(big.cents)}).` });
    for (const w of workloads.slice(0, 4)) if (w.messages >= 3 && w.avgContextRead > 400e3) findings.push({ tone: "warn", text: `"${w.label ?? w.id}" reads about ${k(w.avgContextRead)} tokens per message across its steps (${dollars(w.avgCents)} each). Long histories are re-read on every step; a fresh chat or a lower context cap cuts that.` });
    const spike = rows.find((x) => x.cents >= 4 * (total / Math.max(1, rows.length)) && x.cents > 200); if (spike) findings.push({ tone: "warn", text: `Biggest single message: ${dollars(spike.cents)} ("${spike.label ?? spike.id}", ${k(spike.context)} read${spike.steps ? `, ${spike.steps} steps` : ""})${spike.mayIncludeEarlierTurns ? " - first logged message of its session, so it may include earlier turns from before tracking began" : ""}.` });
    const lowHit = rows.filter((x) => x.cacheHitPct != null && x.cacheHitPct < 70 && x.context > 100e3); if (lowHit.length) findings.push({ tone: "info", text: `${lowHit.length} message(s) had under 70% cache reuse (cold start or changed context), which costs more per token.` });
    const est = rows.filter((x) => x.estimated).length; if (est) findings.push({ tone: "info", text: `${est} of ${rows.length} messages are token-estimated (Codex), not measured.` });
    const failed = rows.filter((x) => x.outcome === "failed").length; if (failed) findings.push({ tone: "warn", text: `${failed} message(s) failed; their tokens were still spent.` });
    if (cl.worst >= p.pressurePercent) findings.push({ tone: "warn", text: `Claude allowance is at ${cl.why}; the saver is lightening models.` });
    const result = {
      about: "Resource digest for Bossman's Desktop. Cents are API list-price equivalents; Claude and Codex run on subscriptions so none of this is billed. Codex costs are estimated from tokens. costSplit is an estimate by token type.",
      at: new Date(now()).toISOString(), window: { days, since: new Date(now() - days * 86400e3).toISOString() },
      totals: { messages: rows.length, cents: r2(total < 0.001 ? 0 : total), contextRead: rows.reduce((a, x) => a + x.context, 0), output: rows.reduce((a, x) => a + x.output, 0), failed },
      allowance: { claude: { fiveHourPct: cl.five, weeklyPct: cl.worst >= cl.five ? latest?.quota?.claude?.secondary?.usedPercent ?? null : null }, codex: { fiveHourPct: cx.five, weeklyPct: latest?.quota?.codex?.secondary?.usedPercent ?? null } },
      rules: { saver: p.saver, contextCap: p.chatContextTokens, pressureAt: p.pressurePercent, chatModel: p.chatModel, codexEffort: p.codexEffort },
      bySurface, byModel, byWork, workloads, expensiveMessages: expensive, findings,
      howToDrillDown: "GET /local/resources/rows?days=N&session=<workload id> returns every message of a workload; ?surface= and ?limit= filter.",
    };
    result.text = digestText(result);
    return result;
  }
  function digestText(d) {
    const L = [];
    L.push(`# Resource digest · last ${d.window.days}d`, `${d.totals.messages} messages · ${dollars(d.totals.cents)} API-equivalent (not billed) · ${k(d.totals.contextRead)} tokens read · ${d.totals.failed} failed`);
    L.push(`Allowance: Claude 5h ${d.allowance.claude.fiveHourPct}%${d.allowance.claude.weeklyPct != null ? ` · week ${d.allowance.claude.weeklyPct}%` : ""} · Codex 5h ${d.allowance.codex.fiveHourPct}%${d.allowance.codex.weeklyPct != null ? ` · week ${d.allowance.codex.weeklyPct}%` : ""}`);
    if (d.findings.length) L.push("", "## Findings", ...d.findings.map((f) => `- ${f.text}`));
    L.push("", "## By surface", ...d.bySurface.map((x) => `- ${x.surface}: ${dollars(x.cents)} (${x.sharePct}%) · ${x.messages} msgs`));
    L.push("", "## By model", ...d.byModel.map((x) => `- ${x.model}: ${dollars(x.cents)} · ${x.messages} msgs · avg ${dollars(x.avgCents)}`));
    L.push("", "## By kind of work", ...d.byWork.map((x) => `- ${x.work}: ${dollars(x.cents)} · ${x.messages} msgs · avg ${dollars(x.avgCents)}`));
    L.push("", "## Workloads (largest first)");
    for (const w of d.workloads) L.push(`- [${String(w.id).slice(0, 8)}] "${w.label ?? "untitled"}" · ${w.surface} · ${w.model ?? "default"} · ${dollars(w.cents)} (${w.sharePct}%) · ${w.messages} msgs, avg ${dollars(w.avgCents)}, biggest ${dollars(w.biggestCents)} · reads ${k(w.avgContextRead)}/msg · cache ${w.cacheHitPct ?? "?"}% · tools ${w.topTools.map(([n, c]) => `${n}×${c}`).join(" ") || "none"}${w.toolErrors ? ` · ${w.toolErrors} tool errors` : ""} · split ${Object.entries(w.costSplit).filter(([, v]) => v).map(([n, v]) => `${n} ${dollars(v)}`).join(", ") || "n/a"}`);
    L.push("", "## Most expensive messages");
    for (const x of d.expensiveMessages) L.push(`- ${x.at.slice(11, 16)}Z ${dollars(x.cents)} · "${x.label ?? "?"}" · ${x.surface} ${x.model ?? ""} · read ${k(x.context)} · out ${k(x.output)} · ${x.work ?? "?"} · steps ${x.steps ?? "?"} · cache ${x.cacheHitPct ?? "?"}%${x.estimated ? " · estimated" : ""}`);
    return L.join("\n");
  }
  async function rowsFor({ days = 1, session = null, surface = null, limit = 50 } = {}) {
    let rows = await loadRows(days * 86400e3);
    if (session) rows = rows.filter((x) => x.session === session || String(x.session ?? "").startsWith(session)); if (surface) rows = rows.filter((x) => x.surface === surface);
    return { count: rows.length, rows: rows.slice(-limit).reverse() };
  }
  // Ask a small model about the digest. The asker is injected (it owns the model binary) and is itself recorded as a cheap run.
  let asker = null;
  async function ask({ question, days = 1, session = null }) {
    const q = String(question ?? "").trim().slice(0, 600); if (!q) throw new Error("Ask a question first.");
    if (!asker) throw new Error("No model is connected to answer yet.");
    const d = await digest({ days, session }), detail = session ? (await rowsFor({ days, session, limit: 25 })).rows : null;
    const context = d.text + (detail ? `\n\n## Messages of the selected workload\n${JSON.stringify(detail.map(({ at, cents, label, context, output, work, tools, steps, cacheHitPct, split }) => ({ at: at.slice(11, 16), cents, label, context, output, work, tools, steps, cacheHitPct, split })))}` : "");
    return { answer: await asker({ question: q, context }), basedOn: { days, messages: d.totals.messages, session } };
  }
  const rememberSession = (sessionId, model) => { if (sessionId && !sessionModels.has(sessionId)) sessionModels.set(sessionId, model || "default"); };
  const savings = async () => {
    const p = await policy(), pr = pressure(), forTogether = pr.five >= 100 - p.togetherReservePercent;
    return { saver: p.saver, pressure: pr.worst, contextCap: p.chatContextTokens, together: p.togetherClaudeModel, stages: p.stageModels, togetherReserve: p.togetherReservePercent, mode: p.saver === "off" ? "off" : pr.worst >= p.hardPressurePercent || forTogether ? "strict" : pr.worst >= p.pressurePercent ? "saving" : "balanced" };
  };
  ensure().catch(() => {});
  // In-flight work (for the live view): started when a process launches, updated from its stream, cleared when its usage row lands.
  const liveStart = (id, meta) => { if (id) live.set(id, { id, startedAt: now(), calls: 0, context: 0, read: 0, output: 0, steps: 0, ...meta, label: label(meta?.label) }); };
  const liveTick = (id, patch) => {
    const x = live.get(id); if (!x) return;
    for (const [k, v] of Object.entries(patch)) {
      if (k === "context") { x.first ??= v; x.context = Math.max(x.context ?? 0, v); x.now = v; }
      else if (k === "tools") { x.tools ??= {}; for (const n of [].concat(v)) x.tools[n] = (x.tools[n] ?? 0) + 1; }
      else x[k] = (x[k] ?? 0) + v;
    }
  };
  const liveEnd = (id) => { setTimeout(() => live.delete(id), 1500).unref?.(); };
  singleton = { usage, digest, rowsFor, ask, setAsker: (fn) => { asker = fn; }, liveStart, liveTick, liveEnd, setQueueSource: (fn) => { queueSource = fn; }, costPlan, rememberSession, savings, allowances, record, claudeUsage, codexUsage, antigravityUsage, claudeRateLimit, readCodexQuota, readAntigravityQuota, readGrokQuota, system, history, policy, setPolicy, decide, acquire, status, handler, close: () => { try { db?.close(); } catch {} } };
  return singleton;
}
