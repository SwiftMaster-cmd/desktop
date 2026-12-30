// Walmart purchase history connector (read-only). Reference: github.com/eshaffer321/walmart-client-go.
// Walmart has no public login API: the session is the owner's own signed-in browser session, captured once on the setup page
// ("Copy as cURL" of a walmart.com/orders request). Cookies are AES-256-GCM encrypted on disk (key in ~/Vault) and refreshed from
// Set-Cookie on every answer. Only GETs are made: PurchaseHistoryV2 (list), getOrder (detail), the product page (brand/UPC/nutrition),
// and Open Food Facts by UPC (nutrition fallback, UPC only). Bot checks (456/CAPTCHA), 403/418/401 and rate limits stop the sync;
// nothing tries to get around them. A needed re-sign-in DMs the owner on Discord once.
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { secretBox } from "./nintendo.mjs";

export const WALMART = {
  origin: "https://www.walmart.com",
  historyHash: "2c3d5a832b56671dca1ed0ec84940f274d0bc80821db4ad7481e496c0ad5847e",
  orderHash: "0d0e73dcfbe4c7a4cb6c8ce929e5b9a8b3e731e4bac81969eed76dbdab28b0d2",
  platform: "usweb-1.284.0-1871dae08edcd429b12e47a369da9967df5b330d-7141058r",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36",
  off: "https://world.openfoodfacts.org/api/v2/product/",
};
const SIX_H = 6 * 3600e3;
// Browser-profile headers worth replaying from the captured request (same allowlist as the reference client).
const PROFILE_HEADERS = new Set(["user-agent", "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform", "x-o-platform-version", "x-o-ccm", "tenant-id", "device_profile_ref_id", "dpr", "downlink", "device-memory", "sec-ch-device-memory", "sec-ch-dpr"]);

export class WalmartAuthError extends Error { constructor(status) { super("Walmart sign-in expired."); this.kind = "auth"; this.status = status; } }
export class WalmartBotCheck extends Error { constructor(status) { super("Walmart asked for a human check."); this.kind = "captcha"; this.status = status; } }
export class WalmartRateLimit extends Error { constructor(retryMs) { super("Walmart is rate limiting."); this.kind = "rate"; this.retryMs = retryMs; } }
export class WalmartApiError extends Error { constructor(status) { super(`Walmart answered ${status}.`); this.kind = "api"; this.status = status; } }

