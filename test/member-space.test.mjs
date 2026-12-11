import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemberSpace, thinkFilter } from "../local-host/member-space.mjs";
import { createCoop } from "../local-host/coop.mjs";

const OWNER = "owner@example.com", FRIEND = "friend@example.com";

// A fake Ollama: streams "<think>…</think>Hello there" in pieces and records what it was sent.
function fakeOllama() {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c; seen.push({ path: req.url, body: JSON.parse(b || "{}") });
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    for (const piece of ["<thi", "nk>plan</think>", "\n\nHello", " there"]) res.write(JSON.stringify({ message: { content: piece }, done: false }) + "\n");
    res.end(JSON.stringify({ message: { content: "" }, done: true }) + "\n");
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${srv.address().port}`, seen, close: () => srv.close() })));
}

// The real gate order from serve.mjs: member space first, then the co-op wall; anything that falls through is "served".
function app(dataDir) {
  const space = createMemberSpace({ dataDir, ownerLogin: OWNER }), coop = createCoop({ dataDir, ownerLogin: OWNER });
  const srv = http.createServer(async (req, res) => {
    const m = await space.memberOf(req);
    if (m) { if (await space.handle(req, res, m)) return; }
    else if (coop.wall(req, res)) return;
    res.writeHead(200, { "content-type": "text/plain" }); res.end("SERVED " + req.url);
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok({ base: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() })));
}
const as = (login, extra = {}) => ({ "x-forwarded-for": "100.1.2.3", "x-forwarded-host": "pop-os.example", ...(login ? { "tailscale-user-login": login } : {}), ...extra });

test("think blocks are stripped from streamed replies", () => {
  const f = thinkFilter();
  assert.equal(["<thi", "nk>x</think>", " Hi", "!"].map((c) => f(c)).join(""), "Hi!");
  const g = thinkFilter();
  assert.equal(["Plain", " text"].map((c) => g(c)).join(""), "Plain text");
});

test("a member gets their own chat on their own model; owner routes stay closed", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "member-")), ai = await fakeOllama();
  writeFileSync(join(dataDir, "members.json"), JSON.stringify({ [FRIEND]: { name: "Friend", ollama: ai.url, model: "qwen3:8b" } }));
  const { base, close } = await app(dataDir);
  try {
    const h = as(FRIEND, { origin: "http://pop-os.example", "content-type": "application/json" });
    // Chat streams the model's answer, minus the reasoning block.
    const r = await fetch(base + "/local/claude", { method: "POST", headers: h, body: JSON.stringify({ prompt: "hi" }) });
    assert.equal(r.status, 200);
    const events = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
    const sid = events.find((e) => e.type === "system").session_id;
    assert.equal(events.at(-1).type, "result");
    assert.equal(events.at(-1).result, "Hello there");
    assert.equal(ai.seen[0].path, "/api/chat");
    assert.equal(ai.seen[0].body.model, "qwen3:8b");
    // History and the session list are the member's own.
    const hist = await (await fetch(base + `/local/claude/history?id=${sid}`, { headers: h })).json();
    assert.deepEqual(hist.messages.map((m) => m.role), ["user", "assistant"]);
    const list = await (await fetch(base + "/local/claude/sessions", { headers: h })).json();
    assert.equal(list.sessions[0].id, sid);
    assert.ok(existsSync(join(dataDir, "members", "friend-example-com", "chats", sid + ".json")));
    // Store is scoped to the member.
    await fetch(base + "/local/store", { method: "POST", headers: h, body: JSON.stringify({ ns: "prefs", op: "set", key: "k", value: 1 }) });
    assert.deepEqual((await (await fetch(base + "/local/store?ns=prefs", { headers: h })).json()).data, { k: 1 });
    assert.ok(readFileSync(join(dataDir, "members", "friend-example-com", "store", "prefs.json"), "utf8").includes('"k"'));
    // Everything else the owner has is refused.
    for (const p of ["/local/term", "/local/photos", "/local/health/api/summary", "/local/resources", "/local/codexchat/sessions", "/local/together/sessions", "/local/upload", "/api/onepay", "/api/data-hub", "/mcp", "/local/connections"]) {
      const x = await fetch(base + p, { headers: h });
      assert.equal(x.status, 403, p);
    }
    // Static app files fall through to the normal server.
    assert.equal(await (await fetch(base + "/app.mjs", { headers: h })).text(), "SERVED /app.mjs");
    // Cross-site writes are refused.
    const cs = await fetch(base + "/local/claude", { method: "POST", headers: { ...h, origin: "http://evil.example" }, body: "{}" });
    assert.equal(cs.status, 403);
  } finally { close(); ai.close(); }
});

test("unknown logins still hit the co-op wall; proxied requests without a login are never the owner", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "member-"));
  writeFileSync(join(dataDir, "members.json"), "{}");
  const { base, close } = await app(dataDir);
  try {
    const stranger = await fetch(base + "/local/claude/sessions", { headers: as("stranger@example.com"), redirect: "manual" });
    assert.equal(stranger.status, 302);
    const anon = await fetch(base + "/", { headers: as(null), redirect: "manual" });
    assert.equal(anon.status, 302, "proxied request without identity must not be treated as the owner");
    const owner = await fetch(base + "/", { headers: as(OWNER) });
    assert.equal(await owner.text(), "SERVED /");
    const local = await fetch(base + "/");
    assert.equal(await local.text(), "SERVED /");
  } finally { close(); }
});

test("a member whose AI is off gets a plain error, not a crash", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "member-"));
  writeFileSync(join(dataDir, "members.json"), JSON.stringify({ [FRIEND]: { name: "Friend", ollama: "http://127.0.0.1:9", model: "m" } }));
  const { base, close } = await app(dataDir);
  try {
    const r = await fetch(base + "/local/claude", { method: "POST", headers: as(FRIEND, { origin: "http://pop-os.example" }), body: JSON.stringify({ prompt: "hi" }) });
    const events = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.match(events.find((e) => e.type === "local_error").error, /Can't reach your AI/);
  } finally { close(); }
});
