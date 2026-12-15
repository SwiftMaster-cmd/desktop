// Antigravity (`agy`) inside the same chat screen as Claude and Codex. Runs
// `agy --output-format stream-json` on the laptop and turns its events into the
// same stream the chat UI already understands, so all three share one design and the kit.
// Owner-only (same boundary as /local/codexchat); the co-op guest wall runs before this in serve.mjs.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { codexAccessError } from "./codex-tools.mjs";
import { resources } from "./resources.mjs";
import { createAgentLaunches } from "./agent-launch.mjs";

const ID = /^[0-9a-f-]{36}$/i;
const MODES = {
  plan: { cliMode: "plan", coordMode: "read-only", skipPermissions: false },
  default: { cliMode: "auto", coordMode: "edit", skipPermissions: false },
  acceptEdits: { cliMode: "accept-edits", coordMode: "edit", skipPermissions: false },
  auto: { cliMode: "auto", coordMode: "edit", skipPermissions: false },
  bypassPermissions: { cliMode: "auto", coordMode: "edit", skipPermissions: true },
};
const MAX_PROMPT_CHARS = 100_000;

function formatModelLabel(model) {
  if (!model) return null;
  const s = String(model);
  if (/^gemini-4-neon/i.test(s)) return s.replace(/^gemini-4-neon-?/i, (m) => m.endsWith("-") ? "Neon · " : "Neon").replace(/xhigh$/i, "XHigh");
  if (/^gemini-4-carbon/i.test(s)) return s.replace(/^gemini-4-carbon-?/i, (m) => m.endsWith("-") ? "Carbon · " : "Carbon");
  if (/^gemini-4-hydrogen/i.test(s)) return s.replace(/^gemini-4-hydrogen-?/i, (m) => m.endsWith("-") ? "Hydrogen · " : "Hydrogen");
  return s;
}

// Antigravity tool step -> Claude-style tool call (name + input) so the work row, pond and step labels just work.
export function mapAntigravityTool(stepUpdate) {
  const info = stepUpdate?.tool_info ?? {};
  const rawName = String(stepUpdate?.tool_name ?? info.name ?? "").trim();
  if (!rawName) return null;
  const p = info.parameters && typeof info.parameters === "object" ? info.parameters : {};
  if (rawName === "run_command" || rawName === "send_command_input") {
    return { name: "Bash", input: { command: String(p.CommandLine ?? p.command ?? p.Input ?? "").slice(0, 4000), description: String(p.toolSummary ?? p.Description ?? "").slice(0, 200) } };
  }
  if (rawName === "view_file" || rawName === "read_file" || rawName === "view_file_outline" || rawName === "view_code_item") {
    return { name: "Read", input: { file_path: String(p.AbsolutePath ?? p.Path ?? p.File ?? p.file_path ?? "") } };
  }
  if (rawName === "replace_file_content" || rawName === "edit_file" || rawName === "sed_file") {
    return { name: "Edit", input: { file_path: String(p.TargetFile ?? p.Path ?? p.file_path ?? "") } };
  }
  if (rawName === "multi_replace_file_content") {
    return { name: "MultiEdit", input: { file_path: String(p.TargetFile ?? p.Path ?? p.file_path ?? "") } };
  }
  if (rawName === "write_to_file" || rawName === "write_file") {
    return { name: "Write", input: { file_path: String(p.TargetFile ?? p.Path ?? p.file_path ?? "") } };
  }
  if (rawName === "notebook_edit") {
    return { name: "NotebookEdit", input: { notebook_path: String(p.NotebookPath ?? p.Path ?? "") } };
  }
  if (rawName === "grep_search") {
    return { name: "Grep", input: { pattern: String(p.Query ?? p.pattern ?? ""), path: String(p.SearchPath ?? p.path ?? "") } };
  }
  if (rawName === "find_by_name" || rawName === "list_dir") {
    return { name: "Glob", input: { pattern: String(p.Pattern ?? p.DirectoryPath ?? p.SearchDirectory ?? "") } };
  }
  if (rawName === "search_web") {
    return { name: "WebSearch", input: { query: String(p.query ?? p.Query ?? "") } };
  }
  if (rawName === "read_url_content" || rawName === "open_browser_url" || rawName === "read_browser_page") {
    return { name: "WebFetch", input: { url: String(p.Url ?? p.url ?? "") } };
  }
  if (rawName === "update_steps") {
    const steps = Array.isArray(p.steps) ? p.steps : [];
    return { name: "TodoWrite", input: { todos: steps.map((x) => ({ content: String(x?.title ?? ""), status: x?.status === "done" ? "completed" : x?.status === "in_progress" ? "in_progress" : "pending" })) } };
  }
  if (rawName === "invoke_subagent" || rawName === "browser_subagent") {
    return { name: "Agent", input: { description: String(p.Role ?? p.TypeName ?? "subagent").slice(0, 120), prompt: String(p.Prompt ?? p.Task ?? "").slice(0, 400) } };
  }
  if (rawName === "call_mcp_tool") {
    return { name: `mcp__${p.ServerName ?? "mcp"}__${p.ToolName ?? "tool"}`, input: p.Arguments && typeof p.Arguments === "object" ? p.Arguments : {} };
  }
  return { name: rawName, input: p };
}

