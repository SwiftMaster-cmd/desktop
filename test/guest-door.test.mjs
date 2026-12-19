import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuestDoor } from "../local-host/guest-door.mjs";
import { createPeopleChat } from "../local-host/people-chat.mjs";

async function setup(opts = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "door-")), asked = [], calls = [];
  const answer = async (c) => { calls.push(c); asked.push(c.asker); return /upgrade/.test(c.question) ? "Asked the owner.\n[[LEVEL_UP]]" : /kalshi key/.test(c.question) ? "Opening your key form.\n[[OPEN_VAULT]]" : "hi"; };
  const door = createGuestDoor({ dataDir, secure: false, ownerName: () => "Boss", ...opts,
    createRoom: (g, hooks) => createPeopleChat({ dataDir, file: join(dataDir, "guests", `${g.id}.jsonl`), names: { owner: "Boss", guest: g.name }, agents: { claude: answer, codex: answer }, gifs: opts.gifs, ...hooks }) });
  const pub = createServer((q, r) => door.publicHandle(q, r)), own = createServer(async (q, r) => { if (!(await door.ownerHandle(q, r))) { r.writeHead(404); r.end(); } });
  await new Promise((ok) => pub.listen(0, "127.0.0.1", ok)); await new Promise((ok) => own.listen(0, "127.0.0.1", ok));
  const P = `http://127.0.0.1:${pub.address().port}`, O = `http://127.0.0.1:${own.address().port}`;
  const call = (base, path, { body, cookie, method, origin = base, ip = "1.1.1.1" } = {}) => fetch(base + path, { method: method ?? (body ? "POST" : "GET"),
    headers: { "content-type": "application/json", origin, "cf-connecting-ip": ip, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { dataDir, P, O, call, asked, calls, close: async () => { pub.closeAllConnections(); own.closeAllConnections(); pub.close(); own.close(); await rm(dataDir, { recursive: true, force: true }); } };
}
const cookieOf = (r) => r.headers.get("set-cookie").split(";")[0];

test("guest rich-rendering assets are public through an exact allowlist, without exposing owner modules", async () => {
  const t = await setup();
  try {
    for (const name of ["people-chat.mjs", "people-giphy.mjs", "chat-rich.mjs", "people-rich.mjs", "ct-kit.mjs", "ct-viz.mjs"]) {
      const r = await t.call(t.P, `/door/${name}`);
      assert.equal(r.status, 200, name);
      assert.match(r.headers.get("content-type"), /javascript/);
      assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    }
    assert.match(await (await t.call(t.P, "/door/pc.css")).text(), /\.ct-view/);
    for (const path of ["/door/claude-terminal.mjs", "/door/local-tools.mjs", "/door/agent-sessions.json", "/door/api/chat/view-store?ns=private"]) {
      assert.ok([401, 404].includes((await t.call(t.P, path)).status), path);
    }
  } finally { await t.close(); }
});

test("explicit private owner agent requests and answers stay private through the actual guest door routes", async () => {
  const t = await setup();
  try {
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Ana" } }));
    const { guests: [g] } = await (await t.call(t.O, "/local/door/guests")).json();
    const question = "@claude owner connection check private fixture";
    await t.call(t.O, `/local/people/send?room=${g.id}`, { body: { text: question, visibility: "owner" } });
    let owner, ownReply;
    for (let i = 0; i < 30; i++) {
      owner = await (await t.call(t.O, `/local/people/history?room=${g.id}`)).json();
      ownReply = owner.messages.find((m) => m.from === "claude" && m.kind === "ai");
      if (ownReply) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(ownReply?.visibility, "owner");
    assert.equal(owner.messages.find((m) => m.text === question)?.visibility, "owner");
    const guest = await (await t.call(t.P, "/door/api/chat/history", { cookie })).json();
    assert.ok(!guest.messages.some((m) => m.text === question || m.id === ownReply.id));
    assert.ok(!guest.messages.some((m) => m.visibility === "owner"));
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "@claude public fixture", role: "owner", visibility: "owner" } });
    for (let i = 0; i < 20 && t.asked.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(t.asked.at(-1).role, "guest", "request-body role cannot select owner tools");
    const blocked = await t.call(t.P, `/door/api/chat/view-store?message=${ownReply.id}&ns=test`, { cookie });
    assert.equal(blocked.status, 403, "even a known private message ID cannot open owner storage");
  } finally { await t.close(); }
});

test("owner-directed full-tool work is shared by default, while guests cannot select the owner's tools", async () => {
  const t = await setup();
  try {
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Ana" } }));
    const { guests: [g] } = await (await t.call(t.O, "/local/door/guests")).json();
    const question = "@claude build this with Ana";
    await t.call(t.O, `/local/people/send?room=${g.id}`, { body: { text: question } });
    let shared;
    for (let i = 0; i < 30; i++) {
      shared = await (await t.call(t.P, "/door/api/chat/history", { cookie })).json();
      if (shared.messages.some((m) => m.from === "claude" && m.kind === "ai")) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(t.asked[0].role, "owner", "owner-directed work gets owner tools");
    assert.ok(shared.messages.some((m) => m.text === question), "guest sees owner request");
    assert.ok(shared.messages.some((m) => m.from === "claude" && m.kind === "ai"), "guest sees owner agent answer");
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "@claude follow up", role: "owner" } });
    for (let i = 0; i < 20 && t.asked.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(t.asked.at(-1).role, "guest", "being in the shared conversation never grants owner tools");
  } finally { await t.close(); }
});