// ---- setup: parse what the owner pastes (Chrome/Firefox "Copy as cURL", or a bare Cookie header) ----
export function parseCapture(text) {
  const s = String(text ?? "").replace(/\\\r?\n/g, " ").replace(/\^"/g, '"');
  const cookies = {}, headers = {}; let url = null;
  const q = (re) => [...s.matchAll(re)].map((m) => m[1] ?? m[2]);
  url = (/\bcurl\s+(?:'([^']+)'|"([^"]+)")/.exec(s) || []).slice(1).find(Boolean) ?? null;
  for (const h of q(/(?:-H|--header)\s+(?:'([^']*)'|"([^"]*)")/g)) {
    const i = h.indexOf(":"); if (i < 1) continue; const k = h.slice(0, i).trim().toLowerCase(), v = h.slice(i + 1).trim();
    if (k === "cookie") addCookies(cookies, v); else if (PROFILE_HEADERS.has(k)) headers[k] = v;
  }
  for (const c of q(/(?:-b|--cookie)\s+(?:'([^']*)'|"([^"]*)")/g)) addCookies(cookies, c);
  if (!url && !Object.keys(cookies).length) addCookies(cookies, s.replace(/^\s*cookie:\s*/i, ""));
  const hashes = {};
  const h1 = /\/PurchaseHistoryV2\/([0-9a-f]{64})/.exec(url ?? ""); if (h1) hashes.historyHash = h1[1];
  const h2 = /\/getOrder\/([0-9a-f]{64})/.exec(url ?? ""); if (h2) hashes.orderHash = h2[1];
  const signedIn = Boolean(cookies.auth || cookies.CID || cookies.SPID || cookies.customer);
  return { cookies, headers, hashes, signedIn, fromWalmart: !url || /^https:\/\/(www\.)?walmart\.com\//.test(url) };
}
function addCookies(jar, str) {
  for (const part of String(str).split(/;\s*/)) { const i = part.indexOf("="); if (i < 1) continue; const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim(); if (/^[\w.\-]+$/.test(k) && v && !/[\s;]/.test(v)) jar[k] = v; }
}

// ---- HTTP (GET only) ----
export function walmartApi({ fetchImpl = fetch, base = WALMART, timeoutMs = 20e3 } = {}) {
  async function get(session, url, { referer, op, accept = "application/json", follow = false } = {}) {
    const cid = randomUUID();
    const headers = {
      accept, "accept-language": "en-US,en;q=0.9", "user-agent": base.userAgent, "x-o-platform": "rweb", "x-o-bu": "WALMART-US", "x-o-mart": "B2C", "x-o-segment": "oaoh",
      "x-o-platform-version": base.platform, wm_mp: "true", "x-o-correlation-id": cid, "wm_qos.correlation_id": cid, "sec-fetch-site": "same-origin", "sec-fetch-mode": accept === "application/json" ? "cors" : "navigate",
      ...(op ? { "content-type": "application/json", "x-apollo-operation-name": op, "x-o-gql-query": `query ${op}` } : {}),
      ...(referer ? { referer, wm_page_url: referer } : {}), ...session.headers,
      cookie: Object.entries(session.cookies).map(([k, v]) => `${k}=${v}`).join("; "),
    };
    let r; try { r = await fetchImpl(url, { method: "GET", headers, redirect: follow ? "follow" : "manual", signal: AbortSignal.timeout(timeoutMs) }); } catch { throw new WalmartApiError("network"); }
    // Refresh: keep whatever cookies Walmart rotates.
    const set = typeof r.headers.getSetCookie === "function" ? r.headers.getSetCookie() : [r.headers.get("set-cookie")].filter(Boolean);
    let rotated = 0; for (const c of set) { const m = /^([\w.\-]+)=([^;]*)/.exec(c); if (!m) continue; if (/max-age=0|expires=thu, 01 jan 1970/i.test(c) || m[2] === "") { if (session.cookies[m[1]]) { delete session.cookies[m[1]]; rotated++; } } else if (session.cookies[m[1]] !== m[2]) { session.cookies[m[1]] = m[2]; rotated++; } }
    if (rotated) session.dirty = true;
    if (follow && /\/blocked|captcha/i.test(r.url ?? "")) throw new WalmartBotCheck(r.status);
    if (r.status === 429) { const ra = Number(r.headers.get("retry-after")); throw new WalmartRateLimit(Number.isFinite(ra) && ra > 0 ? ra * 1e3 : 0); }
    if (r.status === 456 || r.status === 412) throw new WalmartBotCheck(r.status);
    if (r.status === 401 || r.status === 403 || r.status === 418) throw new WalmartAuthError(r.status);
    if (r.status >= 300 && r.status < 400) { const loc = r.headers.get("location") ?? ""; if (/blocked|captcha|px-/i.test(loc)) throw new WalmartBotCheck(r.status); if (/login|signin|account\/login/i.test(loc)) throw new WalmartAuthError(r.status); throw new WalmartApiError(r.status); }
    if (!r.ok) throw new WalmartApiError(r.status);
    const text = await r.text();
    if (/px-captcha|Robot or human\?|\/blocked\?url=/i.test(text.slice(0, 20000))) throw new WalmartBotCheck(200);
    return text;
  }
  const json = (t) => { try { return JSON.parse(t); } catch { throw new WalmartApiError("bad-json"); } };
  return {
    async history(session, { cursor = "", limit = 20 } = {}) {
      const variables = { input: { cursor, search: "", filterIds: null, limit, type: null, minTimestamp: null, maxTimestamp: null }, platform: "WEB" };
      const body = json(await get(session, `${base.origin}/orchestra/cph/graphql/PurchaseHistoryV2/${session.hashes?.historyHash || base.historyHash}?variables=${encodeURIComponent(JSON.stringify(variables))}`, { op: "PurchaseHistoryV2", referer: `${base.origin}/orders` }));
      if (body?.errors?.length && !body?.data?.orderHistoryV2) { if (body.errors.some((e) => /unauth|login|auth/i.test(e?.message ?? e?.extensions?.code ?? ""))) throw new WalmartAuthError("gql"); throw new WalmartApiError("gql"); }
      const h = body?.data?.orderHistoryV2; if (!h) throw new WalmartApiError("shape");
      return { orders: h.orderGroups ?? [], next: h.pageInfo?.nextPageCursor || "" };
    },
    async order(session, { orderId, groupId = "0", isInStore = false }) {
      const variables = { clickThroughGroupId: groupId, eligibleFeatures: { isEbtEligible: false, isLotOnOdpEnable: false }, enableCancelFix: false, enableGroupBannerMessages: false, enableIsWcpOrder: false,
        enableSignOnDelivery: true, enableVolumePricing: false, enableWcpPhaseOrder: false, enabledFeatures: ["csc", "csat-northstar-v1"], orderId, orderIsInStore: isInStore };
      const body = json(await get(session, `${base.origin}/orchestra/orders/graphql/getOrder/${session.hashes?.orderHash || base.orderHash}?variables=${encodeURIComponent(JSON.stringify(variables))}`, { op: "getOrder", referer: `${base.origin}/orders/${encodeURIComponent(orderId)}?groupId=${encodeURIComponent(groupId)}` }));
      if (!body?.data?.order) throw new WalmartApiError("shape");
      return body.data.order;
    },
    async product(session, usItemId) {
      const html = await get(session, `${base.origin}/ip/${encodeURIComponent(usItemId)}`, { accept: "text/html", referer: `${base.origin}/orders`, follow: true });
      const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html); if (!m) return null;
      try { return productFromNextData(JSON.parse(m[1])); } catch { return null; }
    },
    async openFoodFacts(upc) {
      let r; try { r = await fetchImpl(`${base.off}${encodeURIComponent(upc)}.json?fields=product_name,brands,quantity,categories_tags,nutriments,serving_size,nutriscore_grade`, { headers: { "user-agent": "DesktopLocal/1.0 (personal use)" }, signal: AbortSignal.timeout(timeoutMs) }); } catch { return null; }
      if (!r.ok) return null; const b = await r.json().catch(() => null); return b?.status === 1 ? b.product : null;
    },
  };
}

// ---- normalising ----
const num = (v) => { if (v == null) return null; if (typeof v === "number") return Number.isFinite(v) ? v : null; if (typeof v === "object") return num(v.value ?? v.amount ?? v.price); const n = parseFloat(String(v).replace(/[$,\s]/g, "")); return Number.isFinite(n) ? n : null; };
const str = (v, n = 200) => v == null ? null : String(v).replace(/[\u0000-\u001f\u007f<>`]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) || null;
const r2 = (n) => n == null ? null : Math.round(n * 100) / 100;
const FULFILL = { IN_STORE: "in-store", SC_DELIVERY: "delivery", DFS: "delivery", DELIVERY: "delivery", EXPRESS: "delivery", PICKUP: "pickup", ACC: "pickup", OPD: "pickup", S2H: "shipping", SHIPPING: "shipping", STS: "shipping", GLASS: "online" };
export const channelOf = (...types) => { for (const t of types) { const k = String(t ?? "").toUpperCase(); if (FULFILL[k]) return FULFILL[k]; if (/PICKUP/.test(k)) return "pickup"; if (/DELIVER/.test(k)) return "delivery"; if (/SHIP|S2H|MARKETPLACE/.test(k)) return "shipping"; if (/STORE/.test(k)) return "in-store"; } return "online"; };

function itemsOf(order) {
  const seen = new Map();
  const add = (it, group) => { const id = String(it?.id ?? it?.productInfo?.usItemId ?? ""); const key = `${group?.id ?? ""}:${id}:${it?.productInfo?.name ?? ""}`; if (!seen.has(key)) seen.set(key, { it, group }); };
  for (const g of order.groups_2101 ?? order.groups ?? []) {
    for (const it of g.items ?? []) add(it, g);
    for (const c of g.categories ?? []) for (const it of c.items ?? []) add(it, g);
    for (const sg of g.subGroups ?? []) for (const c of sg.categories ?? []) for (const it of c.items ?? []) add(it, g);
  }
  return [...seen.values()];
}

/** getOrder (+ its history summary) -> { order, items } rows. Unknown fields are left null, never guessed. */
export function normalizeOrder(o, summary = {}) {
  const groups = o.groups_2101 ?? o.groups ?? [], g0 = groups[0] ?? {};
  const pd = o.priceDetails ?? {}, gpd = g0.priceDetails ?? {};
  const fees = (pd.fees ?? []).reduce((s, f) => s + (num(f?.value) ?? 0), 0) || num(gpd.deliveryFee);
  const store = g0.store ?? summary.store ?? null;
  const payments = (o.paymentMethods?.length ? o.paymentMethods.map((p) => ({ method: str(p.description ?? p.cardType ?? p.paymentType, 60), amount: null }))
    : groups.flatMap((g) => g.paymentDetails?.paymentMethods ?? []).map((p) => ({ method: str([p.displayName, p.last4Digits ? `••${p.last4Digits}` : null].filter(Boolean).join(" "), 60), amount: num(p.amount) })));
  const statusText = (g0.status?.message?.parts ?? summary.status?.message?.parts ?? []).map((p) => p.text).join("").trim();
  const order = {
    orderId: str(o.id ?? summary.orderId, 64), displayId: str(o.displayId, 64), groupId: str(summary.groupId ?? g0.id, 64),
    channel: channelOf(g0.fulfillmentType, summary.derivedFulfillmentType, summary.fulfillmentType, o.type, summary.type),
    purchasedAt: str(o.orderDate ?? summary.deliveredDate, 40), store: store ? str([store.displayName ?? store.name, store.address?.city, store.address?.state].filter(Boolean).join(", "), 120) : null,
    storeId: str(store?.id, 20), status: str(g0.status?.statusType ?? summary.status?.statusType, 40), statusText: str(statusText, 120),
    subtotal: r2(num(pd.subTotal) ?? num(gpd.subTotal)), tax: r2(num(pd.taxTotal) ?? num(gpd.tax?.taxAmount)), savings: r2(num(pd.savings) ?? num(gpd.savings)),
    fees: r2(fees || null), tip: r2(num(pd.driverTip) ?? num(gpd.driverTip)), total: r2(num(pd.grandTotal) ?? num(gpd.grandTotal) ?? num(summary.totalPrice?.total)),
    payments, itemCount: o.itemCount ?? groups.reduce((s, g) => s + (g.itemCount ?? 0), 0) ?? summary.itemCount ?? null, active: Boolean(summary.isActive),
  };
  order.totalPaid = order.total != null ? r2(order.total + (order.tip ?? 0)) : null;
  const items = itemsOf(o).map(({ it, group }, i) => {
    const p = it.productInfo ?? {}, pi = it.priceInfo ?? {}, qty = num(it.quantity) ?? 1;
    const line = num(pi.linePrice), unit = num(pi.unitPrice) ?? (line != null && qty ? line / qty : null);
    const explicit = Object.entries(pi).filter(([k]) => /saving|discount/i.test(k)).reduce((s, [, v]) => s + Math.abs(num(v) ?? 0), 0);
    const was = num(pi.wasPrice ?? pi.listPrice ?? pi.originalPrice);
    const discount = explicit || (was != null && line != null && was * qty - line > 0.005 ? was * qty - line : 0);
    return { lineId: str(it.id ?? `${group?.id ?? 0}-${i}`, 64), usItemId: str(p.usItemId, 20), upc: str(p.upc ?? it.upc, 20), offerId: str(p.offerId, 64), name: str(p.name, 200),
      quantity: qty, unit: str(p.salesUnitType, 20), unitPrice: r2(unit), linePrice: r2(line), discount: r2(discount || 0), returned: Boolean(it.returnId), isAlcohol: Boolean(p.isAlcohol) };
  });
  return { order, items };
}

/** Product page __NEXT_DATA__ -> brand, category, size, UPC, nutrition (when Walmart shows it). Defensive: shapes change. */
export function productFromNextData(nd) {
  const data = nd?.props?.pageProps?.initialData?.data ?? {}, p = data.product ?? {}, idml = data.idml ?? {};
  const cat = (p.category?.path ?? []).map((c) => c?.name).filter(Boolean);
  const spec = Object.fromEntries((idml.specifications ?? []).map((s) => [String(s?.name ?? "").toLowerCase(), s?.value]));
  const nf = idml.nutritionFacts ?? null;
  let nutrition = null;
  if (nf) {
    const rows = {}; const put = (k, v) => { if (k && v != null && v !== "") rows[str(k, 40)] = str(v, 40); };
    const walk = (a) => { for (const x of a ?? []) { put(x?.name, [x?.amount, x?.dvp ? `${x.dvp}% DV` : null].filter(Boolean).join(" ")); walk(x?.childNutrients); } };
    put("calories", nf.calorieInfo?.mainNutrient?.amount); walk(nf.keyNutrients?.values); walk(nf.vitaminMinerals?.childNutrients);
    put("serving size", nf.servingInfo?.values?.find?.((v) => /serving size/i.test(v?.name ?? ""))?.value);
    nutrition = Object.keys(rows).length ? { source: "walmart", per: "serving", values: rows } : null;
  }
  return { brand: str(p.brand, 80), category: cat.length ? str(cat.join(" / "), 200) : null, size: str(spec.size ?? spec["net content"] ?? spec["count per pack"] ?? p.size, 60), upc: str(p.upc, 20), nutrition, name: str(p.name, 200) };
}
export function nutritionFromOff(off) {
  if (!off?.nutriments) return null; const n = off.nutriments, v = {};
  for (const [k, label] of [["energy-kcal_100g", "calories"], ["proteins_100g", "protein g"], ["carbohydrates_100g", "carbs g"], ["sugars_100g", "sugar g"], ["fat_100g", "fat g"], ["saturated-fat_100g", "sat fat g"], ["fiber_100g", "fiber g"], ["sodium_100g", "sodium g"]]) if (n[k] != null) v[label] = String(Math.round(n[k] * 100) / 100);
  return Object.keys(v).length ? { source: "openfoodfacts", per: "100g", values: v, serving: str(off.serving_size, 40) } : null;
}

// ---- storage (own SQLite file in the shared data folder, like the other connectors) ----
export function purchaseStore(dbFile) {
  const db = new DatabaseSync(dbFile); db.exec("PRAGMA journal_mode=WAL;");
  db.exec(`CREATE TABLE IF NOT EXISTS wm_orders (order_id TEXT PRIMARY KEY, display_id TEXT, group_id TEXT, channel TEXT, purchased_at TEXT, store TEXT, store_id TEXT, status TEXT, status_text TEXT,
      subtotal REAL, tax REAL, savings REAL, fees REAL, tip REAL, total REAL, total_paid REAL, payments TEXT, item_count INTEGER, active INTEGER, hash TEXT, first_seen TEXT, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS wm_items (order_id TEXT, line_id TEXT, us_item_id TEXT, upc TEXT, name TEXT, quantity REAL, unit TEXT, unit_price REAL, line_price REAL, discount REAL, returned INTEGER, is_alcohol INTEGER, PRIMARY KEY (order_id, line_id));
    CREATE TABLE IF NOT EXISTS wm_products (us_item_id TEXT PRIMARY KEY, upc TEXT, brand TEXT, category TEXT, size TEXT, nutrition TEXT, enriched_at TEXT, tries INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS wm_syncs (at TEXT, ok INTEGER, kind TEXT, added INTEGER, updated INTEGER);
    CREATE INDEX IF NOT EXISTS wm_orders_date ON wm_orders (purchased_at);`);
  const upOrder = db.prepare(`INSERT INTO wm_orders VALUES (:order_id,:display_id,:group_id,:channel,:purchased_at,:store,:store_id,:status,:status_text,:subtotal,:tax,:savings,:fees,:tip,:total,:total_paid,:payments,:item_count,:active,:hash,:now,:now)
    ON CONFLICT(order_id) DO UPDATE SET display_id=excluded.display_id, group_id=excluded.group_id, channel=excluded.channel, purchased_at=excluded.purchased_at, store=excluded.store, store_id=excluded.store_id, status=excluded.status, status_text=excluded.status_text,
    subtotal=excluded.subtotal, tax=excluded.tax, savings=excluded.savings, fees=excluded.fees, tip=excluded.tip, total=excluded.total, total_paid=excluded.total_paid, payments=excluded.payments, item_count=excluded.item_count, active=excluded.active, hash=excluded.hash, updated_at=excluded.updated_at`);
  const delItems = db.prepare("DELETE FROM wm_items WHERE order_id = ?");
  const addItem = db.prepare("INSERT OR REPLACE INTO wm_items VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
  const seedProduct = db.prepare("INSERT OR IGNORE INTO wm_products (us_item_id, upc) VALUES (?, ?)");
  const hashOf = db.prepare("SELECT hash, active FROM wm_orders WHERE order_id = ?");
  return {
    known(orderId) { return hashOf.get(orderId) ?? null; },
    /** Insert or update one order; returns "added" | "updated" | "same" (dedupe by order id + content hash). */
    save({ order, items }, now = new Date().toISOString()) {
      const hash = createHash("sha256").update(JSON.stringify({ order: { ...order, active: undefined }, items })).digest("hex").slice(0, 32), prev = hashOf.get(order.orderId);
      if (prev?.hash === hash && Boolean(prev.active) === order.active) return "same";
      db.exec("BEGIN");
      try {
        upOrder.run({ order_id: order.orderId, display_id: order.displayId, group_id: order.groupId, channel: order.channel, purchased_at: order.purchasedAt, store: order.store, store_id: order.storeId, status: order.status, status_text: order.statusText,
          subtotal: order.subtotal, tax: order.tax, savings: order.savings, fees: order.fees, tip: order.tip, total: order.total, total_paid: order.totalPaid, payments: JSON.stringify(order.payments), item_count: order.itemCount, active: order.active ? 1 : 0, hash, now });
        delItems.run(order.orderId);
        for (const it of items) { addItem.run(order.orderId, it.lineId, it.usItemId, it.upc, it.name, it.quantity, it.unit, it.unitPrice, it.linePrice, it.discount, it.returned ? 1 : 0, it.isAlcohol ? 1 : 0); if (it.usItemId) seedProduct.run(it.usItemId, it.upc); }
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
      return prev ? "updated" : "added";
    },
    toEnrich(limit) { return db.prepare("SELECT us_item_id, upc FROM wm_products WHERE enriched_at IS NULL AND tries < 3 LIMIT ?").all(limit); },
    enrich(id, p) { db.prepare("UPDATE wm_products SET upc = COALESCE(?, upc), brand = ?, category = ?, size = ?, nutrition = ?, enriched_at = ? WHERE us_item_id = ?").run(p.upc, p.brand, p.category, p.size, p.nutrition ? JSON.stringify(p.nutrition) : null, new Date().toISOString(), id);
      if (p.upc) db.prepare("UPDATE wm_items SET upc = ? WHERE us_item_id = ? AND upc IS NULL").run(p.upc, id); },
    tried(id) { db.prepare("UPDATE wm_products SET tries = tries + 1 WHERE us_item_id = ?").run(id); },
    logSync(ok, kind, added = 0, updated = 0) { db.prepare("INSERT INTO wm_syncs VALUES (?,?,?,?,?)").run(new Date().toISOString(), ok ? 1 : 0, kind, added, updated); },
    activeOrders() { return db.prepare("SELECT order_id, group_id, channel FROM wm_orders WHERE active = 1").all(); },
    purchases({ days = 90, limit = 200 } = {}) {
      const since = new Date(Date.now() - days * 86400e3).toISOString();
      const orders = db.prepare("SELECT * FROM wm_orders WHERE purchased_at >= ? ORDER BY purchased_at DESC LIMIT ?").all(since, limit);
      const items = db.prepare(`SELECT i.*, p.brand, p.category, p.size, p.nutrition FROM wm_items i LEFT JOIN wm_products p ON p.us_item_id = i.us_item_id WHERE i.order_id = ?`);
      return orders.map((o) => ({ orderId: o.order_id, displayId: o.display_id, channel: o.channel, purchasedAt: o.purchased_at, store: o.store, status: o.status, statusText: o.status_text,
        subtotal: o.subtotal, tax: o.tax, savings: o.savings, fees: o.fees, tip: o.tip, total: o.total, totalPaid: o.total_paid, payments: JSON.parse(o.payments || "[]"), itemCount: o.item_count,
        items: items.all(o.order_id).map((i) => ({ name: i.name, usItemId: i.us_item_id, upc: i.upc, quantity: i.quantity, unitPrice: i.unit_price, linePrice: i.line_price, discount: i.discount, returned: Boolean(i.returned),
          brand: i.brand, category: i.category, size: i.size, nutrition: i.nutrition ? JSON.parse(i.nutrition) : null })) }));
    },
    counts() { return db.prepare("SELECT (SELECT COUNT(*) FROM wm_orders) orders, (SELECT COUNT(*) FROM wm_items) items, (SELECT COUNT(*) FROM wm_products WHERE enriched_at IS NOT NULL) enriched, (SELECT COUNT(*) FROM wm_products) products").get(); },
    close() { db.close(); },
  };
}

// ---- Discord: one DM when a re-sign-in is needed (no secrets, no order data) ----
export async function discordDm(text, { fetchImpl = fetch, envFile = join(homedir(), "Vault", "discord.env"), ownerId = "933575109199954001" } = {}) {
  try {
    const tok = /DISCORD_BOT_TOKEN=(\S+)/.exec(await readFile(envFile, "utf8"))?.[1]; if (!tok) return false;
    const hd = { Authorization: `Bot ${tok}`, "content-type": "application/json" };
    const ch = await (await fetchImpl("https://discord.com/api/v10/users/@me/channels", { method: "POST", headers: hd, body: JSON.stringify({ recipient_id: ownerId }) })).json();
    const r = await fetchImpl(`https://discord.com/api/v10/channels/${ch.id}/messages`, { method: "POST", headers: hd, body: JSON.stringify({ content: text.slice(0, 1900), allowed_mentions: { parse: [] } }) });
    return r.ok;
  } catch { return false; }
}

export function createWalmartHistory({ dataDir, keyFile = join(homedir(), "Vault", "walmart-connector.key"), fetchImpl = fetch, notify = (t) => discordDm(t), accessCheck = () => null,
  now = () => Date.now(), gapMs = 7000, jitterMs = 4000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), setupUrl = "https://pop-os.tail9425a0.ts.net/local/walmart/setup", maxPages = 40, enrichPerSync = 5 } = {}) {
  const dir = join(dataDir, "walmart"); const box = secretBox(join(dir, "session.enc"), keyFile);
  let store = null; const st = async () => { if (!store) { await mkdir(dir, { recursive: true, mode: 0o700 }); store = purchaseStore(join(dir, "purchases.sqlite")); } return store; };
  const api = walmartApi({ fetchImpl }); const stateFile = join(dir, "history-state.json");
  const readState = async () => { try { return JSON.parse(await readFile(stateFile, "utf8")); } catch { return {}; } };
  const writeState = async (s) => { await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(stateFile + ".new", JSON.stringify(s)); await rename(stateFile + ".new", stateFile); };
  let last = 0; const pace = async () => { const wait = last + gapMs + Math.floor(Math.random() * (jitterMs + 1)) - now(); if (wait > 0) await sleep(wait); last = now(); };

  async function connect(text, { wait = true } = {}) {
    const c = parseCapture(text);
    if (!c.fromWalmart) return { ok: false, error: "That isn't a walmart.com request." };
    if (!Object.keys(c.cookies).length) return { ok: false, error: "No cookies found. Copy the request as cURL (it includes them)." };
    if (!c.signedIn) return { ok: false, error: "Those cookies aren't signed in. Sign in on walmart.com first, then copy again." };
    await box.write({ cookies: c.cookies, headers: c.headers, hashes: c.hashes, linkedAt: new Date(now()).toISOString() });
    await writeState({ ...(await readState()), needsSignIn: false, notifiedAt: null, backoffUntil: 0, coolUntil: 0, failures: 0, lastErrorKind: null });
    const run = sync({ force: true }); if (wait) { const first = await run; return { ok: first.ok, sync: first, error: first.ok ? undefined : first.message }; } run.catch(() => {}); return { ok: true, started: true };
  }
  async function disconnect() { await box.clear(); await writeState({ needsSignIn: true, backoffUntil: 0, failures: 0 }); return { ok: true }; }

  // Live progress for the setup page (no secrets, no item names): phase, counts, and the last step's words.
  let progress = null; const step = (o) => { progress = { ...(progress ?? {}), ...o, at: new Date(now()).toISOString() }; };
  let running = null;
  async function sync({ force = false } = {}) { if (running) return running; running = doSync(force).finally(() => { running = null; }); return running; }
  async function doSync(force) {
    const s = await readState(), session = await box.read();
    if (!session.cookies) return { ok: false, reason: "not-connected", message: "Not connected yet." };
    if ((s.coolUntil ?? 0) > now()) { const h = Math.ceil((s.coolUntil - now()) / 3600e3); step({ phase: "error", running: false, done: true, ok: false, kind: "cooloff", text: `Walmart flagged this laptop. Resting ${h}h so it clears on its own. Your saved orders are safe.` }); return { ok: false, reason: "cooloff", message: `Walmart flagged this laptop. It'll try again in about ${h}h.` }; }
    if (!force && s.needsSignIn) return { ok: false, reason: "auth", message: "Needs sign-in." };
    if (!force && (s.backoffUntil ?? 0) > now()) return { ok: false, reason: "backoff" };
    session.dirty = false; const db = await st(); let added = 0, updated = 0, pages = 0, seen = 0;
    progress = null; step({ phase: "signin", running: true, done: false, ok: null, startedAt: new Date(now()).toISOString(), pages: 0, seen: 0, added: 0, updated: 0, enriched: 0, text: "Checking your Walmart sign-in…" });
    const saveSession = async () => { if (session.dirty) { const { dirty, ...keep } = session; await box.write(keep); session.dirty = false; } };
    try {
      let cursor = "", firstRun = !s.lastOkAt && db.counts().orders < 20;
      while (pages < (firstRun ? maxPages : 2)) {
        await pace(); const page = await api.history(session, { cursor }); pages++; seen += page.orders.length;
        step({ phase: "list", pages, seen, text: pages === 1 ? `Signed in ✓ · reading your order list (${seen} so far)` : `Reading order list page ${pages} (${seen} orders so far)` });
        let fresh = 0;
        for (const sum of page.orders) {
          const id = String(sum.orderId ?? ""); if (!id) continue;
          const known = db.known(id); if (known && !known.active && !sum.isActive) continue;
          fresh++; step({ phase: "orders", text: `Saving order ${added + updated + 1} · ${channelOf(sum.derivedFulfillmentType, sum.fulfillmentType, sum.type)}` }); await pace();
          const isInStore = channelOf(sum.fulfillmentType, sum.type) === "in-store";
          const detail = await api.order(session, { orderId: id, groupId: sum.groupId ?? "0", isInStore });
          const r = db.save(normalizeOrder(detail, sum)); if (r === "added") added++; else if (r === "updated") updated++; step({ added, updated });
        }
        await saveSession();
        if (!page.next || (!firstRun && fresh === 0)) break; cursor = page.next;
      }
      // Enrich a few products per sync (cached forever once done).
      // A bot check or rate limit on product pages only pauses enrichment for a day; it never blocks order sync or asks for sign-in.
      let enriched = 0, enrichPausedUntil = (s.enrichPausedUntil ?? 0) > now() ? s.enrichPausedUntil : 0;
      const queue = enrichPausedUntil ? [] : db.toEnrich(enrichPerSync); if (queue.length) step({ phase: "enrich", text: `Looking up brands and nutrition (0 of ${queue.length})` });
      for (const p of queue) {
        db.tried(p.us_item_id);
        try {
          await pace(); const info = (await api.product(session, p.us_item_id)) ?? {};
          const upc = info.upc ?? p.upc; let nutrition = info.nutrition ?? null;
          if (!nutrition && upc) nutrition = nutritionFromOff(await api.openFoodFacts(upc));
          db.enrich(p.us_item_id, { ...info, upc, nutrition }); enriched++; step({ enriched, text: `Looking up brands and nutrition (${enriched} of ${queue.length})` });
        } catch (e) { if (e.kind === "captcha" || e.kind === "rate") { enrichPausedUntil = now() + 24 * 3600e3; break; } }
      }
      await saveSession();
      db.logSync(true, "ok", added, updated); step({ phase: "done", running: false, done: true, ok: true, enriched, text: `Done ✓ ${added} new, ${updated} updated${enrichPausedUntil ? " · product lookups paused by Walmart for a day" : ""}` });
      await writeState({ ...s, enrichPausedUntil, lastOkAt: new Date(now()).toISOString(), lastErrorKind: null, failures: 0, backoffUntil: 0, needsSignIn: false, lastTryAt: now() });
      return { ok: true, added, updated, pages, enriched, enrichPaused: Boolean(enrichPausedUntil), ...db.counts() };
    } catch (e) {
      await saveSession().catch(() => {});
      const kind = e.kind ?? "api", failures = (s.failures ?? 0) + 1; db.logSync(false, kind, added, updated);
      step({ phase: "error", running: false, done: true, ok: false, kind, text: { auth: "Walmart says this sign-in isn't valid. Copy a fresh request while signed in.", captcha: "Walmart flagged this laptop. It rests 12h, then resumes on its own. No new paste needed; your saved orders are safe.", rate: "Walmart is rate limiting. It'll retry in an hour.", api: "Walmart didn't answer properly. It'll retry soon." }[kind] ?? "Something went wrong." });
      const next = { ...s, lastErrorKind: kind, failures, lastTryAt: now() };
      if (kind === "captcha") next.coolUntil = now() + 12 * 3600e3;
      if (kind === "auth" || kind === "captcha") {
        next.needsSignIn = kind === "auth"; next.backoffUntil = 0;
        if (kind === "auth" && (!s.needsSignIn || !s.notifiedAt)) { next.notifiedAt = new Date(now()).toISOString();
          await Promise.resolve(notify(`🛒 Walmart purchase history needs you to sign in again (the sign-in expired). Syncing is paused until then: ${setupUrl}`)).catch(() => {}); }
      } else if (kind === "rate") next.backoffUntil = now() + Math.max(e.retryMs || 0, 3600e3);
      else next.backoffUntil = now() + Math.min(5 * 60e3 * 2 ** (failures - 1), SIX_H);
      await writeState(next);
      return { ok: false, reason: kind, added, updated, message: { auth: "Walmart sign-in expired. Copy a fresh request.", captcha: "Walmart flagged this laptop. It rests 12h, then resumes on its own. No new paste needed.", rate: "Walmart is rate limiting. It'll try again later.", api: "Walmart didn't answer properly. It'll retry." }[kind] };
    }
  }
  async function tick() { const s = await readState(); if (s.needsSignIn || (s.coolUntil ?? 0) > now() || now() - (s.lastTryAt ?? 0) < SIX_H) return { ok: true, skipped: true }; return sync(); }
  async function status() { const s = await readState(), sess = await box.read(), c = sess.cookies ? (await st()).counts() : { orders: 0, items: 0, enriched: 0, products: 0 };
    return { connected: Boolean(sess.cookies), needsSignIn: Boolean(s.needsSignIn), linkedAt: sess.linkedAt ?? null, lastOkAt: s.lastOkAt ?? null, lastErrorKind: s.lastErrorKind ?? null, restingUntil: (s.coolUntil ?? 0) > now() ? new Date(s.coolUntil).toISOString() : null, backoffUntil: s.backoffUntil ? new Date(s.backoffUntil).toISOString() : null, progress, ...c }; }

  const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  const readBody = (req) => new Promise((ok) => { let b = ""; req.on("data", (d) => { b += d; if (b.length > 200e3) req.destroy(); }); req.on("end", () => { try { ok(JSON.parse(b || "{}")); } catch { ok({}); } }); req.on("error", () => ok({})); });
  const OWN = new Set(["/local/walmart/setup", "/local/walmart/connect", "/local/walmart/status", "/local/walmart/purchases", "/local/walmart/sync-history", "/local/walmart/disconnect"]);
  async function handler(req, res) {
    const u = new URL(req.url, "http://x"), p = u.pathname, m = req.method; if (!OWN.has(p)) return false;
    const denied = accessCheck(req); if (denied) return json(res, 403, { error: denied }), true;
    try {
      if (p === "/local/walmart/setup" && m === "GET") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" }); res.end(SETUP_PAGE); return true; }
      if (p === "/local/walmart/status" && m === "GET") return json(res, 200, await status()), true;
      if (p === "/local/walmart/purchases" && m === "GET") { const days = Math.max(1, Math.min(3650, +u.searchParams.get("days") || 90)); return json(res, 200, { ...(await status()), orders: (await st()).purchases({ days }) }), true; }
      if (p === "/local/walmart/connect" && m === "POST") { const b = await readBody(req); const r = await connect(String(b.capture ?? ""), { wait: false }); console.log(`walmart connect: ${r.ok ? "accepted, syncing" : "rejected: " + r.error} (${String(b.capture ?? "").length} chars)`); return json(res, 200, { ok: r.ok, started: r.started, error: r.error, sync: r.sync ? { ok: r.sync.ok, added: r.sync.added, updated: r.sync.updated, orders: r.sync.orders, reason: r.sync.reason } : undefined }), true; }
      if (p === "/local/walmart/sync-history" && m === "POST") { if (u.searchParams.get("bg") === "1") { sync({ force: true }).catch(() => {}); return json(res, 200, { ok: true, started: true }), true; } const r = await sync({ force: true }); return json(res, 200, { ok: r.ok, added: r.added, updated: r.updated, orders: r.orders, enriched: r.enriched, reason: r.reason, message: r.message }), true; }
      if (p === "/local/walmart/disconnect" && m === "POST") return json(res, 200, await disconnect()), true;
      return json(res, 405, { error: "Method not allowed." }), true;
    } catch { return json(res, 500, { error: "Walmart connector error." }), true; }
  }
  return Object.assign(handler, { sync, tick, status, connect, disconnect, close: () => store?.close() });
}

const SETUP_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Walmart · connect</title>
<style>:root{color-scheme:dark}body{margin:0;background:#000;color:#f2f2f2;font:15px/1.45 system-ui,-apple-system,sans-serif;display:grid;place-items:center;min-height:100vh}
main{width:min(460px,92vw);display:grid;gap:12px;padding:20px 0}h1{font-size:20px;margin:0}.card{background:#121212;border-radius:16px;padding:14px;display:grid;gap:10px}
.n{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:#0071dc;font-weight:700;font-size:12px;margin-right:6px}
button,a.b{all:unset;cursor:pointer;text-align:center;padding:12px;border-radius:12px;background:#0071dc;color:#fff;font-weight:650}button.sec{background:#1f1f1f}button:disabled{opacity:.4}
textarea{width:100%;box-sizing:border-box;min-height:90px;background:#0b0b0b;color:#f2f2f2;border:1px solid #2a2a2a;border-radius:12px;padding:10px;font:12px ui-monospace,monospace}
[hidden]{display:none!important}small{color:#9a9a9a}#msg{min-height:20px}.ok{color:#3fbf7f}.bad{color:#ff6b5f}.lt{font-weight:600}.bar{height:6px;border-radius:3px;background:#1f1f1f;overflow:hidden}.bar i{display:block;height:100%;width:8%;background:#0071dc;transition:width .4s}.bar.run i{animation:pulse 1.4s ease-in-out infinite}@keyframes pulse{50%{opacity:.45}}.nums{display:flex;gap:14px;color:#9a9a9a;font-size:13px}.nums b{color:#f2f2f2}kbd{background:#222;border-radius:5px;padding:1px 5px;font-size:13px}</style></head><body><main>
<h1>Connect Walmart purchases</h1><div id="st"><small>Checking…</small></div>
<div class="card"><div><span class="n">1</span>On the <b>laptop</b>, open walmart.com/orders signed in</div><small>iPhone Safari can't copy the request, so do this one step at a computer.</small><a class="b" href="https://www.walmart.com/orders" target="_blank" rel="noopener">Open walmart.com/orders</a></div>
<div class="card"><div><span class="n">2</span>Press <kbd>F12</kbd> → <b>Network</b>, reload, type <b>PurchaseHistory</b> in the filter, right-click the row → <b>Copy Value</b> → <b>Copy as cURL (POSIX)</b></div></div>
<div class="card"><div><span class="n">3</span>Paste it here</div><textarea id="cap" placeholder="curl 'https://www.walmart.com/orchestra/cph/graphql/PurchaseHistoryV2/…" autocomplete="off" spellcheck="false"></textarea><button id="go">Connect</button></div>
<div class="card" id="live" hidden><div id="ltext" class="lt">Starting…</div><div class="bar"><i id="lbar"></i></div><div class="nums"><span><b id="lseen">0</b> found</span><span><b id="lsaved">0</b> saved</span><span><b id="lenr">0</b> looked up</span></div></div>
<div id="msg"></div><button class="sec" id="sync" hidden>Sync now</button><button class="sec" id="off" hidden>Disconnect</button>
<small>Read-only. Stays on this laptop, encrypted. Syncs every 6 hours.</small></main>
<script>const $=(i)=>document.getElementById(i),post=async(p,b)=>{const r=await fetch(p,{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify(b||{})});const t=await r.text();try{return JSON.parse(t)}catch{return{ok:false,error:"Laptop answered "+r.status+": "+t.replace(/<[^>]+>/g," ").trim().slice(0,140)}}};
const say=(t,c)=>{$("msg").className=c||"";$("msg").textContent=t};
async function st(){const s=await fetch("/local/walmart/status").then(r=>r.json());$("st").innerHTML=s.connected&&!s.needsSignIn?'<span class="ok">Connected</span> <small>· '+s.orders+' orders · '+s.items+' items'+(s.lastOkAt?' · synced '+new Date(s.lastOkAt).toLocaleString():'')+'</small>':s.connected?'<span class="bad">Sign in again</span>':'<small>Not connected</small>';$("sync").hidden=$("off").hidden=!s.connected}
let poll=null;const W={signin:10,list:30,orders:60,enrich:85,done:100,error:100};
function live(p){if(!p)return;$("live").hidden=false;$("ltext").textContent=p.text||"";$("ltext").className="lt"+(p.ok===false?" bad":p.done?" ok":"");$("lseen").textContent=p.seen||0;$("lsaved").textContent=(p.added||0)+(p.updated||0);$("lenr").textContent=p.enriched||0;$("lbar").style.width=(W[p.phase]||8)+"%";$("lbar").parentNode.className="bar"+(p.running?" run":"")}
function watch(){clearInterval(poll);poll=setInterval(async()=>{const s=await fetch("/local/walmart/status").then(r=>r.json()).catch(()=>null);if(!s)return;live(s.progress);if(s.progress&&s.progress.done){clearInterval(poll);$("go").disabled=false;st()}},1200)}
$("go").onclick=async()=>{$("go").disabled=true;say("");live({phase:"signin",running:true,text:"Sending…"});let r=null,why="";for(let i=0;i<12&&!r;i++){try{r=await post("/local/walmart/connect",{capture:$("cap").value})}catch(e){why=String(e&&e.message||e);live({phase:"signin",running:true,text:"Retrying ("+(i+1)+") · "+why+" · "+location.origin});await new Promise(ok=>setTimeout(ok,2500))}}if(!r)r={error:"Couldn't reach the laptop: "+why+" (page: "+location.origin+")"};if(!r.ok){$("go").disabled=false;$("live").hidden=true;say(r.error||"Didn't work.","bad");return}$("cap").value="";watch()};
$("sync").onclick=async()=>{say("");await post("/local/walmart/sync-history?bg=1");watch()};
$("off").onclick=async()=>{await post("/local/walmart/disconnect");say("Disconnected. Saved purchases stay.");st()};st().then(async()=>{const s=await fetch("/local/walmart/status").then(r=>r.json());if(s.progress){live(s.progress);if(s.progress.running)watch()}});</script></body></html>`;
