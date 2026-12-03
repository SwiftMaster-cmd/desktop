// Codex inside the same chat screen as Claude. Runs `codex exec --json` on the laptop and turns its
// events into the same stream the Claude chat already understands, so both share one design and the kit.
// Owner-only (same boundary as /local/codex); the co-op guest wall runs before this in serve.mjs.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { codexAccessError } from "./codex-tools.mjs";
import { resources } from "./resources.mjs";
import { createAgentLaunches } from './agent-launch.mjs';

const ID = /^[0-9a-f-]{36}$/i;
// Full access is explicit, or the owner enables it for Auto from the laptop terminal.
const SANDBOX = { plan: "read-only", default: "read-only", acceptEdits: "workspace-write", auto: "workspace-write", bypassPermissions: "danger-full-access" };
const toml = (s) => JSON.stringify(String(s)).replace(/[\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16));

export function createCodexChatBridge(env, { replyFormat = "", agentLaunches, spawnProcess = spawn } = {}) {
  const bin = env.CODEX_BIN || join(homedir(), ".local/bin/codex");
  const dir = join(env.DATA_DIR, "codex-chat"), indexFile = join(dir, "sessions.json");
  const runs = new Map(), bySession = new Map();
  const startingSessions = new Set();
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

  // Codex item → Claude-style tool call (name + input) so the work row, pond and step labels just work.
  const toolOf = (it) => {
    if (it.type === "command_execution") return { name: "Bash", input: { command: String(it.command ?? "").replace(/^\/bin\/(ba)?sh -lc '([\s\S]*)'$/, "$2").slice(0, 4000) } };
    if (it.type === "file_change") { const c = it.changes ?? []; return { name: c.length > 1 ? "MultiEdit" : "Edit", input: { file_path: c[0]?.path ?? "", files: c.map((x) => x.path) } }; }
    if (it.type === "mcp_tool_call") return { name: `mcp__${it.server ?? "mcp"}__${it.tool ?? "tool"}`, input: {} };
    if (it.type === "web_search") return { name: "WebSearch", input: { query: it.query ?? "" } };
    if (it.type === "todo_list") return { name: "TodoWrite", input: { todos: (it.items ?? []).map((x) => ({ content: x.text, status: x.completed ? "completed" : "pending" })) } };
    return null;
  };

  async function run(req, res) {
    const input = await body(req);
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) return json(res, 400, { error: "Type a message first." });
    if (input.sessionId && !ID.test(input.sessionId)) return json(res, 400, { error: 'Bad conversation id.' });
    let sessionId = input.sessionId || null;
    if (sessionId && (bySession.has(sessionId) || startingSessions.has(sessionId))) return json(res, 409, { error: "Codex is still working on this conversation.", running: true });
    if (sessionId) startingSessions.add(sessionId);
    let launch, proc, saver = null;
    const runId = randomUUID(), started = Date.now();
    let access = null;
    try { access = JSON.parse(await readFile(join(dir, 'access.json'), 'utf8')); } catch {}
    const requestedMode = Object.hasOwn(SANDBOX, input.mode) ? input.mode : 'default';
    const sandbox = requestedMode === 'auto' && access?.schema === 1 && access.autoFullAccess === true ? 'danger-full-access' : SANDBOX[requestedMode];
    const effectiveMode = sandbox === 'danger-full-access' ? 'bypassPermissions' : requestedMode;
    try {
    const known = sessionId ? (await readIndex()).find((s) => s.id === sessionId) : null;
    if (sessionId && !known) return json(res, 404, { error: "This Codex conversation wasn't started here." });
    const requestedCwd = known?.cwd || (await dirOrHome(input.cwd));
    launch = await launches.prepare({ provider: 'codex', sessionId, known, prompt, cwd: requestedCwd, mode: sandbox, runId, isolate: input.isolate === true });
    const common = ["--json", "--skip-git-repo-check", "-c", `sandbox_mode=${toml(sandbox)}`, "-c", `approval_policy="never"`, "-c", `developer_instructions=${toml(replyFormat + '\n\n' + launch.instructions)}`];
    if (input.model && /^[\w.\-]{1,60}$/.test(input.model)) common.push("-m", input.model);
    // Saver: reasoning effort per message (quick → low … heavy → your config) and a reserve kept for Together.
    saver = await resources()?.costPlan({ surface: "codex-chat", prompt, sessionId }).catch(() => null);
    if (saver?.effort) common.push("-c", `model_reasoning_effort=${toml(saver.effort)}`);
    const args = sessionId ? ["exec", "resume", ...common, sessionId, "-"] : ["exec", ...common, "-"];
    proc = spawnProcess(bin, args, { cwd: launch.workspace.cwd, env: launch.processEnv, stdio: ["pipe", "pipe", "pipe"] });
    if (proc.pid) launches.coordination.attachProcess(launch.task.id, proc.pid);
    runs.set(runId, proc); if (sessionId) bySession.set(sessionId, runId);
    } catch (e) {
      if (launch) launches.coordination.finish(launch.task.id, 'failed', 'Could not start the assistant process.');
      proc?.kill('SIGINT');
      throw e;
    } finally { if (sessionId) startingSessions.delete(sessionId); }
    const cwd = launch.workspace.cwd;
    proc.stdin.end(prompt);
    resources()?.liveStart(runId, { surface: "codex-chat", provider: "codex", label: prompt, model: saver?.effort ? `effort ${saver.effort}` : null, sessionId: sessionId ?? null });
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
    const send = (v) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(v) + "\n"); };
    send({ type: "local_run", runId, taskId: launch.task.id, cwd, sourceCwd: launch.workspace.sourceCwd, isolated: launch.workspace.isolated, mode: effectiveMode, requestedMode, effectiveSandbox: sandbox, provider: "codex" });
    let buf = "", stderr = "", lastText = "", texted = false, failed = null, usage = null;
    const announced = new Set();
    const save = (m) => { if (sessionId) appendLog(sessionId, [m]); };
    if (sessionId) { appendLog(sessionId, [{ role: "user", text: prompt }]); upsert({ id: sessionId, mode: sandbox, requestedMode, updatedAt: new Date().toISOString() }); }
    const handle = async (ev) => {
      if (ev.type === "thread.started" && ev.thread_id && !sessionId) {
        sessionId = ev.thread_id; bySession.set(sessionId, runId);
        launches.coordination.update(launch.task.id, { sessionId });
        const now = new Date().toISOString();
        await upsert({ id: sessionId, title: prompt.replace(/\s+/g, " ").slice(0, 60), cwd, mode: sandbox, requestedMode, createdAt: now, updatedAt: now });
        appendLog(sessionId, [{ role: "user", text: prompt }]);
        send({ type: "system", subtype: "init", session_id: sessionId });
      } else if (ev.type === "item.started" || ev.type === "item.completed") {
        const it = ev.item ?? {};
        if (it.type === "agent_message" && ev.type === "item.completed" && it.text) {
          const chunk = (texted ? "\n\n" : "") + it.text; texted = true; lastText = it.text;
          send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: chunk } } });
          save({ role: "assistant", text: it.text });
        } else {
          const tool = toolOf(it); if (!tool) return;
          if (!announced.has(it.id)) {
            announced.add(it.id); texted = false; resources()?.liveTick(runId, { steps: 1, tools: tool.name });
            send({ type: "assistant", message: { content: [{ type: "tool_use", id: it.id, name: tool.name, input: tool.input }] } });
            save({ role: "tool", name: tool.name, input: tool.input });
          } else if (it.type === "todo_list") {
            send({ type: "assistant", message: { content: [{ type: "tool_use", id: it.id + "-" + Date.now(), name: tool.name, input: tool.input }] } });
          }
          if (ev.type === "item.completed" && it.type !== "todo_list") {
            const bad = it.status === "failed" || (it.exit_code != null && it.exit_code !== 0);
            if (bad) resources()?.liveTick(runId, { errors: 1 });
            send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: it.id, is_error: bad }] } });
          }
        }
      } else if (ev.type === "turn.completed") { usage = ev.usage ?? null; if (usage) resources()?.liveTick(runId, { context: (usage.input_tokens ?? 0), read: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0, calls: 1 }); }
      else if (ev.type === "turn.failed" || ev.type === "error") failed = ev.error?.message ?? ev.message ?? "Codex stopped with an error.";
    };
    // Serialize event handling so a fast process cannot finish before thread creation is saved.
    let events = Promise.resolve();
    proc.stdout.setEncoding?.('utf8');
    proc.stdout.on("data", (d) => {
      buf += d; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        events = events.then(() => handle(ev)).catch(e => { failed = 'Could not save conversation progress: ' + e.message; });
      }
    });
    proc.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
    proc.on("close", async (code, signal) => {
      await events;
      resources()?.codexUsage(usage, { runId, surface: "codex-chat", sessionId, taskId: launch.task.id, label: prompt, plan: saver?.effort ? `effort ${saver.effort}` : null, elapsedMs: Date.now() - started, outcome: failed || (code && signal !== "SIGINT") ? "failed" : signal ? "cancelled" : "completed" });
      runs.delete(runId); if (sessionId) { if (bySession.get(sessionId) === runId) bySession.delete(sessionId); await upsert({ id: sessionId, updatedAt: new Date().toISOString() }); }
      if (!failed && code && signal !== "SIGINT") failed = stderr.trim().split("\n").filter((l) => !/Reading additional input/.test(l)).slice(-3).join("\n") || "Codex stopped unexpectedly.";
      if (failed) send({ type: "local_error", error: failed });
      launches.coordination.finish(launch.task.id, signal ? 'cancelled' : failed || code ? 'failed' : 'completed', failed ? '' : lastText);
      send({ type: "result", result: lastText, duration_ms: Date.now() - started, is_error: !!failed, usage: usage ? { input_tokens: usage.input_tokens, cache_read_input_tokens: usage.cached_input_tokens, output_tokens: usage.output_tokens } : undefined, local_plan: saver?.effort ? `effort ${saver.effort}` : null });
      res.end();
    });
    proc.on("error", (e) => { failed = e.code === "ENOENT" ? "Codex isn't installed on this laptop." : e.message; });
  }

  const handler = async (req, res) => {
    const url = new URL(req.url, "http://localhost"), p = url.pathname;
    if (p !== "/local/codexchat" && !p.startsWith("/local/codexchat/")) return false;
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? "");
    if (denied) return json(res, 403, { error: denied }), true;
    try {
      if (p === "/local/codexchat" && req.method === "POST") await run(req, res);
      else if (p === "/local/codexchat/stop" && req.method === "POST") {
        const { runId, sessionId } = await body(req);
        runs.get(runId ?? bySession.get(sessionId))?.kill("SIGINT");
        json(res, 200, { ok: true });
      } else if (p === "/local/codexchat/sessions" && req.method === "GET") {
        const rows = await readIndex();
        json(res, 200, { sessions: rows.slice(0, 40).map((s) => ({ id: s.id, title: s.title || "Codex chat", cwd: s.cwd, updatedAt: s.updatedAt, running: bySession.has(s.id) })) });
      } else if (p === "/local/codexchat/history" && req.method === "GET") {
        const id = url.searchParams.get("id") ?? "";
        if (!ID.test(id)) return json(res, 400, { error: "Bad conversation id." }), true;
        const messages = await readLog(id), running = bySession.has(id);
        // The last turn has no reply and nothing is running: it was cut off (e.g. the service restarted).
        if (!running && messages.length && messages.at(-1).role !== "assistant") messages.push({ role: "assistant", text: "> **Note:** This reply was cut off before Codex finished (the laptop service restarted). Send **Continue** to pick it up.\n\n```choices\n- Continue\n```" });
        json(res, 200, { messages, running });
      } else if (p === "/local/codexchat/rename" && req.method === "POST") {
        const { id, title } = await body(req), clean = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
        if (!ID.test(id ?? "") || !clean) return json(res, 400, { error: "Give it a name." }), true;
        if (!(await readIndex()).some((s) => s.id === id)) return json(res, 404, { error: "Conversation not found." }), true;
        await upsert({ id, title: clean, custom: true }); json(res, 200, { ok: true, title: clean });
      } else json(res, 404, { error: "Not found." });
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); else res.end(); }
    return true;
  };
  handler.close = () => { for (const p of runs.values()) p.kill("SIGINT"); };
  return handler;
}
