import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { shouldRoll, recentTurns, handoffPrompt, stripHandoff, rollLimit, ROLL_BYTES } from "../local-host/chat-rollover.mjs";

const line = (type, text, extra = {}) => JSON.stringify({ type, message: { id: extra.id, content: type === "user" ? text : [{ type: "text", text }] }, ...extra });

test("rolls only at or past the size limit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "roll-")), f = join(dir, "a.jsonl");
  await writeFile(f, "x".repeat(100));
  assert.equal(await shouldRoll(f, 101), false);
  assert.equal(await shouldRoll(f, 100), true);
  assert.equal(await shouldRoll(join(dir, "missing.jsonl"), 1), false);
  assert.equal(await shouldRoll(null), false);
  assert.equal(rollLimit({}), ROLL_BYTES);
  assert.equal(rollLimit({ CHAT_ROLL_MB: "5" }), 5 * 1024 * 1024);
});

test("handoff carries recent turns from the tail and hides from bubbles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "roll-")), f = join(dir, "b.jsonl");
  const rows = [];
  for (let i = 0; i < 20; i++) { rows.push(line("user", `question ${i}`)); rows.push(line("assistant", `answer ${i}`, { id: "m" + i })); }
  rows.push(line("user", "<system-reminder>noise</system-reminder>"));
  rows.push(JSON.stringify({ type: "user", isSidechain: true, message: { content: "side" } }));
  await writeFile(f, "junk-half-line\n" + rows.join("\n") + "\n");
  const turns = await recentTurns(f, { tailBytes: 2000 });
  assert.equal(turns.length, 8);
  assert.deepEqual(turns.at(-1), { role: "assistant", text: "answer 19" });
  assert.equal(turns.at(-2).text, "question 19");
  const p = handoffPrompt({ fromId: "old-id", title: "Big chat", file: f, turns }, "What next?");
  assert.match(p, /from="old-id"/); assert.match(p, /answer 19/); assert.match(p, new RegExp(f.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")));
  assert.ok(p.endsWith("What next?"));
  assert.equal(stripHandoff(p), "What next?");
  assert.equal(stripHandoff("plain"), "plain");
});

test("server starts a fresh conversation with a handoff when the transcript is too big", async () => {
  const home = await mkdtemp(join(tmpdir(), "roll-home-")), data = await mkdtemp(join(tmpdir(), "roll-data-"));
  const old = "11111111-2222-3333-4444-555555555555";
  await mkdir(join(home, ".claude/projects/-home"), { recursive: true });
  await writeFile(join(home, ".claude/projects/-home", old + ".jsonl"), [line("user", "fix the lag"), line("assistant", "shipped e179e93", { id: "a" })].join("\n") + "\n" + "{}\n".repeat(400));
  process.env.HOME = home;
  const { createLocalTools } = await import("../local-host/local-tools.mjs?roll=" + Date.now());
  const calls = [];
  const spawnProcess = (bin, args) => {
    const p = new EventEmitter(); p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.stdin = new PassThrough(); p.pid = 0; p.kill = () => {};
    let input = "", raw = ""; p.stdin.on("data", (d) => { raw += d; const i = raw.indexOf("\n"); if (i < 0 || input) return; input = JSON.parse(raw.slice(0, i)).message.content; p.stdout.write(JSON.stringify({ type: "result", result: "ok" }) + "\n"); }); p.stdin.on("end", () => { calls.push({ args, input }); p.stdout.end(); setImmediate(() => p.emit("close", 0, null)); });
    return p;
  };
  const launches = { prepare: async ({ sessionId }) => ({ instructions: "", workspace: { cwd: home, sourceCwd: home, isolated: false }, processEnv: {}, task: { id: "t" }, sessionId }), coordination: { attachProcess() {}, update() {}, finish() {} } };
  async function send(env, sessionId) {
    const tools = createLocalTools({ DATA_DIR: data, ...env }, { agentLaunches: launches, spawnProcess });
    const handle = tools.handle ?? tools;
    const body = JSON.stringify({ prompt: "keep going", sessionId });
    const req = Object.assign(new PassThrough(), { method: "POST", url: "/local/claude", headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, socket: { remoteAddress: "127.0.0.1" } });
    let out = ""; const res = { writeHead() {}, write(s) { out += s; }, end(s) { if (s) out += s; this.writableEnded = true; }, destroyed: false, writableEnded: false };
    const done = handle(req, res); req.end(body); await done;
    for (let i = 0; i < 50 && !res.writableEnded; i++) await new Promise((r) => setTimeout(r, 10));
    return out;
  }
  // Under the limit: resumes as before.
  let out = await send({ CHAT_ROLL_MB: "1" }, old);
  assert.ok(calls.at(-1).args.includes("--resume"));
  assert.equal(calls.at(-1).input, "keep going");
  assert.doesNotMatch(out, /local_rollover/);
  // Over the limit (tiny limit): no --resume, handoff before the message, page told.
  out = await send({ CHAT_ROLL_MB: "0.0001" }, old);
  assert.ok(!calls.at(-1).args.includes("--resume"));
  assert.match(calls.at(-1).input, /^<chat-handoff from="11111111-/);
  assert.match(calls.at(-1).input, /shipped e179e93/);
  assert.ok(calls.at(-1).input.endsWith("keep going"));
  assert.match(out, /"type":"local_rollover","from":"11111111-/);
});