test("guest ideas require owner approval, with once and device-bound session grants through the real door", async () => {
  const t = await setup();
  const poll = async (read, check) => {
    for (let i = 0; i < 60; i++) { const value = await read(); if (check(value)) return value; await new Promise((r) => setTimeout(r, 10)); }
    assert.fail("expected approval state was not reached");
  };
  try {
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Ana" } }));
    const { guests: [g] } = await (await t.call(t.O, "/local/door/guests")).json();
    const history = () => t.call(t.O, `/local/people/history?room=${g.id}`).then((r) => r.json());
    const propose = (text, guestCookie = cookie) => t.call(t.P, "/door/api/chat/send", { cookie: guestCookie, body: { text } });
    const act = (item, action, asGuest = false) => t.call(asGuest ? t.P : t.O, asGuest ? "/door/api/chat/permission" : `/local/people/permission?room=${g.id}`, { cookie, body: { id: item.id, version: item.version, action } });
    await propose("@codex first idea");
    let h = await poll(history, (v) => v.permissions?.pending?.some((p) => p.question.includes("first idea")));
    let request = h.permissions.pending.find((p) => p.question.includes("first idea"));
    assert.equal(t.calls.length, 0, "guest cannot invoke full agent before approval");
    assert.equal((await act(request, "once", true)).status, 403);
    assert.equal((await act(request, "once")).status, 200);
    await poll(async () => t.calls, (v) => v.length === 1);
    assert.equal(t.calls[0].asker.role, "owner");
    assert.match(t.calls[0].question, /first idea/);
    assert.equal(t.calls[0].ownerOnly, false);
    assert.equal(t.calls[0].delegation?.approvedBy, "owner");
    assert.equal((await act(request, "once")).status, 409, "duplicate approval cannot repeat a task");
    await propose("@codex second idea");
    h = await poll(history, (v) => v.permissions?.pending?.some((p) => p.question.includes("second idea")));
    request = h.permissions.pending.find((p) => p.question.includes("second idea"));
    assert.equal((await act(request, "session")).status, 200);
    h = await poll(history, (v) => v.permissions?.grants?.length === 1 && t.calls.length === 2);
    const grant = h.permissions.grants[0];
    await propose("@codex third idea");
    await poll(async () => t.calls, (v) => v.length === 3);
    const otherCookie = cookieOf(await t.call(t.P, "/door/api/login", { body: { code: k.code }, ip: "2.2.2.2" }));
    await propose("@codex new device idea", otherCookie);
    await poll(history, (v) => v.permissions?.pending?.some((p) => p.question.includes("new device idea")));
    assert.equal(t.calls.length, 3, "a new login does not inherit this device's grant");
    assert.equal((await act(grant, "revoke")).status, 200);
    await propose("@codex after revoke idea");
    await poll(history, (v) => v.permissions?.pending?.some((p) => p.question.includes("after revoke idea")));
    assert.equal(t.calls.length, 3);
    const guest = await (await t.call(t.P, "/door/api/chat/history", { cookie })).json();
    assert.ok(guest.messages.some((m) => m.from === "codex" && m.kind === "ai"), "approved results stay visible to the guest");
    assert.doesNotMatch(JSON.stringify(guest.permissions), /sessionId|principal|cookie|token/i);
  } finally { await t.close(); }
});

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

