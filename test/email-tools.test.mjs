import test from "node:test";
import assert from "node:assert/strict";
import { createEmailTools, classifyEmail } from "../local-host/email-tools.mjs";

function mockReq(method, url, { headers = {}, remoteAddress = "127.0.0.1", body = null } = {}) {
  const chunks = body ? [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))] : [];
  return {
    method,
    url,
    headers: { host: "127.0.0.1:3000", ...headers },
    socket: { remoteAddress },
    async *[Symbol.asyncIterator]() { for (const c of chunks) yield c; },
  };
}
function mockRes() {
  const r = { status: 0, headers: {}, body: "", writeHead(s, h) { this.status = s; this.headers = h; }, end(b = "") { this.body += b; } };
  return r;
}

test("classifyEmail detects bills, bank alerts, receipts, security alerts, and dollar amounts", () => {
  const bill = classifyEmail({ from: "Progressive <info@progressive.com>", subject: "Your auto insurance payment due $142.87" });
  assert.equal(bill.category, "bill");
  assert.equal(bill.actionable, true);
  assert.deepEqual(bill.amounts, ["$142.87"]);

  const bank = classifyEmail({ from: "OnePay", subject: "Direct deposit received $590.12" });
  assert.equal(bank.category, "bank");
  assert.deepEqual(bank.amounts, ["$590.12"]);

  const promo = classifyEmail({ from: "Newsletter", subject: "Weekly gaming roundup" });
  assert.equal(promo.category, "other");
  assert.equal(promo.actionable, false);
});

test("email routes enforce owner-only access, triage bills, and preview send unless confirm:true", async () => {
  const calls = [];
  const handler = createEmailTools({ TAILSCALE_OWNER: "owner@example.com" }, {
    envFile: "/tmp/unused.env",
    exec: async (payload) => {
      calls.push(payload);
      if (payload.action === "status") return { ok: true, configured: true, connected: true, user: "owner@example.com", total: 100, unread: 3 };
      if (payload.action === "inbox") {
        return {
          ok: true,
          user: "owner@example.com",
          messages: [
            { uid: "2", from: "Progressive", subject: "Bill due $142.87", date: "2026-12-25T00:00:00Z" },
            { uid: "1", from: "Friend", subject: "Hey what's up", date: "2026-12-24T00:00:00Z" },
          ],
        };
      }
      if (payload.action === "send") return { ok: true, sent: true, to: payload.to, subject: payload.subject };
      return { ok: true };
    },
  });

  // Cloudflare / guest blocked
  const cfRes = mockRes();
  await handler(mockReq("GET", "/local/email/status", { headers: { "cf-ray": "abc" } }), cfRes);
  assert.equal(cfRes.status, 403);

  // Wrong Tailscale user blocked
  const guestRes = mockRes();
  await handler(mockReq("GET", "/local/email/status", { headers: { "x-forwarded-for": "100.64.0.9", "tailscale-user-login": "guest@example.com" } }), guestRes);
  assert.equal(guestRes.status, 403);

  // Triage filters actionable items only
  const tRes = mockRes();
  await handler(mockReq("GET", "/local/email/triage?days=14"), tRes);
  assert.equal(tRes.status, 200);
  const tBody = JSON.parse(tRes.body);
  assert.equal(tBody.scanned, 2);
  assert.equal(tBody.actionable, 1);
  assert.equal(tBody.counts.bill, 1);

  // Send previews by default without calling helper
  const pRes = mockRes();
  await handler(mockReq("POST", "/local/email/send", { headers: { origin: "http://127.0.0.1:3000" }, body: { to: "a@b.com", subject: "Hi", body: "Hello" } }), pRes);
  assert.equal(pRes.status, 200);
  assert.equal(JSON.parse(pRes.body).preview, true);
  assert.equal(calls.filter((c) => c.action === "send").length, 0);

  // Send executes only when confirm:true
  const sRes = mockRes();
  await handler(mockReq("POST", "/local/email/send", { headers: { origin: "http://127.0.0.1:3000" }, body: { to: "a@b.com", subject: "Hi", body: "Hello", confirm: true } }), sRes);
  assert.equal(sRes.status, 200);
  assert.equal(JSON.parse(sRes.body).sent, true);
  assert.equal(calls.filter((c) => c.action === "send").length, 1);
});

test("triage flags USPS digests that show watched senders (Merrill check by mail, Dec 28)", async () => {
  const calls = [];
  const handler = createEmailTools({ TAILSCALE_OWNER: "owner@example.com" }, {
    envFile: "/tmp/unused.env",
    exec: async (payload) => {
      calls.push(payload);
      if (payload.action === "inbox") return { ok: true, messages: [
        { uid: "9", from: "USPS Informed Delivery <USPSInformeddelivery@email.informeddelivery.usps.com>", subject: "Your Daily Digest for Mon, 12/28 is ready to view" },
        { uid: "8", from: "USPS Informed Delivery <USPSInformeddelivery@email.informeddelivery.usps.com>", subject: "Your Daily Digest for Sat, 12/26 is ready to view" },
        { uid: "7", from: "Friend", subject: "Hey" },
      ] };
      if (payload.action === "mailpieces") return { ok: true, hits: { "9": ["Merrill"], "7": ["Merrill"] } };
      return { ok: true };
    },
  });
  const res = mockRes();
  await handler(mockReq("GET", "/local/email/triage?days=2"), res);
  const body = JSON.parse(res.body);
  assert.equal(body.actionable, 1);
  assert.equal(body.items[0].uid, "9");
  assert.equal(body.items[0].category, "bank");
  assert.match(body.items[0].subject, /Merrill/);
  assert.ok(calls.find((c) => c.action === "mailpieces").terms.includes("Merrill"));
});

test("triage skips the mail search when no USPS digest is in the inbox", async () => {
  const calls = [];
  const handler = createEmailTools({ TAILSCALE_OWNER: "owner@example.com" }, { envFile: "/tmp/unused.env",
    exec: async (p) => { calls.push(p); return p.action === "inbox" ? { ok: true, messages: [{ uid: "1", from: "Friend", subject: "Hey" }] } : { ok: true }; } });
  await handler(mockReq("GET", "/local/email/triage"), mockRes());
  assert.equal(calls.some((c) => c.action === "mailpieces"), false);
});
