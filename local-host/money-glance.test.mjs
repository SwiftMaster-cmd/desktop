import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readMoneyGlance, glanceLine, payCountdown, formatRemain } from "./money-glance.mjs";

const NOW = Date.parse("2026-12-30T07:00:00Z");
const G = { builtAt: "2026-12-30T06:50:00Z", live: { at: "2026-12-30T06:45:00Z" }, cash: 6.24, overLimit: false,
  nextPayAt: "2027-01-01T15:00:00Z",
  spending: { need: 24.26, have: 0, spent: 0, items: [] },
  forecast: { low: { at: "2027-01-01T06:00:00Z", cash: -16.44 }, upcoming: [{ at: "2027-01-01T15:00:00Z", what: "Instapay", amount: 117, kind: "income" }] } };
const reader = (o) => async () => JSON.stringify(o);

test("island pill is cash plus the countdown, red when cash dips before that pay", async () => {
  const g = await readMoneyGlance("/x", NOW, reader(G));
  assert.equal(g.stale, false);
  assert.equal(payCountdown(g, NOW).text, "2d 8h to Instapay +$117");
  assert.deepEqual(glanceLine(g, NOW), { text: "$6.24 · 2d 8h to Instapay +$117", tone: "bad" });
});

test("no dip ahead keeps the same countdown; short spending is amber", async () => {
  const g = await readMoneyGlance("/x", NOW, reader({ ...G, forecast: { ...G.forecast, low: { at: G.forecast.low.at, cash: 4 } } }));
  assert.deepEqual(glanceLine(g, NOW), { text: "$6.24 · 2d 8h to Instapay +$117", tone: "warn" });
});

test("countdown words stay short", () => {
  assert.equal(formatRemain(0), "now");
  assert.equal(formatRemain(30 * 60e3), "30m");
  assert.equal(formatRemain(90 * 60e3), "1h");
  assert.equal(formatRemain(25 * 36e5), "1d 1h");
  assert.equal(formatRemain(48 * 36e5), "2d");
});

test("money overlay: big breather timer first, Today and Bankroll side by side, detail only on tap", () => {
  const term = readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
  assert.match(term, /id="mv-timer" style="font-size:52px/);
  assert.match(term, /card\('mv-t', 'Today · survive'/);
  assert.match(term, /card\('mv-b', 'Bankroll · play'/);
  assert.match(term, /\.mv-m\{display:none/);
  assert.match(term, /td\.spendable/);
  assert.match(term, /ok: '#3fbf7f', warn: '#f0a030', bad: '#ff6b5f'/);
});

test("the simulator countdown uses the same words and the same three colors", () => {
  const ui = readFileSync("/home/misha/.local/share/agent-tools/views/forecast-sim.ui.js", "utf8");
  assert.match(ui, /x\.stable !== false && !x\.received/);
  assert.match(ui, /\$\{formatRemain\(ms\)\} to \$\{who\}/);
  assert.match(ui, /#3fbf7f/);
  assert.match(ui, /#f0a030/);
  assert.match(ui, /#ff6b5f/);
  assert.match(ui, /Green covered/);
  assert.match(ui, /Amber tight/);
  assert.match(ui, /Red short/);
  assert.doesNotMatch(ui, /OPEN\.add\("all"\)/);
  assert.match(ui, /forecastDays\(F,NOW\)/);
  assert.match(ui, /This day/);
  assert.doesNotMatch(ui, /days to payday/);
  assert.match(ui, /overflow-y:auto!important/);
  assert.doesNotMatch(ui, /max-height:120px/);
});

test("old engine or live balance marks stale; missing file → null", async () => {
  const g = await readMoneyGlance("/x", NOW, reader({ ...G, live: { at: "2026-12-30T03:00:00Z" } }));
  assert.equal(g.stale, true);
  assert.match(glanceLine(g, NOW).text, / · stale$/);
  assert.equal(await readMoneyGlance("/x", NOW, async () => { throw new Error("ENOENT"); }), null);
});