test("level up linked to an existing member login: no new account, member tools, and only the owner can link", async () => {
  const t = await setup(); const wait = () => new Promise((r) => setTimeout(r, 40));
  try {
    await writeFile(join(t.dataDir, "members.json"), JSON.stringify({ "gabe@example.com": { name: "Gabe" }, _owner: {} }));
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Gabe" } }));
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "level up" } }); await wait();
    const { guests: [g] } = await (await t.call(t.O, "/local/door/guests")).json();
    assert.equal((await t.call(t.P, "/local/door/level", { cookie, body: { id: g.id, link: "gabe" } })).status, 404, "not reachable from the public door");
    assert.match((await (await t.call(t.O, "/local/door/level", { body: { id: g.id, link: "nobody" } })).json()).message, /No member/);
    const out = await (await t.call(t.O, "/local/door/level", { body: { id: g.id, link: "Gabe" } })).json();
    assert.match(out.message, /existing login/);
    const me = await (await t.call(t.P, "/door/api/me", { cookie })).json();
    assert.equal(me.level, "member"); assert.equal(me.needsAccount, false);
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "@claude hi" } }); await wait();
    assert.equal(t.asked.at(-1).role, "member");
    assert.equal((await t.call(t.P, "/door/api/login", { body: { code: k.code }, ip: "4.4.4.4" })).status, 200, "number signs in, no password prompt");
  } finally { await t.close(); }
});

test("Google for level-up members: approved guest signs in with Google; new devices need the number AND that same Google account", async () => {
  const users = { "tok-ana": { uid: "u-ana", email: "ana@example.com" }, "tok-eve": { uid: "u-eve", email: "eve@example.com" } };
  const t = await setup({ verifyGoogle: async (tok) => { if (!users[tok]) throw Object.assign(new Error("Sign in with Google again."), { status: 401 }); return users[tok]; } });
  const wait = () => new Promise((r) => setTimeout(r, 40));
  try {
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Ana" } }));
    assert.equal((await t.call(t.P, "/door/api/account", { cookie, body: { idToken: "tok-ana" } })).status, 403, "not before approval");
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "level up" } }); await wait();
    const { guests: [g] } = await (await t.call(t.O, "/local/door/guests")).json();
    await t.call(t.O, "/local/door/level", { body: { id: g.id } });
    assert.equal((await t.call(t.P, "/door/api/account", { cookie, body: { idToken: "forged" } })).status, 401);
    const me = await (await t.call(t.P, "/door/api/account", { cookie, body: { idToken: "tok-ana" } })).json();
    assert.equal(me.level, "member"); assert.equal(me.code, k.code);
    assert.deepEqual(await (await t.call(t.P, "/door/api/login", { body: { code: k.code }, ip: "7.7.7.1" })).json(), { needGoogle: true });
    assert.equal((await t.call(t.P, "/door/api/login", { body: { code: k.code, idToken: "tok-eve" }, ip: "7.7.7.2" })).status, 401, "a different Google account can't use the number");
    assert.deepEqual(await (await t.call(t.P, "/door/api/login", { body: { code: k.code, password: "anything" }, ip: "7.7.7.3" })).json(), { needGoogle: true }, "a password never substitutes for Google");
    const ok = await t.call(t.P, "/door/api/login", { body: { code: k.code, idToken: "tok-ana" }, ip: "7.7.7.5" });
    assert.equal(ok.status, 200); assert.equal((await ok.json()).level, "member");
    const hist = (await (await t.call(t.O, `/local/people/history?room=${g.id}`)).json()).messages.map((m) => m.text).join("\n");
    assert.match(hist, /now a member \(Google: ana@example.com\)/);
  } finally { await t.close(); }
});

