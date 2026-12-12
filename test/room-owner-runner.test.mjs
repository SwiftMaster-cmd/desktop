import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRoomOwnerRunner } from "../local-host/room-owner-runner.mjs";
import { runRoomCli } from "../local-host/room-agents.mjs";

const ctx = (room = "r") => ({ room, asker: { role: "owner", name: "Owner" }, ownerOnly: true });
const jsonl = (...events) => events.map((e) => JSON.stringify(e)).join("\n") + "\n";
const codexReply = (id, text = "private answer") => jsonl({ type: "thread.started", thread_id: id }, { type: "item.completed", item: { type: "agent_message", text } }, { type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } });

async function fixture(t, run) {
  const dataDir = await mkdtemp(join(tmpdir(), "owner-room-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const calls = [], prepared = [], attached = [], updated = [], finished = [];
  const launches = {
    prepare: async (o) => {
      prepared.push(o);
      return { task: { id: "task-" + prepared.length }, workspace: { cwd: "/owner-home" }, processEnv: { ROOM_LAUNCH_TEST: "yes" }, instructions: "SHARED_LAUNCH_INSTRUCTIONS" };
    },
    coordination: {
      attachProcess: (...a) => attached.push(a), update: (...a) => updated.push(a), finish: (...a) => finished.push(a),
    },
  };
  const options = { dataDir, home: "/owner-home", sessionsFile: join(dataDir, "agent-sessions.json"), agentLaunches: launches,
    claudeBin: "claude-test", codexBin: "codex-test", replyFormat: "KIT_REPLY_FORMAT", codexReplyFormat: "CODEX_KIT_REPLY_FORMAT", tracker: () => null,
    run: async (bin, args, o) => { calls.push({ bin, args, ...o }); o.onSpawn?.({ pid: 321 }); return run ? run(bin, args, o, calls.length) : bin === "claude-test" ? jsonl({ type: "result", result: "private answer" }) : codexReply("codex-native-room"); },
  };
  return { dataDir, calls, prepared, attached, updated, finished, options, owner: createRoomOwnerRunner(options) };
}

test("owner native sessions persist across runner instances with shared launcher/env/Kit on every turn", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.owner("claude", ctx(), "PRIVATE_PROMPT"), "private answer");
  assert.equal(await f.owner("codex", ctx(), "PRIVATE_PROMPT"), "private answer");
  const claudeId = f.calls[0].args[f.calls[0].args.indexOf("--session-id") + 1];
  const restored = createRoomOwnerRunner(f.options);
  await restored("claude", ctx(), "PRIVATE_FOLLOWUP");
  await restored("codex", ctx(), "PRIVATE_FOLLOWUP");
  assert.equal(f.calls[2].args[f.calls[2].args.indexOf("--resume") + 1], claudeId);
  assert.deepEqual(f.calls[3].args.slice(0, 2), ["exec", "resume"]);
  assert.ok(f.calls[3].args.includes("codex-native-room"));
  for (const call of f.calls) {
    assert.equal(call.cwd, "/owner-home"); assert.deepEqual(call.env, { ROOM_LAUNCH_TEST: "yes" });
    assert.ok(call.args.some((a) => a.includes("SHARED_LAUNCH_INSTRUCTIONS")));
    assert.ok(call.args.some((a) => a.includes(call.bin === "claude-test" ? "KIT_REPLY_FORMAT" : "CODEX_KIT_REPLY_FORMAT")));
    assert.ok(!call.args.includes("--ephemeral") && !call.args.includes("--strict-mcp-config"), "owner keeps installed registrations");
  }
  assert.equal(f.attached.length, 4);
  assert.ok(f.updated.some((a) => a[1].sessionId === "codex-native-room"));
  assert.ok(!JSON.stringify(f.prepared).includes("PRIVATE_PROMPT") && !JSON.stringify(f.finished).includes("private answer"), "private data never enters shared ledger");
  const metadata = JSON.parse(await readFile(f.options.sessionsFile, "utf8"));
  assert.equal(metadata.schema, 3); assert.equal(metadata.sessions.length, 2);
  assert.ok(!JSON.stringify(metadata).includes("private answer"));
});

