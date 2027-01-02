import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemberLanes, cleanLane, automationFor } from "../local-host/member-lanes.mjs";

const setup = async () => { const d = await mkdtemp(join(tmpdir(), "lanes-")); return { d, L: createMemberLanes({ dataDir: d }) }; };

test("cleanLane drops bad entries and clamps", () => {
  const { lane, problems } = cleanLane({ ai: { system: "x", model: "bad model!" }, schedules: [{ id: "a", everyMin: 1, run: "scripts/a.mjs" }, { id: "b", everyMin: 10, run: "../../x.mjs" }, { id: "c", everyMin: 10, run: "scripts/c.mjs" }], automations: [{ id: "hi", match: "^hi", reply: "yo" }, { id: "x", match: "(" }], evil: 1 });
  assert.equal(lane.ai.model, ""); assert.deepEqual(lane.schedules.map((s) => s.id), ["c"]); assert.equal(lane.automations.length, 1); assert.equal(problems.length, 3); assert.equal(lane.evil, undefined);
  assert.equal(automationFor(lane, "Hi there").reply, "yo"); assert.equal(automationFor(lane, "nope"), null);
});

test("lane gets git with branches, commit and undo", async () => {
  const { L } = await setup();
  await L.ensure("gabe");
  assert.match((await L.gitOp("gabe", { op: "log" })).out, /Start my lane/);
  assert.ok((await L.gitOp("gabe", { op: "branch", branch: "try-bot" })).ok);
  await writeFile(join(L.laneDir("gabe"), "scripts", "bot.mjs"), "console.log(1)\n");
  assert.ok((await L.gitOp("gabe", { op: "commit", message: "bot" })).ok);
  assert.match((await L.gitOp("gabe", { op: "branches" })).out, /\* try-bot/);
  assert.ok((await L.gitOp("gabe", { op: "undo" })).ok);
  await assert.rejects(L.gitOp("gabe", { op: "branch", branch: "../x" }), /Bad branch/);
  await assert.rejects(L.gitOp("gabe", { op: "push" }), /Unknown git op/);
});

test("sandbox: no network, no home, no other lanes; writes only its own lane", async () => {
  const { d, L } = await setup();
  await L.ensure("a"); await L.ensure("b");
  await writeFile(join(d, "members", "b", "build", "secret.txt"), "B-SECRET");
  await writeFile(join(d, "members.json"), '{"owner":1}');
  await writeFile(join(L.laneDir("a"), "scripts", "probe.mjs"), `
import { readFileSync, writeFileSync, existsSync } from "node:fs";
const r = {};
try { await fetch("http://127.0.0.1:3000/local/status"); r.net = "OPEN"; } catch { r.net = "closed"; }
try { await fetch("https://example.com"); r.web = "OPEN"; } catch { r.web = "closed"; }
r.home = existsSync("${process.env.HOME}") ? "SEEN" : "hidden";
r.other = existsSync("${join(d, "members", "b")}") ? "SEEN" : "hidden";
r.members = existsSync("${join(d, "members.json")}") ? "SEEN" : "hidden";
r.vault = existsSync("${process.env.HOME}/Vault") ? "SEEN" : "hidden";
try { writeFileSync("/usr/x", "1"); r.usr = "WROTE"; } catch { r.usr = "ro"; }
writeFileSync("/lane/out.txt", "ok");
console.log(JSON.stringify(r));`);
  const r = await L.run("a", "scripts/probe.mjs");
  assert.ok(r.ok, r.out);
  assert.deepEqual(JSON.parse(r.out.trim().split("\n").pop()), { net: "closed", web: "closed", home: "hidden", other: "hidden", members: "hidden", vault: "hidden", usr: "ro" });
  assert.equal(await readFile(join(L.laneDir("a"), "out.txt"), "utf8"), "ok");
});

