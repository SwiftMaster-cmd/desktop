import test from "node:test";
import assert from "node:assert/strict";
import { peopleAgentMarkup, peopleViewDocument } from "../public/people-rich.mjs";
import { peoplePromptWithFiles, createPeopleStoreClient } from "../public/people-chat.mjs";

test("People rich replies render only agents, preserve Kit source, and exclude private replies for guests", () => {
  const text = 'Ready.\n\n```view\n<script>kit.note("hello");kit.know({});</script>\n```\n\n```choices\n- Add a test\n```';
  assert.equal(peopleAgentMarkup({ from: "guest", text }, "owner"), null);
  assert.equal(peopleAgentMarkup({ from: "owner", text }, "owner"), null);
  assert.equal(peopleAgentMarkup({ from: "codex", text, visibility: "owner" }, "guest"), null);
  const shared = peopleAgentMarkup({ from: "codex", text }, "guest");
  assert.match(shared, /ct-view-src/);
  assert.match(shared, /ct-choice/);
  assert.ok(!shared.includes('<script>kit.note'), "view scripts remain escaped until sandbox hydration");
  assert.match(peopleAgentMarkup({ from: "claude", text: '<img src=x onerror="alert(1)">' }, "owner"), /&lt;img/);
});

test("People views have real closing scripts and deny network, parent origin and nested frames", () => {
  const document = peopleViewDocument("<p>Fixture</p>", { id: "qa-frame" });
  assert.match(document, /connect-src 'none'/);
  assert.match(document, /frame-src 'none'/);
  assert.match(document, /form-action 'none'/);
  assert.match(document, /<\/script><\/head><body><p>Fixture/);
  assert.ok(!document.includes("allow-same-origin"));
});

test("file prompts start with an agent tag even if the prose contains an inline mention", () => {
  assert.equal(peoplePromptWithFiles("hello", []), "hello");
  assert.match(peoplePromptWithFiles("ask @claude about this", ["/uploads/a.png"]), /^@codex ask @claude/);
  assert.match(peoplePromptWithFiles("@claude! inspect", ["/uploads/a.png"]), /^@claude! inspect\n/);
  assert.match(peoplePromptWithFiles("", ["/uploads/a.png"]), /^@codex Take a look/);
});

test("view writes read current versions and serialize same-room namespaces", async () => {
  const requests = []; let version = 0, data = {};
  const client = createPeopleStoreClient({ accessEpoch: () => "room-a", request: async (url, options = {}) => {
    requests.push({ url, body: options.body && JSON.parse(options.body) });
    if (!options.body) return { ok: true, json: async () => ({ version, data }) };
    const body = JSON.parse(options.body); assert.equal(body.version, version);
    version++; data = { ...data, [body.key]: body.value };
    return { ok: true, status: 200, json: async () => ({ version, data }) };
  } });
  await Promise.all([client({ room: "a", message: "one", ns: "game", op: "set", key: "a", value: 1 }), client({ room: "a", message: "two", ns: "game", op: "set", key: "b", value: 2 })]);
  assert.deepEqual(requests.map((r) => r.body?.version ?? "read"), ["read", 0, "read", 1]);
  assert.deepEqual(data, { a: 1, b: 2 });
});

test("a locked or switched room cannot finish an old storage read or issue a stale write", async () => {
  let epoch = 1, release; const barrier = new Promise((r) => { release = r; }); const calls = [];
  const client = createPeopleStoreClient({ accessEpoch: () => epoch, request: async (_url, options = {}) => {
    calls.push(options); await barrier; return { ok: true, json: async () => ({ version: 0, data: {} }) };
  } });
  const write = client({ room: "a", message: "one", ns: "game", op: "set", key: "a", value: 1 });
  await new Promise((r) => setImmediate(r)); epoch = null; release();
  await assert.rejects(write, /unavailable/);
  assert.equal(calls.length, 1);
});

test("a version conflict rereads but does not blindly retry an owner-approved state mutation", async () => {
  const methods = [];
  const client = createPeopleStoreClient({ accessEpoch: () => 1, request: async (_url, options = {}) => {
    methods.push(options.method ?? "GET");
    return options.method === "POST" ? { ok: false, status: 409, json: async () => ({ error: "changed" }) } : { ok: true, json: async () => ({ version: 2, data: {} }) };
  } });
  await assert.rejects(client({ room: "a", message: "one", ns: "game", op: "set", key: "a", value: 1 }), /changed/);
  assert.deepEqual(methods, ["GET", "POST", "GET"]);
});