for (const provider of ["claude", "codex"]) test(`${provider} keeps private, shared, once-approved and session-approved native contexts separate`, async (t) => {
  const f = await fixture(t, (bin, args, _o, n) => bin === "claude-test" ? jsonl({ type: "result", result: "done" })
    : codexReply(args[1] === "resume" ? args.at(-2) : `native-context-${n}`, "done"));
  const shared = { ...ctx(), ownerOnly: false };
  const delegated = (kind, id, grantId) => ({ ...shared, delegation: { kind, id, grantId, requester: "guest", approvedBy: "owner", scope: "owner-tools" } });
  const idOf = (call) => provider === "claude" ? call.args.at(-1) : call.args[1] === "resume" ? call.args.at(-2) : null;

  await f.owner(provider, ctx(), "PRIVATE fixture");
  await f.owner(provider, shared, "SHARED fixture");
  await f.owner(provider, delegated("session", "proposal-1", "S-one"), "APPROVED fixture");
  await f.owner(provider, delegated("session", "proposal-2", "S-one"), "APPROVED followup");
  await f.owner(provider, delegated("session", "proposal-3", "S-two"), "OTHER session");
  await f.owner(provider, delegated("once", "proposal-4", "request:proposal-4"), "ONCE fixture");
  await f.owner(provider, delegated("once", "proposal-5", "request:proposal-5"), "OTHER once");

  for (const index of [0, 1, 2, 4, 5, 6]) assert.ok(!f.calls[index].args.includes("--resume") && f.calls[index].args[1] !== "resume", "a new audience or grant starts its own native context");
  assert.ok(f.calls[3].args.includes(provider === "claude" ? "--resume" : "resume"));
  if (provider === "claude") {
    assert.equal(idOf(f.calls[2]), idOf(f.calls[3]));
    assert.equal(new Set([0, 1, 2, 4, 5, 6].map((i) => idOf(f.calls[i]))).size, 6);
  } else assert.equal(idOf(f.calls[3]), "native-context-3");
  const restored = createRoomOwnerRunner(f.options);
  await restored(provider, delegated("session", "proposal-6", "S-one"), "AFTER restart");
  assert.equal(idOf(f.calls.at(-1)), provider === "claude" ? idOf(f.calls[2]) : "native-context-3");
  const rows = JSON.parse(await readFile(f.options.sessionsFile, "utf8")).sessions;
  assert.equal(rows.length, 6);
  assert.ok(rows.some((r) => r.audience === "owner" && r.scope === "owner"));
  assert.ok(rows.some((r) => r.audience === "shared" && r.scope === "owner"));
  assert.ok(rows.some((r) => r.audience === "shared" && r.scope === "session:S-one"));
  assert.ok(rows.some((r) => r.audience === "shared" && r.scope === "once:proposal-4"));
});

test("schema-2 sessions can resume privately but never seed a shared turn", async (t) => {
  const f = await fixture(t);
  await writeFile(f.options.sessionsFile, JSON.stringify({ schema: 2, sessions: [{ provider: "claude", room: "r", id: "legacy-sensitive-session" }] }));
  await f.owner("claude", { ...ctx(), ownerOnly: false }, "public request");
  assert.ok(f.calls[0].args.includes("--session-id"));
  assert.ok(!f.calls[0].args.includes("legacy-sensitive-session"));
  await f.owner("claude", ctx(), "private continuation");
  assert.ok(f.calls[1].args.includes("--resume") && f.calls[1].args.includes("legacy-sensitive-session"));
});

test("invalid delegation receipts cannot fall back to owner memory, and duplicate native IDs fail closed", async (t) => {
  const f = await fixture(t);
  for (const delegation of [false, {}, { kind: "session", id: "p", requester: "guest", approvedBy: "guest", scope: "owner-tools", grantId: "s" },
    { kind: "session", id: "p", requester: "guest", approvedBy: "owner", scope: "owner-tools", grantId: "" }]) {
    await assert.rejects(f.owner("claude", { ...ctx(), ownerOnly: false, delegation }, "q"), /permission receipt/);
  }
  await assert.rejects(f.owner("claude", { ...ctx(), delegation: { kind: "once", id: "p", requester: "guest", approvedBy: "owner", scope: "owner-tools" } }, "q"), /permission receipt/);
  assert.equal(f.calls.length, 0);
  await writeFile(f.options.sessionsFile, JSON.stringify({ schema: 3, sessions: [
    { provider: "claude", room: "r", audience: "owner", scope: "owner", id: "same-native" },
    { provider: "claude", room: "r", audience: "shared", scope: "owner", id: "same-native" },
  ] }));
  await assert.rejects(f.owner("claude", ctx(), "q"), /reuses a native conversation/);
  assert.equal(f.calls.length, 0);
});

