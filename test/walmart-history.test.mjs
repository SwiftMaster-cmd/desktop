import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCapture, normalizeOrder, productFromNextData, nutritionFromOff, channelOf, createWalmartHistory } from "../local-host/walmart-history.mjs";

const SECRET = "authTOKENsecret123";
const CURL = `curl 'https://www.walmart.com/orchestra/cph/graphql/PurchaseHistoryV2/${"a".repeat(64)}?variables=%7B%7D' \\
  -H 'accept: application/json' \\
  -H 'sec-ch-ua-platform: "Linux"' \\
  -H 'x-o-platform-version: usweb-9.9.9' \\
  -b 'auth=${SECRET}; CID=cid1; SPID=sp1; vtc=v1' \\
  -H 'user-agent: Mozilla/5.0 Test'`;

// Mock shapes follow walmart-client-go models (PurchaseHistoryV2 orderGroups; getOrder groups_2101 / priceDetails / paymentMethods).
const summary = (id, over = {}) => ({ orderId: id, groupId: "0", type: "GLASS", fulfillmentType: "DFS", derivedFulfillmentType: "SC_DELIVERY", isActive: false, itemCount: 2, status: { statusType: "DELIVERED", message: { parts: [{ text: "Delivered" }] } }, ...over });
const order = (id, over = {}) => ({ id, displayId: id.replace(/(\d{7})(\d+)/, "$1-$2"), orderDate: "2026-12-08T15:00:00.000-0600",
  groups_2101: [{ id: "g1", itemCount: 2, fulfillmentType: "SC_DELIVERY", status: { statusType: "DELIVERED", message: { parts: [{ text: "Delivered Dec 8" }] } },
    store: { id: "1234", displayName: "Hiawatha Supercenter", address: { city: "Hiawatha", state: "KS", addressLineOne: "1 Main" } },
    items: [
      { id: "l1", quantity: 1, productInfo: { name: "Great Value Bacon Pieces 9 oz", usItemId: "111", offerId: "o1" }, priceInfo: { linePrice: { value: 4.97 }, unitPrice: { value: 4.97 } } },
      { id: "l2", quantity: 2, productInfo: { name: "Ranch 8 fl oz", usItemId: "222" }, priceInfo: { linePrice: { value: 5.0 }, unitPrice: { value: 2.5 }, itemSavings: { value: 0.5 } } }],
    categories: [{ items: [{ id: "l1", quantity: 1, productInfo: { name: "Great Value Bacon Pieces 9 oz", usItemId: "111" }, priceInfo: { linePrice: { value: 4.97 } } }] }] }],
  priceDetails: { subTotal: { value: 9.97 }, taxTotal: { value: 0.5 }, grandTotal: { value: 14.46 }, driverTip: { value: 3 }, savings: { value: 0.5 }, fees: [{ label: "Delivery", value: 3.99 }] },
  paymentMethods: [{ description: "Visa ending in 0000", cardType: "VISA", paymentType: "CREDITCARD" }], customer: { firstName: "Hidden", email: "x@y.z" }, ...over });
const nextData = (usItemId) => `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialData: { data: {
  product: { name: "Bacon", brand: "Great Value", upc: usItemId === "111" ? "078742000001" : null, category: { path: [{ name: "Food" }, { name: "Meat" }] } },
  idml: { specifications: [{ name: "Size", value: "9 oz" }], nutritionFacts: usItemId === "111" ? { calorieInfo: { mainNutrient: { amount: "70" } }, keyNutrients: { values: [{ name: "Protein", amount: "5g", dvp: "10" }] } } : null } } } } } })}</script></html>`;

