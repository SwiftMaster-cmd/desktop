// People chat: a live room for the owner and members with a book (e.g. Gabe) — real people, not AI.
// Shows who's online / typing. Messages are kept on the laptop (DATA_DIR/people-chat/room.jsonl).
// When someone writes an approval with a code ("approve T-3f9a21", "I approve t-3f9a21") it is applied as THAT
// person (identity = their login) and the room gets a system message with the outcome. "@ai …" asks the Local model,
// which sees the recent conversation and answers in the room. The AI never approves anything.
import { readFile, appendFile, mkdir, writeFile, rename, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { randomUUID, randomBytes } from "node:crypto";

const json = (res, status, v) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(v)); };
const readBody = async (req) => { let s = ""; for await (const c of req) { s += c; if (s.length > 20_000) throw Object.assign(new Error("Too long."), { status: 413 }); } return s ? JSON.parse(s) : {}; };
const RUNS = new Set(); // agent turns running in any People room (main + every guest room) — updates wait for these
export const peopleRunsActive = () => RUNS.size;
export const BOTS = new Set(["system", "ai", "claude", "codex", "grok"]);
const LABEL = { ai: "Local AI", claude: "Claude", codex: "Codex", grok: "Grok" };
export const PEOPLE_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🎉"];
/** "@claude hi" → once · "@claude! hi" → stays in the conversation · "@claude!!" → leaves. */
export const agentTag = (text) => { const m = /^@(ai|claude|codex|grok)(!{1,2})?(?=$|[\s:,.?])[:,]?\s*/i.exec(String(text)); return m ? { id: m[1].toLowerCase(), mode: m[2] === "!!" ? "stop" : m[2] === "!" ? "stay" : "once", rest: String(text).slice(m[0].length).trim() } : null; };
export const levelCode = (text) => { const m = String(text).match(/\bapprov\w*\b[^\n]*?\b(l-[0-9a-f]{6})\b/i); return m ? m[1].toUpperCase() : null; };
export const LEVEL_MARK = "[[LEVEL_UP]]";
export const OWNER_APPROVAL_MARK = "[[OWNER_APPROVAL_REQUIRED]]";
export const VAULT_MARK = "[[OPEN_VAULT]]";
// Silent hand-off: an agent ends its reply with [[ASK:grok]] (or [[ASK:claude,codex]]) to have another agent respond next.
// The tag never shows in the room. Hops are capped per person message so agents can go back and forth without looping.
export const MAX_HANDOFFS = 4;
export const handoffs = (reply, self) => {
  const ids = [];
  const text = String(reply).replace(/\[\[ASK:\s*([a-z ,]+)\]\]/gi, (_, list) => { for (const id of list.toLowerCase().split(/[\s,]+/)) if (LABEL[id] && id !== self && !ids.includes(id)) ids.push(id); return ""; }).trim();
  return { text, ids };
};
export const approvalCode = (text) => { const m = String(text).match(/\bapprov\w*\b[^\n]*?\b([tp]-?[0-9a-f]{6})\b/i); return m ? m[1] : null; };

