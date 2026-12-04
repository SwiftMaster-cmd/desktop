import test from "node:test"; import assert from "node:assert/strict";
import { summarizeRing, foodFromUsda } from "./health.mjs";
test("summarizeRing", () => {
  const r = summarizeRing([{ type: "steps", object: { total: 4200 } }, { type: "hrv", object: { avg: 55 } }, { type: "hr", object: { values: [{ value: 60 }, { value: 80 }], last_reading: 80 } }]);
  assert.equal(r.steps, 4200); assert.equal(r.hrv, 55); assert.equal(r.hrAvg, 70); assert.equal(r.vo2, null);
});
test("foodFromUsda", () => {
  const f = foodFromUsda({ fdcId: 1, description: "Egg", dataType: "SR Legacy", foodNutrients: [{ nutrientId: 1003, value: 12.5 }, { nutrientId: 1008, value: 143 }] });
  assert.equal(f.per100.protein, 12.5); assert.equal(f.per100.kcal, 143); assert.equal(f.per100.fat, 0);
});
