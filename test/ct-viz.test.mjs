import test from "node:test";
import assert from "node:assert/strict";
import { vizCore } from "../public/ct-viz.mjs";

const C = vizCore();
const NOW = Date.parse("2026-12-05T10:00:00");

test("missing readings stay missing: never zero, never carried forward", () => {
  const n = C.normalize({ metrics: [{ label: "Steps", series: [["2026-12-03", 23473], ["2026-12-04", 19412], ["2026-12-05", null]] }] }, NOW);
  const m = n.metrics[0];
  assert.equal(m.series[2].v, null);
  assert.equal(m.shown, 19412);               // last real reading
  assert.equal(m.status, "partial");
  assert.equal(m.trailing, 1);
  assert.ok(n.issues.some((i) => i.kind === "unsynced"));
});

test("non-numeric values become gaps, not zeros", () => {
  const s = C.cleanSeries([["a", "n/a"], ["b", NaN], ["c", undefined], ["d", "1,234"], ["e", 0]]);
  assert.deepEqual(s.map((p) => p.v), [null, null, null, 1234, 0]);
});

test("a metric with no series and no value is no-data, not 0", () => {
  const m = C.normalize({ metrics: [{ label: "HRV" }] }, NOW).metrics[0];
  assert.equal(m.shown, null); assert.equal(m.status, "nodata");
  assert.equal(C.fmt(m.shown, "ms").num, "—");
});

test("summary value agrees with the series; a conflicting stated value is reported", () => {
  const n = C.normalize({ metrics: [{ label: "RHR", unit: "bpm", value: 55, series: [["2026-12-04", 50]] }] }, NOW);
  assert.equal(n.metrics[0].shown, 50);
  assert.ok(n.issues.some((i) => i.kind === "mismatch"));
  const ok = C.normalize({ metrics: [{ label: "RHR", value: 50, series: [["2026-12-04", 50]] }] }, NOW);
  assert.ok(!ok.issues.some((i) => i.kind === "mismatch"));
});

test("same-named measurements without a kind are flagged as ambiguous", () => {
  const n = C.normalize({ metrics: [{ label: "HRV", series: [[1, 1]] }, { label: "HRV", kind: "Sleep-only", series: [[1, 2]] }] }, NOW);
  assert.ok(n.issues.some((i) => i.kind === "ambiguous"));
  assert.notEqual(n.metrics[0].id, n.metrics[1].id);
  const fine = C.normalize({ metrics: [{ label: "HRV", kind: "Daytime", series: [[1, 1]] }, { label: "HRV", kind: "Sleep-only", series: [[1, 2]] }] }, NOW);
  assert.ok(!fine.issues.some((i) => i.kind === "ambiguous"));
});

test("visualization is chosen from the data, not defaulted to big charts", () => {
  const pick = (m) => C.normalize({ metrics: [m] }, NOW).metrics[0].viz;
  assert.equal(pick({ label: "Budget", value: 80, goal: { target: 125 } }), "progress");
  assert.equal(pick({ label: "Commits", agg: "count", series: [[1, 3], [2, 5], [3, 2]] }), "bars");
  assert.equal(pick({ label: "CPU", series: [[1, 3], [2, 5], [3, 2]] }), "spark");
  assert.equal(pick({ label: "Two points", series: [[1, 3], [2, 5]] }), "card");   // too little to trend
  assert.equal(pick({ label: "Single", value: 4 }), "card");
  assert.equal(pick({ label: "Forced", viz: "card", series: [[1, 3], [2, 5], [3, 2]] }), "card");
});

test("one primary metric: the insight's, else first marked, else first", () => {
  const ms = [{ id: "a", label: "A", value: 1 }, { id: "b", label: "B", value: 2, role: "primary" }, { id: "c", label: "C", value: 3, role: "detail" }];
  assert.equal(C.normalize({ metrics: ms }, NOW).primary.id, "b");
  assert.equal(C.normalize({ metrics: ms, insight: { text: "x", metric: "a" } }, NOW).primary.id, "a");
  const n = C.normalize({ metrics: ms }, NOW);
  assert.equal(n.metrics.find((m) => m.id === "c").role, "detail");
  assert.equal(n.metrics.filter((m) => m.role === "primary").length, 1);
});

test("delta direction is judged by what is good for that metric", () => {
  const s = [["2026-12-02", 59], ["2026-12-03", 53], ["2026-12-04", 50]];
  assert.equal(C.normalize({ metrics: [{ label: "RHR", good: "down", series: s }] }, NOW).metrics[0].delta.tone, "ok");
  assert.equal(C.normalize({ metrics: [{ label: "RHR", good: "up", series: s }] }, NOW).metrics[0].delta.tone, "bad");
  assert.equal(C.normalize({ metrics: [{ label: "RHR", series: s }] }, NOW).metrics[0].delta.tone, "");
  assert.equal(C.normalize({ metrics: [{ label: "RHR", series: [[1, 5]] }] }, NOW).metrics[0].delta, null);
});

test("freshness: age label and stale flag", () => {
  const f = C.freshness({ syncedAt: "2026-12-05T08:00:00" }, NOW);
  assert.equal(f.ago, "2 h ago"); assert.equal(f.stale, false);
  assert.equal(C.freshness({ syncedAt: "2026-12-03T08:00:00" }, NOW).stale, true);
  assert.equal(C.freshness({ syncedAt: Math.floor(NOW / 1000) - 30 }, NOW).ago, "just now");
  assert.equal(C.freshness({}, NOW), null);
});