function mockWalmart({ pages = [[summary("200015831786540"), summary("200015875281911", { isActive: true })]], status = {}, setCookie = null } = {}) {
  const calls = []; let n = 0;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", cookie: init.headers?.cookie ?? "" }); n++;
    const u = new URL(url), mk = (code, body, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status: code, headers: { ...(setCookie && n === 1 ? { "set-cookie": setCookie } : {}), ...headers } });
    for (const [k, v] of Object.entries(status)) if (u.pathname.includes(k)) return typeof v === "function" ? v() : mk(v, "{}");
    if (u.hostname === "world.openfoodfacts.org") return mk(200, { status: 1, product: { nutriments: { "energy-kcal_100g": 250, proteins_100g: 12 }, serving_size: "15 g" } });
    if (u.pathname.includes("/PurchaseHistoryV2/")) { const v = JSON.parse(u.searchParams.get("variables")), i = v.input.cursor ? +v.input.cursor : 0; return mk(200, { data: { orderHistoryV2: { orderGroups: pages[i] ?? [], pageInfo: { nextPageCursor: pages[i + 1] ? String(i + 1) : "" } } } }); }
    if (u.pathname.includes("/getOrder/")) { const v = JSON.parse(u.searchParams.get("variables")); return mk(200, { data: { order: order(v.orderId) } }); }
    if (u.pathname.startsWith("/ip/")) return mk(200, nextData(u.pathname.split("/")[2]), { "content-type": "text/html" });
    return mk(404, "{}");
  };
  return { fetchImpl, calls };
}
const tmp = async () => { const d = await mkdtemp(join(tmpdir(), "wmh-")); return { dataDir: d, keyFile: join(d, "vault", "walmart.key") }; };
const mk = async (over = {}) => { const dirs = await tmp(), notes = []; const w = createWalmartHistory({ ...dirs, gapMs: 0, jitterMs: 0, notify: (t) => notes.push(t), ...over }); return { w, dirs, notes }; };

test("setup capture: Chrome/Firefox cURL and bare Cookie header; keeps only allowlisted headers; detects signed-out", () => {
  const c = parseCapture(CURL);
  assert.equal(c.cookies.auth, SECRET); assert.equal(c.cookies.CID, "cid1"); assert.equal(c.signedIn, true); assert.equal(c.hashes.historyHash, "a".repeat(64));
  assert.equal(c.headers["user-agent"], "Mozilla/5.0 Test"); assert.equal(c.headers.accept, undefined);
  assert.equal(parseCapture(`curl "https://www.walmart.com/orders" -H "Cookie: auth=x; CID=y"`).cookies.auth, "x");
  assert.equal(parseCapture("cookie: auth=z; vtc=1").cookies.auth, "z");
  assert.equal(parseCapture("cookie: vtc=1").signedIn, false);
  assert.equal(parseCapture(`curl 'https://evil.example/x' -b 'auth=1'`).fromWalmart, false);
});

test("normalize: date, store, channel, money, payment, items with qty/unit/discount; dedupes category copies; drops customer PII", () => {
  const { order: o, items } = normalizeOrder(order("200015831786540"), summary("200015831786540"));
  assert.equal(o.channel, "delivery"); assert.equal(o.store, "Hiawatha Supercenter, Hiawatha, KS"); assert.equal(o.purchasedAt, "2026-12-08T15:00:00.000-0600");
  assert.deepEqual([o.subtotal, o.tax, o.savings, o.fees, o.tip, o.total, o.totalPaid], [9.97, 0.5, 0.5, 3.99, 3, 14.46, 17.46]);
  assert.equal(o.payments[0].method, "Visa ending in 0000"); assert.equal(items.length, 2);
  assert.deepEqual(items.map((i) => [i.name, i.quantity, i.unitPrice, i.linePrice, i.discount]), [["Great Value Bacon Pieces 9 oz", 1, 4.97, 4.97, 0], ["Ranch 8 fl oz", 2, 2.5, 5, 0.5]]);
  assert.doesNotMatch(JSON.stringify({ o, items }), /Hidden|x@y\.z|1 Main/);
  assert.equal(channelOf("IN_STORE"), "in-store"); assert.equal(channelOf("PICKUP"), "pickup"); assert.equal(channelOf("S2H"), "shipping");
});

test("enrichment: product page gives brand/category/size/UPC/nutrition; Open Food Facts fills nutrition by UPC", () => {
  const p = productFromNextData(JSON.parse(/>(\{.*\})</.exec(nextData("111"))[1]));
  assert.deepEqual([p.brand, p.category, p.size, p.upc], ["Great Value", "Food / Meat", "9 oz", "078742000001"]);
  assert.equal(p.nutrition.values.calories, "70"); assert.equal(p.nutrition.values.Protein, "5g 10% DV");
  assert.equal(nutritionFromOff({ nutriments: { "energy-kcal_100g": 250 } }).values.calories, "250");
});

