import test from "node:test";
import assert from "node:assert/strict";
import { createMoneySim, pageHtml } from "./money-sim.mjs";
const fake = (url) => { const r = { url, code: 0, body: "", writeHead(c) { this.code = c; }, end(b) { this.body = b; } }; return r; };
test("serves the generated simulator full-page, owner-only", async () => {
  const h = createMoneySim({ accessCheck: (r) => (r.owner ? null : "Owner only."), run: async () => "<script>kit.note('sim')</script>" });
  const a = fake(); assert.equal(await h({ url: "/local/money/sim", owner: true }, a), true); assert.equal(a.code, 200);
  assert.match(a.body, /kit\.note\('sim'\)/); assert.match(a.body, /__VIEW_MAX=100000/);
  const b = fake(); await h({ url: "/local/money/sim" }, b); assert.equal(b.code, 403);
  assert.equal(await h({ url: "/local/money/month", owner: true }, fake()), false);
});
test("engine failure gives a 500, not a broken page", async () => {
  const h = createMoneySim({ accessCheck: () => null, run: async () => { throw new Error("x"); } });
  const r = fake(); await h({ url: "/local/money/sim" }, r); assert.equal(r.code, 500);
});
test("page wraps kit runtime", () => assert.match(pageHtml(""), /window\.__VIEW_ID="money-sim"/));
