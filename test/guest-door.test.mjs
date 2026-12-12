import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuestDoor } from "../local-host/guest-door.mjs";
import { createPeopleChat } from "../local-host/people-chat.mjs";

async function setup() {
  const dataDir = await mkdtemp(join(tmpdir(), "door-")), asked = [];
  const door = createGuestDoor({ dataDir, secure: false, ownerName: () => "Boss",
    createRoom: (g, hooks) => createPeopleChat({ dataDir, file: join(dataDir, "guests", `${g.id}.jsonl`), names: { owner: "Boss", guest: g.name }, agents: { claude: async (c) => { asked.push(c.asker); return /upgrade/.test(c.question) ? "Asked the owner.\n[[LEVEL_UP]]" : "hi"; } }, ...hooks }) });
  const pub = createServer((q, r) => door.publicHandle(q, r)), own = createServer(async (q, r) => { if (!(await door.ownerHandle(q, r))) { r.writeHead(404); r.end(); } });
  await new Promise((ok) => pub.listen(0, "127.0.0.1", ok)); await new Promise((ok) => own.listen(0, "127.0.0.1", ok));
  const P = `http://127.0.0.1:${pub.address().port}`, O = `http://127.0.0.1:${own.address().port}`;
  const call = (base, path, { body, cookie, method, origin = base, ip = "1.1.1.1" } = {}) => fetch(base + path, { method: method ?? (body ? "POST" : "GET"),
    headers: { "content-type": "application/json", origin, "cf-connecting-ip": ip, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { dataDir, P, O, call, asked, close: async () => { pub.closeAllConnections(); own.closeAllConnections(); pub.close(); own.close(); await rm(dataDir, { recursive: true, force: true }); } };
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

test("a number the owner marks as theirs opens the whole Desktop as the owner; spoofed identity never gets through", async () => {
  const seen = [];
  const appSrv = createServer((q, r) => { seen.push({ url: q.url, method: q.method, h: q.headers }); r.writeHead(200, { "content-type": "text/plain" }); r.end("DESKTOP"); });
  await new Promise((ok) => appSrv.listen(0, "127.0.0.1", ok));
  const dataDir = await mkdtemp(join(tmpdir(), "door-"));
  const door = createGuestDoor({ dataDir, secure: false, ownerName: () => "Boss", app: { port: appSrv.address().port, login: () => "owner@example.com", host: () => "laptop.example.ts.net" },
    createRoom: (g) => createPeopleChat({ dataDir, file: join(dataDir, "guests", `${g.id}.jsonl`), names: { owner: "Boss", guest: g.name } }) });
  const pub = createServer((q, r) => door.publicHandle(q, r)), own = createServer(async (q, r) => { if (!(await door.ownerHandle(q, r))) { r.writeHead(404); r.end(); } });
  await new Promise((ok) => pub.listen(0, "127.0.0.1", ok)); await new Promise((ok) => own.listen(0, "127.0.0.1", ok));
  const P = `http://127.0.0.1:${pub.address().port}`, O = `http://127.0.0.1:${own.address().port}`;
  const call = (base, path, { body, cookie, origin = base, headers = {} } = {}) => fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin, "cf-connecting-ip": "5.5.5.5", ...(cookie ? { cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  try {
    const k = await (await call(P, "/door/api/knock", { body: {} })).json();
    await call(O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await call(P, "/door/api/join", { body: { ticket: k.ticket, name: "Me" } }));
    assert.match(await (await call(P, "/", { cookie })).text(), /Your number/, "still a guest until marked");
    assert.equal(seen.length, 0);
    assert.equal((await (await call(O, "/local/door/role", { body: { code: k.code, role: "owner" } })).json()).role, "owner");
    const r = await call(P, "/api/items?x=1", { cookie, headers: { "tailscale-user-login": "attacker@evil", "cf-ray": "abc", "x-forwarded-host": "evil" } });
    assert.equal(await r.text(), "DESKTOP");
    const h = seen.at(-1).h;
    assert.equal(seen.at(-1).url, "/api/items?x=1");
    assert.equal(h["tailscale-user-login"], "owner@example.com"); assert.equal(h["cf-ray"], undefined); assert.equal(h["x-forwarded-host"], "laptop.example.ts.net"); assert.equal(h["x-forwarded-for"], "5.5.5.5");
    await call(P, "/api/items", { cookie, body: { a: 1 } }); assert.equal(seen.at(-1).h.origin, "https://laptop.example.ts.net", "same-site posts pass with the app's own origin");
    const n = seen.length;
    assert.equal((await call(P, "/api/items", { cookie, body: { a: 1 }, origin: "https://evil.example" })).status, 403); assert.equal(seen.length, n, "cross-site post never reaches the app");
    assert.equal((await (await call(P, "/door/api/me", { cookie })).json()).role, "owner");
    assert.equal((await call(P, "/api/items")).status, 404, "no cookie: nothing but the door");
    // a second device signs in with the number and is the owner too
    const d2 = await call(P, "/door/api/login", { body: { code: k.code }, headers: { "cf-connecting-ip": "6.6.6.6" } });
    assert.equal((await d2.json()).role, "owner");
  } finally { pub.closeAllConnections(); own.closeAllConnections(); appSrv.closeAllConnections(); pub.close(); own.close(); appSrv.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test("sign-in by number stops for the day after 10 misses from anywhere", async () => {
  const t = await setup();
  try {
    for (let i = 0; i < 10; i++) await t.call(t.P, "/door/api/login", { body: { code: "9999" }, ip: `10.0.0.${i}` });
    assert.equal((await t.call(t.P, "/door/api/login", { body: { code: "9999" }, ip: "10.0.1.1" })).status, 429);
  } finally { await t.close(); }
});

test("level up: a guest asks an agent, only the owner approves, the guest must make an account, keeps the thread and number; new devices need the password", async () => {
  const t = await setup(); const wait = () => new Promise((r) => setTimeout(r, 40));
  try {
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Ana" } }));
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "@claude can I get an upgrade?" } }); await wait();
    const { guests: [g] } = await (await t.call(t.O, "/local/door/guests")).json();
    const hist = async () => (await (await t.call(t.O, `/local/people/history?room=${g.id}`)).json()).messages;
    const req = (await hist()).find((m) => /asked for more access/.test(m.text));
    assert.ok(req, "request posted"); assert.ok(!(await hist()).some((m) => m.text.includes("[[LEVEL_UP]]")), "marker never shown");
    const code = req.text.match(/L-[0-9A-F]{6}/)[0];
    const levels = (await (await t.call(t.O, "/local/door/pending")).json()).levelUps; assert.equal(levels[0].code, code);
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: `approve ${code}` } }); await wait();
    assert.match((await hist()).at(-1).text, /Only Boss can approve/);
    assert.equal((await t.call(t.P, "/door/api/account", { cookie, body: { user: "ana", password: "0123456789" } })).status, 403, "no account before approval");
    await t.call(t.O, `/local/people/send?room=${g.id}`, { body: { text: `approve ${code}` } }); await wait();
    assert.equal((await (await t.call(t.P, "/door/api/me", { cookie })).json()).needsAccount, true);
    assert.equal((await t.call(t.P, "/door/api/account", { cookie, body: { user: "ana", password: "short" } })).status, 400);
    const me = await (await t.call(t.P, "/door/api/account", { cookie, body: { user: "ana", password: "0123456789" } })).json();
    assert.equal(me.level, "member"); assert.equal(me.code, k.code, "same number");
    assert.ok((await hist()).some((m) => m.text === "Ana joined."), "same thread");
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "@claude hi" } }); await wait();
    assert.equal(t.asked.at(-1).role, "member"); assert.match(t.asked.at(-1).workspace, /workspace$/);
    assert.deepEqual(await (await t.call(t.P, "/door/api/login", { body: { code: k.code }, ip: "3.3.3.3" })).json(), { needPassword: true });
    assert.equal((await t.call(t.P, "/door/api/login", { body: { code: k.code, password: "nope" }, ip: "3.3.3.3" })).status, 401);
    assert.equal((await t.call(t.P, "/door/api/login", { body: { code: k.code, password: "0123456789" }, ip: "3.3.3.4" })).status, 200);
  } finally { await t.close(); }
});
