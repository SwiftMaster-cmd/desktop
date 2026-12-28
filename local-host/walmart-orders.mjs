// Walmart order mail -> shopping history. Read-only: Gmail is opened readonly (walmart-mail.py), nothing is sent or changed.
// Walmart's emails only show the first 3 items of an order (+N more), so items are "seen" items; totals, status and refunds are exact.
// Mail text is untrusted: only parsed fields (names, qty, money, dates, order numbers) are kept; no addresses, names, cards or links.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", reg: "®", trade: "™", copy: "©" };
const unent = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m);
const money = (s) => { const m = /\$\s?([\d,]+\.\d{2})/.exec(s ?? ""); return m ? +m[1].replace(/,/g, "") : null; };
const clean = (s, n = 160) => String(s ?? "").replace(/[\u0000-\u001f\u007f​-‍﻿<>`]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

export function htmlToParts(html) {
  const h = String(html ?? "").replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "");
  const alts = [...h.matchAll(/alt="([^"]*)"/gi)].map((m) => clean(unent(m[1]), 300));
  const lines = unent(h.replace(/<[^>]+>/g, "\n")).split("\n").map((l) => clean(l, 300)).filter(Boolean);
  return { alts, lines };
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const dayOf = (s) => { const m = /([A-Z][a-z]{2})[a-z]*\s+(\d{1,2}),\s*(\d{4})/.exec(s ?? ""); if (!m || MONTHS[m[1].toLowerCase()] == null) return null; return `${m[3]}-${String(MONTHS[m[1].toLowerCase()] + 1).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}`; };

export function kindOf(subject) {
  const s = String(subject ?? "");
  if (/^thanks for your (delivery |pickup )?order|order (is )?confirmed|we.?re on it/i.test(s)) return "placed";
  if (/^canceled|was canceled|cancell?ation/i.test(s)) return "canceled";
  if (/^shipped|on its way|out for delivery/i.test(s)) return "shipped";
  if (/^(delivered|arrived)|picked up/i.test(s)) return "delivered";
  if (/refund/i.test(s)) return "refund";
  return null; // passwords, codes, passkeys, promos: ignored
}

/** One Walmart email -> one order event, or null if it isn't about an order. */
export function parseWalmartEmail({ uid, date, subject, html }) {
  const kind = kindOf(subject); if (!kind) return null;
  const { alts, lines } = htmlToParts(html), text = lines.join("\n");
  const orderNo = (/#?\s?(\d{7}-\d{6,})/.exec(text) || [])[1] ?? null;
  const at = (k) => { const i = lines.findIndex((l) => k.test(l)); return i < 0 ? null : lines.slice(i, i + 4).join(" "); };
  const ev = { uid: +uid, kind, at: date ?? null, orderNo, orderDate: dayOf(at(/^Order date/i)), items: [], itemCount: null, total: null, saved: null };
  const cnt = /(\d+)\s+items?\b(?:\s+(?:arrived|canceled))?/i.exec(lines.find((l) => /^\d+\s+items?\b/i.test(l)) ?? ""); if (cnt) ev.itemCount = +cnt[1];
  for (const a of alts) { const m = /^quantity\s+(\d+)\s+items?\s+(.+)$/i.exec(a); if (m) ev.items.push({ name: clean(m[2].replace(/\s+alt ASIN$/i, ""), 140), qty: +m[1] }); }
  if (kind === "placed") { ev.total = money(at(/^Order total/i)); ev.saved = money(at(/^You saved/i)); }
  if (kind === "canceled") ev.total = money(at(/^Temporary hold released/i));
  if (kind === "refund") {
    ev.total = money(at(/^Total$/i)) ?? money(at(/refund of/i));
    for (let i = 0; i < lines.length; i++) if (/^Qty:\s*\d+/i.test(lines[i]) && i > 0) {
      const prices = []; for (const l of lines.slice(i + 1, i + 8)) { if (/^\$[\d,]+\.\d{2}$/.test(l)) prices.push(money(l)); else if (!/^from\b/i.test(l)) break; }
      ev.items.push({ name: clean(lines[i - 1], 140), qty: +/\d+/.exec(lines[i])[0], price: prices.length > 1 ? prices.at(-2) : prices[0] ?? null });
    }
  }
  if (kind === "delivered") { const m = /at\s+([\d:]+\s?[ap]m)\s+on\s+([A-Z][a-z]{2},?\s+[A-Z][a-z]{2}\s+\d{1,2})/i.exec(at(/completed your delivery/i) ?? ""); ev.deliveredAt = m ? clean(m[1] + " " + m[2], 40) : null; }
  return ev;
}

const STATUS_RANK = { placed: 1, shipped: 2, delivered: 3, canceled: 4 };
/** Fold events into orders keyed by order number. */
export function foldOrders(events) {
  const orders = new Map();
  for (const e of [...events].sort((a, b) => a.uid - b.uid)) {
    if (!e?.orderNo) continue;
    const o = orders.get(e.orderNo) ?? { orderNo: e.orderNo, orderDate: null, status: null, total: null, saved: null, refunded: 0, itemCount: null, items: [], refunds: [], updatedAt: null };
    o.orderDate ??= e.orderDate ?? (e.at ? e.at.slice(0, 10) : null);
    if (e.kind === "refund") { if (!o.refunds.some((r) => r.uid === e.uid)) { o.refunds.push({ uid: e.uid, at: e.at, total: e.total, items: e.items }); o.refunded = +(o.refunded + (e.total ?? 0)).toFixed(2); } }
    else if (!o.status || STATUS_RANK[e.kind] >= STATUS_RANK[o.status]) o.status = e.kind;
    if (e.kind === "placed") { o.total = e.total ?? o.total; o.saved = e.saved ?? o.saved; }
    if (e.kind === "canceled" && o.total == null) o.total = e.total;
    if (e.itemCount != null && e.kind !== "refund") o.itemCount = e.itemCount;
    for (const it of e.kind === "refund" ? [] : e.items) if (!o.items.some((x) => x.name === it.name)) o.items.push(it);
    if (e.deliveredAt) o.deliveredAt = e.deliveredAt;
    o.updatedAt = e.at ?? o.updatedAt; orders.set(e.orderNo, o);
  }
  return [...orders.values()].sort((a, b) => String(b.orderDate).localeCompare(String(a.orderDate)));
}

/** Spend view: canceled orders cost nothing; refunds come off. Plus the items seen most often (a reorder list). */
export function summarize(orders, { days = 30, now = Date.now() } = {}) {
  const since = new Date(now - days * 86400e3).toISOString().slice(0, 10);
  const recent = orders.filter((o) => (o.orderDate ?? "") >= since);
  const live = recent.filter((o) => o.status !== "canceled");
  const spent = +live.reduce((s, o) => s + (o.total ?? 0) - (o.refunded ?? 0), 0).toFixed(2);
  const freq = new Map(); for (const o of orders) if (o.status !== "canceled") for (const it of o.items) freq.set(it.name, (freq.get(it.name) ?? 0) + 1);
  return { days, orders: live.length, canceled: recent.length - live.length, spent, saved: +live.reduce((s, o) => s + (o.saved ?? 0), 0).toFixed(2),
    refunded: +live.reduce((s, o) => s + (o.refunded ?? 0), 0).toFixed(2), unknownTotals: live.filter((o) => o.total == null).length,
    usual: [...freq].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, times]) => ({ name, times })) };
}

function defaultFetch(req) {
  return new Promise((resolve) => {
    const p = spawn("python3", ["-I", join(HERE, "walmart-mail.py")], { stdio: ["pipe", "pipe", "ignore"] });
    let out = ""; const t = setTimeout(() => p.kill(), 90e3);
    p.stdout.on("data", (d) => { out += d; }); p.on("close", () => { clearTimeout(t); try { resolve(JSON.parse(out)); } catch { resolve({ ok: false, error: "helper" }); } });
    p.stdin.end(JSON.stringify(req));
  });
}

export function createWalmartOrders({ dataDir, fetchMail = defaultFetch, accessCheck = () => null, now = () => Date.now(), minGapMs = 10 * 60e3 } = {}) {
  const dir = join(dataDir, "walmart"), file = join(dir, "orders.json");
  const load = async () => { try { return JSON.parse(await readFile(file, "utf8")); } catch { return { events: [], lastUid: 0, lastOkAt: null, lastTryAt: 0 }; } };
  const save = async (s) => { await mkdir(dir, { recursive: true, mode: 0o700 }); await writeFile(file + ".new", JSON.stringify(s), { mode: 0o600 }); await rename(file + ".new", file); };
  let running = null;
  async function sync({ force = false } = {}) {
    if (running) return running;
    running = (async () => {
      const s = await load(); if (!force && now() - (s.lastTryAt || 0) < minGapMs) return { ok: true, skipped: true };
      s.lastTryAt = now();
      const r = await fetchMail({ days: s.lastUid ? 30 : 180, afterUid: s.lastUid || 0 });
      if (!r?.ok) { s.lastError = clean(r?.error ?? "failed", 30); await save(s); return { ok: false, reason: s.lastError }; }
      let added = 0;
      for (const m of r.messages ?? []) {
        s.lastUid = Math.max(s.lastUid || 0, +m.uid || 0);
        const ev = parseWalmartEmail(m); if (ev && !s.events.some((x) => x.uid === ev.uid)) { s.events.push(ev); added++; }
      }
      s.lastOkAt = new Date(now()).toISOString(); s.lastError = null; await save(s);
      return { ok: true, added };
    })().finally(() => { running = null; });
    return running;
  }
  async function view(days = 30) { const s = await load(), orders = foldOrders(s.events); return { lastOkAt: s.lastOkAt, lastError: s.lastError ?? null, summary: summarize(orders, { days, now: now() }), orders: orders.slice(0, 60) }; }
  const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  async function handler(req, res) {
    const u = new URL(req.url, "http://x"); if (!u.pathname.startsWith("/local/walmart/")) return false;
    const denied = accessCheck(req); if (denied) return json(res, 403, { error: denied }), true;
    try {
      if (u.pathname === "/local/walmart/orders" && req.method === "GET") return json(res, 200, await view(Math.max(1, Math.min(365, +u.searchParams.get("days") || 30)))), true;
      if (u.pathname === "/local/walmart/sync" && req.method === "POST") return json(res, 200, await sync({ force: true })), true;
      return json(res, 404, { error: "Not found." }), true;
    } catch { return json(res, 500, { error: "Walmart orders error." }), true; }
  }
  return Object.assign(handler, { sync, view, tick: () => sync() });
}
