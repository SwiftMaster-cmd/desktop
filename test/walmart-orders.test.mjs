import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWalmartEmail, foldOrders, summarize, createWalmartOrders } from "../local-host/walmart-orders.mjs";

// Synthetic mail shaped like Walmart's real templates (alt-text item rows, label/value lines). No personal data.
const item = (n, q = 1) => `<img alt="quantity ${q} item ${n}">`;
const placed = (no, total, saved, n, items) => `<style>x{}</style><div>Order date: Tue, Dec 8, 2026</div><div>Order number:</div><div>#${no}</div><div>Somewhere St, Town, KS</div><div>${n} items</div>${items.map((i) => item(i)).join("")}<div>Order total</div><div>Includes all fees, taxes and discounts</div><div>$${total}</div><div>You saved a total of</div><div>$${saved}</div><div>Ending in 0000</div><div>$99.99</div>`;
const delivered = (no) => `<div>Order date: Tue, Dec 8, 2026</div><div>Order</div><div>#${no}</div><div>completed your delivery from store at</div><div>6:29pm on Tue, Dec 8</div><div>.</div><div>13 items arrived</div>${item("Bacon Pieces 9 oz")}`;
const canceled = (no) => `<div>Order date: Tue, Dec 8, 2026</div><div>${no}</div><div>13 items</div>${item("Pickles 128 fl oz")}<div>Temporary hold released</div><div>VISA ending in 0000</div><div>$40.95</div>`;
const refund = (no) => `<div>Order number: ${no}</div><div>We&rsquo;ve issued a refund of</div><div>$9.50</div><div>Drinking Water, 40 Count</div><div>Qty: 1</div><div>$0.54</div><div>from associate discount</div><div>$4.83</div><div>$5.37</div><div>Ground Beef, 1 lb</div><div>Qty: 1</div><div>$4.44</div><div>$4.94</div><div>Total</div><div>$9.50</div>`;

test("parses placed, delivered, canceled and refund mail; ignores account mail", () => {
  const p = parseWalmartEmail({ uid: 1, date: "2026-12-08T15:00:00Z", subject: "Thanks for your delivery order, Sam", html: placed("2000158-31786540", "36.45", "16.01", 13, ["Bacon Pieces 9 oz", "Ranch 8 fl oz", "Cheddar 10 slices"]) });
  assert.equal(p.kind, "placed"); assert.equal(p.orderNo, "2000158-31786540"); assert.equal(p.orderDate, "2026-12-08");
  assert.equal(p.total, 36.45); assert.equal(p.saved, 16.01); assert.equal(p.itemCount, 13); assert.equal(p.items.length, 3);
  assert.doesNotMatch(JSON.stringify(p), /Somewhere|0000|99\.99/); // no address, card or hold amount kept
  const d = parseWalmartEmail({ uid: 2, subject: "Delivered: Bacon... +12 items", html: delivered("2000158-31786540") });
  assert.equal(d.kind, "delivered"); assert.equal(d.deliveredAt, "6:29pm Tue, Dec 8");
  const c = parseWalmartEmail({ uid: 3, subject: "Canceled: delivery of Pickles +12 items", html: canceled("2000156-76908261") });
  assert.equal(c.kind, "canceled"); assert.equal(c.total, 40.95);
  const r = parseWalmartEmail({ uid: 4, subject: "Refund of $9.50 issued", html: refund("2000158-31786540") });
  assert.equal(r.total, 9.5); assert.deepEqual(r.items.map((i) => i.price), [4.83, 4.44]);
  for (const s of ["Your verification code is 1", "A new passkey was added to your account", "Your password has been updated"]) assert.equal(parseWalmartEmail({ uid: 9, subject: s, html: "" }), null);
});

test("folds events into orders; canceled costs nothing, refunds come off; usual items list", () => {
  const ev = [
    parseWalmartEmail({ uid: 1, subject: "Thanks for your delivery order, Sam", html: placed("2000158-1111111", "36.45", "16.01", 13, ["Bacon Pieces 9 oz", "Ranch"]) }),
    parseWalmartEmail({ uid: 2, subject: "Delivered: x", html: delivered("2000158-1111111") }),
    parseWalmartEmail({ uid: 3, subject: "Thanks for your delivery order, Sam", html: placed("2000156-2222222", "40.95", "1.00", 13, ["Pickles 128 fl oz"]) }),
    parseWalmartEmail({ uid: 4, subject: "Canceled: delivery of Pickles", html: canceled("2000156-2222222") }),
    parseWalmartEmail({ uid: 5, subject: "Refund of $9.50 issued", html: refund("2000158-1111111") }),
  ];
  const orders = foldOrders(ev), a = orders.find((o) => o.orderNo === "2000158-1111111");
  assert.equal(a.status, "delivered"); assert.equal(a.refunded, 9.5); assert.equal(orders.find((o) => o.orderNo === "2000156-2222222").status, "canceled");
  const s = summarize(orders, { days: 30, now: Date.parse("2026-12-20") });
  assert.equal(s.orders, 1); assert.equal(s.canceled, 1); assert.equal(s.spent, 26.95); assert.equal(s.usual[0].name, "Bacon Pieces 9 oz");
});

test("sync is incremental, idempotent, rate-limited, survives failures; routes are owner-only", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "wm-")); let clock = Date.parse("2026-12-20"), calls = [], fail = false;
  const mail = [{ uid: 10, date: "2026-12-08T15:00:00Z", subject: "Thanks for your delivery order, Sam", html: placed("2000158-1111111", "36.45", "16.01", 2, ["Bacon"]) }, { uid: 11, subject: "Your verification code is 5", html: "" }];
  const w = createWalmartOrders({ dataDir, now: () => clock, accessCheck: (r) => r.headers.owner ? null : "Local access only.",
    fetchMail: async (req) => { calls.push(req); return fail ? { ok: false, error: "imap" } : { ok: true, messages: mail.filter((m) => m.uid > req.afterUid) }; } });
  assert.deepEqual(await w.sync(), { ok: true, added: 1 });
  assert.equal((await w.sync()).skipped, true); // within 10 min
  clock += 11 * 60e3; assert.deepEqual(await w.sync(), { ok: true, added: 0 }); assert.equal(calls.at(-1).afterUid, 11);
  fail = true; clock += 11 * 60e3; assert.equal((await w.sync()).ok, false); assert.equal((await w.view()).orders.length, 1);
  const res = () => { const r = { code: 0, body: "", writeHead(c) { r.code = c; }, end(b) { r.body = b; } }; return r; };
  const r1 = res(); await w({ url: "/local/walmart/orders", method: "GET", headers: {} }, r1); assert.equal(r1.code, 403);
  const r2 = res(); await w({ url: "/local/walmart/orders?days=30", method: "GET", headers: { owner: 1 } }, r2); assert.equal(JSON.parse(r2.body).summary.spent, 36.45);
  assert.equal(await w({ url: "/local/other", method: "GET", headers: {} }, res()), false);
});