test("runaway job is killed at its cap; git hooks never run", async () => {
  const d = await mkdtemp(join(tmpdir(), "lanes-"));
  const L = createMemberLanes({ dataDir: d });
  await L.ensure("a");
  const dir = L.laneDir("a");
  await mkdir(join(dir, ".git", "hooks"), { recursive: true });
  await writeFile(join(dir, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch ${d}/HOOK_RAN\n`, { mode: 0o755 });
  await writeFile(join(dir, "f.txt"), "x");
  await L.gitOp("a", { op: "commit", message: "x" });
  await assert.rejects(readFile(join(d, "HOOK_RAN")));
  await writeFile(join(dir, "scripts", "spin.mjs"), "while(true){}");
  const fast = createMemberLanes({ dataDir: d });
  const t0 = Date.now(); const r = await fast.run("a", "scripts/spin.mjs");
  assert.equal(r.ok, false); assert.ok(Date.now() - t0 < 70_000);
});

test("schedules run when due, once per pass; owner pause stops them", async () => {
  const d = await mkdtemp(join(tmpdir(), "lanes-")); let t = 1e12;
  const L = createMemberLanes({ dataDir: d, now: () => t });
  await L.ensure("a");
  await writeFile(join(L.laneDir("a"), "lane.json"), JSON.stringify({ schedules: [{ id: "hi", everyMin: 5, run: "scripts/hello.mjs" }] }));
  assert.equal((await L.tick()).length, 1);
  assert.equal((await L.tick()).length, 0);
  t += 5 * 60_000; assert.equal((await L.tick())[0].ok, true);
  const res = { code: 0, body: null }, json = (r, c, b) => { res.code = c; res.body = b; };
  await L.ownerHandle({ url: "/local/lanes/admin", method: "POST" }, res, { readBody: async () => ({ op: "pause", slug: "a" }), json });
  t += 5 * 60_000; assert.equal((await L.tick()).length, 0);
  assert.equal((await L.run("a", "scripts/hello.mjs")).error, "Your lane is paused by the owner.");
});

test("member routes are scoped to the caller's slug, never the body", async () => {
  const { L } = await setup();
  const res = {}, json = (r, c, b) => { res.code = c; res.body = b; };
  await L.handle({ url: "/local/lanes/config", method: "PUT" }, res, { slug: "a" }, { readBody: async () => ({ slug: "b", lane: { ai: { system: "be a pirate" } } }), json });
  assert.equal((await L.lane("a")).ai.system, "be a pirate");
  assert.equal((await L.lane("b")).ai.system, "");
});

test("lane overlay applies to that member only; owner never gets it; lane routes need no owner data", async () => {
  const { createMemberSpace } = await import("../local-host/member-space.mjs");
  const d = await mkdtemp(join(tmpdir(), "lanes-"));
  await writeFile(join(d, "members.json"), JSON.stringify({ "a@x.com": { name: "A", ollama: "http://x" }, "b@x.com": { name: "B", ollama: "http://x" } }));
  const lanes = createMemberLanes({ dataDir: d });
  await lanes.ensure("a-x-com");
  await writeFile(join(lanes.laneDir("a-x-com"), "lane.json"), JSON.stringify({ ai: { system: "Talk like a pirate.", model: "llama3:8b" }, automations: [{ id: "gm", match: "^gm$", reply: "gm to you" }] }));
  const space = createMemberSpace({ dataDir: d, ownerLogin: "owner@x.com", lanes });
  const req = (login) => ({ headers: { "x-forwarded-for": "100.1.2.3", "x-forwarded-host": "h", "tailscale-user-login": login }, socket: { remoteAddress: "127.0.0.1" } });
  const a = await space.memberOf(req("a@x.com")), b = await space.memberOf(req("b@x.com"));
  assert.match(a.system, /pirate/); assert.equal(a.model, "llama3:8b"); assert.equal(automationFor(a.lane, "gm").reply, "gm to you");
  assert.doesNotMatch(b.system, /pirate/); assert.equal(automationFor(b.lane, "gm"), null);
  assert.equal(await space.memberOf(req("owner@x.com")), null);
});

test("harvest tracks each new member commit once, with files and kinds; owner can keep/skip and read the diff", async () => {
  const d = await mkdtemp(join(tmpdir(), "lanes-")); const told = [];
  const L = createMemberLanes({ dataDir: d, onChanges: (x) => told.push(...x) });
  await L.ensure("a");
  assert.equal((await L.harvest()).length, 0); // the starter commit is not a change
  await L.gitOp("a", { op: "branch", branch: "streak-bot" });
  await writeFile(join(L.laneDir("a"), "scripts", "streak.mjs"), "console.log('streak')\n");
  await L.gitOp("a", { op: "commit", message: "Add a streak bot" });
  const fresh = await L.harvest();
  assert.equal(fresh.length, 1); assert.equal(told.length, 1);
  assert.equal(fresh[0].message, "Add a streak bot"); assert.deepEqual(fresh[0].kinds, ["script"]); assert.deepEqual(fresh[0].branches, ["streak-bot"]); assert.equal(fresh[0].add, 1);
  assert.equal((await L.harvest()).length, 0); // never reported twice
  assert.match((await L.changeDiff(fresh[0].id)).patch, /streak/);
  await L.markChange(fresh[0].id, "keep");
  assert.equal((await L.changes()).length, 0); assert.equal((await L.changes({ status: "keep" })).length, 1);
  await assert.rejects(L.changeDiff("a:../../x"), /Bad change id/);
});

test("uncommitted edits are autosaved and tracked", async () => {
  const d = await mkdtemp(join(tmpdir(), "lanes-")); const L = createMemberLanes({ dataDir: d });
  await L.ensure("a"); await writeFile(join(L.laneDir("a"), "lane.json"), JSON.stringify({ ai: { system: "short answers" } }));
  const f = await L.harvest(); assert.equal(f.length, 1); assert.equal(f[0].message, "Autosave"); assert.deepEqual(f[0].kinds, ["config"]);
});

test("member AI is told risk switching is already automatic (Gabe kept hearing 'no scheduler')", async () => {
  const { buildPrompt, regimeText } = await import("../local-host/room-agents.mjs");
  const f = join(await mkdtemp(join(tmpdir(), "rg-")), "regime.jsonl");
  await writeFile(f, JSON.stringify({ at: "2027-01-02T19:45:38Z", ratio: 0.79, profile: "high" }) + "\n");
  assert.match(regimeText("gabe", f), /ALREADY ON.*ratio 0\.79 → HIGH/s);
  assert.equal(regimeText("deeds", f), "");
  assert.match(buildPrompt({ label: "Claude", asker: { role: "member", name: "Gabe", book: "gabe" }, question: "x", hunt: { on: true } }), /Never say you can't switch profiles automatically/);
});