test("a provider cannot replace a new audience's context with another audience's native ID", async (t) => {
  const f = await fixture(t);
  await f.owner("codex", ctx(), "private fixture");
  await assert.rejects(f.owner("codex", { ...ctx(), ownerOnly: false }, "shared fixture"), /reused another room conversation/);
  const rows = JSON.parse(await readFile(f.options.sessionsFile, "utf8")).sessions;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].audience, "owner");
  assert.equal(f.calls.length, 2, "failed native work is not replayed");
});

test("Codex honors only existing schema-1 Auto full-access opt-in and never changes its setting", async (t) => {
  const f = await fixture(t, (_b, _a, o, n) => codexReply("codex-access-" + n));
  await f.owner("codex", ctx("default"), "q");
  assert.equal(f.prepared[0].mode, "workspace-write");
  const configDir = join(f.dataDir, "codex-chat"); await mkdir(configDir);
  const config = join(configDir, "access.json");
  await writeFile(config, '{"schema":1,"autoFullAccess":true}');
  await f.owner("codex", ctx("opt-in"), "q");
  assert.equal(f.prepared[1].mode, "danger-full-access");
  assert.equal(await readFile(config, "utf8"), '{"schema":1,"autoFullAccess":true}');
  assert.ok(f.calls[1].args.includes('sandbox_mode="danger-full-access"'));
  await writeFile(config, '{"schema":9,"autoFullAccess":true}');
  await f.owner("codex", ctx("invalid"), "q");
  assert.equal(f.prepared[2].mode, "workspace-write");
});

test("legacy Claude metadata is preserved and migrated without touching history", async (t) => {
  const f = await fixture(t);
  await writeFile(f.options.sessionsFile, JSON.stringify({ legacy: "legacy-claude-session", other: "other-claude-session" }));
  await f.owner("claude", ctx("legacy"), "q");
  assert.ok(f.calls[0].args.includes("--resume") && f.calls[0].args.includes("legacy-claude-session"));
  await f.owner("claude", ctx("new-room"), "q");
  const metadata = JSON.parse(await readFile(f.options.sessionsFile, "utf8"));
  assert.equal(metadata.schema, 3);
  assert.ok(metadata.sessions.some((s) => s.room === "other" && s.id === "other-claude-session"));
  assert.equal(metadata.sessions.length, 3);
});

test("known legacy People/guest basenames resume against the new full room paths without mixing sessions", async (t) => {
  const f = await fixture(t), guest = "36b00e547f8e";
  await writeFile(f.options.sessionsFile, JSON.stringify({ room: "people-native", [guest]: "guest-native" }));
  await f.owner("claude", ctx(join(f.dataDir, "people-chat", "room.jsonl")), "q");
  await f.owner("claude", ctx(join(f.dataDir, "guests", guest + ".jsonl")), "q");
  assert.equal(f.calls[0].args.at(-1), "people-native");
  assert.equal(f.calls[1].args.at(-1), "guest-native");
  assert.ok(f.calls.every((c) => c.args.includes("--resume")));
});

test("failed resumed turns never start a fresh session or replay a request", async (t) => {
  const f = await fixture(t, (_bin, _args, _o, n) => { if (n === 2) throw new Error("PRIVATE raw failure"); return jsonl({ type: "result", result: "done" }); });
  await f.owner("claude", ctx(), "first");
  const original = await readFile(f.options.sessionsFile, "utf8");
  await assert.rejects(f.owner("claude", ctx(), "second"), /not replayed/);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls[1].args.includes("--resume"));
  assert.equal(await readFile(f.options.sessionsFile, "utf8"), original);
  assert.equal(f.finished.at(-1)[1], "failed");
  assert.ok(!JSON.stringify(f.finished).includes("PRIVATE"));
});