// Refusal / dead-end wording in an agent reply to a non-owner; the owner gets a copy so nothing a member hits stays hidden.
export const ISSUE = /\b(I (can(no|')t|am unable|'m unable|am not able|won't|will not|do not have|don't have)|not (allowed|permitted|able to)|no access|outside (my|what I|their)|couldn't|blocked|simulated)\b/i;
export function createPeopleChat({ onIssue = null, dataDir, file: roomFile = null, names = { owner: "Owner", gabe: "Gabe" }, bookCommand, askAI = null, agents = null, askerFor = (who) => ({ role: who === "owner" ? "owner" : "member", book: who, name: names[who] ?? who }), maxAgentPerHour = 30, levelUp = null, approveLevel = null, vaultPrompt = null, onMessage = null, gifs = null, now = () => Date.now(), mail = null, mailParty = async (who) => (who === "owner" || who === "gabe" ? who : null), duesCommand = null }) {
  // levelUp(who) → system text: a guest asked for more access (typed "level up", or an agent heard it). approveLevel(code, who) → text.
  // agents: { ai, claude, codex } → async ({ question, transcript, asker, people }) => reply text. askAI = older single-AI form.
  agents ??= askAI ? { ai: (c) => askAI({ question: c.question, transcript: c.transcript, asker: c.asker.name }) } : {};
  const file = roomFile ?? join(dataDir, "people-chat", "room.jsonl"), dir = dirname(file); // guest threads pass their own file
  const presence = new Map(), listeners = new Map();
  const visibleTo = (msg, who) => msg.visibility !== "owner" || who === "owner";
  let cache = null, loading = null, state = null, stateLoading = null, agentRuns = { owner: [], public: [] }, currentRun = null;
  let posts = Promise.resolve(), incoming = Promise.resolve(), agentQueue = Promise.resolve(), viewWrites = Promise.resolve(), stateWrites = Promise.resolve(), permissionWrites = Promise.resolve();
  let reactionWrites = Promise.resolve(), reactions = null, reactionsLoading = null;
  const reactionsFile = file.replace(/\.jsonl$/, "") + ".reactions.json";
  const loadReactions = () => reactions ? Promise.resolve(reactions) : (reactionsLoading ??= readFile(reactionsFile, "utf8").then((raw) => {
    const saved = JSON.parse(raw);
    if (saved?.schema !== 1 || !saved.messages || typeof saved.messages !== "object" || Array.isArray(saved.messages)) throw new Error("Invalid reaction storage.");
    return saved;
  }).catch((error) => { if (error.code === "ENOENT") return { schema: 1, messages: {} }; throw Object.assign(new Error("Reactions are unavailable. Existing data was preserved."), { status: 503 }); }).then((saved) => (reactions = saved)));
  const grants = new Map(), SESSION_MS = 2 * 3600e3;
  const stateFile = file.replace(/\.jsonl$/, "") + ".state.json";
  const principalFor = (who, auth = {}) => `${who}:${typeof auth.sessionId === "string" && auth.sessionId ? auth.sessionId : "account"}`;
  const loadState = () => state ? Promise.resolve(state) : (stateLoading ??= readFile(stateFile, "utf8").then(JSON.parse).catch(() => ({})).then((saved) => {
    state = saved.version >= 2 ? { ...saved, version: 3 } : { version: 3, sticky: null, ownerSticky: saved.sticky ?? null };
    state.permissionVersion = Number.isInteger(state.permissionVersion) ? state.permissionVersion : 0;
    state.proposals = Array.isArray(state.proposals) ? state.proposals : [];
    // A restart cannot safely replay a turn that may already have acted.
    for (const item of state.proposals) if (["queued", "running"].includes(item.status)) { item.status = "interrupted"; item.version++; }
    return state;
  }));
  const saveState = () => {
    const text = JSON.stringify(state);
    const job = stateWrites.then(async () => {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const temp = stateFile + "." + randomUUID() + ".tmp";
      await writeFile(temp, text, { mode: 0o600 }); await rename(temp, stateFile);
    });
    stateWrites = job.catch(() => {}); return job;
  };
  const permissionSerial = (fn) => { const job = permissionWrites.then(fn); permissionWrites = job.catch(() => {}); return job; };
  async function messages() {
    if (cache) return cache;
    return loading ??= readFile(file, "utf8").then((raw) => raw.split("\n").filter(Boolean).map((l) => JSON.parse(l))).catch(() => []).then((list) => (cache = list));
  }
  function messageView(msg, who) {
    const saved = reactions?.messages?.[msg.id], result = { ...msg, reactionVersion: saved?.version ?? 0,
      reactions: PEOPLE_REACTIONS.filter((emoji) => saved?.actors?.[emoji]?.length).map((emoji) => ({ emoji, count: saved.actors[emoji].length, me: saved.actors[emoji].includes(who) })) };
    // Resolve quotes from this room's actual message, never caller-supplied names/text.
    delete result.reply;
    if (msg.replyTo) {
      const parent = cache?.find((item) => item.id === msg.replyTo);
      if (parent && visibleTo(parent, who) && (msg.visibility === "owner" || parent.visibility !== "owner")) result.reply = { id: parent.id, from: parent.from, name: parent.name, text: (parent.text || (parent.gif ? "GIF" : "Message")).slice(0, 240) };
      else delete result.replyTo;
    }
    return result;
  }
  const presenceView = (who) => Object.fromEntries([...presence].filter(([, p]) => visibleTo(p, who)).map(([id, p]) => [id, { name: names[id] ?? id, online: now() - p.at < 45_000, typing: p.typing && now() - p.typingAt < 6000, lastSeen: new Date(p.at).toISOString() }]));
  const runningView = (who) => currentRun && visibleTo(currentRun, who) ? { id: currentRun.id, provider: currentRun.provider, visibility: currentRun.visibility ?? "shared", ownerDirected: currentRun.ownerDirected } : null;
  const permissionsView = () => ({ version: state?.permissionVersion ?? 0,
    pending: (state?.proposals ?? []).filter((p) => p.status === "pending").map(({ id, version, requester, name, agent, question, status }) => ({ id, version, requester, name, agent, question, status })),
    grants: [...grants.values()].filter((g) => g.expires > now()).map(({ id, version, requester, name, agent, scope, expires }) => ({ id, version, requester, name, agent, scope, expiresAt: new Date(expires).toISOString() })),
  });
  const broadcast = (ev) => { for (const [res, who] of listeners) {
    if (ev.visibility === "owner" && who !== "owner") continue;
    if (["message", "message-update"].includes(ev.type) && !visibleTo(ev.message, who)) continue;
    const event = ev.type === "presence" ? { type: "presence", presence: presenceView(who) } : ev.type === "agent-state" ? { type: "agent-state", running: runningView(who) } : ev.type === "agents" ? { type: "agents", agents: Object.keys(agents), active: activeFor(who) } : ["message", "message-update"].includes(ev.type) ? { ...ev, message: messageView(ev.message, who) } : ev;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  } };
  // Agents that stay in the conversation: several can stay at once; each leaves only when told (@x!!).
  const stayList = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter((id) => LABEL[id]);
  const activeFor = (who) => stayList(who === "owner" ? state?.ownerSticky : state?.sticky)[0] ?? null; // what this person's @x!! would end
  const announcePermissions = () => broadcast({ type: "permissions", permissions: permissionsView() });
  function post(from, text, extra = {}) {
    const job = posts.then(async () => {
      const msg = { id: randomUUID(), from, name: names[from] ?? from, text: String(text).slice(0, BOTS.has(from) ? 100_000 : 4000), at: new Date(now()).toISOString(), ...extra };
      const list = await messages(); await loadReactions(); await mkdir(dir, { recursive: true, mode: 0o700 });
      await appendFile(file, JSON.stringify(msg) + "\n", { mode: 0o600 });
      list.push(msg); broadcast({ type: "message", message: msg });
      try { onMessage?.(msg); } catch {} // e.g. a push to the owner's phone
      return msg;
    });
    posts = job.catch(() => {}); return job;
  }
  function react(who, body) {
    const job = reactionWrites.then(async () => {
      if (!Object.hasOwn(names, who) || BOTS.has(who)) throw Object.assign(new Error("Sign in to react."), { status: 403 });
      if (!body || Object.keys(body).some((key) => !["id", "emoji", "active"].includes(key)) || typeof body.id !== "string" || body.id.length > 100 || !PEOPLE_REACTIONS.includes(body.emoji) || typeof body.active !== "boolean") throw Object.assign(new Error("Choose a supported reaction."), { status: 400 });
      const source = (await messages()).find((item) => item.id === body.id);
      if (!source || !visibleTo(source, who)) throw Object.assign(new Error("Message not found."), { status: 404 });
      const latest = await loadReactions(), old = latest.messages[body.id] ?? { version: 0, actors: {} }, actors = old.actors[body.emoji] ?? [];
      if (actors.includes(who) === body.active) return messageView(source, who);
      const next = structuredClone(latest), nextActors = body.active ? [...actors, who] : actors.filter((id) => id !== who);
      next.messages[body.id] = { version: old.version + 1, actors: { ...old.actors, [body.emoji]: nextActors } };
      const text = JSON.stringify(next);
      if (Buffer.byteLength(text) > 2_000_000) throw Object.assign(new Error("Reaction storage is full. Existing reactions were preserved."), { status: 413 });
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const temporary = reactionsFile + "." + randomUUID() + ".tmp";
      try { await writeFile(temporary, text, { mode: 0o600, flag: "wx" }); await rename(temporary, reactionsFile); }
      finally { await rm(temporary, { force: true }); }
      reactions = next; broadcast({ type: "message-update", message: source }); return messageView(source, who);
    });
    reactionWrites = job.catch(() => {}); return job;
  }
  const touch = (who, typing, visibility) => { const p = presence.get(who) ?? {}; presence.set(who, { at: now(), typing: !!typing, typingAt: typing ? now() : p.typingAt ?? 0, ...(visibility === "owner" ? { visibility } : {}) }); broadcast({ type: "presence" }); };
  const resolveMailParty = async (who) => {
    if (!mail) return null;
    const party = await mailParty(who);
    return party === "owner" || party === "gabe" ? party : null;
  };
  async function routeMail(req, res, who) {
    const url = new URL(req.url, "http://x");
    if (url.pathname !== "/local/people/mail" && url.pathname !== "/local/people/mail/read") return false;
    const party = await resolveMailParty(who);
    if (!party) return json(res, 404, { error: "No private notes here." }), true;
    if (req.method === "POST") {
      const origin = req.headers.origin, host = req.headers["x-forwarded-host"] ?? req.headers.host;
      try { if (!origin || new URL(origin).host !== host) return json(res, 403, { error: "Cross-site request rejected." }), true; } catch { return json(res, 403, { error: "Cross-site request rejected." }), true; }
    }
    await mail.handle(req, res, party, { agents, asker: () => askerNow(who) });
    return true;
  }
  async function transcriptFor(before, visibility) {
    const all = await messages(), stop = before ? all.findIndex((m) => m.id === before) : all.length;
    // Shared invocations never ingest a private turn, even when the owner is speaking.
    const prior = all.slice(0, stop < 0 ? all.length : stop).filter((m) => (visibility === "owner" || m.visibility !== "owner") && m.kind !== "agent-progress");
    const lines = []; let bytes = 0;
    for (const m of prior.slice(-24).reverse()) {
      const line = `${m.name}: ${m.text}`, size = Buffer.byteLength(line, "utf8") + 1;
      if (size > 64_000) continue;
      if (bytes + size > 64_000) break;
      lines.unshift(line); bytes += size;
    }
    return lines.join("\n");
  }
  async function askerNow(who) {
    const value = await Promise.resolve(askerFor(who));
    return value && typeof value === "object" ? structuredClone(value) : { role: who === "owner" ? "owner" : "guest", name: names[who] ?? who };
  }
  async function prepare(who, text, options = {}, auth = {}) {
    await loadState();
    const asker = await askerNow(who), tag = agentTag(text), ownerDirected = who === "owner" && asker.role === "owner";
    const stickyKey = ownerDirected ? "ownerSticky" : "sticky";
    // When the owner keeps an agent in a shared conversation (@claude! / @codex!), members and guests can talk to it too,
    // each at their own access level. A guest's own @x!! can't switch off the owner's agent.
    const own = stayList(state[stickyKey]), followsOwner = !ownerDirected && state.ownerStickyShared !== false ? stayList(state.ownerSticky) : [];
    // A tag goes to that agent only; an untagged message goes to every agent staying in the conversation.
    const ids = tag?.mode === "stop" ? [] : tag ? [tag.id] : own.length ? own : followsOwner;
    const id = ids[0] ?? null;
    const visibility = ownerDirected && options.visibility === "owner" ? "owner" : undefined;
    const plan = { ids, who, principal: principalFor(who, auth), asker, ownerDirected, tag, id, question: tag ? tag.rest : text, visibility, announcements: [] };
    if (tag?.mode === "stop") {
      if (own.includes(tag.id)) { plan.announcements.push(`${LABEL[tag.id]} left the conversation.`); state[stickyKey] = own.filter((x) => x !== tag.id); await saveState(); broadcast({ type: "agents" }); }
    } else if (tag && !agents[tag.id]) {
      plan.id = null; plan.ids = []; plan.announcements.push(`${LABEL[tag.id]} isn't available in this chat.`);
    } else if (tag?.mode === "stay") {
      state[stickyKey] = [...own.filter((x) => x !== tag.id), tag.id]; if (ownerDirected) state.ownerStickyShared = options.visibility !== "owner"; await saveState(); broadcast({ type: "agents" });
      plan.announcements.push(`${LABEL[tag.id]} is in the conversation. No need to tag it. @${tag.id}!! to stop.`);
    }
    if (!ownerDirected && /^\/request(?:\s|$)/i.test(plan.question)) { plan.requestPermission = true; plan.question = plan.question.replace(/^\/request\s*/i, ""); }
    return plan;
  }
  const matchingGrant = (plan) => [...grants.values()].find((g) => g.expires > now() && g.requester === plan.who && g.principal === plan.principal && g.agent === plan.id);
  async function propose(plan, msg) {
    // Members have their own space (books, Kalshi, vault, workspace). Their requests never run on the owner's tools,
    // even with the owner's approval, so the two people's accounts stay separate whoever is talking.
    if (plan.asker?.role === "member") { await post("system", `That's outside ${plan.asker.name}'s own space. Members work with their own books, Kalshi and vault; ${names.owner ?? "the owner"}'s accounts aren't shared.`, { kind: "permission" }); return null; }
    return permissionSerial(async () => {
      await loadState();
      const existing = state.proposals.find((p) => p.message === msg.id && p.agent === plan.id);
      if (existing) return existing;
      if (state.proposals.filter((p) => p.status === "pending").length >= 50) { await post("system", "There are too many approval requests waiting. Ask the owner to review them first.", { kind: "permission" }); return null; }
      const proposal = { id: "A-" + randomBytes(3).toString("hex").toUpperCase(), version: 1, status: "pending", requester: plan.who, principal: plan.principal, name: plan.asker.name, agent: plan.id, question: plan.question, message: msg.id, at: new Date(now()).toISOString() };
      state.proposals = [...state.proposals.filter((p) => p.status === "pending").slice(-49), ...state.proposals.filter((p) => p.status !== "pending").slice(-50), proposal];
      state.permissionVersion++; await saveState();
      await post("system", `${plan.asker.name} asked ${LABEL[plan.id]} to use owner tools. ${names.owner ?? "Owner"} can approve ${proposal.id} once or for this session.`, { kind: "permission", proposalId: proposal.id });
      announcePermissions(); return proposal;
    });
  }
  const approvedPlan = async (proposal, grant = null) => ({
    who: "owner", asker: await askerNow("owner"), ownerDirected: true, id: proposal.agent,
    question: `The owner explicitly approved ${grant ? "this collaborator's owner-tool session" : "this exact collaborator request"}. Carry out the request below using the owner's authorized tools. Results are shared in this room. The original collaborator remains a guest; this approval does not change their account role.\n\n${proposal.name}'s approved request:\n${proposal.question}`,
    visibility: undefined, announcements: [], transcript: "",
    delegation: { id: proposal.id, grantId: grant?.id ?? `request:${proposal.id}`, requester: proposal.requester, name: proposal.name, approvedBy: "owner", scope: "owner-tools", kind: grant ? "session" : "once" },
    ...(grant ? {} : { approvedRequest: { id: proposal.id, requester: proposal.requester, question: proposal.question, scope: "once" } }),
  });
  async function runAgent(plan, msg) {
    const privateExtra = plan.visibility === "owner" ? { visibility: "owner" } : {};
    const { id, question, asker, transcript } = plan;
    const quota = plan.ownerDirected ? "owner" : "public";
    agentRuns[quota] = agentRuns[quota].filter((t) => now() - t < 3600e3);
    if (agentRuns[quota].length >= maxAgentPerHour) { await post("system", `AI replies are paused in this chat for a bit (${maxAgentPerHour} an hour).`, { kind: "agent", ...privateExtra }); return "paused"; }
    agentRuns[quota].push(now());
    const people = [...new Set(Object.entries(names).filter(([k]) => !BOTS.has(k)).map(([, v]) => v))];
    const hops = plan.hops ?? 0;
    const peerIds = hops < MAX_HANDOFFS ? Object.keys(agents).filter((k) => k !== id && LABEL[k] && (plan.ownerDirected || (k !== "codex" && (k !== "grok" || plan.asker?.role === "member")))) : [];
    const peers = peerIds.map((k) => ({ id: k, label: LABEL[k] }));
    touch(id, true, plan.visibility);
    const controller = new AbortController(); RUNS.add(controller); currentRun = { id: msg.id, provider: id, visibility: plan.visibility, ownerDirected: plan.ownerDirected, grantId: plan.delegation?.kind === "session" ? plan.delegation.grantId : null, controller };
    broadcast({ type: "agent-state", visibility: plan.visibility });
    let reply, outcome = "completed";
    try {
      reply = String(await agents[id]({ question, transcript, asker, people, peers, handoffFrom: plan.handoffFrom ?? null, room: file, ownerOnly: plan.visibility === "owner", signal: controller.signal,
        ...(plan.delegation ? { delegation: plan.delegation, approvedRequest: plan.approvedRequest } : {}),
        onProgress: async (progress) => {
          if (!progress) return;
          const status = typeof progress === "object" ? progress.status : null;
          const text = status ? `${LABEL[id]} ${status === "working" ? "is working" : status === "done" ? "finished" : status === "failed" ? "couldn't finish" : status === "cancelled" ? "stopped" : "is working"}.` : String(progress);
          await post(id, text, { kind: "agent-progress", name: LABEL[id], ownerDirected: plan.ownerDirected, ...(status ? { status } : {}), ...privateExtra });
        },
      }));
    } catch (e) { outcome = controller.signal.aborted ? "cancelled" : "failed"; reply = controller.signal.aborted ? `(${LABEL[id]} stopped.)` : `(${LABEL[id]} couldn't answer: ${String(e.message).slice(0, 200)})`; }
    finally { RUNS.delete(controller); const visibility = currentRun.visibility; currentRun = null; presence.delete(id); broadcast({ type: "presence" }); broadcast({ type: "agent-state", visibility }); }
    if (controller.signal.aborted) { outcome = "cancelled"; reply = `(${LABEL[id]} stopped.)`; }
    if (onIssue && asker?.role !== "owner" && outcome !== "cancelled" && (outcome === "failed" || ISSUE.test(reply))) { try { onIssue({ who: asker?.name ?? who, agent: LABEL[id], asked: question, got: reply }); } catch {} }
    if (!plan.ownerDirected && reply.includes(OWNER_APPROVAL_MARK)) {
      const clean = reply.split(OWNER_APPROVAL_MARK).join("").trim();
      if (clean) await post(id, clean, { kind: "ai", name: LABEL[id], ownerDirected: false });
      await propose(plan, msg); return "approval-requested";
    }
    // A member's own agent can open their private key form on their screen (never a key in chat).
    if (reply.includes(VAULT_MARK)) { reply = reply.split(VAULT_MARK).join("").trim(); if (vaultPrompt && plan.asker?.role === "member") await vaultPrompt(plan.who).catch(() => {}); }
    const handoff = handoffs(reply, id); reply = handoff.text;
    const asked = reply.includes(LEVEL_MARK);
    await post(id, reply.split(LEVEL_MARK).join("").trim() || "I've asked.", { kind: "ai", name: LABEL[id], ownerDirected: plan.ownerDirected, ...privateExtra });
    if (asked && levelUp) { const out = await levelUp(plan.who, question).catch((e) => e.message); if (out) await post("system", out, { kind: "level", ...privateExtra }); }
    if (outcome === "completed") {
      let hop = hops;
      for (const next of handoff.ids.filter((k) => peerIds.includes(k))) {
        if (++hop > MAX_HANDOFFS) break;
        // Same person, same access level and lane; the asking agent's words are context, not a new request.
        const said = reply.split(LEVEL_MARK).join("").trim().slice(0, 1500);
        const nextPlan = { ...plan, id: next, tag: null, hops: hop, handoffFrom: LABEL[id], announcements: [],
          baseQuestion: plan.baseQuestion ?? plan.question,
          question: `${plan.baseQuestion ?? plan.question}\n\n(Hand-off: ${LABEL[id]} asked you to respond as well, to add your part, answer its point or disagree. ${LABEL[id]} said: "${said}")`,
          transcript: await transcriptFor(null, plan.visibility) };
        const out = await runAgent(nextPlan, msg);
        hop = Math.max(hop, nextPlan.hopsUsed ?? hop);
        if (out === "paused") break;
      }
      plan.hopsUsed = hop;
    }
    return outcome;
  }
  async function executeApproved(proposal, msg, grant = null) {
    if (grant && (grants.get(grant.id) !== grant || grant.expires <= now())) {
      await post("system", "That session approval ended before this request started. Ask for approval again.", { kind: "permission" }); return "expired";
    }
    const plan = await approvedPlan(proposal, grant); plan.transcript = await transcriptFor(null, undefined);
    return runAgent(plan, msg);
  }
  async function permissionAction(who, body) {
    if (who !== "owner" || (await askerNow(who))?.role !== "owner") throw Object.assign(new Error("Only the owner can grant permissions."), { status: 403 });
    return permissionSerial(async () => {
      await loadState();
      const { id, version, action } = body;
      if (action === "revoke") {
        const grant = grants.get(id);
        if (!grant) throw Object.assign(new Error("That session approval is no longer active."), { status: 404 });
        if (version !== grant.version) throw Object.assign(new Error("Approval changed. Refresh it first."), { status: 409 });
        grants.delete(id); if (currentRun?.grantId === id) currentRun.controller.abort(); state.permissionVersion++; await saveState();
        await post("system", `${names.owner ?? "Owner"} ended ${grant.name}'s ${LABEL[grant.agent]} owner-tool session.`, { kind: "permission" }); announcePermissions(); return;
      }
      const proposal = state.proposals.find((p) => p.id === id);
      if (!proposal) throw Object.assign(new Error("No such approval request in this room."), { status: 404 });
      if (proposal.status !== "pending" || version !== proposal.version) throw Object.assign(new Error("That request has already changed. Refresh it first."), { status: 409 });
      if (!["once", "session", "deny"].includes(action)) throw Object.assign(new Error("Choose once, session or deny."), { status: 400 });
      proposal.status = action === "deny" ? "denied" : "queued"; proposal.version++; state.permissionVersion++;
      let grant = null;
      if (action === "session") {
        grant = { id: "S-" + randomBytes(3).toString("hex").toUpperCase(), version: 1, requester: proposal.requester, principal: proposal.principal, name: proposal.name, agent: proposal.agent, scope: "owner-tools", approvedBy: "owner", expires: now() + SESSION_MS };
        // Replacing a grant invalidates work still waiting on the older grant.
        for (const [key, old] of grants) if (old.principal === grant.principal && old.agent === grant.agent) grants.delete(key);
        grants.set(grant.id, grant);
      }
      await saveState(); // consume before enqueue: a retry cannot run the proposal twice
      await post("system", action === "deny" ? `${names.owner ?? "Owner"} declined ${proposal.id}.` : `${names.owner ?? "Owner"} approved ${proposal.id}${grant ? " for this session (owner files and connected accounts; results shared)" : " once (owner tools; results shared)"}.`, { kind: "permission", proposalId: proposal.id });
      announcePermissions();
      if (action !== "deny") {
        const msg = { id: proposal.message, text: proposal.question };
        agentQueue = agentQueue.then(async () => {
          const outcome = await executeApproved(proposal, msg, grant);
          await permissionSerial(async () => { proposal.status = outcome; proposal.version++; state.permissionVersion++; await saveState(); announcePermissions(); });
        }).catch(async () => { await permissionSerial(async () => { proposal.status = "failed"; proposal.version++; state.permissionVersion++; await saveState(); announcePermissions(); }); });
      }
    });
  }
  async function afterMessage(who, msg, plan) {
    const privateExtra = plan.visibility === "owner" ? { visibility: "owner" } : {};
    if (who === "owner" && duesCommand) {
      const due = await duesCommand(msg.text).catch((e) => e.message);
      if (due) { await post("system", due, { kind: "dues", visibility: "owner" }); return; }
    }
    const permissionCommand = /^(approve(?:\s+session)?|deny|revoke)\s+([AS]-[0-9a-f]{6})\s*$/i.exec(msg.text);
    if (permissionCommand) {
      const action = /session/i.test(permissionCommand[1]) ? "session" : /approve/i.test(permissionCommand[1]) ? "once" : permissionCommand[1].toLowerCase();
      const id = permissionCommand[2].toUpperCase(); await loadState();
      const item = action === "revoke" ? grants.get(id) : state.proposals.find((p) => p.id === id);
      try { await permissionAction(who, { id, version: item?.version, action }); }
      catch (e) { await post("system", e.message, { kind: "permission", ...privateExtra }); }
      return;
    }
    if (bookCommand && /^(?:\/)?kalshi\b/i.test(String(msg.text ?? "").trim())) {
      const outcome = await bookCommand(msg.text, who).catch((e) => `Couldn't run that on your Kalshi: ${e.message}`);
      if (outcome) { await post("system", outcome, { kind: "kalshi", ...privateExtra }); return; }
    }
    const code = approvalCode(msg.text);
    if (code && bookCommand) { const outcome = await bookCommand(`approve ${code}`, who).catch((e) => `Couldn't process ${code}: ${e.message}`); await post("system", `${names[who] ?? who} approved ${code.toUpperCase()}. ${outcome}`, { kind: "approval", code: code.toUpperCase(), ...privateExtra }); }
    if (code || BOTS.has(who)) return;
    const lv = levelCode(msg.text);
    if (lv && approveLevel) { const out = await approveLevel(lv, who).catch((e) => e.message); if (out) await post("system", out, { kind: "level", ...privateExtra }); return; }
    if (levelUp && /^\s*(level ?up|upgrade me|more access)\b/i.test(msg.text)) { const out = await levelUp(who, msg.text).catch((e) => e.message); if (out) await post("system", out, { kind: "level", ...privateExtra }); return; }
    for (const text of plan.announcements) await post("system", text, { kind: "agent", ...privateExtra });
    if (!plan.question) return;
    for (const id of plan.ids ?? (plan.id ? [plan.id] : [])) if (agents[id]) await answerWith({ ...plan, id }, msg, who);
  }
  async function answerWith(plan, msg, who) {
    if (!plan.ownerDirected) {
      const grant = plan.asker?.role === "member" ? null : matchingGrant(plan);
      if (grant) { const proposal = { id: "A-" + randomBytes(3).toString("hex").toUpperCase(), requester: who, name: plan.asker.name, agent: plan.id, question: plan.question }; await executeApproved(proposal, msg, grant); return; }
      // Grok answers a member inside that member's own lane. Codex, and Grok for a guest, still need the owner.
      if (plan.id === "codex" || plan.requestPermission || (plan.id === "grok" && plan.asker?.role !== "member")) { await propose(plan, msg); return; }
    }
    await runAgent(plan, msg);
  }
  function accept(who, text, options = {}, auth = {}) {
    const accepted = incoming.then(async () => {
      let parent = null;
      if (options.replyTo != null) {
        if (typeof options.replyTo !== "string" || options.replyTo.length > 100 || !options.replyTo) throw Object.assign(new Error("Choose a message to reply to."), { status: 400 });
        parent = (await messages()).find((item) => item.id === options.replyTo);
        if (!parent || !visibleTo(parent, who)) throw Object.assign(new Error("Message not found."), { status: 404 });
        if (parent.visibility === "owner" && options.visibility !== "owner") throw Object.assign(new Error("Replies to private messages must stay private."), { status: 400 });
      }
      const plan = await prepare(who, text, options, auth); touch(who, false);
      const msg = await post(who, text, { ...(plan.visibility === "owner" ? { visibility: "owner" } : {}), ...(parent ? { replyTo: parent.id } : {}), ...(options.gif ? { gif: options.gif } : {}) });
      plan.transcript = await transcriptFor(msg.id, plan.visibility);
      if (parent) plan.transcript += `\nQuoted conversation message from ${parent.name}: ${(parent.text || (parent.gif ? "[GIF]" : "[Message]")).slice(0, 4000)}`;
      agentQueue = agentQueue.then(() => afterMessage(who, msg, plan)).catch(() => {});
      return msg;
    });
    incoming = accepted.catch(() => {}); return accepted;
  }

  async function handleViewStore(req, res, url, who) {
    // Shared, owner-directed views have their own bounded room store. Private views use
    // a separate file, so knowing a shared source message never unlocks private state.
    const source = (await messages()).find((m) => m.id === url.searchParams.get("message"));
    if (!source || !["ai", "claude", "codex", "grok"].includes(source.from) || source.kind !== "ai") return json(res, 403, { error: "An approved agent view is required." });
    const privateView = source.visibility === "owner";
    if (privateView && who !== "owner") return json(res, 403, { error: "Owner only." });
    if (!privateView && (!source.ownerDirected || !Object.hasOwn(names, who))) return json(res, 403, { error: "An owner-directed shared view is required." });
    if (!["GET", "POST"].includes(req.method)) return json(res, 405, { error: "Not allowed." });
    if (req.method === "POST") {
      try { if (new URL(req.headers.origin).host !== (req.headers["x-forwarded-host"] ?? req.headers.host)) return json(res, 403, { error: "Cross-site request rejected." }); }
      catch { return json(res, 403, { error: "Cross-site request rejected." }); }
    }
    const body = req.method === "POST" ? await readBody(req) : null;
    const ns = String(body?.ns ?? url.searchParams.get("ns") ?? "");
    if (!/^[a-z0-9][a-z0-9_-]{0,59}$/i.test(ns) || ["__proto__", "constructor", "prototype"].includes(ns)) return json(res, 400, { error: "Invalid namespace." });
    const storeFile = file.replace(/\.jsonl$/, "") + (privateView ? ".views.json" : ".shared.views.json");
    const loadStore = () => readFile(storeFile, "utf8").then(JSON.parse).catch(() => ({}));
    if (!body) {
      await viewWrites;
      const store = await loadStore(), item = Object.hasOwn(store, ns) ? store[ns] : { data: {}, version: 0 };
      return json(res, 200, { data: item.data, version: item.version });
    }
    const job = viewWrites.then(async () => {
      const store = await loadStore(), item = Object.hasOwn(store, ns) ? store[ns] : { data: {}, version: 0 };
      if (!Number.isInteger(body.version) || body.version !== item.version) return json(res, 409, { error: "State changed. Read it again.", version: item.version });
      if (typeof body.key !== "string" || !body.key || body.key.length > 120 || ["__proto__", "constructor", "prototype"].includes(body.key)) return json(res, 400, { error: "Invalid key." });
      const next = structuredClone(item.data);
      if (body.op === "set") next[body.key] = body.value;
      else if (body.op === "append") {
        if (Object.hasOwn(next, body.key) && !Array.isArray(next[body.key])) return json(res, 400, { error: "Value is not a list." });
        (next[body.key] ??= []).push(body.value);
      } else if (body.op === "delete") delete next[body.key];
      else return json(res, 400, { error: "Invalid operation." });
      store[ns] = { data: next, version: item.version + 1 };
      if (JSON.stringify(store).length > 500_000) return json(res, 413, { error: "Store full." });
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const temp = storeFile + "." + randomUUID() + ".tmp";
      await writeFile(temp, JSON.stringify(store), { mode: 0o600 });
      await rename(temp, storeFile);
      return json(res, 200, { data: next, version: item.version + 1 });
    });
    viewWrites = job.catch(() => {}); return job;
  }

  /** Handles /local/people/* for an already-identified person ("owner" or a member's book name). */
  async function handle(req, res, who, auth = {}) {
    const url = new URL(req.url, "http://x"), p = url.pathname;
    if (!p.startsWith("/local/people")) return false;
    try {
      if (await routeMail(req, res, who)) return true;
      if (p === "/local/people/view-store") { await handleViewStore(req, res, url, who); return true; }
      if (p.startsWith("/local/people/gifs") && req.method === "GET") {
        if (!Object.hasOwn(names, who) || BOTS.has(who)) return json(res, 403, { error: "Sign in to use GIFs." }), true;
        if (!gifs) return json(res, p === "/local/people/gifs" ? 200 : 503, p === "/local/people/gifs" ? { configured: false } : { error: "GIFs aren't connected yet." }), true;
        if (p === "/local/people/gifs") return json(res, 200, await gifs.config()), true;
        if (p === "/local/people/gifs/search") return json(res, 200, await gifs.search(url.searchParams.get("q") ?? "")), true;
        if (p === "/local/people/gifs/resolve") return json(res, 200, await gifs.resolve(String(url.searchParams.get("ids") ?? "").split(","))), true;
      }
      if (p === "/local/people/history" && req.method === "GET") {
        await loadState(); await loadReactions(); touch(who, false);
        const party = await resolveMailParty(who);
        const mailView = party ? { ...(await mail.summary(party)), asks: ["claude", "grok", "codex", "ai"].filter((id) => agents[id]) } : null;
        return json(res, 200, { me: who, names, messages: (await messages()).filter((m) => visibleTo(m, who)).slice(-200).map((m) => messageView(m, who)), presence: presenceView(who), ownerAgentRepliesPrivate: false, agents: Object.keys(agents), active: activeFor(who), running: runningView(who), permissions: permissionsView(), mail: mailView }), true;
      }
      if (p === "/local/people/stream" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        res.write(`data: ${JSON.stringify({ type: "presence", presence: presenceView(who) })}\n\n`);
        await loadState(); await loadReactions();
        res.write(`data: ${JSON.stringify({ type: "agent-state", running: runningView(who) })}\n\n`);
        res.write(`data: ${JSON.stringify({ type: "permissions", permissions: permissionsView() })}\n\n`);
        listeners.set(res, who); touch(who, false);
        const party = await resolveMailParty(who);
        if (party) { mail.watch(res, party); res.write(`data: ${JSON.stringify({ type: "mail", unread: await mail.unread(party) })}\n\n`); }
        const beat = setInterval(() => { res.write(": ping\n\n"); touch(who, presence.get(who)?.typing && now() - presence.get(who).typingAt < 6000); }, 20_000); beat.unref?.();
        req.on("close", () => { clearInterval(beat); listeners.delete(res); if (party) mail.unwatch(res); });
        return true;
      }
      if (req.method !== "POST") return json(res, 405, { error: "Not allowed." }), true;
      const origin = req.headers.origin, host = req.headers["x-forwarded-host"] ?? req.headers.host;
      try { if (!origin || new URL(origin).host !== host) return json(res, 403, { error: "Cross-site request rejected." }), true; } catch { return json(res, 403, { error: "Cross-site request rejected." }), true; }
      if (p === "/local/people/permission") {
        await permissionAction(who, await readBody(req));
        return json(res, 200, { ok: true, permissions: permissionsView() }), true;
      }
      if (p === "/local/people/stop") {
        if (who !== "owner") return json(res, 403, { error: "Owner only." }), true;
        const body = await readBody(req);
        if (!currentRun || !currentRun.ownerDirected || (body.id != null && body.id !== currentRun.id)) return json(res, 409, { error: "That owner turn is no longer running." }), true;
        currentRun.controller.abort();
        return json(res, 200, { ok: true, stopped: true }), true;
      }
      if (p === "/local/people/presence") { const b = await readBody(req); touch(who, b.typing); return json(res, 200, { ok: true }), true; }
      if (p === "/local/people/react") return json(res, 200, { ok: true, message: await react(who, await readBody(req)) }), true;
      if (p === "/local/people/send") {
        const body = await readBody(req), t = String(body.text ?? "").trim().slice(0, 4000);
        let gif;
        if (body.gif != null) {
          if (typeof body.gif !== "object" || Array.isArray(body.gif) || Object.keys(body.gif).length !== 1 || typeof body.gif.id !== "string" || !/^[A-Za-z0-9]{1,80}$/.test(body.gif.id)) return json(res, 400, { error: "Choose a GIPHY GIF." }), true;
          gif = { id: body.gif.id };
        }
        if (!t && !gif) return json(res, 400, { error: "Type a message first." }), true;
        const msg = await accept(who, t, { visibility: body.visibility, replyTo: body.replyTo, gif }, auth);
        json(res, 200, { ok: true, message: messageView(msg, who) });
        return true;
      }
      return json(res, 404, { error: "Not found." }), true;
    } catch (e) { if (!res.headersSent) json(res, e.status ?? 500, { error: e.message }); return true; }
  }
  return { handle, post, messages, names };
}
