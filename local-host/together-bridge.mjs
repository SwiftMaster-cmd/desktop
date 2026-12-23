// "Together": you, Claude, Grok, Antigravity and Codex in one planning conversation.
// Speaks the Claude chat's stream format on top of Codex's PlanningRoom (discussion only, no tools).
// Owner-only (same boundary as /local/codex); the co-op guest wall runs before this in serve.mjs.
import { randomUUID } from "node:crypto";
import { PlanningRoom } from "./planning-room.mjs";
import { codexAccessError } from "./codex-tools.mjs";
import { promoteRoom } from "./together-promote.mjs";
import { createTogetherHandoffs } from "./together-handoff.mjs";
import { parseHandoffIntent } from "./together-intent.mjs";
import {createDevelopmentFeedback} from './development-loop.mjs';

const ID = /^[0-9a-f-]{36}$/i;
const NAMES = { codex: "Codex", claude: "Claude", grok: "Grok", antigravity: "Antigravity", development: "Development" };
const CHOICES = "\n\n```choices\n- Another round\n- Send to Development\n- Send, integrate and push\n```";
// Owner's roles (2026-12-22): Grok talks it through and challenges; the owner decides; Claude builds.
// When the owner has decided, Grok ends its reply with [[build]] and the plan goes to Claude silently.
export const BUILD_MARK = /\n?[ \t]*\[\[build\]\][ \t]*$/i;
export const clean = (t) => String(t ?? "").replace(BUILD_MARK, "").trimEnd();
const live = (round) => round && ["queued", "running"].includes(round.status);

// A normal message runs the flow. "@name …" asks just that voice. "Another round" runs the flow again without a new message.
export function parseTarget(prompt) {
  const text = String(prompt ?? "").trim();
  if (/^another round\.?$/i.test(text)) return { target: "flow", prompt: "" };
  const m = /^@(codex|claude|grok|antigravity)\b[\s,:]*/i.exec(text);
  return m ? { target: m[1].toLowerCase(), prompt: text.slice(m[0].length).trim() || text } : { target: "flow", prompt: text };
}