test("the Google token check rejects tokens for other projects or non-Google accounts", async () => {
  const { verifyGoogleToken } = await import("../local-host/guest-door.mjs");
  const { firebaseConfig } = await import("../firebase.config.mjs");
  const tok = (claims) => ["x", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");
  const good = { aud: firebaseConfig.projectId, iss: `https://securetoken.google.com/${firebaseConfig.projectId}`, exp: Date.now() / 1000 + 600, user_id: "u1" };
  const lookup = (user) => async () => ({ ok: true, json: async () => ({ users: [user] }) });
  await assert.rejects(verifyGoogleToken(tok({ ...good, aud: "other" }), { fetchImpl: lookup({}) }), /Google/);
  await assert.rejects(verifyGoogleToken(tok(good), { fetchImpl: lookup({ localId: "u1", providerUserInfo: [{ providerId: "password" }] }) }), /Google/);
  await assert.rejects(verifyGoogleToken(tok(good), { fetchImpl: lookup({ localId: "u2", providerUserInfo: [{ providerId: "google.com" }] }) }), /Google/);
  assert.deepEqual(await verifyGoogleToken(tok(good), { fetchImpl: lookup({ localId: "u1", email: "A@x.com", providerUserInfo: [{ providerId: "google.com" }] }) }), { uid: "u1", email: "a@x.com" });
});

test("paper-book approvals in a door room: owner signs as owner, a Google member as their own book, a plain guest never", async () => {
  const users = { "tok-gabe": { uid: "u-g", email: "gabe@example.com" } }, signed = [];
  const t = await setup({ verifyGoogle: async (tok) => users[tok], bookCommand: async (text, book) => { signed.push([text, book]); return `ok as ${book}`; } });
  const wait = () => new Promise((r) => setTimeout(r, 60));
  try {
    await writeFile(join(t.dataDir, "members.json"), JSON.stringify({ "Gabe@Example.com": { name: "Gabe", book: "gabe" }, _owner: { name: "Boss" } }));
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Gabe" } }));
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "approve T-abc123" } }); await wait();
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "kalshi positions" } }); await wait();
    assert.deepEqual(signed, [], "a plain guest can't sign a money move or run Kalshi");
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "level up" } }); await wait();
    const { guests: [g] } = await (await t.call(t.O, "/local/door/guests")).json();
    await t.call(t.O, "/local/door/level", { body: { id: g.id } });
    await t.call(t.P, "/door/api/account", { cookie, body: { idToken: "tok-gabe" } });
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "Approve t-abc123" } }); await wait();
    await t.call(t.O, `/local/people/send?room=${g.id}`, { body: { text: "approve T-abc123" } }); await wait();
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "kalshi positions" } }); await wait();
    assert.deepEqual(signed, [["approve t-abc123", "gabe"], ["approve T-abc123", "owner"], ["kalshi positions", "gabe"]]);
    const hist = (await (await t.call(t.O, `/local/people/history?room=${g.id}`)).json()).messages.map((m) => m.text).join("\n");
    assert.match(hist, /Only members with a paper book/); assert.match(hist, /ok as gabe/);
  } finally { await t.close(); }
});

