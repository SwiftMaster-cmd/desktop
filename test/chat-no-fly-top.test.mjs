import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// In the thread view (all exchanges in one scroll), scrollTop 0 is the start of the whole chat. A finished reply or
// the end of the presenter tour must never send you there; only the paged view resets to the top of its page.
test("a finished reply and the tour's end never jump the thread to the top", () => {
  const src = readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");
  assert.match(src, /const THREAD = true;/);
  const done = src.split("\n").find((l) => l.includes("requestAnimationFrame(() => { fitTurn(t);"));
  assert.ok(done, "completion fit line exists");
  assert.equal((done.match(/log\.scrollTop = 0/g) ?? []).length, (done.match(/if \(!THREAD\) log\.scrollTop = 0/g) ?? []).length, "every completion reset is paged-only");
  const tour = src.split("\n").find((l) => l.includes("log.scrollTo({ top: 0, behavior: \"smooth\" })") && l.includes("agendaAt"));
  assert.match(tour, /!THREAD &&/, "tour end reset is paged-only");
});
