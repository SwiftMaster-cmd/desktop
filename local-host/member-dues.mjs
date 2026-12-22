// Weekly bill for people who accepted the current agreement. Everyone starts each
// Saturday-through-Friday week (Central time) as paid. The owner sets a variable amount
// ("gabe owes 12"); they pay it on the pay wall, and that payment marks the week paid.
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { AGREEMENT_VERSION } from "./member-agreement.mjs";

const TZ = "America/Chicago";
const BACK = { Sat: 0, Sun: 1, Mon: 2, Tue: 3, Wed: 4, Thu: 5, Fri: 6 };

/** Saturday (YYYY-MM-DD, Central time) that starts the week containing `ms`. */
export function weekId(ms = Date.now()) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(new Date(ms))) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  const sat = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) - BACK[parts.weekday] * 86400000);
  return sat.toISOString().slice(0, 10);
}

export function createDues({ file, agreements, now = () => Date.now() } = {}) {
  let db = { weeks: {} };
  const ready = readFile(file, "utf8").then((t) => { db = { weeks: {}, ...JSON.parse(t) }; }).catch(() => {});
  let saving = Promise.resolve();
  const save = () => (saving = saving.then(async () => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + ".tmp"; await writeFile(tmp, JSON.stringify(db, null, 1), { mode: 0o600 }); await rename(tmp, file);
  }));
  const weekRows = () => db.weeks[weekId(now())] ?? {};
  const people = () => Object.entries(agreements.list()).map(([key, v]) => {
    const row = weekRows()[key] ?? {};
    const cents = Number(row.cents) || 0;
    return {
      key,
      name: String(v?.name || key.replace(/^book:/, "")).slice(0, 60),
      agreed: v?.version === AGREEMENT_VERSION || !!agreements.exempt?.(key),
      cents,
      paid: cents > 0 ? row.paid === true : row.paid !== false,
    };
  }).filter((p, _, rows) => p.key.startsWith("book:") || !rows.some((o) => o.key.startsWith("book:") && o.name.toLowerCase() === p.name.toLowerCase()));
  const writeRow = async (key, patch) => {
    const id = weekId(now());
    const prev = (db.weeks[id] ?? {})[key] ?? {};
    db.weeks[id] = { ...(db.weeks[id] ?? {}), [key]: { ...prev, ...patch, at: new Date(now()).toISOString() } };
    await save();
    return db.weeks[id][key];
  };
  const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;
  const find = (query) => {
    const q = String(query ?? "").trim().toLowerCase();
    const rows = people().filter((p) => p.agreed);
    const hits = rows.filter((p) => p.name.toLowerCase() === q || p.key === q || p.key === `book:${q}` || p.key.endsWith(`:${q}`));
    return { q, hits };
  };
  return {
    ready,
    weekId: () => weekId(now()),
    /** New automation bets wait until they have accepted this agreement and the week is not marked unpaid. */
    async gate(book) {
      await ready; await agreements.ready;
      if (agreements.exempt?.(`book:${book}`)) return { ok: true };
      if (agreements.needs(`book:${book}`)) return { ok: false, line: "PASS: hasn't accepted the current agreement, so new automation bets wait." };
      const row = weekRows()[`book:${book}`];
      const cents = Number(row?.cents) || 0;
      if (cents > 0 ? row?.paid !== true : row?.paid === false) return { ok: false, line: cents > 0 ? `PASS: $${(cents / 100).toFixed(2)} for this week isn't paid yet, so new automation bets wait.` : "PASS: this week is marked unpaid, so new automation bets wait." };
      return { ok: true };
    },
    /** What the signed-in member sees on the payment page. No card data. */
    async bill(key) {
      await ready; await agreements.ready;
      if (agreements.exempt?.(key)) return { week: weekId(now()), cents: 0, paid: true, agreed: true, exempt: true, at: null };
      const row = weekRows()[key] ?? {};
      const cents = Number(row.cents) || 0;
      const person = people().find((p) => p.key === key);
      return { week: weekId(now()), cents, paid: cents > 0 ? row.paid === true : row.paid !== false, agreed: !!person?.agreed, at: row.at ?? null };
    },
    async view() {
      await ready; await agreements.ready;
      return { week: weekId(now()), people: people().map((p) => ({ key: p.key, name: p.name, agreed: p.agreed, cents: p.agreed ? p.cents : null, paid: p.agreed ? p.paid : null })) };
    },
    async set(query, paid) {
      await ready; await agreements.ready;
      const { q, hits } = find(query);
      if (!hits.length) {
        const waiting = people().find((p) => !p.agreed && (p.name.toLowerCase() === q || p.key.endsWith(`:${q}`)));
        return waiting ? `${waiting.name} hasn't accepted the current agreement yet.` : `Nobody who agreed matches “${query}”.`;
      }
      if (hits.length > 1) return `Say which one: ${hits.map((h) => h.name).join(", ")}.`;
      await writeRow(hits[0].key, { paid: !!paid });
      return `${hits[0].name} is ${paid ? "paid" : "unpaid"} for the week of ${weekId(now())}.`;
    },
    /** Owner sets this week's variable amount. They pay it from the Pay button; that marks the week paid. */
    async owe(query, cents) {
      await ready; await agreements.ready;
      const { q, hits } = find(query);
      if (!hits.length) {
        const waiting = people().find((p) => !p.agreed && (p.name.toLowerCase() === q || p.key.endsWith(`:${q}`)));
        return waiting ? `${waiting.name} hasn't accepted the current agreement yet.` : `Nobody who agreed matches “${query}”.`;
      }
      if (hits.length > 1) return `Say which one: ${hits.map((h) => h.name).join(", ")}.`;
      if (!Number.isInteger(cents) || cents < 0 || cents > 100_000_00) return "Say a dollar amount.";
      const id = weekId(now());
      if (cents === 0) { await writeRow(hits[0].key, { cents: 0, paid: true, session: null }); return `${hits[0].name} owes nothing for the week of ${id}. Counted as paid.`; }
      await writeRow(hits[0].key, { cents, paid: false, session: null });
      return `${hits[0].name} owes ${dollars(cents)} for the week of ${id}. They can pay it from the Pay button.`;
    },
    /** A verified Stripe payment for this member, this week, and this exact amount. */
    async recordPayment({ key, week, cents, session }) {
      await ready; await agreements.ready;
      const id = weekId(now());
      if (week !== id || !session) return { ok: false, error: "That payment is for a different week." };
      const row = weekRows()[key];
      if (!row || Number(row.cents) !== cents) return { ok: false, error: "That amount doesn't match this week's bill." };
      if (row.paid === true) return { ok: true, already: true };
      await writeRow(key, { paid: true, session: String(session).slice(0, 80) });
      return { ok: true };
    },
    /** Whole-message owner commands. Null when the text is ordinary chat. */
    async command(text) {
      const t = String(text ?? "").trim();
      if (/^(?:\/)?who(?:'s| is)? paid\??$/i.test(t) || /^(?:\/)?who(?:'s| is)? unpaid\??$/i.test(t)) {
        const v = await this.view();
        const rows = v.people.filter((p) => p.agreed);
        if (!rows.length) return `Nobody has accepted the current agreement yet. Week of ${v.week}.`;
        return `Week of ${v.week}: ` + rows.map((p) => (p.cents > 0 && !p.paid ? `${p.name} owes ${dollars(p.cents)}` : `${p.name} ${p.paid ? "paid" : "unpaid"}`)).join(", ") + ".";
      }
      const owe = /^(?:\/)?owe\s+(.+?)\s+\$?\s*(\d+(?:\.\d{1,2})?)\s*$/i.exec(t) || /^(.+?)\s+owes\s+\$?\s*(\d+(?:\.\d{1,2})?)\s*$/i.exec(t);
      if (owe) return this.owe(owe[1], Math.round(Number(owe[2]) * 100));
      const unpaid = /^(?:\/)?(?:unpaid|didn't pay|did not pay)\s+(.+)$/i.exec(t) || /^(.+?)\s+(?:is\s+)?(?:unpaid|didn't pay|did not pay)\s*$/i.exec(t);
      if (unpaid) return this.set(unpaid[1], false);
      const paid = /^(?:\/)?paid\s+(.+)$/i.exec(t) || /^(.+?)\s+(?:is\s+)?paid\s*$/i.exec(t);
      if (paid) return this.set(paid[1], true);
      return null;
    },
  };
}
