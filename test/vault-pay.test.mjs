import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuestDoor } from "../local-host/guest-door.mjs";
import { createPeopleChat } from "../local-host/people-chat.mjs";
import { createAgreements, AGREEMENT_VERSION, agreementText } from "../local-host/member-agreement.mjs";
import { createDues } from "../local-host/member-dues.mjs";
import { createStripe } from "../local-host/stripe-pay.mjs";

const all = () => agreementText().confirms.map(() => true);

test("stripe checkout sends the week's cents and only a paid session counts", async () => {
  let body = "";
  const stripe = createStripe({
    secret: "rk_test_secret",
    fetchImpl: async (url, opts) => {
      body = String(opts?.body ?? "");
      if (String(url).endsWith("/v1/checkout/sessions") && opts.method === "POST") {
        return { ok: true, json: async () => ({ id: "cs_test_abc", url: "https://checkout.stripe.com/c/pay/cs_test_abc" }) };
      }
      return { ok: true, json: async () => ({ id: "cs_test_abc", payment_status: "paid", amount_total: 1250, metadata: { key: "book:gabe", week: "2026-12-19" } }) };
    },
  });
  const session = await stripe.checkout({ cents: 1250, week: "2026-12-19", key: "book:gabe", name: "Gabe", successUrl: "https://chat.example/door/vault?session_id={CHECKOUT_SESSION_ID}", cancelUrl: "https://chat.example/" });
  assert.equal(session.url, "https://checkout.stripe.com/c/pay/cs_test_abc");
  assert.match(body, /unit_amount%5D=1250/);
  assert.match(body, /metadata%5Bkey%5D=book%3Agabe/);
  assert.deepEqual(await stripe.paidSession("cs_test_abc"), { id: "cs_test_abc", key: "book:gabe", week: "2026-12-19", cents: 1250 });
  await assert.rejects(stripe.checkout({ cents: 10, week: "2026-12-19", key: "book:gabe", successUrl: "https://x", cancelUrl: "https://x" }), /\$0\.50/);
});

test("a member pays this week's amount in the vault and that marks the week paid", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "vault-pay-"));
  const agreements = createAgreements({ file: join(dataDir, "agreements.json") });
  const dues = createDues({ file: join(dataDir, "dues.json"), agreements });
  const sessions = new Map();
  const stripe = {
    configured: () => true,
    checkout: async ({ cents, week, key, successUrl }) => {
      assert.match(successUrl, /\/door\/vault\?session_id=\{CHECKOUT_SESSION_ID\}$/);
      const id = "cs_test_week";
      sessions.set(id, { id, key, week, cents });
      return { id, url: "https://checkout.stripe.com/c/pay/cs_test_week" };
    },
    paidSession: async (id) => {
      const s = sessions.get(id);
      if (!s) throw Object.assign(new Error("Missing session."), { status: 400 });
      return s;
    },
  };
  const door = createGuestDoor({
    dataDir, secure: false, ownerName: () => "Boss", agreements, dues, stripe,
    verifyGoogle: async () => ({ uid: "u-g", email: "gabe@example.com" }),
    memberVault: { status: async () => ({ configured: false }), saveKalshi: async () => ({ configured: true }) },
    createRoom: (g, hooks) => createPeopleChat({ dataDir, file: join(dataDir, "guests", `${g.id}.jsonl`), names: { owner: "Boss", guest: g.name }, ...hooks }),
  });
  const pub = createServer((q, r) => door.publicHandle(q, r));
  const own = createServer(async (q, r) => { if (!(await door.ownerHandle(q, r))) { r.writeHead(404); r.end(); } });
  await new Promise((ok) => pub.listen(0, "127.0.0.1", ok));
  await new Promise((ok) => own.listen(0, "127.0.0.1", ok));
  const P = `http://127.0.0.1:${pub.address().port}`, O = `http://127.0.0.1:${own.address().port}`;
  const call = (base, path, { body, cookie } = {}) => fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin: base, ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  try {
    await writeFile(join(dataDir, "members.json"), JSON.stringify({ "gabe@example.com": { name: "Gabe", book: "gabe" } }));
    const knock = await (await call(P, "/door/api/knock", { body: {} })).json();
    await call(O, "/local/door/approve", { body: { code: knock.code } });
    const joined = await call(P, "/door/api/join", { body: { ticket: knock.ticket, name: "Gabe" } });
    const cookie = joined.headers.get("set-cookie").split(";")[0];
    const first = await call(P, "/door/api/agreement", { cookie, body: { version: AGREEMENT_VERSION, confirms: all() } });
    assert.equal(first.status, 200, await first.clone().text());
    await call(P, "/door/api/chat/send", { cookie, body: { text: "level up" } });
    let pending = [];
    for (let i = 0; i < 20 && !pending.length; i++) { await new Promise((r) => setTimeout(r, 20)); pending = (await (await call(O, "/local/door/pending")).json()).levelUps ?? []; }
    assert.equal(pending.length, 1, "level up did not register");
    const leveled = await call(O, "/local/door/level", { body: { id: pending[0].id } });
    assert.equal(leveled.status, 200);
    const account = await call(P, "/door/api/account", { cookie, body: { idToken: "tok-gabe" } });
    assert.equal(account.status, 200, await account.text());
    const agreed = await call(P, "/door/api/agreement", { cookie, body: { version: AGREEMENT_VERSION, confirms: all() } });
    assert.equal(agreed.status, 200, await agreed.text());
    const owed = await dues.command("gabe owes 12.50");
    assert.match(owed, /owes \$12\.50/, owed);
    const me = await (await call(P, "/door/api/me", { cookie })).json();
    assert.equal(me.due.cents, 1250); assert.equal(me.due.paid, false);
    const page = await (await call(P, "/door/vault")).text();
    assert.match(page, /This week/); assert.match(page, />Pay</);
    const pay = await (await call(P, "/door/api/vault/pay", { cookie, body: {} })).json();
    assert.equal(pay.url, "https://checkout.stripe.com/c/pay/cs_test_week");
    sessions.set("cs_test_other", { id: "cs_test_other", key: "book:dan", week: me.due.week, cents: 1250 });
    assert.equal((await call(P, "/door/api/vault/pay/confirm", { cookie, body: { sessionId: "cs_test_other" } })).status, 403);
    const done = await (await call(P, "/door/api/vault/pay/confirm", { cookie, body: { sessionId: "cs_test_week" } })).json();
    assert.equal(done.pay.paid, true); assert.equal(done.pay.cents, 1250);
    assert.equal((await dues.gate("gabe")).ok, true);
    assert.equal((await call(P, "/door/api/me", { cookie })).status, 200);
    assert.equal((await (await call(P, "/door/api/me", { cookie })).json()).due, undefined);
  } finally {
    pub.closeAllConnections(); own.closeAllConnections(); pub.close(); own.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
