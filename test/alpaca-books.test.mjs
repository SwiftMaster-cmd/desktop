import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPaperBooks, checkAuto as checkAutoFor } from "../local-host/alpaca/books.mjs";
import { bookCommand } from "../local-host/local-ai-tools.mjs";
import { approvalCode } from "../local-host/people-chat.mjs";

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "alpaca-books-")), orders = new Map(), submits = [];
  let t = Date.parse("2026-12-14T16:00:00Z"); // a Monday, 10am Central
  const broker = {
    async orderByClientId(id) { return orders.get(id) ?? null; },
    async positions() { return [{ symbol: "VTI", current_price: "110" }]; },
  };
  const engine = { async submit(input) {
    submits.push(input); if (input.dryRun) return { ok: true, state: "dry-run" };
    const id = "c-" + input.requestId;
    // Market orders fill at $100/share for buys and $110/share for sells.
    if (input.side === "buy") orders.set(id, { status: "filled", filled_qty: String(input.usd / 100), filled_avg_price: "100" });
    else orders.set(id, { status: "filled", filled_qty: String(input.qty), filled_avg_price: "110" });
    return { ok: true, state: "submitted", clientOrderId: id, requestId: input.requestId };
  } };
  const books = await createPaperBooks({ broker, engine, stateDir: dir, now: () => t });
  return { books, broker, engine, submits, orders, advance: (ms) => { t += ms; }, close: () => rm(dir, { recursive: true, force: true }) };
}

test("money in or out of a book needs both typed approvals within 10 minutes; nothing moves on one", async () => {
  const s = await setup();
  try {
    const p = await s.books.transfer({ book: "gabe", amount: 100, by: "owner", note: "agreed 100" });
    assert.match(p.id, /^P-[0-9a-f]{6}$/);
    assert.equal((await s.books.status("gabe")).books.gabe.cash, 0);
    const dup = await s.books.transfer({ book: "gabe", amount: 100, by: "gabe" });
    assert.equal(dup.id, p.id, "the same amount points to the waiting code instead of a duplicate");
    const done = await s.books.approve({ id: p.id.toLowerCase(), by: "gabe" });
    assert.equal(done.status, "done");
    assert.equal((await s.books.status("gabe")).books.gabe.cash, 100);
    assert.equal((await s.books.approve({ id: p.id, by: "gabe" })).already, true, "a repeat approve changes nothing");
    assert.equal((await s.books.status("gabe")).books.gabe.cash, 100);
    const late = await s.books.transfer({ book: "gabe", amount: 20, by: "gabe" });
    s.advance(11 * 60e3);
    await assert.rejects(s.books.approve({ id: late.id, by: "owner" }), /expired/);
    await assert.rejects(s.books.transfer({ book: "gabe", amount: -500, by: "gabe" }), /only has \$100/);
    await assert.rejects(s.books.transfer({ book: "gabe", amount: 5, by: "micah" }), /Unknown requester/);
  } finally { await s.close(); }
});

test("after funding, Gabe trades his own cash under his own limits with no owner approval; gains stay in his book", async () => {
  const s = await setup();
  try {
    const p = await s.books.transfer({ book: "gabe", amount: 100, by: "gabe" }); await s.books.approve({ id: p.id, by: "owner" });
    await assert.rejects(s.books.setRules({ book: "gabe", by: "owner", rules: { maxOrderUSD: 1 } }), /Only gabe can change/);
    await s.books.setRules({ book: "gabe", by: "gabe", rules: { allowedSymbols: ["vti"], maxOrderUSD: 60, maxDayUSD: null, maxWeekUSD: null, allowSales: true } });
    assert.equal((await s.books.buy({ book: "gabe", symbol: "VOO", usd: 10, requestId: "r0" })).state, "blocked");
    assert.match((await s.books.buy({ book: "gabe", symbol: "VTI", usd: 70, requestId: "r1" })).reasons[0], /\$60 per-trade/);
    const b = await s.books.buy({ book: "gabe", symbol: "VTI", usd: 50, requestId: "r2" });
    assert.equal(b.ok, true); assert.equal(s.submits.at(-1).requestId, "book-gabe-r2");
    const again = await s.books.buy({ book: "gabe", symbol: "VTI", usd: 50, requestId: "r2" });
    assert.equal(again.replayed, true); assert.equal(s.submits.length, 1, "a retry never places a second order");
    let st = (await s.books.status("gabe")).books.gabe;
    assert.equal(st.cash, 50); assert.equal(st.positions[0].qty, 0.5); assert.equal(st.positions[0].value, 55); assert.equal(st.gain, 5);
    assert.match((await s.books.buy({ book: "gabe", symbol: "VTI", usd: 51, requestId: "r3" })).reasons.join(" "), /only \$50\.00 cash/);
    assert.match((await s.books.sell({ book: "owner", symbol: "VTI", qty: "all", requestId: "o1" })).reasons[0], /holds no VTI/, "the owner's book can't sell Gabe's shares");
    await s.books.sell({ book: "gabe", symbol: "VTI", qty: "all", requestId: "r4" });
    st = (await s.books.status("gabe")).books.gabe;
    assert.equal(st.cash, 105); assert.deepEqual(st.positions, []); assert.equal(st.gain, 5); assert.equal(st.moneyAdded, 100);
    assert.equal((await s.books.status("owner")).books.owner.cash, 0, "the owner's book is untouched");
  } finally { await s.close(); }
});

