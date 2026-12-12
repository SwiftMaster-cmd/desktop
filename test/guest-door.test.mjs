import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuestDoor } from "../local-host/guest-door.mjs";
import { createPeopleChat } from "../local-host/people-chat.mjs";

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "door-"));
  const door = createGuestDoor({ dataDir, secure: false, ownerName: () => "Boss",
    createRoom: (g) => createPeopleChat({ dataDir, file: join(dataDir, "guests", `${g.id}.jsonl`), names: { owner: "Boss", guest: g.name } }) });
  const pub = createServer((q, r) => door.publicHandle(q, r)), own = createServer(async (q, r) => { if (!(await door.ownerHandle(q, r))) { r.writeHead(404); r.end(); } });
  await new Promise((ok) => pub.listen(0, "127.0.0.1", ok)); await new Promise((ok) => own.listen(0, "127.0.0.1", ok));
  const P = `http://127.0.0.1:${pub.address().port}`, O = `http://127.0.0.1:${own.address().port}`;
  const call = (base, path, { body, cookie, method, origin = base, ip = "1.1.1.1" } = {}) => fetch(base + path, { method: method ?? (body ? "POST" : "GET"),
    headers: { "content-type": "application/json", origin, "cf-connecting-ip": ip, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { dataDir, P, O, call, close: async () => { pub.closeAllConnections(); own.closeAllConnections(); pub.close(); own.close(); await rm(dataDir, { recursive: true, force: true }); } };
}
const cookieOf = (r) => r.headers.get("set-cookie").split(";")[0];

test("visitor gets a number, owner lets it in, visitor names themselves and chats privately with the owner", async () => {
  const t = await setup();
  try {
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    assert.match(k.code, /^\d{4}$/);
    assert.equal((await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Ana" } })).status, 403, "can't join before being let in");
    assert.deepEqual((await (await t.call(t.O, "/local/door/pending")).json()).pending.map((x) => x.code), [k.code]);
    assert.equal((await t.call(t.O, "/local/door/approve", { body: { code: k.code } })).status, 200);
    assert.equal((await (await t.call(t.P, `/door/api/knock?ticket=${k.ticket}`)).json()).approved, true);
    const j = await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Ana" } });
    assert.equal(j.status, 200); const cookie = cookieOf(j);
    assert.equal((await (await t.call(t.P, "/door/api/me", { cookie })).json()).name, "Ana");
    assert.equal((await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "hi boss" } })).status, 200);
    const { guests } = await (await t.call(t.O, "/local/door/guests")).json();
    assert.equal(guests[0].name, "Ana"); assert.equal(guests[0].code, k.code);
    const hist = await (await t.call(t.O, `/local/people/history?room=${guests[0].id}`)).json();
    assert.deepEqual(hist.messages.map((m) => m.text), ["Ana joined.", "hi boss"]);
    assert.equal(hist.me, "owner");
    await t.call(t.O, `/local/people/send?room=${guests[0].id}`, { body: { text: "hey Ana" } });
    const g = await (await t.call(t.P, "/door/api/chat/history", { cookie })).json();
    assert.equal(g.me, "guest"); assert.equal(g.messages.at(-1).text, "hey Ana");
    assert.equal(((await stat(join(t.dataDir, "guests", "guests.json"))).mode & 0o777), 0o600);
  } finally { await t.close(); }
});

test("the number signs in another device; wrong numbers are rate-limited; the owner is told about new devices", async () => {
  const t = await setup();
  try {
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Ana" } });
    const wrong = k.code === "0000" ? "0001" : "0000";
    for (let i = 0; i < 5; i++) assert.equal((await t.call(t.P, "/door/api/login", { body: { code: wrong }, ip: "9.9.9.9" })).status, 401);
    assert.equal((await t.call(t.P, "/door/api/login", { body: { code: k.code }, ip: "9.9.9.9" })).status, 429, "locked out after 5 misses, even with the right number");
    const r = await t.call(t.P, "/door/api/login", { body: { code: k.code }, ip: "2.2.2.2" });
    assert.equal(r.status, 200);
    assert.equal((await (await t.call(t.P, "/door/api/me", { cookie: cookieOf(r) })).json()).in, true);
    const { guests } = await (await t.call(t.O, "/local/door/guests")).json();
    assert.equal(guests[0].devices, 2);
    const hist = await (await t.call(t.O, `/local/people/history?room=${guests[0].id}`)).json();
    assert.match(hist.messages.at(-1).text, /signed in on .* with their number/);
  } finally { await t.close(); }
});

test("the public door exposes nothing else and rejects cross-site posts and strangers", async () => {
  const t = await setup();
  try {
    for (const p of ["/local/people/history", "/local/door/pending", "/api/items", "/local/claude/history", "/coop/"]) assert.equal((await t.call(t.P, p)).status, 404, p);
    assert.equal((await t.call(t.P, "/door/api/chat/history")).status, 401);
    assert.equal((await t.call(t.P, "/door/api/chat/history", { cookie: "door=" + "x".repeat(32) })).status, 401);
    assert.equal((await t.call(t.P, "/door/api/knock", { body: {}, origin: "https://evil.example" })).status, 403);
    assert.equal((await t.call(t.O, "/local/door/approve", { body: { code: "1234" } })).status, 404, "approving a number nobody holds does nothing");
    assert.match(await (await t.call(t.P, "/")).text(), /Your number/);
  } finally { await t.close(); }
});