export function createTogetherBridge(env, { room = new PlanningRoom(env), repoPath = null, handoffOptions = {} } = {}) {
  let engine = null, handoffs = null, feedback = null;
  const json = (res, status, v) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" }); res.end(JSON.stringify(v)); };
  const body = async (req) => {
    const chunks=[];let bytes=0;
    for await(const c of req){const chunk=Buffer.from(c);bytes+=chunk.length;if(bytes>120000)throw Object.assign(new Error("Message is too large."),{status:413});chunks.push(chunk);}
    let value;try{value=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');}catch{throw Object.assign(new Error("Send valid JSON."),{status:400});}
    if(!value||typeof value!=='object'||Array.isArray(value))throw Object.assign(new Error("Send a JSON object."),{status:400});return value;
  };
  const header = (speaker, first) => `${first ? "" : "\n\n"}#### ${NAMES[speaker]}\n\n`;

  // Saved rooms → the chat's history format: your lines as user messages, each reply under its speaker's name.
  function historyOf(r) {
    const out = [];
    let block = null;
    for (const m of r.messages) {
      if (m.author === "you") { if (block) out.push(block); block = null; out.push({ role: "user", text: m.text }); continue; }
      const piece = header(m.author, !block) + (m.author === "grok" ? clean(m.text) : m.text);
      block = block ? { ...block, text: block.text + piece } : { role: "assistant", text: piece };
    }
    if (block) out.push(block);
    const last = r.rounds.at(-1);
    if (last && !live(last)) {
      const failed = r.messages.at(-1)?.author === 'development' ? [] : last.steps.filter((s) => ["failed", "uncertain", "deferred", "stopped"].includes(s.status)).map((s) => `${NAMES[s.speaker]}: ${s.error || (s.status === "stopped" ? "stopped." : "didn't get to reply.")}`);
      const note = failed.length ? `\n\n> **Note:** ${failed.join(" ")}` : "";
      if (out.at(-1)?.role === "assistant") out.at(-1).text += note + CHOICES;
      else if (note) out.push({ role: "assistant", text: note.trim() + CHOICES });
    }
    return out;
  }

  async function run(req, res) {
    const input = await body(req);
    const intent = parseHandoffIntent(input.prompt);
    if (intent) return handoffCommand(input, intent, res);
    const { target, prompt } = parseTarget(input.prompt);
    if (input.sessionId && !ID.test(input.sessionId)) return json(res, 400, { error: "Bad conversation id." });
    let r = input.sessionId ? await room.get(input.sessionId) : await room.create();
    // An empty follow-up waits. A real message cuts off whoever is speaking and starts the flow over.
    if (live(r.rounds.at(-1)) && !prompt) return json(res, 409, { error: "Someone is still replying. Send a message to cut in.", running: true });
    if (live(r.rounds.at(-1)) && prompt) { await room.interrupt(r.id); r = await room.get(r.id); }
    const requestId = randomUUID(), started = Date.now();
    // Subscribe before submitting so no reply text is missed.
    const sent = {}; let speaking = null, any = false, done = false, finalRoom = null, planSent = false;
    res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
    const send = (v) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(v) + "\n"); };
    const text = (t) => send({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } });
    // Responders work at the same time: keep each one's latest text and send the whole set, one section per speaker.
    const order = [];
    const speak = (speaker, full) => {
      if (!order.includes(speaker)) order.push(speaker);
      if (sent[speaker] === full) return;
      sent[speaker] = full; any = true;
      send({ type: "together_voices", text: order.map((s, i) => header(s, i === 0) + clean(sent[s] ?? "")).join("") });
    };
    let finish;
    const ended = new Promise((resolve) => { finish = () => { if (done) return; done = true; resolve(); }; });
    const onEvent = (ev) => {
      if (ev.roomId !== r.id || done) return;
      if (ev.type === "delta" && ev.live?.roundId === requestId && ev.live.speaker) speak(ev.live.speaker, ev.live.text ?? "");
      if (ev.type === "activity") send({ type: "together_activity", speaker: ev.speaker, label: ev.label });
      if (ev.type === "snapshot") {
        const round = ev.room.rounds.find((x) => x.id === requestId);
        if (ev.room.planDir && !planSent) { planSent = true; send({ type: "together_plan", path: ev.room.planDir + "/PLAN.md" }); }
        if (round) send({ type: "together_steps", steps: round.steps.map(({ speaker, status }) => ({ speaker, status })) });
        // A finished reply is saved as a message: make sure all of it went out, even if no delta carried the end.
        for (const m of ev.room.messages) if (m.roundId === requestId && m.author !== "you") speak(m.author, m.text);
        if (round && !live(round)) { finalRoom = ev.room; finish(); }
      }
      if (ev.type === "error") { send({ type: "local_error", error: ev.message }); finish(); }
    };
    room.on("event", onEvent);
    send({ type: "local_run", runId: requestId, provider: "together" });
    send({ type: "system", subtype: "init", session_id: r.id });
    try {
      r = await room.submit({ roomId: r.id, requestId, expectedVersion: r.version, prompt, target: target === "flow" ? "grok" : target });
      const first = r.rounds.find((x) => x.id === requestId);
      if (first && !done) send({ type: "together_steps", steps: first.steps.map(({ speaker, status }) => ({ speaker, status })) });
      await ended;
    } catch (e) {
      send({ type: "local_error", error: e.message });
    } finally {
      done = true; room.off("event", onEvent);
    }
    const round = finalRoom?.rounds.find((x) => x.id === requestId);
    const failed = round ? round.steps.filter((s) => s.status === "failed").map((s) => `${NAMES[s.speaker]}: ${s.error}`) : [];
    if (failed.length) text(`${any ? "\n\n" : ""}> **Note:** ${failed.join(" ")}`);
    const ready = finalRoom?.messages.find((m) => m.roundId === requestId && m.author === "grok" && BUILD_MARK.test(m.text));
    if (ready) { const note = await buildSilently(finalRoom, requestId); if (note) text(`\n\n> ${note}`); }
    else if (round) text(CHOICES);
    send({ type: "result", result: "", duration_ms: Date.now() - started, is_error: !round || round.status === "failed" });
    res.end();
  }

  // Grok marked the plan ready: queue it for Claude without a fake owner message. The owner said this is how the room works.
  async function buildSilently(r, roundId) {
    if (!handoffs) return "Grok marked it ready, but the development queue isn't available on this laptop.";
    try {
      const result = await handoffs.enqueue({ room: r, requestId: randomUUID(), requestedAgent: "claude" });
      const ok = (result.objectiveIds ?? []).length > 0, reply = ok ? "Sent to Claude to build." : "Grok marked it ready, but the plan has no open tasks yet.";
      await room.transaction((data) => { const x = room.find(data, r.id); x.messages.push({ id: randomUUID(), roundId, author: "development", text: reply, createdAt: new Date().toISOString(), auto: true }); x.version++; x.updatedAt = new Date().toISOString(); }).catch(() => {});
      return reply;
    } catch (e) { return "Grok marked it ready, but sending failed: " + e.message; }
  }

  async function handoffCommand(input, intent, res) {
    if (!ID.test(input.sessionId ?? '')) return json(res, 400, { error: 'Choose the Together plan to send to Development.' });
    if (input.requestId !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/.test(input.requestId)) return json(res, 400, { error: 'Supply a valid handoff request ID.' });
    if (!handoffs) return json(res, 503, { error: "The development queue isn't available on this laptop." });
    const requestId = input.requestId ?? randomUUID(), started = Date.now();
    const result = await handoffs.enqueue({ room: await room.get(input.sessionId), requestId, requestedAgent: intent.agent, ...(intent.release?{release:intent.release}:{}) });
    const jobs = result.handoffs ?? [];
    const accepted = (result.objectiveIds ?? []).map(id => jobs.findLast(job => job.objectiveId === id)).filter(Boolean);
    if (!accepted.length) throw Object.assign(new Error('No Development tasks were queued. Review the open plan tasks.'), { status: 409 });
    const states = [...new Set(accepted.map(job => `${NAMES[job.agent] ?? 'Agent'} ${job.status}`))].join('; ');
    const reply = `Development received the plan. ${states}.`;
    let historySaved = true;
    try { await room.recordHandoff({ roomId: input.sessionId, requestId, prompt: input.prompt.trim(), text: reply }); }
    catch { historySaved = false; }
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'private, no-store', 'x-accel-buffering': 'no' });
    for (const event of [
      { type: 'system', subtype: 'init', session_id: input.sessionId },
      { type: 'together_handoff', sessionId: input.sessionId, requestId, handoffs: jobs, historySaved },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: header('development', true) + reply } } },
      ...(historySaved ? [] : [{ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '\n\n> **Note:** Development retained the receipt; chat history could not be updated.' } } }]),
      { type: 'result', result: '', duration_ms: Date.now() - started, is_error: false },
    ]) res.write(JSON.stringify(event) + '\n');
    res.end();
  }

  const handler = async (req, res) => {
    const url = new URL(req.url, "http://localhost"), p = url.pathname;
    if (p !== "/local/together" && !p.startsWith("/local/together/")) return false;
    const denied = codexAccessError(req, env.TAILSCALE_OWNER ?? "");
    if (denied) return json(res, 403, { error: denied }), true;
    try {
      if (p === "/local/together" && req.method === "POST") await run(req, res);
      else if (p === "/local/together/stop" && req.method === "POST") {
        const { sessionId, runId } = await body(req);
        await room.stopMatching({ roomId: ID.test(sessionId ?? "") ? sessionId : "", roundId: ID.test(runId ?? "") ? runId : "" }).catch(() => {});
        json(res, 200, { ok: true });
      } else if (p === "/local/together/sessions" && req.method === "GET") {
        json(res, 200, { sessions: (await room.list()).slice(0, 40).map((s) => ({ id: s.id, title: s.title, updatedAt: s.updatedAt, running: s.running })) });
      } else if (p === "/local/together/history" && req.method === "GET") {
        const id = url.searchParams.get("id") ?? "";
        if (!ID.test(id)) return json(res, 400, { error: "Bad conversation id." }), true;
        const r = await room.get(id);
        const last = r.rounds.at(-1);
        json(res, 200, { messages: historyOf(r), running: live(last), planPath: r.planDir ? r.planDir + "/PLAN.md" : null, handoffs:handoffs?.list(id)??[], steps: live(last) ? last.steps.map(({ speaker, status }) => ({ speaker, status })) : undefined });
      } else if (p === "/local/together/handoff" && req.method === "POST") {
        // This explicit owner action authorizes bounded work on the captured plan; ordinary discussion does not.
        const input = await body(req);
        if (Object.keys(input).some(k=>!["sessionId","requestId","requestedAgent","release"].includes(k)) || !ID.test(input.sessionId??"") || (input.requestedAgent != null && !['codex','claude'].includes(input.requestedAgent))) return json(res,400,{error:"Choose a valid Together plan and worker."}),true;
        if (!handoffs) return json(res,503,{error:"The development queue isn't available on this laptop."}),true;
        json(res,200,await handoffs.enqueue({room:await room.get(input.sessionId),requestId:input.requestId,requestedAgent:input.requestedAgent??null,...(input.release!==undefined?{release:input.release}:{})}));
      } else if (p === "/local/together/handoffs" && req.method === "GET") {
        const id = url.searchParams.get("id")??"";
        if (!ID.test(id)) return json(res,400,{error:"Bad conversation id."}),true;
        await room.get(id);
        json(res,200,{handoffs:handoffs?.list(id)??[]});
      } else if (p === "/local/together/handoffs/check" && req.method === "POST") {
        const input = await body(req);
        if (Object.keys(input).some(k=>!["sessionId","id"].includes(k)) || !ID.test(input.sessionId??"") || (input.id !== undefined && !ID.test(input.id))) return json(res,400,{error:"Choose a valid development handoff to check."}),true;
        if (!handoffs) return json(res,503,{error:"The development queue isn't available on this laptop."}),true;
        await room.get(input.sessionId);
        json(res,200,await handoffs.check({roomId:input.sessionId,id:input.id}));
      } else if (p === "/local/together/handoffs/control" && req.method === "POST") {
        const input = await body(req);
        if (Object.keys(input).some(k=>!["sessionId","id","action","requestId"].includes(k)) || !ID.test(input.sessionId??"") || !ID.test(input.id??"")) return json(res,400,{error:"Choose a valid development handoff."}),true;
        if (!handoffs) return json(res,503,{error:"The development queue isn't available on this laptop."}),true;
        await room.get(input.sessionId);
        json(res,200,await handoffs.control({roomId:input.sessionId,id:input.id,action:input.action,requestId:input.requestId}));
      } else if (p === "/local/together/promote" && req.method === "POST") {
        // Plan → proposed objectives in the development engine (nothing is approved or run here).
        const { sessionId } = await body(req);
        if (!ID.test(sessionId ?? "")) return json(res, 400, { error: "Bad conversation id." }), true;
        if (!engine) return json(res, 503, { error: "The development engine isn't available on this laptop." }), true;
        json(res, 200, await promoteRoom({ room: await room.get(sessionId), engine, repoPath }));
      } else if (p === "/local/together/rename" && req.method === "POST") {
        const { id, title } = await body(req), clean = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
        if (!ID.test(id ?? "") || !clean) return json(res, 400, { error: "Give it a name." }), true;
        await room.transaction((data) => { const r = room.find(data, id); r.title = clean; r.version++; });
        json(res, 200, { ok: true, title: clean });
      } else json(res, 404, { error: "Not found." });
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); else res.end(); }
    return true;
  };
  handler.room = room;
  handler.isAgentBusy = agent => handoffs?.isAgentBusy(agent) ?? true;
  handler.setEngine = (e) => {
    feedback?.close();handoffs?.close(); engine = e;
    handoffs = createTogetherHandoffs({engine,repoPath,activity:()=>[...room.active?.values()??[]].flatMap(r=>r.live?.speaker?[r.live.speaker]:[]),...handoffOptions});
    feedback=createDevelopmentFeedback({engine,room});
  };
  handler.flushFeedback = () => feedback?.flush()??Promise.resolve();
  handler.close = () => { feedback?.close(); handoffs?.close(); room.close(); };
  return handler;
}
