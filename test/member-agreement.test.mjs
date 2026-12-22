import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgreements, AGREEMENT_VERSION, agreementText } from "../local-host/member-agreement.mjs";
import { createGuestDoor } from "../local-host/guest-door.mjs";
import { createPeopleChat } from "../local-host/people-chat.mjs";

const all = () => agreementText().confirms.map(() => true);

test("agreement: needed until the current version is accepted with every box checked", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agree-"));
  try {
    const a = createAgreements({ file: join(dir, "agreements.json") }); await a.ready;
    assert.equal(a.needs("door:x"), true);
    await assert.rejects(a.accept("door:x", { version: "old", confirms: all() }), /changed/);
    await assert.rejects(a.accept("door:x", { version: AGREEMENT_VERSION, confirms: [true, false, true] }), /every box/);
    await a.accept("door:x", { name: "Ana", version: AGREEMENT_VERSION, confirms: all() });
    assert.equal(a.needs("door:x"), false);
    const again = createAgreements({ file: join(dir, "agreements.json") }); await again.ready;
    assert.equal(again.needs("door:x"), false, "kept across restarts");
    assert.equal(again.needs("door:y"), true);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("door: a guest can't chat until they accept; then they can", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "door-agree-"));
  const agreements = createAgreements({ file: join(dataDir, "agreements.json") });
  const door = createGuestDoor({ dataDir, secure: false, ownerName: () => "Boss", agreements,
    createRoom: (g, hooks) => createPeopleChat({ dataDir, file: join(dataDir, "guests", `${g.id}.jsonl`), names: { owner: "Boss", guest: g.name }, agents: {}, ...hooks }) });
  const pub = createServer((q, r) => door.publicHandle(q, r)), own = createServer(async (q, r) => { if (!(await door.ownerHandle(q, r))) { r.writeHead(404); r.end(); } });
  await new Promise((ok) => pub.listen(0, "127.0.0.1", ok)); await new Promise((ok) => own.listen(0, "127.0.0.1", ok));
  const P = `http://127.0.0.1:${pub.address().port}`, O = `http://127.0.0.1:${own.address().port}`;
  const call = (base, path, { body, cookie } = {}) => fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin: base, "cf-connecting-ip": "1.1.1.1", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  try {
    const k = await (await call(P, "/door/api/knock", { body: {} })).json();
    await call(O, "/local/door/approve", { body: { code: k.code } });
    const cookie = (await call(P, "/door/api/join", { body: { ticket: k.ticket, name: "Ana" } })).headers.get("set-cookie").split(";")[0];
    const terms = await (await call(P, "/door/api/agreement", { cookie })).json();
    assert.equal(terms.needed, true);
    assert.equal(terms.version, AGREEMENT_VERSION);
    assert.match(terms.intro, /Boss/);
    assert.equal((await call(P, "/door/api/chat/history", { cookie })).status, 428);
    assert.equal((await call(P, "/door/api/chat/send", { cookie, body: { text: "hi" } })).status, 428);
    assert.equal((await call(P, "/door/api/agreement", { cookie, body: { version: AGREEMENT_VERSION, confirms: [true] } })).status, 400);
    const ok = await call(P, "/door/api/agreement", { cookie, body: { version: AGREEMENT_VERSION, confirms: all() } });
    assert.equal(ok.status, 200);
    assert.equal((await (await call(P, "/door/api/agreement", { cookie })).json()).needed, false);
    assert.equal((await call(P, "/door/api/chat/history", { cookie })).status, 200);
    assert.equal((await call(P, "/door/agreement-gate.mjs")).status, 200);
  } finally { pub.closeAllConnections(); own.closeAllConnections(); pub.close(); own.close(); await rm(dataDir, { recursive: true, force: true }); }
});

test("agreement: the owner sees a member's Kalshi only after they accept the version that says so", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agree-share-"));
  try {
    const a = createAgreements({ file: join(dir, "agreements.json") }); await a.ready;
    assert.equal(a.sharesWithOwner("gabe"), false);
    assert.match(agreementText("Boss").points.map((p) => p.join(" ")).join(" "), /Boss can see your Kalshi/);
    assert.match(agreementText("Boss").points.map((p) => p.join(" ")).join(" "), /10%/);
    assert.doesNotMatch(agreementText().confirms.join(" "), /nobody is paying/);
    await a.accept("book:gabe", { version: AGREEMENT_VERSION, confirms: all() });
    assert.equal(a.sharesWithOwner("gabe"), true);
    assert.equal(a.sharesWithOwner("dan"), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