test("full sync: GET only, saves orders/items/products, encrypts session, dedupes, refetches active orders, rotates cookies", async (t) => {
  const m = mockWalmart({ setCookie: "auth=rotatedTOKEN; Path=/; Secure; HttpOnly" });
  const { w, dirs } = await mk({ fetchImpl: m.fetchImpl }); t.after(() => w.close());
  const r = await w.connect(CURL);
  assert.equal(r.ok, true); assert.equal(r.sync.added, 2); assert.equal(r.sync.enriched, 2);
  assert.ok(m.calls.every((c) => c.method === "GET"), "read-only");
  const raw = await readFile(join(dirs.dataDir, "walmart", "session.enc")); assert.ok(!raw.includes(SECRET) && !raw.includes("rotatedTOKEN"), "encrypted");
  assert.equal((await stat(join(dirs.dataDir, "walmart", "session.enc"))).mode & 0o777, 0o600);
  const before = m.calls.length; const again = await w.sync({ force: true });
  assert.equal(again.added, 0); assert.equal(again.updated, 0);
  assert.ok(m.calls.slice(before).some((c) => c.url.includes("200015875281911")) && !m.calls.slice(before).some((c) => c.url.includes("getOrder") && c.url.includes("200015831786540")), "only the active order is refetched");
  assert.match(m.calls.at(-1).cookie, /auth=rotatedTOKEN/, "rotated cookie is used");
  const view = await new Promise((ok) => { const res = { writeHead() {}, end: (b) => ok(JSON.parse(b)) }; w({ url: "/local/walmart/purchases?days=3650", method: "GET", headers: {} }, res); });
  const bacon = view.orders[0].items.find((i) => i.usItemId === "111");
  assert.equal(bacon.brand, "Great Value"); assert.equal(bacon.upc, "078742000001"); assert.equal(bacon.nutrition.source, "walmart");
  const ranch = view.orders[0].items.find((i) => i.usItemId === "222"); assert.equal(ranch.nutrition, null, "no UPC → no OFF lookup");
  assert.doesNotMatch(JSON.stringify(view), new RegExp(SECRET + "|rotatedTOKEN|cid1"));
});

test("changed orders update; pages stop once nothing new", async (t) => {
  let total = 14.46; const m = mockWalmart(); const base = m.fetchImpl;
  const fetchImpl = async (url, init) => { const r = await base(url, init); if (String(url).includes("getOrder")) { const b = await r.json(); b.data.order.priceDetails.grandTotal.value = total; return new Response(JSON.stringify(b)); } return r; };
  const { w } = await mk({ fetchImpl }); t.after(() => w.close());
  await w.connect(CURL); total = 12.0;
  const r = await w.sync({ force: true }); assert.equal(r.updated, 1, "active order's new total is saved");
});

test("expired sign-in and CAPTCHA pause syncing and DM once; rate limits and outages back off; 6-hour tick", async (t) => {
  let clock = Date.parse("2026-12-28T00:00:00Z"); const status = {};
  const m = mockWalmart({ status });
  const { w, notes } = await mk({ fetchImpl: m.fetchImpl, now: () => clock }); t.after(() => w.close());
  assert.equal((await w.connect(CURL)).ok, true);
  assert.equal((await w.tick()).skipped, true, "not 6h yet");
  clock += 6 * 3600e3 + 1; status.PurchaseHistoryV2 = 403;
  const a = await w.tick(); assert.equal(a.reason, "auth"); assert.equal(notes.length, 1); assert.match(notes[0], /sign in again/); assert.doesNotMatch(notes[0], new RegExp(SECRET));
  clock += 7 * 3600e3; assert.equal((await w.tick()).skipped, true, "paused until sign-in"); assert.equal(notes.length, 1, "DM only once");
  delete status.PurchaseHistoryV2; assert.equal((await w.connect(CURL)).ok, true); assert.equal((await w.status()).needsSignIn, false);
  status.PurchaseHistoryV2 = () => new Response("<div id=px-captcha>Robot or human?</div>", { status: 200 });
  // A bot check: no DM, no re-paste; everything (even a forced sync or a new paste) rests 12h, then resumes by itself.
  assert.equal((await w.sync({ force: true })).reason, "captcha"); assert.equal(notes.length, 1, "no DM for a bot check");
  let st = await w.status(); assert.equal(st.needsSignIn, false); assert.ok(Date.parse(st.restingUntil) - clock >= 11 * 3600e3);
  delete status.PurchaseHistoryV2; const calls = m.calls.length;
  assert.equal((await w.sync({ force: true })).reason, "cooloff"); assert.equal((await w.connect(CURL)).sync.reason, "cooloff"); assert.equal(m.calls.length, calls, "no requests while resting");
  clock += 7 * 3600e3; assert.equal((await w.tick()).skipped, true, "still resting");
  clock += 6 * 3600e3; const back = await w.tick(); assert.equal(back.ok, true, "resumes on its own with the same sign-in");
  status.PurchaseHistoryV2 = () => new Response("{}", { status: 429, headers: { "retry-after": "60" } });
  assert.equal((await w.sync({ force: true })).reason, "rate"); assert.ok(Date.parse((await w.status()).backoffUntil) - clock >= 3600e3, "waits at least an hour");
  status.PurchaseHistoryV2 = 503; assert.equal((await w.sync({ force: true })).reason, "api");
  assert.equal((await w.status()).lastErrorKind, "api"); assert.equal((await w.status()).orders, 2, "saved data kept");
});

