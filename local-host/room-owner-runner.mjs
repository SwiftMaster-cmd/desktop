// Owner room turns use the same installed clients, launch policy and connections as normal chat.
// Only native session IDs are kept here. Private prompts, tool output and answers never enter the task ledger.
import { randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createAgentLaunches } from "./agent-launch.mjs";
import { sharedServiceInstructions } from "./agent-services.mjs";
import { grokGuardArgs, grokLaneText } from "./grok-lane.mjs";
import { resources } from "./resources.mjs";

const nativeId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(id);
const memberScope = (scope) => typeof scope === "string" && /^member:[a-z]{2,20}$/.test(scope);
const validScope = (scope) => scope === "owner" || /^(?:once|session):[A-Za-z0-9_-]{1,100}$/.test(scope) || memberScope(scope);
const sessionKey = (provider, room, audience, scope = "owner") => JSON.stringify([provider, room, audience, scope]);
const scopeFor = (ctx) => {
  if (ctx.sessionScope != null) {
    if (ctx.asker?.role !== "member" || !memberScope(ctx.sessionScope) || ctx.delegation != null || ctx.ownerOnly === true) throw new Error("A member room session needs its own scope.");
    return ctx.sessionScope;
  }
  if (ctx.delegation == null) return "owner";
  const grant = ctx.delegation;
  // This metadata is supplied by the permission broker, never by a chat message. Do not silently
  // fall back to an owner's native history if a grant receipt is incomplete or malformed.
  if (!grant || typeof grant !== "object" || grant.approvedBy !== "owner" || grant.scope !== "owner-tools" ||
    typeof grant.requester !== "string" || !grant.requester || !nativeId(grant.id) ||
    !["once", "session"].includes(grant.kind) || ctx.ownerOnly === true ||
    (grant.kind === "session" && !nativeId(grant.grantId))) throw new Error("A valid shared owner permission receipt is required.");
  return grant.kind === "session" ? `session:${grant.grantId}` : `once:${grant.id}`;
};
const toml = (s) => JSON.stringify(String(s)).replace(/[\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16));
const codexFormat = (format) => format.replace(/TodoWrite to-do list/g, "to-do list (your plan tool)") + "\n\nCodex in this chat: your FINAL message of every turn must follow the kit shape above: one short opening sentence, then exactly one fenced `view` block of kit calls (anything needed on its surface; kit.know(...) last only for optional extras), then a `choices` block when there are next steps. Never end a turn with plain prose only, even for short or progress answers (use kit.checks or kit.note). Progress updates between steps stay one short line.";

