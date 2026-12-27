import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moneyGlance } from "../local-host/checkin-brief.mjs";
const term = readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
const notify = readFileSync(new URL("../local-host/notify.mjs", import.meta.url), "utf8");
test("island is a deck of glances: music, health, money, next up; sideways moves on", () => {
  assert.match(term, /deck = \[mu, glHealth, glMoney, glNext\]/);
  assert.match(term, /moveDeck\(dx < 0 \? 1 : -1\)/);
  assert.match(term, /cur = L\.includes\(deck\[deckAt\]\) \? deck\[deckAt\] : L\[0\];/);
});
test("tapping a glance opens its sheet; the dim closes it", () => {
  assert.match(term, /addEventListener\('ct-glance-open'/);
  assert.match(term, /glanceDock \? closeGlance\(\)/);
});
test("money glance keeps stale data visible with its age", () => {
  assert.match(notify, /p === "\/local\/notify\/glance"/);
  const at = Date.parse("2026-12-27T18:00:00"), g = moneyGlance({ txs: [{ amount: "20", is_debit: true, merchant_name: "Walmart", date: "2026-12-27T12:00:00" }], syncedAt: at - 40 * 3600e3 }, at);
  assert.equal(g.stale, true); assert.equal(g.week, 20); assert.equal(g.month.food, 20); assert.equal(g.caps.week, 125);
  assert.equal(moneyGlance(null, at), null);
});