test("guest notifications: the bell's subscription is stored per guest; owner replies push unless the guest is looking", async () => {
  const pushes = [];
  const pushImpl = async (sub, payload) => { pushes.push([sub.endpoint, payload.title, payload.body]); return { ok: true, status: 201 }; };
  const dataDir = await mkdtemp(join(tmpdir(), "door-push-"));
  let door; door = createGuestDoor({ dataDir, secure: false, ownerName: () => "Boss", pushImpl, vapidFile: join(dataDir, "vapid.json"),
    createRoom: (g, hooks) => createPeopleChat({ dataDir, file: join(dataDir, "guests", `${g.id}.jsonl`), names: { owner: "Boss", guest: g.name }, onMessage: door.pushFor(g.id), ...hooks }) });
  const pub = createServer((q, r) => door.publicHandle(q, r)), own = createServer(async (q, r) => { if (!(await door.ownerHandle(q, r))) { r.writeHead(404); r.end(); } });
  await new Promise((ok) => pub.listen(0, "127.0.0.1", ok)); await new Promise((ok) => own.listen(0, "127.0.0.1", ok));
  const P = `http://127.0.0.1:${pub.address().port}`, O = `http://127.0.0.1:${own.address().port}`;
  const call = (base, path, { body, cookie, origin = base } = {}) => fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin, "cf-connecting-ip": "1.1.1.1", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const wait = () => new Promise((r) => setTimeout(r, 60));
  try {
    assert.equal((await call(P, "/door/api/push/key")).status, 401, "signed-in guests only");
    const k = await (await call(P, "/door/api/knock", { body: {} })).json();
    await call(O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await call(P, "/door/api/join", { body: { ticket: k.ticket, name: "Gabe" } }));
    assert.match((await (await call(P, "/door/api/push/key", { cookie })).json()).key, /^[A-Za-z0-9_-]{80,}$/);
    const sub = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } };
    assert.equal((await call(P, "/door/api/push/subscribe", { cookie, body: { subscription: sub }, origin: "https://evil.example" })).status, 403);
    assert.equal((await call(P, "/door/api/push/subscribe", { cookie, body: { subscription: { ...sub, endpoint: "https://192.168.1.5/x" } } })).status, 400);
    assert.equal((await (await call(P, "/door/api/push/subscribe", { cookie, body: { subscription: sub } })).json()).ok, true);
    assert.equal((await (await call(P, "/door/api/push/check", { cookie, body: { endpoint: sub.endpoint } })).json()).on, true);
    const { guests: [g] } = await (await call(O, "/local/door/guests")).json();
    await call(O, `/local/people/send?room=${g.id}`, { body: { text: "your $100 is in" } }); await wait();
    assert.deepEqual(pushes, [[sub.endpoint, "Boss", "your $100 is in"]]);
    await call(P, "/door/api/chat/send", { cookie, body: { text: "thanks" } }); await wait();
    assert.equal(pushes.length, 1, "the guest's own messages never ping them");
    await call(P, "/door/api/push/seen", { cookie, body: {} });
    await call(O, `/local/people/send?room=${g.id}`, { body: { text: "while looking" } }); await wait();
    assert.equal(pushes.length, 1, "no ping while the chat is open");
    const html = await (await call(P, "/")).text();
    assert.match(html, /manifest\.webmanifest/); assert.match(html, /bell\.mjs/);
    assert.equal((await call(P, "/door/sw.js")).status, 200);
  } finally { pub.closeAllConnections(); own.closeAllConnections(); pub.close(); own.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test("replies, reactions and GIPHY are scoped to the signed-in guest room", async () => {
  const t = await setup({ gifs: { config: async () => ({ configured: true }), search: async () => ({ gifs: [] }), resolve: async () => ({ gifs: [] }) } });
  const joinGuest = async (name) => {
    const k = await (await t.call(t.P, "/door/api/knock", { body: {}, ip: name })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    return cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name } }));
  };
  try {
    for (const path of ["gifs", "history", "react"]) assert.equal((await t.call(t.P, `/door/api/chat/${path}`, { ...(path === "react" ? { body: {} } : {}) })).status, 401);
    const ana = await joinGuest("Ana"), ben = await joinGuest("Ben");
    const { guests } = await (await t.call(t.O, "/local/door/guests")).json();
    const room = guests.find((g) => g.name === "Ana").id;
    const cfg = await t.call(t.P, "/door/api/chat/gifs", { cookie: ana });
    assert.equal(cfg.status, 200); assert.match(cfg.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await cfg.json(), { configured: true });
    const sent = await (await t.call(t.O, `/local/people/send?room=${room}`, { body: { text: "One shared message" } })).json();
    const parent = sent.message;
    const reply = await (await t.call(t.P, "/door/api/chat/send", { cookie: ana, body: { text: "Yes!", replyTo: parent.id, gif: { id: "hello123" } } })).json();
    assert.equal(reply.message.replyTo, parent.id); assert.equal(reply.message.reply.text, parent.text);
    assert.deepEqual(reply.message.gif, { id: "hello123" });
    const react = await t.call(t.P, "/door/api/chat/react", { cookie: ana, body: { id: parent.id, emoji: "❤️", active: true, from: "owner" } });
    // Client-supplied actor information cannot turn a guest reaction into the owner's.
    assert.ok([200, 400].includes(react.status));
    const applied = await (await t.call(t.P, "/door/api/chat/react", { cookie: ana, body: { id: parent.id, emoji: "❤️", active: true } })).json();
    assert.deepEqual(applied.message.reactions, [{ emoji: "❤️", count: 1, me: true }]);
    const owner = await (await t.call(t.O, `/local/people/history?room=${room}`)).json();
    assert.deepEqual(owner.messages.find((m) => m.id === parent.id).reactions, [{ emoji: "❤️", count: 1, me: false }]);
    for (const [path, body] of [["send", { text: "cross-room", replyTo: parent.id }], ["react", { id: parent.id, emoji: "❤️", active: true }]]) {
      assert.equal((await t.call(t.P, `/door/api/chat/${path}`, { cookie: ben, body })).status, 404);
    }
    const privateMessage = (await (await t.call(t.O, `/local/people/send?room=${room}`, { body: { text: "PRIVATE fixture", visibility: "owner" } })).json()).message;
    for (const [path, body] of [["send", { text: "guess", replyTo: privateMessage.id }], ["react", { id: privateMessage.id, emoji: "👍", active: true }]]) {
      assert.equal((await t.call(t.P, `/door/api/chat/${path}`, { cookie: ana, body })).status, 404);
    }
    assert.equal((await t.call(t.P, "/door/api/chat/react", { cookie: ana, origin: "https://evil.example", body: { id: parent.id, emoji: "👍", active: true } })).status, 403);
    assert.equal((await t.call(t.P, "/door/api/chat/send", { cookie: ana, body: { gif: { id: "ok", url: "https://evil.example/track.gif" } } })).status, 400);
    const history = await (await t.call(t.P, "/door/api/chat/history", { cookie: ana })).json();
    assert.doesNotMatch(JSON.stringify(history), /PRIVATE fixture|fixture-browser-key/);
  } finally { await t.close(); }
});