test("layout adapts from phone to TV", () => {
  assert.equal(C.layout(320).tier, "xs");   assert.equal(C.layout(375).tier, "sm");
  assert.equal(C.layout(768).tier, "md");   assert.equal(C.layout(1200).tier, "lg"); assert.equal(C.layout(1920).tier, "tv");
  assert.equal(C.layout(375).split, false); assert.equal(C.layout(768).split, true);
  assert.ok(C.layout(1920).fontPx > C.layout(375).fontPx);
  assert.ok(C.layout(320).minTile * 2 + 20 <= 320);   // two tiles always fit the narrowest phone
});

test("ranges only offer windows shorter than the data", () => {
  assert.deepEqual(C.ranges(5), [7].filter(() => false).concat(["all"]));
  assert.deepEqual(C.ranges(20), [7, 14, "all"]);
  assert.deepEqual(C.ranges(1), []);
  assert.equal(C.slice([1, 2, 3, 4, 5], 2).length, 2);
});

test("units stay visible; money prefixes", () => {
  assert.equal(C.fmtStr(19412, "steps"), "19,412 steps");
  assert.equal(C.fmtStr(63, "ms"), "63 ms");
  assert.equal(C.fmtStr(81, "%"), "81%");
  assert.equal(C.fmtStr(148.5, "$"), "$148.5");
  assert.equal(C.fmtStr(null, "bpm"), "—");
});

test("never throws on garbage", () => {
  for (const bad of [null, undefined, 5, "x", [], { metrics: "no" }, { metrics: [null, 3, { series: "x" }] }]) assert.doesNotThrow(() => C.normalize(bad, NOW));
});

test("relations to unknown metrics are dropped", () => {
  const n = C.normalize({ metrics: [{ id: "a", label: "A", value: 1 }], relations: [{ from: "a", to: "zzz", text: "bad" }, { from: "a", text: "ok" }] }, NOW);
  assert.equal(n.relations.length, 1);
});

import * as F from "./viz-fixtures.mjs";
import { healthViz } from "../local-host/viz-adapters.mjs";

test("all domain fixtures validate cleanly (financial, dev, agents, project, system)", () => {
  for (const [name, spec] of Object.entries(F)) {
    const n = C.normalize(spec, Date.parse("2026-12-05T10:05:00"));
    assert.equal(n.primary.id, spec.insight.metric, name);
    assert.ok(n.metrics.every((m) => m.shown == null || Number.isFinite(m.shown)), name);
    assert.ok(!n.issues.some((i) => ["mismatch", "ambiguous"].includes(i.kind)), `${name}: ${JSON.stringify(n.issues)}`);
  }
});

test("fixtures get the visualization their data calls for", () => {
  const v = (spec, id) => C.normalize(spec, NOW).metrics.find((m) => m.id === id).viz;
  assert.equal(v(F.finance, "week"), "progress"); assert.equal(v(F.finance, "daily"), "bars"); assert.equal(v(F.finance, "bets"), "card");
  assert.equal(v(F.dev, "commits"), "bars"); assert.equal(v(F.dev, "tests"), "card");
  assert.equal(v(F.agents, "claude-rate"), "spark"); assert.equal(v(F.system, "disk"), "progress");
});

test("finance gap in daily spend is a gap, and the unsynced day is reported", () => {
  const m = C.normalize(F.finance, NOW).metrics.find((x) => x.id === "daily");
  assert.equal(m.series[4].v, null); assert.equal(m.missing, 1); assert.equal(m.shown, 11.25);
});

test("health adapter: unsynced days stay null, daily and sleep-only HRV are distinct measurements", () => {
  const week = { goals: { sleepMin: 450, steps: 10000 }, days: [
    { date: "2026-12-02", steps: 18435, restingHr: 59, hrv: 52, recovery: 46, sleepMin: 302, sleepScore: 60 },
    { date: "2026-12-03", steps: 23473, restingHr: 53, hrv: 61, recovery: 67, sleepMin: 352, sleepScore: 71 },
    { date: "2026-12-04", steps: 19412, restingHr: 50, hrv: 63, recovery: 79, sleepMin: 426, sleepScore: 81 },
    { date: "2026-12-05", steps: null, restingHr: 50, hrv: null, recovery: null, sleepMin: 426, sleepScore: 81 }] };
  const spec = healthViz(week, { ring: { syncedAt: 1796446987, vo2: 54 }, sleep: { hrv: 67, stages: { deep: 90, light: 210, rem: 126, awake: 41 } } });
  const n = C.normalize(spec, 1796450000 * 1000);
  const by = (id) => n.metrics.find((m) => m.id === id);
  assert.equal(by("steps").shown, 19412);                   // today's steps are not synced: shows the last real day
  assert.equal(by("steps").series.at(-1).v, null);
  assert.equal(by("hrv").shown, 63); assert.equal(by("sleep-hrv").shown, 67);
  assert.notEqual(by("hrv").kind, by("sleep-hrv").kind);
  assert.ok(!n.issues.some((i) => ["mismatch", "ambiguous"].includes(i.kind)));
  assert.match(spec.insight.text, /fell 9 bpm/);
  assert.equal(by("recovery").status, "partial");
});
