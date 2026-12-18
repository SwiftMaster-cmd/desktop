import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKalshiTrader } from "../local-host/kalshi/trade.mjs";
import { effectiveRules } from "../local-host/kalshi/rulesets.mjs";

test("separate rule sets, shared presets that never approve, and 60/40 splits scale caps per share", async () => {
  const dir = await mkdtemp(join(tmpdir(), "krs-")), presets = join(dir, "presets.json");
  try {
    const boss = createKalshiTrader({ connection: {}, home: join(dir, "boss"), presets }), gabe = createKalshiTrader({ connection: {}, home: join(dir, "gabe"), presets });
    boss.set({ key: "maxTotalPct", value: "40", owner: true }); boss.set({ key: "approved", value: "true", owner: true });
    gabe.set({ key: "maxTotalPct", value: "10", owner: true });
    assert.notEqual(boss.rules().maxTotalPct, gabe.rules().maxTotalPct, "each account keeps its own rules");
    assert.throws(() => gabe.presetSave({ name: "Wild" }), /owner-only/);
    boss.presetSave({ name: "Wild", owner: true, by: "owner" });
    gabe.presetSave({ name: "Safe", owner: true, by: "gabe" });
    assert.throws(() => gabe.presetSave({ name: "Wild", owner: true, by: "gabe" }), /belongs to owner/);
    gabe.presetApply({ name: "wild", owner: true, by: "gabe" });
    assert.equal(gabe.rules().maxTotalPct, 40); assert.equal(gabe.rules().approved, false, "a preset never approves trading");
    assert.equal(boss.rules().maxTotalPct, 40, "applying never touches the publisher's rules");
    assert.throws(() => boss.setSplits({ splits: [{ name: "a", pct: 60, preset: "Safe" }, { name: "b", pct: 30, preset: "Wild" }], owner: true }), /add up to 100/);
    boss.setSplits({ splits: [{ name: "steady", pct: 60, preset: "Safe" }, { name: "wild", pct: 40, preset: "Wild" }], owner: true, by: "owner" });
    const R = boss.rules();
    assert.equal(effectiveRules(R).sleeve, "steady"); assert.equal(effectiveRules(R).maxTotalPct, 6, "10% x 60% share");
    assert.equal(effectiveRules(R, "wild").maxTotalPct, 16, "40% x 40% share"); assert.equal(effectiveRules(R, "wild").approved, true);
    assert.throws(() => effectiveRules(R, "nope"), /No split named/);
    assert.equal(boss.status().splits.length, 2);
    boss.setSplits({ splits: null, owner: true }); assert.equal(effectiveRules(boss.rules()).sleeve, undefined, "no splits = rules exactly as before");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