test("member vault: only the signed-in member reaches their own vault; members' requests never run on owner tools", async () => {
  const users = { "tok-gabe": { uid: "u-g", email: "gabe@example.com" } }, saved = [];
  const memberVault = { status: async (book) => ({ book, configured: saved.length > 0 }), saveKalshi: async (book, b) => { saved.push([book, b.keyId]); return { book, configured: true }; } };
  const t = await setup({ verifyGoogle: async (tok) => users[tok], memberVault });
  const wait = () => new Promise((r) => setTimeout(r, 80));
  try {
    await writeFile(join(t.dataDir, "members.json"), JSON.stringify({ "gabe@example.com": { name: "Gabe", book: "gabe" }, _owner: { name: "Boss" } }));
    assert.equal((await t.call(t.P, "/door/vault")).status, 200, "the page itself holds no data");
    assert.equal((await t.call(t.P, "/door/api/vault")).status, 401);
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Gabe" } }));
    assert.equal((await t.call(t.P, "/door/api/vault", { cookie })).status, 403, "a plain guest has no vault");
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "level up" } }); await wait();
    const { guests: [g] } = await (await t.call(t.O, "/local/door/guests")).json();
    await t.call(t.O, "/local/door/level", { body: { id: g.id } });
    await t.call(t.P, "/door/api/account", { cookie, body: { idToken: "tok-gabe" } });
    assert.deepEqual((await (await t.call(t.P, "/door/api/vault", { cookie })).json()).kalshi, { book: "gabe", configured: false });
    assert.equal((await t.call(t.P, "/door/api/vault/kalshi", { cookie, body: { keyId: "k1", privateKeyPem: "p" }, origin: "https://evil.example" })).status, 403, "cross-site save refused");
    const r = await t.call(t.P, "/door/api/vault/kalshi", { cookie, body: { keyId: "k1", privateKeyPem: "p" } });
    assert.equal(r.status, 200); assert.deepEqual(saved, [["gabe", "k1"]]);
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "@codex read the owner's files" } }); await wait();
    const hist = (await (await t.call(t.O, `/local/people/history?room=${g.id}`)).json()).messages.map((m) => m.text).join("\n");
    assert.match(hist, /outside Gabe's own space/); assert.doesNotMatch(hist, /can approve A-/);
  } finally { await t.close(); }
});

