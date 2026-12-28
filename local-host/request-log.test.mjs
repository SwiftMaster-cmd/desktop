import test from "node:test"; import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os"; import { join } from "node:path";
import { EventEmitter } from "node:events";
import { createRequestLog, routePattern, errorClass } from "./request-log.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "reqlog-"));
const day = (ms) => new Date(ms).toLocaleDateString("en-CA");

test("route pattern drops query values and masks ids, files, tokens and free text", () => {
  assert.equal(routePattern("/local/health/api/summary?date=2026-12-01&token=abc"), "/local/health/api/summary");
  assert.equal(routePattern("/local/claude/sessions/3f2a9c1e-77aa-4b1f-9e0d-0123456789ab"), "/local/claude/sessions/:id");
  assert.equal(routePattern("/assets/index-Ab12.js"), "/assets/:file");
  assert.equal(routePattern("/local/store/ux-chat/Spent%20%2442%20at%20Casey's"), "/local/store/ux-chat/:id");
  assert.equal(routePattern("/coop/ABCD1234"), "/coop/:id");
  assert.equal(routePattern("/a/b/c/d/e/f/g"), "/a/b/c/d/e/*");
  assert.equal(routePattern("/%E0%A4%A"), "/:id");
  assert.equal(routePattern(""), "/");
});

test("error class keeps the name, never the message", () => {
  assert.equal(errorClass(new TypeError("token sk-123 leaked")), "TypeError");
  assert.equal(errorClass({ name: "bad name with $42" }), "Error");
});

test("track writes compact JSONL lines with no secrets", () => {
  const dir = tmp(); const log = createRequestLog({ dataDir: dir });
  const req = { method: "POST", url: "/local/claude/sessions/abc123?msg=hello%20secret", headers: { cookie: "sid=1", authorization: "Bearer x" } };
  const res = Object.assign(new EventEmitter(), { statusCode: 500, writableFinished: true });
  log.track(req, res); res.requestError = new RangeError("Spent $42.10"); res.emit("finish"); res.emit("close");
  log.flush();
  const files = readdirSync(join(dir, "server-log")); assert.equal(files.length, 1);
  const text = readFileSync(join(dir, "server-log", files[0]), "utf8"); const lines = text.trim().split("\n");
  assert.equal(lines.length, 1, "finish + close log once");
  const e = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(e).sort(), ["e", "m", "ms", "r", "s", "t"]);
  assert.equal(e.r, "/local/claude/sessions/:id"); assert.equal(e.e, "RangeError"); assert.equal(e.s, 500);
  // Not a bare "42": the line's own timestamp/duration can contain it, which made this test flaky.
  for (const bad of ["hello", "secret", "sid=", "Bearer", "$42", "42.10", "abc123"]) assert.ok(!text.includes(bad), bad);
  rmSync(dir, { recursive: true });
});

test("aborted requests are tagged; 5xx without an exception gets an HTTP class", () => {
  const dir = tmp(); const log = createRequestLog({ dataDir: dir });
  const res = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: false });
  log.track({ method: "GET", url: "/local/codex/events" }, res); res.emit("close");
  log.record({ method: "GET", url: "/x", status: 503, ms: 3 });
  const s = log.summary();
  assert.deepEqual(s.lastErrors.map((x) => x.error), ["HTTP503", "ClientAborted"]);
  rmSync(dir, { recursive: true });
});

test("summary: per-route counts, p50/p95, errors, last 20 error classes", () => {
  const dir = tmp(); const log = createRequestLog({ dataDir: dir });
  for (let i = 1; i <= 100; i++) log.record({ method: "GET", url: `/local/status?i=${i}`, status: 200, ms: i });
  for (let i = 0; i < 25; i++) log.record({ method: "POST", url: "/local/store", status: 500, ms: 5, err: i < 5 ? "TypeError" : "SyntaxError" });
  const s = log.summary();
  assert.equal(s.total, 125); assert.equal(s.errors, 25);
  const st = s.routes.find((r) => r.route === "/local/status");
  assert.deepEqual([st.count, st.p50, st.p95, st.errors], [100, 50, 95, 0]);
  assert.equal(s.lastErrors.length, 20); assert.ok(s.lastErrors.every((e) => e.error === "SyntaxError"));
  rmSync(dir, { recursive: true });
});

test("daily rotation, retention and size cap", () => {
  const dir = tmp(); let t = Date.parse("2026-12-01T18:00:00Z");
  const log = createRequestLog({ dataDir: dir, now: () => t, keepDays: 2, maxBytesPerDay: 400 });
  for (let d = 0; d < 3; d++) { log.record({ method: "GET", url: "/a", status: 200, ms: 1 }); log.flush(); t += 864e5; }
  const files = readdirSync(join(dir, "server-log")).sort();
  assert.equal(files.length, 2, "oldest day pruned");
  assert.equal(files[1], `requests-${day(t - 864e5)}.jsonl`);
  for (let i = 0; i < 20; i++) log.record({ method: "GET", url: "/a", status: 200, ms: 1 });
  log.flush();
  assert.ok(readFileSync(join(dir, "server-log", `requests-${day(t)}.jsonl`), "utf8").length <= 400, "day file stays under the cap");
  assert.ok(log.summary().droppedOverCap > 0, "lines over the cap are dropped and counted");
  rmSync(dir, { recursive: true });
});

test("handler serves the summary and honours the access check", async () => {
  const dir = tmp(); const log = createRequestLog({ dataDir: dir });
  log.record({ method: "GET", url: "/a", status: 200, ms: 1 });
  const call = async (url, deny) => {
    const out = {}; const res = { writeHead: (c, h) => Object.assign(out, { c, h }), end: (b) => (out.b = b) };
    const handled = await log.handler({ method: "GET", url }, res, () => deny);
    return { handled, ...out };
  };
  assert.equal((await call("/local/other")).handled, false);
  const ok = await call("/local/analytics/server?days=99"); assert.equal(ok.c, 200);
  const body = JSON.parse(ok.b); assert.equal(body.total, 1); assert.equal(body.days, 14);
  assert.equal((await call("/local/analytics/server", "not the owner")).c, 403);
  writeFileSync(join(dir, "server-log", `requests-${day(Date.now())}.jsonl`), "not json\n", { flag: "a" });
  assert.equal(log.summary().total, 1, "corrupt lines are skipped");
  rmSync(dir, { recursive: true });
});
