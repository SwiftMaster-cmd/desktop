// Two "books" inside the owner's one Alpaca PAPER account (fake money): owner and gabe.
// Each book keeps its own cash, holdings and gains or losses, and its own limits that only that person can change.
// Money in or out of a book needs BOTH people to type "approve P-xxxxxx" within 10 minutes. Trades inside a book need
// no one else's approval: the book's cash, holdings and its owner's limits are the only gates (plus the engine's
// account, market-hours and no-margin checks). Single writer: this module, under a lock directory.
import { mkdir, readFile, writeFile, rename, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const PARTIES = ['owner', 'gabe'];
export const DEFAULT_RULES = Object.freeze({ allowedSymbols: null, maxOrderUSD: null, maxDayUSD: null, maxWeekUSD: null, allowSales: true });
const TTL = 10 * 60e3, SYMBOL = /^[A-Z][A-Z0-9.-]{0,11}$/, ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,100}$/;
const fail = (m) => { throw new Error(m); };
const cents = (n) => Math.round(Number(n) * 100);
const usd = (c) => Math.round(c) / 100;
const pos = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;
const party = (p, what = 'book') => (PARTIES.includes(p) ? p : fail(`Unknown ${what} "${p}".`));
const chicago = (t) => new Date(new Date(t).toLocaleString('en-US', { timeZone: 'America/Chicago' }));
const dayKey = (t) => { const d = chicago(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const weekKey = (t) => { const d = chicago(t); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function checkRules(input) {
  const r = input ?? fail('Give the limits.');
  const cap = (v, name) => (v === null || v === undefined ? null : pos(v) && Math.abs(cents(v) - v * 100) < 1e-6 ? v : fail(`${name} must be a positive dollar amount or null for no cap.`));
  let symbols = r.allowedSymbols ?? null;
  if (symbols !== null) {
    if (!Array.isArray(symbols) || !symbols.length || symbols.length > 100) fail('Allowed symbols must be a list (1-100) or null for any US stock.');
    symbols = [...new Set(symbols.map((s) => String(s).trim().toUpperCase()))];
    for (const s of symbols) if (!SYMBOL.test(s)) fail(`"${s}" isn't a valid symbol.`);
  }
  if (r.allowSales !== undefined && typeof r.allowSales !== 'boolean') fail('allowSales must be true or false.');
  return { allowedSymbols: symbols, maxOrderUSD: cap(r.maxOrderUSD, 'maxOrderUSD'), maxDayUSD: cap(r.maxDayUSD, 'maxDayUSD'), maxWeekUSD: cap(r.maxWeekUSD, 'maxWeekUSD'), allowSales: r.allowSales ?? true };
}

export async function createPaperBooks({ broker, engine, stateDir, now = () => Date.now() } = {}) {
  if (!broker || !engine || typeof stateDir !== 'string') fail('Broker, engine and state directory are required.');
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const file = join(stateDir, 'books.json'), auditFile = join(stateDir, 'books-audit.jsonl'), lockDir = file + '.lock';
  const blank = () => ({ schema: 1, version: 0, books: Object.fromEntries(PARTIES.map((p) => [p, { cash: 0, positions: {}, rules: { ...DEFAULT_RULES }, spent: {} }])), orders: {}, transfers: [] });
  const load = async () => { try { return JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return blank(); throw e; } };
  const save = async (db) => { db.version++; const tmp = `${file}.${process.pid}.tmp`; await writeFile(tmp, JSON.stringify(db, null, 1), { mode: 0o600 }); await rename(tmp, file); };
  const audit = (e) => writeFile(auditFile, JSON.stringify({ at: new Date(now()).toISOString(), ...e }) + '\n', { flag: 'a', mode: 0o600 });
  async function locked(fn) {
    for (let i = 0; ; i++) {
      try { await mkdir(lockDir); break; } catch (e) { if (e.code !== 'EEXIST' || i >= 100) fail('Books are busy, try again.'); await new Promise((r) => setTimeout(r, 100)); }
    }
    try { return await fn(await load()); } finally { await rmdir(lockDir).catch(() => {}); }
  }

  // Bring pending orders up to date from the broker: fills move into holdings, unused cash goes back to the book.
  async function settle(db) {
    let changed = false;
    for (const o of Object.values(db.orders)) {
      if (o.state !== 'open') continue;
      let b; try { b = await broker.orderByClientId(o.clientOrderId); } catch { continue; }
      if (!b || !['filled', 'canceled', 'expired', 'rejected', 'done_for_day'].includes(b.status)) continue;
      const book = db.books[o.book], qty = Number(b.filled_qty ?? 0), price = Number(b.filled_avg_price ?? 0);
      const p = (book.positions[o.symbol] ??= { qty: 0, costCents: 0 });
      if (o.side === 'buy') {
        const cost = Math.min(o.reservedCents, Math.ceil(qty * price * 100 - 1e-7));
        p.qty = +(p.qty + qty).toFixed(9); p.costCents += cost; book.cash = usd(cents(book.cash) + o.reservedCents - cost);
      } else {
        const proceeds = Math.floor(qty * price * 100 + 1e-7), avg = p.qty > 0 ? p.costCents / p.qty : 0;
        p.costCents = Math.max(0, Math.round(p.costCents - avg * Math.min(qty, p.qty))); p.qty = +(p.qty - qty).toFixed(9); p.reservedQty = +((p.reservedQty ?? 0) - o.qty).toFixed(9);
        if (p.reservedQty < 1e-9) delete p.reservedQty;
        book.cash = usd(cents(book.cash) + proceeds); o.proceedsCents = proceeds;
      }
      if (p.qty < 1e-9 && !p.reservedQty) delete book.positions[o.symbol];
      Object.assign(o, { state: 'done', status: b.status, filledQty: qty, filledAvgPrice: price, settledAt: new Date(now()).toISOString() });
      await audit({ type: 'order-settled', book: o.book, requestId: o.requestId, side: o.side, symbol: o.symbol, qty, price, status: b.status });
      changed = true;
    }
    if (changed) await save(db);
  }
  const live = (db) => { for (const t of db.transfers) if (t.status === 'pending' && now() > t.expires) t.status = 'expired'; return db.transfers.filter((t) => t.status === 'pending'); };
  const view = (t) => ({ id: t.id, book: t.book, amount: t.amount, note: t.note, by: t.by, status: t.status, approvals: t.approvals, expires: t.expires, ...(t.doneAt ? { doneAt: t.doneAt } : {}), expiresInMin: Math.max(0, Math.round((t.expires - now()) / 60e3)) });

  async function status(who = 'all') {
    return locked(async (db) => {
      await settle(db);
      const list = who === 'all' ? PARTIES : [party(who)];
      let prices = {};
      try { for (const p of await broker.positions()) prices[p.symbol] = Number(p.current_price); } catch { prices = {}; }
      const books = {};
      for (const name of list) {
        const b = db.books[name]; let value = cents(b.cash), cost = 0;
        const positions = Object.entries(b.positions).map(([symbol, p]) => {
          const price = prices[symbol], mv = Number.isFinite(price) ? Math.round(p.qty * price * 100) : null;
          if (mv !== null) value += mv; cost += p.costCents;
          return { symbol, qty: p.qty, ...(p.reservedQty ? { selling: p.reservedQty } : {}), cost: usd(p.costCents), price: price ?? null, value: mv === null ? null : usd(mv), gain: mv === null ? null : usd(mv - p.costCents) };
        });
        const reserved = Object.values(db.orders).filter((o) => o.book === name && o.state === 'open' && o.side === 'buy').reduce((s, o) => s + o.reservedCents, 0);
        const added = db.transfers.filter((t) => t.book === name && t.status === 'done').reduce((s, t) => s + cents(t.amount), 0);
        const total = value + reserved;
        books[name] = { cash: b.cash, ...(reserved ? { pendingBuys: usd(reserved) } : {}), positions, total: usd(total), moneyAdded: usd(added), gain: usd(total - added), rules: b.rules,
          spentToday: usd(b.spent?.day?.key === dayKey(now()) ? b.spent.day.cents : 0), spentThisWeek: usd(b.spent?.week?.key === weekKey(now()) ? b.spent.week.cents : 0) };
      }
      const pending = live(db).filter((t) => list.includes(t.book)).map(view);
      return { ok: true, mode: 'paper', books, pending };
    });
  }

  async function transfer({ book, amount, by, note = '', requestId } = {}) {
    party(book); party(by, 'requester');
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt === 0 || Math.abs(cents(amt) - amt * 100) > 1e-6 || Math.abs(amt) > 1e6) fail('Give an amount like 50 or -20.');
    return locked(async (db) => {
      await settle(db);
      if (requestId) { const prior = db.transfers.find((t) => t.requestId === requestId); if (prior) return { ok: true, replayed: true, ...view(prior) }; }
      const dup = live(db).find((t) => t.book === book && t.amount === amt);
      if (dup) return { ok: true, duplicate: true, message: `${dup.id} for that amount is already waiting; approve that one.`, ...view(dup) };
      if (amt < 0 && cents(db.books[book].cash) + cents(amt) < 0) fail(`${book}'s book only has $${db.books[book].cash.toFixed(2)} cash.`);
      const t = { id: 'P-' + randomBytes(3).toString('hex'), requestId: requestId ?? null, book, amount: amt, note: String(note).slice(0, 120), by, at: now(), expires: now() + TTL, approvals: { [by]: now() }, status: 'pending' };
      db.transfers.push(t); db.transfers = db.transfers.slice(-300); await save(db); await audit({ type: 'transfer-requested', ...t });
      return { ok: true, ...view(t) };
    });
  }

  async function approve({ id, by } = {}) {
    party(by, 'approver');
    return locked(async (db) => {
      const want = String(id ?? '').trim().toLowerCase().replace(/^p-?/, '');
      const t = db.transfers.find((x) => x.id.toLowerCase() === 'p-' + want) ?? fail(`No money move ${id}.`);
      live(db);
      if (t.status === 'done') return { ok: true, already: true, ...view(t) };
      if (t.status !== 'pending') { await save(db); fail(`${t.id} is ${t.status}; start a new one.`); }
      t.approvals[by] = now();
      if (PARTIES.every((p) => t.approvals[p])) {
        const b = db.books[t.book];
        if (t.amount < 0 && cents(b.cash) + cents(t.amount) < 0) { t.status = 'refused'; await save(db); fail('Not enough cash in that book anymore.'); }
        b.cash = usd(cents(b.cash) + cents(t.amount)); t.status = 'done'; t.doneAt = now();
      }
      await save(db); await audit({ type: t.status === 'done' ? 'transfer-done' : 'transfer-approved', id: t.id, by });
      return { ok: true, ...view(t) };
    });
  }

  async function setRules({ book, by, rules } = {}) {
    party(book); party(by, 'person');
    if (book !== by) fail(`Only ${book} can change ${book}'s limits.`);
    const r = checkRules(rules);
    return locked(async (db) => { db.books[book].rules = r; await save(db); await audit({ type: 'rules', book, by, rules: r }); return { ok: true, book, rules: r }; });
  }

  async function trade({ book, side, symbol, usd: amount, qty, requestId, dryRun = false } = {}) {
    party(book);
    const sym = String(symbol ?? '').trim().toUpperCase();
    if (!SYMBOL.test(sym)) fail('Choose a valid stock symbol.');
    if (!dryRun && !ID.test(String(requestId ?? ''))) fail('A stable request id is required.');
    const rid = `book-${book}-${dryRun ? 'dry' : requestId}`;
    return locked(async (db) => {
      await settle(db);
      const prior = db.orders[rid];
      if (prior && !dryRun) return { ok: prior.state !== 'blocked', replayed: true, ...prior };
      const b = db.books[book], r = b.rules, why = [];
      if (r.allowedSymbols && !r.allowedSymbols.includes(sym)) why.push(`${sym} isn't on ${book}'s list (${r.allowedSymbols.join(', ')}).`);
      let reservedCents = 0, sellQty = 0;
      if (side === 'buy') {
        if (!pos(amount) || Math.abs(cents(amount) - amount * 100) > 1e-6) fail('Buy amount must be a positive dollar amount.');
        reservedCents = cents(amount);
        const d = b.spent?.day?.key === dayKey(now()) ? b.spent.day.cents : 0, w = b.spent?.week?.key === weekKey(now()) ? b.spent.week.cents : 0;
        if (reservedCents > cents(b.cash)) why.push(`${book}'s book has only $${b.cash.toFixed(2)} cash.`);
        if (r.maxOrderUSD !== null && reservedCents > cents(r.maxOrderUSD)) why.push(`Over ${book}'s $${r.maxOrderUSD} per-trade limit.`);
        if (r.maxDayUSD !== null && d + reservedCents > cents(r.maxDayUSD)) why.push(`Over ${book}'s $${r.maxDayUSD} daily limit.`);
        if (r.maxWeekUSD !== null && w + reservedCents > cents(r.maxWeekUSD)) why.push(`Over ${book}'s $${r.maxWeekUSD} weekly limit.`);
      } else if (side === 'sell') {
        if (!r.allowSales) why.push(`${book} turned selling off in their limits.`);
        const p = b.positions[sym], free = p ? +(p.qty - (p.reservedQty ?? 0)).toFixed(9) : 0;
        sellQty = qty === 'all' ? free : Number(qty);
        if (!pos(sellQty)) why.push(`${book}'s book holds no ${sym} to sell.`);
        else if (sellQty > free + 1e-9) why.push(`${book}'s book holds only ${free} ${sym}.`);
      } else fail('Side must be buy or sell.');
      if (why.length) return { ok: false, state: 'blocked', book, reasons: why };
      const res = await engine.submit({ side, symbol: sym, ...(side === 'buy' ? { usd: amount } : { qty: sellQty }), owner: true, requestId: rid, dryRun, reason: `${book}'s paper book` });
      // An unconfirmed result still holds the money: settle() releases it once the broker says what happened.
      if (dryRun || !res.clientOrderId || !['submitted', 'terminal', 'unknown'].includes(res.state)) return { ...res, book };
      const o = { requestId: rid, clientOrderId: res.clientOrderId, book, side, symbol: sym, ...(side === 'buy' ? { reservedCents } : { qty: sellQty }), state: 'open', at: new Date(now()).toISOString() };
      db.orders[rid] = o;
      if (side === 'buy') {
        b.cash = usd(cents(b.cash) - reservedCents);
        const dk = dayKey(now()), wk = weekKey(now()); b.spent ??= {};
        b.spent.day = { key: dk, cents: (b.spent.day?.key === dk ? b.spent.day.cents : 0) + reservedCents };
        b.spent.week = { key: wk, cents: (b.spent.week?.key === wk ? b.spent.week.cents : 0) + reservedCents };
      } else { const p = b.positions[sym]; p.reservedQty = +((p.reservedQty ?? 0) + sellQty).toFixed(9); }
      await save(db); await audit({ type: 'order', ...o });
      await settle(db);
      return { ...res, book, bookOrder: db.orders[rid] };
    });
  }
  return {
    status, transfer, approve, setRules,
    buy: (a) => trade({ ...a, side: 'buy' }),
    sell: (a) => trade({ ...a, side: 'sell' }),
  };
}