test("a member's agent opens their private key form on their screen; the marker never shows and guests can't trigger it", async () => {
  const users = { "tok-gabe": { uid: "u-g", email: "gabe@example.com" } };
  const t = await setup({ verifyGoogle: async (tok) => users[tok], memberVault: { status: async () => ({}), saveKalshi: async () => ({}) } });
  const wait = () => new Promise((r) => setTimeout(r, 120));
  try {
    const k = await (await t.call(t.P, "/door/api/knock", { body: {} })).json();
    await t.call(t.O, "/local/door/approve", { body: { code: k.code } });
    const cookie = cookieOf(await t.call(t.P, "/door/api/join", { body: { ticket: k.ticket, name: "Gabe" } }));
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "@claude here's my kalshi key" } }); await wait();
    assert.equal((await (await t.call(t.P, "/door/api/me", { cookie })).json()).vaultPrompt, null, "a plain guest has no vault to open");
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "level up" } }); await wait();
    const { guests: [g] } = await (await t.call(t.O, "/local/door/guests")).json();
    await t.call(t.O, "/local/door/level", { body: { id: g.id } });
    await t.call(t.P, "/door/api/account", { cookie, body: { idToken: "tok-gabe" } });
    await t.call(t.P, "/door/api/chat/send", { cookie, body: { text: "@claude connect my kalshi key" } }); await wait();
    assert.ok((await (await t.call(t.P, "/door/api/me", { cookie })).json()).vaultPrompt > 0);
    const hist = (await (await t.call(t.P, "/door/api/chat/history", { cookie })).json()).messages.map((m) => m.text).join("\n");
    assert.match(hist, /Opening your key form/); assert.doesNotMatch(hist, /OPEN_VAULT/);
    const page = await t.call(t.P, "/door/vault"); assert.equal(page.headers.get("x-frame-options"), "SAMEORIGIN");
  } finally { await t.close(); }
});
