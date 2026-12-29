import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendExchange, readCrew, crewBlock } from "./crew-memory.mjs";
import { planningPrompt } from "./planning-providers.mjs";

test("exchanges are kept, clipped, bounded, and shown with every role", async () => {
  const f = join(mkdtempSync(join(tmpdir(), "crew-")), "c.json");
  for (let i = 0; i < 130; i++) await appendExchange({ via: "together", from: "Grok", to: "Owner + crew", ask: `q${i}`, reply: "x".repeat(900) }, f);
  const d = await readCrew(f);
  assert.equal(d.exchanges.length, 120); assert.ok(d.exchanges.at(-1).reply.length <= 320);
  const b = crewBlock(d);
  for (const r of ["Grok", "Claude", "Antigravity", "Owner"]) assert.match(b, new RegExp(r));
  assert.match(b, /q129/); assert.doesNotMatch(b, /q100"/);
});
test("Together prompts carry the crew block", () => {
  const p = planningPrompt("grok", [{ id: "1", author: "you", text: "hi" }], false, null, crewBlock({ exchanges: [{ at: "2026-12-28T22:00:00Z", via: "research", from: "Claude", to: "Antigravity", ask: "who are you", reply: "research for Claude" }] }));
  assert.match(p, /Crew memory/); assert.match(p, /who are you/);
});
