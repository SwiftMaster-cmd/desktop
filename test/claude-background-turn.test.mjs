import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

// A resumed chat first finishes a leftover background event, then answers the message. The page must get the answer,
// not stop at the background turn's result (the owner saw replies "stop" while the answer kept coming).
test("a leftover background turn doesn't end the owner's reply", async () => {
  const home = await mkdtemp(join(tmpdir(), "bg-home-")), data = await mkdtemp(join(tmpdir(), "bg-data-"));
  await mkdir(join(home, ".claude/projects"), { recursive: true });
  process.env.HOME = home;
  const { createLocalTools } = await import("../local-host/local-tools.mjs?bg=" + Date.now());
  const ev = (o) => JSON.stringify(o) + "\n";
  const spawnProcess = () => {
    const p = new EventEmitter(); p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.stdin = new PassThrough(); p.pid = 0; p.kill = () => {};
    let raw = "", started = false, ended = false;
    p.stdin.on("end", () => { ended = true; }); p.stdin.on("data", (d) => {
      raw += d; if (started || !raw.includes("\n")) return; started = true;
      const prompt = JSON.parse(raw.slice(0, raw.indexOf("\n"))).message.content;
      const w = (o) => p.stdout.write(ev(o));
      w({ type: "system", subtype: "init", session_id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" });
      w({ type: "user", message: { role: "user", content: "<task-notification>job stopped</task-notification>" } });
      w({ type: "assistant", message: { content: [{ type: "text", text: "No response requested." }] } });
      w({ type: "result", subtype: "success", result: "No response requested.", duration_ms: 800 });
      setTimeout(() => {
        if (ended) { p.emit("close", 0, null); return; } // input closed early: the CLI exits before answering
        w({ type: "user", isReplay: true, message: { role: "user", content: prompt } });
        w({ type: "assistant", message: { content: [{ type: "text", text: "Yes, it restarted." }] } });
        w({ type: "result", subtype: "success", result: "Yes, it restarted.", duration_ms: 3000 });
        setTimeout(() => p.emit("close", 0, null), 10);
      }, 30);
    });
    return p;
  };
  const launches = { prepare: async () => ({ instructions: "", workspace: { cwd: home, sourceCwd: home, isolated: false }, processEnv: {}, task: { id: "t" } }), coordination: { attachProcess() {}, update() {}, finish() {} } };
  const tools = createLocalTools({ DATA_DIR: data }, { agentLaunches: launches, spawnProcess });
  const handle = tools.handle ?? tools;
  const req = Object.assign(new PassThrough(), { method: "POST", url: "/local/claude", headers: { host: "127.0.0.1", origin: "http://127.0.0.1" }, socket: { remoteAddress: "127.0.0.1" } });
  let out = ""; const res = { writeHead() {}, write(s) { out += s; }, end(s) { if (s) out += s; this.writableEnded = true; }, destroyed: false, writableEnded: false };
  const done = handle(req, res); req.end(JSON.stringify({ prompt: "Did it restart?" })); await done;
  for (let i = 0; i < 100 && !res.writableEnded; i++) await new Promise((r) => setTimeout(r, 10));
  const events = out.trim().split("\n").map((l) => JSON.parse(l));
  const results = events.filter((e) => e.type === "result");
  assert.equal(results.length, 1, "exactly one final result");
  assert.equal(results[0].result, "Yes, it restarted.");
  assert.ok(!out.includes("No response requested."), "background words stay out of the reply");
  assert.ok(events.some((e) => e.type === "local_background_result"));
});