test("Codex saves its native ID before a failed execution resolves and never silently switches sessions", async (t) => {
  const f = await fixture(t, async (_bin, _args, o, n) => {
    if (n === 1) { o.onStdout(jsonl({ type: "thread.started", thread_id: "codex-failed-native" })); throw new Error("stopped"); }
    return codexReply("codex-failed-native", "continued");
  });
  await assert.rejects(f.owner("codex", ctx(), "first"), /not replayed/);
  assert.equal(JSON.parse(await readFile(f.options.sessionsFile, "utf8")).sessions[0].id, "codex-failed-native");
  assert.equal(await f.owner("codex", ctx(), "continue"), "continued");
  assert.ok(f.calls[1].args.includes("resume") && f.calls[1].args.includes("codex-failed-native"));
});

test("per-room/provider turns serialize; separate rooms keep distinct sessions", async (t) => {
  let release, started;
  const wait = new Promise((r) => { release = r; });
  const hasStarted = new Promise((r) => { started = r; });
  const f = await fixture(t, async (_b, _a, _o, n) => { if (n === 1) { started(); await wait; } return jsonl({ type: "result", result: "done" }); });
  const first = f.owner("claude", ctx("same"), "first"); await hasStarted;
  const second = f.owner("claude", ctx("same"), "second");
  const separate = f.owner("claude", ctx("other"), "other");
  await separate;
  assert.equal(f.calls.length, 2, "other room proceeds while same room waits");
  release(); await Promise.all([first, second]);
  assert.ok(f.calls[2].args.includes("--resume"));
  assert.notEqual(f.calls[0].args.at(-1), f.calls[1].args.at(-1));
  assert.equal(f.calls[0].args.at(-1), f.calls[2].args.at(-1));
});

test("abort stops only the supplied private run and keeps its session for explicit continuation", async (t) => {
  const controller = new AbortController(); let began;
  const started = new Promise((r) => { began = r; });
  const progress = [];
  const f = await fixture(t, async (_b, _a, o) => {
    assert.equal(o.signal, controller.signal); began();
    await new Promise((_r, reject) => o.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true }));
  });
  const running = f.owner("claude", { ...ctx(), signal: controller.signal, onProgress: (p) => progress.push(p.status) }, "q");
  await started; controller.abort();
  await assert.rejects(running, { name: "AbortError" });
  assert.equal(f.calls.length, 1); assert.equal(f.finished.at(-1)[1], "cancelled");
  assert.deepEqual(progress, ["working", "cancelled"]);
  assert.equal(JSON.parse(await readFile(f.options.sessionsFile, "utf8")).sessions.length, 1);
});

test("nonowners never enter native owner runtime; corrupt metadata is preserved", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.owner("claude", { asker: { role: "guest" } }, "q"), /Only the owner/);
  await writeFile(f.options.sessionsFile, "{broken");
  await assert.rejects(f.owner("claude", ctx(), "q"), /left intact/);
  assert.equal(f.calls.length, 0); assert.equal(await readFile(f.options.sessionsFile, "utf8"), "{broken");
});

test("native CLI timeout waits for its own process to exit before rejecting", async () => {
  let closed = false;
  await assert.rejects(runRoomCli(process.execPath, ["-e", "process.on('SIGTERM',()=>setTimeout(()=>process.exit(0),30));setInterval(()=>{},1000)"], {
    input: "", timeoutMs: 150, onSpawn: (proc) => proc.once("close", () => { closed = true; }),
  }), /took too long/);
  assert.equal(closed, true);
});

test("native CLI abort kills only its process and rejects after close", async () => {
  const controller = new AbortController(); let closed = false;
  await assert.rejects(runRoomCli(process.execPath, ["-e", "process.on('SIGINT',()=>setTimeout(()=>process.exit(0),30));console.log('ready');setInterval(()=>{},1000)"], {
    input: "", timeoutMs: 5000, signal: controller.signal,
    onSpawn: (proc) => proc.once("close", () => { closed = true; }),
    onStdout: () => controller.abort(),
  }), { name: "AbortError" });
  assert.equal(closed, true);
});
