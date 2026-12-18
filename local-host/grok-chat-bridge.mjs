// Grok (Grok Build CLI, `grok`) inside the same chat screen as Claude, Antigravity and Codex.
// Runs `grok -p --output-format stream-json` on the laptop with the owner's own Grok login and turns its
// events into the stream the chat UI already understands (text deltas, tool rows, result).
// Owner-only (same boundary as /local/antigravity); the co-op guest wall runs before this in serve.mjs.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { codexAccessError } from "./codex-tools.mjs";
import { resources } from "./resources.mjs";
import { createAgentLaunches } from "./agent-launch.mjs";

const ID = /^[0-9a-f-]{36}$/i;
// Chat modes → Grok permission modes. Headless runs cannot answer prompts, so "ask" modes map to auto.
const MODES = {
  plan: { cliMode: "plan", coordMode: "read-only" },
  default: { cliMode: "auto", coordMode: "edit" },
  acceptEdits: { cliMode: "acceptEdits", coordMode: "edit" },
  auto: { cliMode: "auto", coordMode: "edit" },
  bypassPermissions: { cliMode: "bypassPermissions", coordMode: "edit" },
};
const MAX_PROMPT_CHARS = 100_000;

// Grok tool call ({ shellToolCall: { args, result } }) → Claude-style tool name + input for the work rows.
export function mapGrokTool(toolCall) {
  const [key] = Object.keys(toolCall ?? {}).filter((k) => /ToolCall$/.test(k));
  if (!key) return null;
  const a = toolCall[key]?.args && typeof toolCall[key].args === "object" ? toolCall[key].args : {};
  const kind = key.replace(/ToolCall$/, "").toLowerCase();
  const path = String(a.path ?? a.file_path ?? a.filePath ?? a.target_file ?? "");
  if (kind === "shell" || kind === "bash") return { name: "Bash", input: { command: String(a.command ?? "").slice(0, 4000), description: String(a.description ?? "").slice(0, 200) } };
  if (kind === "read" || kind === "readfile" || kind === "view") return { name: "Read", input: { file_path: path } };
  if (kind === "edit" || kind === "editfile" || kind === "strreplace" || kind === "multiedit") return { name: "Edit", input: { file_path: path } };
  if (kind === "write" || kind === "writefile" || kind === "create") return { name: "Write", input: { file_path: path } };
  if (kind === "grep" || kind === "search") return { name: "Grep", input: { pattern: String(a.pattern ?? a.query ?? ""), path } };
  if (kind === "glob" || kind === "ls" || kind === "listdir") return { name: "Glob", input: { pattern: String(a.pattern ?? a.path ?? "") } };
  if (kind === "websearch") return { name: "WebSearch", input: { query: String(a.query ?? "") } };
  if (kind === "webfetch") return { name: "WebFetch", input: { url: String(a.url ?? "") } };
  if (kind === "todowrite" || kind === "todo" || kind === "updatetodos") return { name: "TodoWrite", input: { todos: (Array.isArray(a.todos) ? a.todos : []).map((t) => ({ content: String(t?.content ?? t?.title ?? ""), status: ["completed", "in_progress", "pending"].includes(t?.status) ? t.status : "pending" })) } };
  if (kind === "task" || kind === "agent" || kind === "subagent") return { name: "Agent", input: { description: String(a.description ?? "subagent").slice(0, 120), prompt: String(a.prompt ?? "").slice(0, 400) } };
  return { name: key.replace(/ToolCall$/, ""), input: a };
}