test("routes: owner-only; connect/status never return secrets; other /local/walmart paths pass through", async (t) => {
  const m = mockWalmart(); const { w } = await mk({ fetchImpl: m.fetchImpl, accessCheck: (r) => r.headers.owner ? null : "Local access only." }); t.after(() => w.close());
  const call = (url, method = "GET", body) => new Promise((ok) => { const req = { url, method, headers: body !== undefined || url ? { owner: "1" } : {}, on(ev, f) { if (ev === "data" && body) f(JSON.stringify(body)); if (ev === "end") f(); } };
    const res = { code: 0, writeHead(c) { res.code = c; }, end: (b) => ok({ code: res.code, body: b }) }; Promise.resolve(w(req, res)).then((handled) => { if (!handled) ok(null); }); });
  const denied = await new Promise((ok) => { const res = { code: 0, writeHead(c) { res.code = c; }, end: () => ok(res.code) }; w({ url: "/local/walmart/status", method: "GET", headers: {} }, res); }); assert.equal(denied, 403);
  const c = await call("/local/walmart/connect", "POST", { capture: CURL }); assert.equal(JSON.parse(c.body).ok, true); assert.doesNotMatch(c.body, new RegExp(SECRET));
  const s = await call("/local/walmart/status"); assert.doesNotMatch(s.body, /cid1|auth=/);
  assert.equal(await call("/local/walmart/orders"), null, "email extractor route untouched");
  const page = await call("/local/walmart/setup"); assert.match(page.body, /Copy as cURL/);
});

test("a bot check on product pages pauses enrichment for a day but keeps order sync going (no DM)", async (t) => {
  let clock = Date.parse("2026-12-28T00:00:00Z"); const status = { "/ip/": () => new Response("<title>Robot or human?</title>", { status: 200 }) };
  const m = mockWalmart({ status }); const { w, notes } = await mk({ fetchImpl: m.fetchImpl, now: () => clock }); t.after(() => w.close());
  const r = await w.connect(CURL); assert.equal(r.ok, true); assert.equal(r.sync.added, 2); assert.equal(r.sync.enrichPaused, true); assert.equal(notes.length, 0);
  const n = m.calls.filter((c) => c.url.includes("/ip/")).length; await w.sync({ force: true });
  assert.equal(m.calls.filter((c) => c.url.includes("/ip/")).length, n, "no product pages during the pause");
  assert.equal((await w.status()).needsSignIn, false);
});

test("live progress: connect returns at once; status shows steps then done (or the error) with counts, no secrets", async (t) => {
  const m = mockWalmart(); const { w } = await mk({ fetchImpl: m.fetchImpl }); t.after(() => w.close());
  const r = await w.connect(CURL, { wait: false }); assert.deepEqual(r, { ok: true, started: true });
  const seen = new Set(); let s;
  for (let i = 0; i < 200; i++) { s = await w.status(); if (s.progress) seen.add(s.progress.phase); if (s.progress?.done) break; await new Promise((ok) => setTimeout(ok, 5)); }
  assert.equal(s.progress.ok, true); assert.equal(s.progress.added, 2); assert.equal(s.progress.seen, 2); assert.match(s.progress.text, /Done ✓ 2 new/);
  assert.ok(seen.has("done")); assert.doesNotMatch(JSON.stringify(s), new RegExp(SECRET));
  const bad = mockWalmart({ status: { PurchaseHistoryV2: 403 } }); const b = await mk({ fetchImpl: bad.fetchImpl }); t.after(() => b.w.close());
  await b.w.connect(CURL, { wait: false }); let e; for (let i = 0; i < 200; i++) { e = await b.w.status(); if (e.progress?.done) break; await new Promise((ok) => setTimeout(ok, 5)); }
  assert.equal(e.progress.ok, false); assert.equal(e.progress.kind, "auth"); assert.match(e.progress.text, /isn't valid/);
});