export function createRoomOwnerRunner({ run, home, claudeBin, codexBin, grokBin, timeoutMs, sessionsFile = null,
  dataDir = null, agentLaunches, replyFormat = "", codexReplyFormat = codexFormat(replyFormat), tracker = resources } = {}) {
  const launches = agentLaunches ?? (dataDir ? createAgentLaunches({ DATA_DIR: dataDir }) : null);
  const queues = new Map();
  let loaded, entries, writes = Promise.resolve();

  async function load() {
    if (!loaded) loaded = (async () => {
      let value;
      try { value = sessionsFile ? JSON.parse(await readFile(sessionsFile, "utf8")) : {}; }
      catch (e) { if (e.code !== "ENOENT") throw new Error("Room session metadata is unavailable; it was left intact."); value = {}; }
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Room session metadata needs repair; it was left intact.");
      entries = new Map();
      if (value.schema === 2 || value.schema === 3) {
        if (!Array.isArray(value.sessions)) throw new Error("Room session metadata needs repair; it was left intact.");
        for (const row of value.sessions) {
          if (!row || !["claude", "codex", "grok"].includes(row.provider) || typeof row.room !== "string" || !nativeId(row.id)) throw new Error("Room session metadata needs repair; it was left intact.");
          // Earlier owner sessions may contain private results. They must never become shared recall context.
          const audience = value.schema === 2 ? "owner" : row.audience;
          if (!["owner", "shared"].includes(audience)) throw new Error("Room session metadata needs repair; it was left intact.");
          const scope = value.schema === 2 ? "owner" : row.scope ?? "owner";
          if (!validScope(scope) || (scope !== "owner" && audience !== "shared")) throw new Error("Room session metadata needs repair; it was left intact.");
          const key = sessionKey(row.provider, row.room, audience, scope);
          if (entries.has(key) || [...entries.values()].some((r) => r.provider === row.provider && r.id === row.id)) throw new Error("Room session metadata reuses a native conversation; it was left intact.");
          entries.set(key, { ...row, audience, scope });
        }
      } else {
        // Legacy format was { roomName: claudeSessionId }. Migrate metadata only, without reading any history.
        for (const [room, id] of Object.entries(value)) {
          if (!nativeId(id)) throw new Error("Room session metadata needs repair; it was left intact.");
          // Older callers used the basename; the privacy-aware caller uses the full file path.
          // Only the two known legacy room layouts can be mapped without guessing or mixing rooms.
          const actualRoom = dataDir && room === "room" ? join(dataDir, "people-chat", "room.jsonl")
            : dataDir && /^(?:[0-9a-f]{12}|[0-9a-f-]{36})$/i.test(room) ? join(dataDir, "guests", room + ".jsonl") : room;
          if ([...entries.values()].some((r) => r.id === id)) throw new Error("Room session metadata reuses a native conversation; it was left intact.");
          entries.set(sessionKey("claude", actualRoom, "owner"), { provider: "claude", room: actualRoom, audience: "owner", scope: "owner", id });
        }
      }
    })();
    await loaded;
  }

  async function remember(provider, room, audience, scope, id) {
    if (!nativeId(id)) throw new Error("The assistant returned an invalid room session ID.");
    await load();
    const work = writes.then(async () => {
      const key = sessionKey(provider, room, audience, scope);
      if ([...entries.entries()].some(([otherKey, row]) => otherKey !== key && row.provider === provider && row.id === id)) throw new Error("The assistant reused another room conversation. This message was not replayed.");
      if (!entries.has(key) && entries.size >= 1000) throw new Error("Room session index is full; no history was deleted.");
      const next = new Map(entries);
      next.set(key, { provider, room, audience, scope, id, updatedAt: new Date().toISOString() });
      if (sessionsFile) {
        await mkdir(dirname(sessionsFile), { recursive: true, mode: 0o700 });
        const temp = sessionsFile + "." + randomUUID() + ".tmp";
        try {
          await writeFile(temp, JSON.stringify({ schema: 3, sessions: [...next.values()] }), { mode: 0o600 });
          await rename(temp, sessionsFile);
        } finally { await rm(temp, { force: true }).catch(() => {}); }
      }
      entries = next;
    });
    writes = work.catch(() => {});
    await work;
  }

  async function access() {
    if (!dataDir) return "workspace-write";
    const configured = await readFile(join(dataDir, "codex-chat", "access.json"), "utf8").then(JSON.parse).catch(() => null);
    // Match normal chat's Auto mode. Merely using a room never enables broader access.
    return configured?.schema === 1 && configured.autoFullAccess === true ? "danger-full-access" : "workspace-write";
  }

  async function execute(provider, ctx, input) {
    if (ctx.signal?.aborted) throw Object.assign(new Error("Owner room turn cancelled before starting."), { name: "AbortError" });
    await load();
    const room = String(ctx.room ?? "default"), audience = ctx.ownerOnly === true ? "owner" : "shared", scope = scopeFor(ctx);
    const prior = entries.get(sessionKey(provider, room, audience, scope));
    let sessionId = prior?.id ?? null, launch, failed = null, answer = "", usage = null, result = null;
    const runId = randomUUID(), started = Date.now(), mode = provider === "codex" ? await access() : "auto";
    const progress = async (status) => { try { await ctx.onProgress?.({ provider, status }); } catch {} };
    const track = tracker?.();
    const trackCall = async (method, ...args) => { try { await track?.[method]?.(...args); } catch {} };
    try {
      // The shared task registry is visible to independent agents: keep its title and summary generic.
      const requestedCwd = ctx.workdir || home;
      launch = await launches?.prepare({ provider, sessionId, prompt: `Owner ${provider} room request`, cwd: requestedCwd, mode, runId });
      const instructions = [provider === "codex" ? codexReplyFormat : replyFormat, launch?.instructions ?? sharedServiceInstructions()].filter(Boolean).join("\n\n");
      let args;
      if (provider === "claude") {
        if (!sessionId) { sessionId = randomUUID(); await remember(provider, room, audience, scope, sessionId); }
        if (launch) launches.coordination.update(launch.task.id, { sessionId });
        args = ["-p", "--permission-mode", "auto", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--append-system-prompt", instructions,
          prior ? "--resume" : "--session-id", sessionId];
      } else if (provider === "grok") {
        // Checker lane. Owner turns stay on auto, with vaults and the other person's Kalshi writes denied.
        // A member turn is a separate session, sandboxed in that member's own folder.
        if (!sessionId) { sessionId = randomUUID(); await remember(provider, room, audience, scope, sessionId); }
        if (launch) launches.coordination.update(launch.task.id, { sessionId });
        const extraDir = ctx.asker?.role === "member" && ctx.asker.workspace && ctx.asker.workspace !== ctx.workdir ? ctx.asker.workspace : null;
        const rules = [grokLaneText(ctx.asker, { delegation: ctx.delegation ?? null }), instructions].filter(Boolean).join("\n\n");
        args = ["-p", ...grokGuardArgs(ctx.asker, { home, workspace: extraDir }), ...(ctx.asker?.role === "member" ? ["--model", "grok-4.6", "--effort", "low"] : []), "--output-format", "stream-json", "--rules", rules, prior ? "--resume" : "--session-id", sessionId];
      } else {
        const common = ["--json", "--skip-git-repo-check", "-c", `sandbox_mode=${toml(mode)}`, "-c", 'approval_policy="never"', "-c", `developer_instructions=${toml(instructions)}`];
        args = sessionId ? ["exec", "resume", ...common, sessionId, "-"] : ["exec", ...common, "-"];
      }
      await progress("working");
      await trackCall("liveStart", runId, { surface: "people-owner", provider, label: "Owner room request", sessionId });
      let buffer = "", streamed = false, events = Promise.resolve(), eventError = null, grokSeg = "";
      const handle = async (event) => {
        if (provider === "codex") {
          if (event.type === "thread.started" && nativeId(event.thread_id)) {
            if (sessionId && sessionId !== event.thread_id) throw new Error("Codex returned a different room session; no request was replayed.");
            sessionId = event.thread_id;
            await remember(provider, room, audience, scope, sessionId);
            if (launch) launches.coordination.update(launch.task.id, { sessionId });
          } else if (event.type === "item.completed" && event.item?.type === "agent_message") answer = String(event.item.text ?? "");
          else if (event.type === "turn.completed") usage = event.usage ?? null;
          else if (event.type === "turn.failed" || event.type === "error") failed = "Codex could not complete this room turn. It may have started work; the message was not replayed.";
        } else {
          // Grok: a tool call ends a text segment; only the last segment is the answer (earlier ones are "I'll check..." narration).
          if (provider === "grok" && event.type === "assistant") { const t = (event.message?.content ?? []).filter((c) => c?.type === "text").map((c) => c.text).join(""); if (t && t !== grokSeg) grokSeg += t; }
          if (provider === "grok" && event.type === "tool_call") grokSeg = "";
          if (event.type === "result") {
            result = event;
            if (typeof event.result === "string") answer = provider === "grok" && grokSeg.trim().length >= 80 ? grokSeg.trim() : event.result;
            if (event.is_error) failed = (provider === "grok" ? "Grok" : "Claude") + " could not complete this room turn. It may have started work; the message was not replayed.";
          }
          if (event.type === "rate_limit_event") await trackCall("claudeRateLimit", event);
        }
      };
      const queueLine = (line) => {
        if (!line.trim()) return;
        let event; try { event = JSON.parse(line); } catch { return; }
        events = events.then(() => handle(event)).catch((e) => { eventError = e; });
      };
      const consume = (chunk) => {
        streamed = true; buffer += String(chunk);
        let end; while ((end = buffer.indexOf("\n")) >= 0) { queueLine(buffer.slice(0, end)); buffer = buffer.slice(end + 1); }
      };
      let output, runError;
      try {
        output = await run(provider === "claude" ? claudeBin : provider === "grok" ? grokBin : codexBin, args, {
          input, cwd: ctx.workdir || launch?.workspace.cwd || home, timeoutMs, env: launch?.processEnv ?? process.env, signal: ctx.signal,
          onStdout: consume,
          onSpawn: (proc) => { if (proc.pid && launch) launches.coordination.attachProcess(launch.task.id, proc.pid); },
        });
      } catch (e) { runError = e; }
      if (!streamed && output) consume(output);
      if (buffer.trim()) queueLine(buffer);
      await events;
      if (eventError) throw eventError;
      // Never retry a failed native session: an unsuccessful command may already have changed data.
      if (runError || ctx.signal?.aborted) {
        const cancelled = ctx.signal?.aborted || runError?.name === "AbortError";
        throw Object.assign(new Error(`${{ claude: "Claude", codex: "Codex", grok: "Grok" }[provider]} ${cancelled ? "was cancelled" : "stopped before confirming this room turn"}. It may have started work; the message was not replayed.`, { cause: runError }), cancelled ? { name: "AbortError" } : {});
      }
      if (failed) throw new Error(failed);
      if (!answer && output && !String(output).trim().startsWith("{")) answer = String(output); // injected/simple clients
      if (!answer.trim()) throw new Error("The assistant returned no final answer. This message was not replayed.");
      if (provider === "codex" && !sessionId) throw new Error("Codex did not identify its room session. This message was not replayed.");
      if (launch) launches.coordination.finish(launch.task.id, "completed", "Owner room turn completed.");
      await progress("done");
      return answer.trim();
    } catch (e) {
      failed = e;
      const cancelled = e.name === "AbortError" || ctx.signal?.aborted;
      if (launch) launches.coordination.finish(launch.task.id, cancelled ? "cancelled" : "failed", `Owner room turn ${cancelled ? "cancelled" : "failed"}; no automatic replay.`);
      await progress(cancelled ? "cancelled" : "failed");
      throw e;
    } finally {
      const info = { runId, surface: "people-owner", sessionId, taskId: launch?.task.id, label: "Owner room request", elapsedMs: Date.now() - started, outcome: failed ? "failed" : "completed" };
      if (provider === "codex") await trackCall("codexUsage", usage, info);
      else if (result) await trackCall("claudeUsage", result, info);
      if (result) try { await ctx.onResult?.(result); } catch {}
      await trackCall("liveEnd", runId);
    }
  }

  return async (provider, ctx, input) => {
    // A member's Grok turn is not the owner's runtime: own scope, own folder, checker lane only.
    const memberGrok = provider === "grok" && ctx.asker?.role === "member" && memberScope(ctx.sessionScope);
    if (ctx.asker?.role !== "owner" && !memberGrok) throw new Error("Only the owner can use the full room runtime.");
    if (!["claude", "codex", "grok"].includes(provider)) throw new Error("Choose a supported owner agent.");
    scopeFor(ctx);
    const key = JSON.stringify([provider, String(ctx.room ?? "default")]);
    const previous = queues.get(key) ?? Promise.resolve();
    const work = previous.catch(() => {}).then(() => execute(provider, ctx, input));
    queues.set(key, work);
    try { return await work; } finally { if (queues.get(key) === work) queues.delete(key); }
  };
}