test("typed approve P-xxxxxx reaches Alpaca books as the signed-in person; rooms recognise P codes", async () => {
  const calls = [];
  const out = await bookCommand("approve P-0a1b2c", "gabe", { runImpl: async (bin, args) => { calls.push([bin.split("/").pop(), ...args]); return { code: 0, out: JSON.stringify({ id: "P-0a1b2c", status: "pending", approvals: { gabe: 1 }, expiresInMin: 9, amount: 100, book: "gabe" }), err: "" }; } });
  assert.deepEqual(calls[0], ["alpaca", "book", "approve", "P-0a1b2c", "--by", "gabe", "--paper"]);
  assert.match(out, /Waiting for: owner/);
  assert.equal(approvalCode("I approve p-0a1b2c"), "p-0a1b2c");
  assert.equal(approvalCode("approve T-abc123"), "T-abc123");
});

test("auto trading: each person sets only their own rules; daily, dip and take-profit run once a day inside the book", async () => {
  const s = await setup();
  let open = true, px = 100;
  try {
    const p = await s.books.transfer({ book: "gabe", amount: 100, by: "gabe" }); await s.books.approve({ id: p.id, by: "owner" });
    await assert.rejects(s.books.setAuto({ book: "gabe", by: "owner", enabled: true, rules: [] }), /Only gabe can change/);
    await assert.rejects(s.books.setAuto({ book: "gabe", by: "gabe", enabled: true, rules: [{ kind: "yolo", symbol: "VTI" }] }), /kind must be/);
    await s.books.setAuto({ book: "gabe", by: "gabe", enabled: true, rules: [
      { kind: "daily", symbol: "vti", usd: 10, days: ["mon"] },
      { kind: "dip", symbol: "VTI", usd: 20, dropPct: 5 },
      { kind: "takeProfit", symbol: "VTI", gainPct: 8 },
    ] });
    s.broker.clock = async () => ({ is_open: open });
    s.broker.quote = async () => ({ quote: { ap: px, bp: px } });
    open = false;
    assert.equal((await s.books.autoRun()).skipped, "Market is closed.");
    open = true;
    let r = await s.books.autoRun(); // Monday: daily buys $10 at $100; avg cost 100 -> dip waits for $95; takeProfit waits for $108
    assert.deepEqual(r.ran.map((x) => [x.rule, x.state]), [["daily-vti", "ordered"], ["dip-vti", "waiting"], ["takeprofit-vti", "waiting"]]);
    r = await s.books.autoRun();
    assert.ok(!r.ran.some((x) => x.rule === "daily-vti"), "daily runs once a day");
    px = 94; r = await s.books.autoRun();
    assert.equal(r.ran.find((x) => x.rule === "dip-vti").state, "ordered");
    let st = (await s.books.status("gabe")).books.gabe;
    assert.equal(st.cash, 70); assert.equal(st.auto.enabled, true);
    px = 120; r = await s.books.autoRun();
    assert.equal(r.ran.find((x) => x.rule === "takeprofit-vti").state, "ordered");
    st = (await s.books.status("gabe")).books.gabe;
    assert.deepEqual(st.positions, []); assert.ok(st.cash > 100, "gains land in Gabe's own book");
    assert.equal((await s.books.status("owner")).books.owner.cash, 0);
    await s.books.setAuto({ book: "gabe", by: "gabe", enabled: false, rules: [] });
    s.advance(24 * 3600e3); assert.deepEqual((await s.books.autoRun()).ran, []);
  } finally { await s.close(); }
});

test("stop-loss and cycle: sell on a 2% drop, and buy/sell repeatedly at ±2% until the target gain is reached", async () => {
  const s = await setup();
  let px = 100; const iso = (ms) => new Date(ms).toISOString();
  try {
    const p = await s.books.transfer({ book: "gabe", amount: 100, by: "gabe" }); await s.books.approve({ id: p.id, by: "owner" });
    s.broker.clock = async () => ({ is_open: true });
    s.broker.quote = async () => ({ quote: { ap: px, bp: px } });
    // Fills: buys at $100/share in the fixture; make sells fill at the current price.
    const engine = s.engine; const orig = engine.submit;
    engine.submit = async (input) => { const r = await orig(input); if (input.side === "sell") s.orders.set(r.clientOrderId, { status: "filled", filled_qty: String(input.qty), filled_avg_price: String(px) }); return r; };
    await s.books.setAuto({ book: "gabe", by: "gabe", enabled: true, rules: [{ kind: "cycle", symbol: "SPY", usd: 20, gainPct: 2, lossPct: 2, targetPct: 2 }] });
    let r = await s.books.autoRun(); assert.equal(r.ran[0].side, "buy");
    px = 99; r = await s.books.autoRun(); assert.match(r.ran[0].note, /holding/);
    px = 97.9; r = await s.books.autoRun(); assert.equal(r.ran[0].side, "sell", "stop at -2%");
    px = 100; r = await s.books.autoRun(); assert.equal(r.ran[0].side, "buy", "buys again after the loss");
    px = 102.5; r = await s.books.autoRun(); assert.equal(r.ran[0].side, "sell");
    px = 100; r = await s.books.autoRun(); assert.equal(r.ran[0].side, "buy", "-$0.42 then +$0.50: total +$0.08, under the $0.40 target");
    px = 103; r = await s.books.autoRun(); assert.equal(r.ran[0].side, "sell");
    r = await s.books.autoRun(); assert.match(r.ran[0].note, /finished/);
    const st = (await s.books.status("gabe")).books.gabe;
    assert.deepEqual(st.positions, []); assert.ok(st.cash > 100.3 && st.cash < 100.8, `cash ${st.cash}`);
    assert.throws(() => checkAutoFor([{ kind: "stopLoss", symbol: "SPY" }]), /lossPct/);
  } finally { await s.close(); }
});