export function createGrokChatBridge(env, { replyFormat = "", agentLaunches, spawnProcess = spawn } = {}) {
  const bin = env.GROK_BIN || join(homedir(), ".local/bin/grok");
  const dir = join(env.DATA_DIR, "grok-chat"), indexFile = join(dir, "sessions.json");
  const runs = new Map(), bySession = new Map(), startingSessions = new Set();
  const launches = agentLaunches ?? createAgentLaunches(env);
  const json = (res, status, v) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" }); res.end(JSON.stringify(v)); };
  const body = async (req) => { let t = ""; for await (const c of req) { t += c; if (t.length > 200000) throw Object.assign(new Error("Message is too large."), { status: 413 }); } try { return JSON.parse(t || "{}"); } catch { throw Object.assign(new Error("Send valid JSON."), { status: 400 }); } };

  let chain = Promise.resolve();
  const serial = (fn) => { const next = chain.then(fn, fn); chain = next.catch(() => {}); return next; };
  const readIndex = async () => { try { const v = JSON.parse(await readFile(indexFile, "utf8")); return Array.isArray(v) ? v : []; } catch { return []; } };
  const writeIndex = async (rows) => { await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(indexFile + ".tmp", JSON.stringify(rows.slice(0, 200), null, 1), { mode: 0o600 }); await rename(indexFile + ".tmp", indexFile); };
  const upsert = (entry) => serial(async () => { const rows = await readIndex(), cur = rows.find((r) => r.id === entry.id); await writeIndex([{ ...cur, ...entry }, ...rows.filter((r) => r.id !== entry.id)]); });
  const logFile = (id) => join(dir, id + ".json");
  const readLog = async (id) => { try { return JSON.parse(await readFile(logFile(id), "utf8")); } catch { return []; } };
  const appendLog = (id, msgs) => serial(async () => { const all = [...(await readLog(id)), ...msgs].slice(-600); await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(logFile(id), JSON.stringify(all), { mode: 0o600 }); });

  async function dirOrHome(p) {
    const home = homedir(), want = String(p ?? "").trim().replace(/^~(?=\/|$)/, home) || home;
    try { if ((await stat(want)).isDirectory()) return want; } catch {}
    return home;
  }

  async function run(req, res) {
    const input = await body(req);
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) return json(res, 400, { error: "Type a message first." });
    if (prompt.length > MAX_PROMPT_CHARS) return json(res, 413, { error: "Message is too large." });
    if (input.sessionId && !ID.test(input.sessionId)) return json(res, 400, { error: "Bad conversation id." });
    let sessionId = input.sessionId || null;
    if (sessionId && (bySession.has(sessionId) || startingSessions.has(sessionId))) return json(res, 409, { error: "Grok is still working on this conversation.", running: true });
    if (sessionId) startingSessions.add(sessionId);
    const requestedMode = Object.hasOwn(MODES, input.mode) ? input.mode : "auto", modeSpec = MODES[requestedMode];
    let launch, proc;
    const runId = randomUUID(), started = Date.now();
    try {
      const known = sessionId ? (await readIndex()).find((s) => s.id === sessionId) : null;
      if (sessionId && !known) return json(res, 404, { error: "This Grok conversation wasn't started here." });
      const requestedCwd = known?.cwd || (await dirOrHome(input.cwd));
      launch = await launches.prepare({ provider: "grok", sessionId, known, prompt, cwd: requestedCwd, mode: modeSpec.coordMode, runId, isolate: input.isolate === true });
      const rules = [replyFormat, launch.instructions].filter(Boolean).join("\n\n");
      const args = ["-p", "--output-format", "stream-json", "--permission-mode", modeSpec.cliMode, ...(rules ? ["--rules", rules] : []), ...(sessionId ? ["--resume", sessionId] : [])];
      if (input.model && /^[\w.\-]{1,80}$/.test(input.model)) args.push("--model", input.model);
      proc = spawnProcess(bin, args, { cwd: launch.workspace.cwd, env: launch.processEnv, stdio: ["pipe", "pipe", "pipe"] });
      proc.stdin?.on?.("error", () => {});
      proc.stdin?.end?.(prompt);
      if (proc.pid) launches.coordination.attachProcess(launch.task.id, proc.pid);
      runs.set(runId, proc);
      if (sessionId) bySession.set(sessionId, runId);
    } catch (e) {
      if (launch) launches.coordination.finish(launch.task.id, "failed", "Could not start the assistant process.");
      proc?.kill("SIGINT");
      throw e;
    } finally { if (sessionId) startingSessions.delete(sessionId); }

    const cwd = launch.workspace.cwd;
    resources()?.liveStart(runId, { surface: "grok-chat", provider: "grok", label: prompt, model: input.model ?? null, sessionId: sessionId ?? null });
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
    const send = (v) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(v) + "\n"); };
    send({ type: "local_run", runId, taskId: launch.task.id, cwd, sourceCwd: launch.workspace.sourceCwd, isolated: launch.workspace.isolated, mode: requestedMode, requestedMode, provider: "grok" });

    // Grok streams each text segment as small deltas, then repeats the whole segment once; a tool call ends a segment.
    let buf = "", stderr = "", seg = "", lastText = "", failed = null, usage = null, modelName = input.model ?? null, savedFinal = false;
    const save = (m) => { if (sessionId) appendLog(sessionId, [m]); };
    if (sessionId) { appendLog(sessionId, [{ role: "user", text: prompt }]); upsert({ id: sessionId, mode: requestedMode, updatedAt: new Date().toISOString() }); }

    const handle = async (ev) => {
      if (ev.type === "system" && ev.subtype === "init") {
        if (ev.model) modelName = ev.model;
        const cid = ev.session_id;
        if (cid && ID.test(cid) && !sessionId) {
          sessionId = cid; bySession.set(sessionId, runId);
          launches.coordination.update(launch.task.id, { sessionId });
          const now = new Date().toISOString();
          await upsert({ id: sessionId, title: prompt.replace(/\s+/g, " ").slice(0, 60), cwd, mode: requestedMode, createdAt: now, updatedAt: now });
          appendLog(sessionId, [{ role: "user", text: prompt }]);
          send({ type: "system", subtype: "init", session_id: sessionId });
        }
      } else if (ev.type === "assistant") {
        const t = (ev.message?.content ?? []).filter((c) => c?.type === "text").map((c) => c.text).join("");
        if (!t || t === seg) return; // the repeated whole segment
        seg += t;
        send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
      } else if (ev.type === "tool_call") {
        const tool = mapGrokTool(ev.tool_call), id = String(ev.call_id ?? randomUUID());
        if (!tool) return;
        if (ev.subtype === "started") {
          if (seg.trim()) save({ role: "assistant", text: seg.trim() });
          seg = "";
          resources()?.liveTick(runId, { steps: 1, tools: tool.name });
          send({ type: "assistant", message: { content: [{ type: "tool_use", id, name: tool.name, input: tool.input }] } });
          save({ role: "tool", name: tool.name, input: tool.input });
        } else if (ev.subtype === "completed") {
          const key = Object.keys(ev.tool_call ?? {}).find((k) => /ToolCall$/.test(k)), result = ev.tool_call?.[key]?.result ?? {};
          const bad = !!(result.error || result.failure || result.rejected || (result.success && Number(result.success.exitCode ?? 0) !== 0));
          if (bad) resources()?.liveTick(runId, { errors: 1 });
          send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: bad }] } });
        }
      } else if (ev.type === "result") {
        if (ev.usage) usage = ev.usage;
        if (ev.is_error) failed = String(ev.result || ev.error || "Grok stopped with an error.").slice(0, 400);
        lastText = seg.trim() || (typeof ev.result === "string" ? ev.result.trim() : "");
        if (lastText && !seg.trim()) send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: lastText } } });
        if (lastText && !savedFinal) { savedFinal = true; save({ role: "assistant", text: lastText }); }
      } else if (ev.type === "error") failed = String(ev.message ?? ev.error ?? "Grok stopped with an error.");
    };

    let events = Promise.resolve();
    const queue = (line) => { if (!line) return; let ev; try { ev = JSON.parse(line); } catch { return; } events = events.then(() => handle(ev)).catch((e) => { failed = "Could not save conversation progress: " + e.message; }); };
    proc.stdout.setEncoding?.("utf8");
    proc.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { queue(buf.slice(0, i).trim()); buf = buf.slice(i + 1); } });
    proc.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
    let settled = false;
    const finish = async (code, signal) => {
      if (settled) return; settled = true;
      queue(buf.trim()); buf = "";
      await events;
      if (!failed && code && signal !== "SIGINT") failed = stderr.trim().split("\n").filter((l) => l.trim()).slice(-3).join("\n") || "Grok stopped unexpectedly.";
      if (!savedFinal && sessionId) {
        if (seg.trim()) { savedFinal = true; lastText = seg.trim(); save({ role: "assistant", text: lastText }); }
        else if (failed) { savedFinal = true; save({ role: "assistant", text: `> **Note:** ${failed}` }); }
      }
      resources()?.liveEnd?.(runId);
      runs.delete(runId);
      if (sessionId) { if (bySession.get(sessionId) === runId) bySession.delete(sessionId); await upsert({ id: sessionId, updatedAt: new Date().toISOString() }); }
      if (failed) send({ type: "local_error", error: failed });
      launches.coordination.finish(launch.task.id, signal ? "cancelled" : failed || code ? "failed" : "completed", failed ? "" : lastText);
      send({ type: "result", result: lastText, duration_ms: Date.now() - started, is_error: !!failed,
        usage: usage ? { input_tokens: usage.inputTokens ?? 0, cache_read_input_tokens: usage.cacheReadTokens ?? 0, output_tokens: usage.outputTokens ?? 0 } : undefined,
        local_plan: modelName ? String(modelName).replace(/^grok-/i, "Grok ") : "Grok" });
      res.end();
    };
    proc.on("close", (code, signal) => { finish(code, signal); });
    proc.on("error", (e) => { failed = e.code === "ENOENT" ? "Grok CLI isn't installed on this laptop." : e.message; if (!proc.pid) finish(1, null); });
  }

  const handler = async (req, res) => {
    const url = new URL(req.url, "http://localhost"), p = url.pathname;
    if (p !== "/local/grok" && !p.startsWith("/local/grok/")) return false;
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? "");
    if (denied) return json(res, 403, { error: denied }), true;
    try {
      if (p === "/local/grok" && req.method === "POST") await run(req, res);
      else if (p === "/local/grok/stop" && req.method === "POST") {
        const { runId, sessionId } = await body(req);
        runs.get(runId ?? bySession.get(sessionId))?.kill("SIGINT");
        json(res, 200, { ok: true });
      } else if (p === "/local/grok/sessions" && req.method === "GET") {
        const rows = await readIndex();
        json(res, 200, { sessions: rows.slice(0, 40).map((s) => ({ id: s.id, title: s.title || "Grok chat", cwd: s.cwd, updatedAt: s.updatedAt, running: bySession.has(s.id) })) });
      } else if (p === "/local/grok/history" && req.method === "GET") {
        const id = url.searchParams.get("id") ?? "";
        if (!ID.test(id)) return json(res, 400, { error: "Bad conversation id." }), true;
        const messages = await readLog(id), running = bySession.has(id);
        if (!running && messages.length && messages.at(-1).role !== "assistant")
          messages.push({ role: "assistant", text: "> **Note:** This reply was cut off before Grok finished (the laptop service restarted). Send **Continue** to pick it up.\n\n```choices\n- Continue\n```" });
        json(res, 200, { messages, running });
      } else if (p === "/local/grok/rename" && req.method === "POST") {
        const { id, title } = await body(req), clean = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
        if (!ID.test(id ?? "") || !clean) return json(res, 400, { error: "Give it a name." }), true;
        if (!(await readIndex()).some((s) => s.id === id)) return json(res, 404, { error: "Conversation not found." }), true;
        await upsert({ id, title: clean, custom: true });
        json(res, 200, { ok: true, title: clean });
      } else json(res, 404, { error: "Not found." });
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); else res.end(); }
    return true;
  };
  handler.close = () => { for (const p of runs.values()) p.kill("SIGINT"); };
  handler.busy = () => runs.size + startingSessions.size;
  return handler;
}
