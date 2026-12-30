import test from "node:test";
import assert from "node:assert/strict";
import { readMoneyGlance, glanceLine } from "./money-glance.mjs";

const NOW = Date.parse("2026-12-30T07:00:00Z");
const G = { builtAt: "2026-12-30T06:50:00Z", live: { at: "2026-12-30T06:45:00Z" }, cash: 6.24, overLimit: false,
  spending: { need: 24.26, have: 0, spent: 0, items: [] },
  forecast: { low: { at: "2027-01-01T06:00:00Z", cash: -16.44 }, upcoming: [{ at: "2027-01-01T15:00:00Z", what: "Instapay", amount: 117, kind: "income" }] } };
const reader = (o) => async () => JSON.stringify(o);

test("island shows engine cash and the coming dip", async () => {
  const g = await readMoneyGlance("/x", NOW, reader(G));
  assert.equal(g.stale, false);
  assert.deepEqual(glanceLine(g, NOW), { text: "$6.24 cash · low −$16.44 Jan 1", tone: "bad" });
});

test("no dip ahead → next money event; short spending → warn", async () => {
  const g = await readMoneyGlance("/x", NOW, reader({ ...G, forecast: { ...G.forecast, low: { at: G.forecast.low.at, cash: 4 } } }));
  assert.deepEqual(glanceLine(g, NOW), { text: "$6.24 cash · +$117 Jan 1", tone: "warn" });
});

test("old engine or live balance marks stale; missing file → null", async () => {
  const g = await readMoneyGlance("/x", NOW, reader({ ...G, live: { at: "2026-12-30T03:00:00Z" } }));
  assert.equal(g.stale, true);
  assert.match(glanceLine(g, NOW).text, / · stale$/);
  assert.equal(await readMoneyGlance("/x", NOW, async () => { throw new Error("ENOENT"); }), null);
});