export function createAntigravityChatBridge(env, { replyFormat = "", agentLaunches, spawnProcess = spawn } = {}) {
  const bin = env.ANTIGRAVITY_BIN || env.AGY_BIN || join(homedir(), ".local/bin/agy");
  const dir = join(env.DATA_DIR, "antigravity-chat"), indexFile = join(dir, "sessions.json");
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

  async function run(req, res) {
    const input = await body(req);
    const prompt = String(input.prompt ?? "").trim();
    if (!prompt) return json(res, 400, { error: "Type a message first." });
    if (prompt.length > MAX_PROMPT_CHARS) return json(res, 413, { error: "Message is too large." });
    if (input.sessionId && !ID.test(input.sessionId)) return json(res, 400, { error: "Bad conversation id." });
    let sessionId = input.sessionId || null;
    if (sessionId && (bySession.has(sessionId) || startingSessions.has(sessionId))) return json(res, 409, { error: "Antigravity is still working on this conversation.", running: true });
    if (sessionId) startingSessions.add(sessionId);

    const requestedMode = Object.hasOwn(MODES, input.mode) ? input.mode : "auto";
    const modeSpec = MODES[requestedMode];
    let launch, proc;
    const runId = randomUUID(), started = Date.now();
    try {
      const known = sessionId ? (await readIndex()).find((s) => s.id === sessionId) : null;
      if (sessionId && !known) return json(res, 404, { error: "This Antigravity conversation wasn't started here." });
      const requestedCwd = known?.cwd || (await dirOrHome(input.cwd));
      launch = await launches.prepare({ provider: "antigravity", sessionId, known, prompt, cwd: requestedCwd, mode: modeSpec.coordMode, runId, isolate: input.isolate === true });

      const contextParts = [replyFormat, launch.instructions].filter(Boolean).join("\n\n");
      const fullPrompt = contextParts
        ? `<desktop_chat_instructions>\n${contextParts}\n</desktop_chat_instructions>\n\n${prompt}`
        : prompt;

      const args = ["--output-format", "stream-json", "--mode", modeSpec.cliMode];
      if (modeSpec.skipPermissions) args.push("--dangerously-skip-permissions");
      if (sessionId) args.push("--conversation", sessionId);
      if (input.model && /^[\w.\-]{1,80}$/.test(input.model)) args.push("--model", input.model);
      if (input.effort && /^(none|low|medium|high|xhigh|max)$/.test(input.effort)) args.push("--effort", input.effort);
      args.push(`--print=${fullPrompt}`);

      proc = spawnProcess(bin, args, { cwd: launch.workspace.cwd, env: launch.processEnv, stdio: ["ignore", "pipe", "pipe"] });
      if (proc.pid) launches.coordination.attachProcess(launch.task.id, proc.pid);
      runs.set(runId, proc);
      if (sessionId) bySession.set(sessionId, runId);
    } catch (e) {
      if (launch) launches.coordination.finish(launch.task.id, "failed", "Could not start the assistant process.");
      proc?.kill("SIGINT");
      throw e;
    } finally { if (sessionId) startingSessions.delete(sessionId); }

    const cwd = launch.workspace.cwd;
    resources()?.liveStart(runId, { surface: "antigravity-chat", provider: "antigravity", label: prompt, model: input.model ?? null, sessionId: sessionId ?? null });
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
    const send = (v) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(v) + "\n"); };
    send({ type: "local_run", runId, taskId: launch.task.id, cwd, sourceCwd: launch.workspace.sourceCwd, isolated: launch.workspace.isolated, mode: requestedMode, requestedMode, provider: "antigravity" });

    let buf = "", stderr = "", lastText = "", activeStepIndex = null, stepText = "", finalStepStreamed = "", lastToolError = "", savedFinal = false, failed = null, usage = null, modelName = input.model ?? null;
    const preToolTexts = [];
    const announced = new Set();
    const completedTools = new Set();
    const stripPreTool = (resp) => {
      let rest = String(resp ?? "").trim();
      for (const piece of preToolTexts) {
        const clean = piece.trim();
        if (!clean) continue;
        if (rest.startsWith(clean)) rest = rest.slice(clean.length).trimStart();
      }
      return rest.trim();
    };
    const save = (m) => { if (sessionId) appendLog(sessionId, [m]); };
    if (sessionId) {
      appendLog(sessionId, [{ role: "user", text: prompt }]);
      upsert({ id: sessionId, mode: requestedMode, updatedAt: new Date().toISOString() });
    }

    const handle = async (ev) => {
      if (ev.event === "init") {
        const cid = ev.conversation_id || ev.init?.conversation_id;
        if (ev.init?.model) modelName = ev.init.model;
        if (cid && ID.test(cid) && !sessionId) {
          sessionId = cid;
          bySession.set(sessionId, runId);
          launches.coordination.update(launch.task.id, { sessionId });
          const now = new Date().toISOString();
          await upsert({ id: sessionId, title: prompt.replace(/\s+/g, " ").slice(0, 60), cwd, mode: requestedMode, createdAt: now, updatedAt: now });
          appendLog(sessionId, [{ role: "user", text: prompt }]);
          send({ type: "system", subtype: "init", session_id: sessionId });
        }
      } else if (ev.event === "step_update" && ev.step_update) {
        const su = ev.step_update;
        if (su.conversation_id && ID.test(su.conversation_id) && !sessionId) {
          sessionId = su.conversation_id;
          bySession.set(sessionId, runId);
          launches.coordination.update(launch.task.id, { sessionId });
          const now = new Date().toISOString();
          await upsert({ id: sessionId, title: prompt.replace(/\s+/g, " ").slice(0, 60), cwd, mode: requestedMode, createdAt: now, updatedAt: now });
          appendLog(sessionId, [{ role: "user", text: prompt }]);
          send({ type: "system", subtype: "init", session_id: sessionId });
        }
        if (su.step_type === "agent_response") {
          if (activeStepIndex !== su.step_index) { activeStepIndex = su.step_index; stepText = ""; }
          if (typeof su.text_delta === "string" && su.text_delta) {
            stepText += su.text_delta;
            send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: su.text_delta } } });
          } else if (typeof su.text === "string" && su.text && !stepText) {
            stepText = su.text;
            send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: su.text } } });
          }
          if (su.usage) {
            const u = su.usage;
            resources()?.liveTick(runId, { context: (u.input_tokens ?? 0) + (u.cache_read_tokens ?? 0), read: (u.input_tokens ?? 0) + (u.cache_read_tokens ?? 0), output: u.output_tokens ?? 0, calls: 1 });
          }
          if (su.state === "DONE") {
            if (stepText.trim()) {
              lastText = stepText.trim();
              finalStepStreamed = stepText;
            }
            stepText = "";
            activeStepIndex = null;
          }
        } else if (su.step_type === "tool") {
          const tool = mapAntigravityTool(su);
          if (!tool) return;
          const toolId = `step-${su.step_index ?? announced.size}`;
          if (!announced.has(toolId)) {
            announced.add(toolId);
            const pre = (finalStepStreamed.trim() || stepText.trim());
            if (pre) {
              preToolTexts.push(pre);
              save({ role: "assistant", text: pre }); // keep mid-work conversational bubbles in history like Claude/Codex
            }
            finalStepStreamed = ""; // earlier step_update text was pre-tool narration, not the final reply
            stepText = "";
            activeStepIndex = null;
            resources()?.liveTick(runId, { steps: 1, tools: tool.name });
            send({ type: "assistant", message: { content: [{ type: "tool_use", id: toolId, name: tool.name, input: tool.input }] } });
            save({ role: "tool", name: tool.name, input: tool.input });
          } else if (tool.name === "TodoWrite") {
            send({ type: "assistant", message: { content: [{ type: "tool_use", id: `${toolId}-${Date.now()}`, name: tool.name, input: tool.input }] } });
          }
          if (["DONE", "ERROR", "FAILED", "CANCELLED"].includes(su.state) && !completedTools.has(toolId) && tool.name !== "TodoWrite") {
            completedTools.add(toolId);
            const outText = String(su.tool_info?.output ?? "");
            const bad = su.state === "ERROR" || su.state === "FAILED" || /Command exited with code [1-9]\d*|permission check failed/i.test(outText);
            if (bad) {
              resources()?.liveTick(runId, { errors: 1 });
              if (/permission check failed/i.test(outText)) lastToolError = "a command was denied by this chat's permission mode";
              else if (su.state === "ERROR" || su.state === "FAILED") lastToolError = outText.split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 140) || `${tool.name} failed`;
            }
            send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: toolId, is_error: bad }] } });
          }
        }
      } else if (ev.event === "result" && ev.result) {
        const r = ev.result;
        if (r.conversation_id && ID.test(r.conversation_id) && !sessionId) {
          sessionId = r.conversation_id;
          bySession.set(sessionId, runId);
          launches.coordination.update(launch.task.id, { sessionId });
          const now = new Date().toISOString();
          await upsert({ id: sessionId, title: prompt.replace(/\s+/g, " ").slice(0, 60), cwd, mode: requestedMode, createdAt: now, updatedAt: now });
          appendLog(sessionId, [{ role: "user", text: prompt }]);
          send({ type: "system", subtype: "init", session_id: sessionId });
        }
        if (r.usage) usage = r.usage;
        if (r.status && r.status !== "SUCCESS") {
          failed = r.error || `Antigravity stopped (${r.status}).`;
        } else if (r.error) {
          failed = String(r.error);
        }
        // Prefer the final streamed post-tool response; agy's result.response concatenates every earlier pre-tool step.
        const strippedResp = typeof r.response === "string" ? stripPreTool(r.response) : "";
        const finalResp = finalStepStreamed.trim() ? finalStepStreamed : strippedResp;
        if (finalResp && finalResp.trim()) {
          if (finalResp.trim() !== finalStepStreamed.trim()) {
            send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: finalResp } } });
          }
          lastText = finalResp.trim();
          finalStepStreamed = finalResp;
          if (!savedFinal) {
            savedFinal = true;
            save({ role: "assistant", text: finalResp });
          }
        } else if (!failed && preToolTexts.length) {
          lastText = "";
          failed = lastToolError
            ? `Antigravity stopped before replying (${lastToolError}).`
            : "Antigravity stopped before writing a final reply.";
        }
      } else if (ev.event === "error") {
        failed = ev.error?.message ?? ev.message ?? "Antigravity stopped with an error.";
      }
    };

    let events = Promise.resolve();
    proc.stdout.setEncoding?.("utf8");
    proc.stdout.on("data", (d) => {
      buf += d; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        events = events.then(() => handle(ev)).catch((e) => { failed = "Could not save conversation progress: " + e.message; });
      }
    });
    proc.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
    let settled = false;
    const finish = async (code, signal) => {
      if (settled) return;
      settled = true;
      if (buf.trim()) {
        try { const ev = JSON.parse(buf.trim()); events = events.then(() => handle(ev)).catch((e) => { failed = "Could not save conversation progress: " + e.message; }); } catch {}
      }
      await events;
      if (!failed && code && signal !== "SIGINT") {
        failed = stderr.trim().split("\n").filter((l) => l.trim()).slice(-3).join("\n") || "Antigravity stopped unexpectedly.";
      }
      if (!savedFinal && sessionId) {
        if (finalStepStreamed.trim()) {
          savedFinal = true;
          save({ role: "assistant", text: finalStepStreamed });
        } else if (failed) {
          savedFinal = true;
          save({ role: "assistant", text: `> **Note:** ${failed}` });
        }
      }
      resources()?.antigravityUsage?.(usage, {
        runId, surface: "antigravity-chat", sessionId, taskId: launch.task.id, label: prompt,
        model: modelName, plan: formatModelLabel(modelName), elapsedMs: Date.now() - started,
        outcome: failed || (code && signal !== "SIGINT") ? "failed" : signal ? "cancelled" : "completed",
      });
      resources()?.liveEnd?.(runId);
      runs.delete(runId);
      if (sessionId) {
        if (bySession.get(sessionId) === runId) bySession.delete(sessionId);
        await upsert({ id: sessionId, updatedAt: new Date().toISOString() });
      }
      if (failed) send({ type: "local_error", error: failed });
      launches.coordination.finish(launch.task.id, signal ? "cancelled" : failed || code ? "failed" : "completed", failed ? "" : lastText);
      send({
        type: "result",
        result: lastText,
        duration_ms: Date.now() - started,
        is_error: !!failed,
        usage: usage ? { input_tokens: usage.input_tokens ?? 0, cache_read_input_tokens: usage.cache_read_tokens ?? 0, output_tokens: usage.output_tokens ?? 0 } : undefined,
        local_plan: formatModelLabel(modelName),
      });
      res.end();
    };
    proc.on("close", (code, signal) => { finish(code, signal); });
    proc.on("error", (e) => {
      failed = e.code === "ENOENT" ? "Antigravity CLI (agy) isn't installed on this laptop." : e.message;
      if (!proc.pid) finish(1, null);
    });
  }

  const handler = async (req, res) => {
    const url = new URL(req.url, "http://localhost"), p = url.pathname;
    if (p !== "/local/antigravity" && !p.startsWith("/local/antigravity/")) return false;
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? "");
    if (denied) return json(res, 403, { error: denied }), true;
    try {
      if (p === "/local/antigravity" && req.method === "POST") await run(req, res);
      else if (p === "/local/antigravity/stop" && req.method === "POST") {
        const { runId, sessionId } = await body(req);
        runs.get(runId ?? bySession.get(sessionId))?.kill("SIGINT");
        json(res, 200, { ok: true });
      } else if (p === "/local/antigravity/sessions" && req.method === "GET") {
        const rows = await readIndex();
        json(res, 200, { sessions: rows.slice(0, 40).map((s) => ({ id: s.id, title: s.title || "Antigravity chat", cwd: s.cwd, updatedAt: s.updatedAt, running: bySession.has(s.id) })) });
      } else if (p === "/local/antigravity/history" && req.method === "GET") {
        const id = url.searchParams.get("id") ?? "";
        if (!ID.test(id)) return json(res, 400, { error: "Bad conversation id." }), true;
        const messages = await readLog(id), running = bySession.has(id);
        if (!running && messages.length && messages.at(-1).role !== "assistant") {
          messages.push({ role: "assistant", text: "> **Note:** This reply was cut off before Antigravity finished (the laptop service restarted). Send **Continue** to pick it up.\n\n```choices\n- Continue\n```" });
        }
        json(res, 200, { messages, running });
      } else if (p === "/local/antigravity/rename" && req.method === "POST") {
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
