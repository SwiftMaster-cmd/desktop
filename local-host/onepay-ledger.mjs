// OnePay ledger (owner, Dec 28: "it needs to be correct always"). OnePay only hands over its newest rows, so every
// snapshot is merged here by trn_id and kept. Coverage is tracked so a month total says whether it is complete.
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isSpend, whenOf } from "./nudges.mjs";

const DAY = 864e5;
const NOT_BUDGET = /auto-save|round-up/i;
const when = (t) => { const w = whenOf(t); return Number.isFinite(w) ? w : Date.parse(t.date); };
const slim = (t) => ({ trn_id: t.trn_id, date: t.date, user_transaction_date: t.user_transaction_date ?? null, amount: +t.amount, is_debit: !!t.is_debit,
  description: t.description ?? "", merchant_name: t.merchant_name ?? "", category: t.category ?? "", type: t.type ?? "" });

// Merge one snapshot. A posted row replaces the pending swipe it settles (same merchant + amount within 5 days); pendings
// that never post drop after 10 days. `span` = [oldest row in this snapshot, syncedAt], the stretch this snapshot proves.
// coversFrom: when OnePay returned fewer rows than asked, the snapshot proves everything back to the date it was asked from.
export function mergeLedger(ledger, txs, syncedAt, coversFrom = null) {
  const l = { rows: {}, spans: [], ...(ledger ?? {}) }, rows = { ...l.rows };
  const list = (txs ?? []).filter((t) => t?.trn_id && Number.isFinite(+t.amount));
  for (const t of list) rows[t.trn_id] = slim(t);
  const posted = Object.values(rows).filter((t) => !/pending/i.test(t.type));
  for (const p of Object.values(rows).filter((t) => /pending/i.test(t.type))) {
    const settled = posted.some((t) => t.amount === p.amount && (t.merchant_name || t.description) === (p.merchant_name || p.description) && Math.abs(when(t) - when(p)) < 5 * DAY);
    const seenNow = list.some((t) => t.trn_id === p.trn_id);
    if (settled || (!seenNow && syncedAt - when(p) > 10 * DAY)) delete rows[p.trn_id];
  }
  const spans = [...l.spans];
  if (list.length && Number.isFinite(syncedAt)) spans.push([Math.min(...list.map((t) => Date.parse(t.date)), Number.isFinite(coversFrom) ? coversFrom : Infinity), syncedAt]);
  return { rows, spans: mergeSpans(spans), updatedAt: Number.isFinite(syncedAt) ? syncedAt : l.updatedAt ?? null };
}
export function mergeSpans(spans) {
  const s = [...spans].filter((x) => x[0] <= x[1]).sort((a, b) => a[0] - b[0]), out = [];
  for (const x of s) { const last = out[out.length - 1]; if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]); else out.push([...x]); }
  return out;
}
const bucket = (t) => {
  const s = `${t.merchant_name} ${t.description} ${t.category}`;
  if (/draftkings|fanduel|betmgm|caesars sportsbook/i.test(s)) return "betting";
  if (/kalshi/i.test(s)) return "kalshi";
  if (/\bgas\b|casey|kwik|shell|phillips 66|conoco/i.test(s)) return "gas";
  if (/walmart|food|dining|fast food|grocer|mcdonald|doordash|restaurant/i.test(s)) return "food";
  return "other";
};
// Month view in the owner's time zone. complete=false means the ledger can't prove every day of the month yet.
export function monthView(ledger, month, { timeZone = "America/Chicago", now = Date.now() } = {}) {
  const ym = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).format(ms);
  const rows = Object.values(ledger?.rows ?? {}).filter((t) => ym(when(t)) === month);
  const spend = rows.filter((t) => isSpend(t) && !NOT_BUDGET.test(`${t.category} ${t.description}`));
  const refunds = rows.filter((t) => !t.is_debit && /draftkings|kalshi/i.test(`${t.merchant_name} ${t.description}`));
  const by = {}; for (const t of spend) by[bucket(t)] = Math.round(((by[bucket(t)] ?? 0) + t.amount) * 100) / 100;
  const back = {}; for (const t of refunds) back[bucket(t)] = Math.round(((back[bucket(t)] ?? 0) + t.amount) * 100) / 100;
  const [y, m] = month.split("-").map(Number), startGuess = Date.UTC(y, m - 1, 1, 6), endGuess = Math.min(now, Date.UTC(y, m, 1, 6));
  const span = (ledger?.spans ?? []).find((s) => s[0] <= startGuess && s[1] >= endGuess - 30 * 60e3);
  const cover = (ledger?.spans ?? []).filter((s) => s[1] >= startGuess).map((s) => [Math.max(s[0], startGuess), s[1]]);
  return { month, complete: !!span, coveredFrom: cover.length ? new Date(cover[cover.length - 1][0]).toISOString() : null,
    updatedAt: ledger?.updatedAt ? new Date(ledger.updatedAt).toISOString() : null, total: Math.round(spend.reduce((a, t) => a + t.amount, 0) * 100) / 100,
    byBucket: by, cashBack: back, count: spend.length };
}

export function createOnePayLedger({ dataDir, readSnapshot, accessCheck, now = () => Date.now() }) {
  const file = join(dataDir, "onepay-ledger.json");
  const load = async () => JSON.parse(await readFile(file, "utf8").catch(() => "{}"));
  const save = async (l) => { await mkdir(dataDir, { recursive: true }); await writeFile(file + ".tmp", JSON.stringify(l)); await rename(file + ".tmp", file); };
  let lastSeen = null;
  async function tick() {
    const { txs, syncedAt, stale, coversFrom } = await readSnapshot();
    if (stale || !Number.isFinite(syncedAt) || syncedAt === lastSeen || !txs?.length) return { added: 0 };
    const before = await load(), next = mergeLedger(before, txs, syncedAt, coversFrom);
    lastSeen = syncedAt; await save(next);
    return { added: Object.keys(next.rows).length - Object.keys(before.rows ?? {}).length };
  }
  const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
  async function handler(req, res) {
    const u = new URL(req.url, "http://x"); if (!u.pathname.startsWith("/local/money/")) return false;
    const denied = accessCheck(req); if (denied) return json(res, 403, { error: denied }), true;
    try {
      if (u.pathname === "/local/money/month" && req.method === "GET") {
        const month = /^\d{4}-\d{2}$/.test(u.searchParams.get("month") ?? "") ? u.searchParams.get("month") : new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit" }).format(now());
        return json(res, 200, monthView(await load(), month, { now: now() })), true;
      }
      if (u.pathname === "/local/money/sync" && req.method === "POST") return json(res, 200, await tick()), true;
      return json(res, 404, { error: "Not found." }), true;
    } catch { return json(res, 500, { error: "Ledger error." }), true; }
  }
  return Object.assign(handler, { tick, load });
}
