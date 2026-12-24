import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memberReview } from "../local-host/member-review.mjs";

test("member review: own-chat asks, walls paired with the ask, share gate", () => {
  const d = mkdtempSync(join(tmpdir(), "mr-")), root = mkdtempSync(join(tmpdir(), "mrh-"));
  mkdirSync(join(d, "members/gabe-x-com/chats"), { recursive: true }); mkdirSync(join(d, "guests"));
  writeFileSync(join(d, "members/hunters.json"), JSON.stringify({ on: { gabe: true, deeds: false } }));
  writeFileSync(join(d, "members.json"), JSON.stringify([{ key: "gabe@x.com", book: "gabe", name: "Gabe" }]));
  const at = new Date().toISOString();
  writeFileSync(join(d, "members/gabe-x-com/chats/a.json"), JSON.stringify({ messages: [
    { role: "user", text: "Only 15 minute crypto", at }, { role: "assistant", text: "Gabe, I turned crypto off. I can't check a market's window.", at }] }));
  const r = memberReview({ dataDir: d, root, agreements: { sharesWithOwner: (b) => b === "gabe" } });
  const g = r.find((m) => m.book === "gabe"), de = r.find((m) => m.book === "deeds");
  assert.equal(g.chat.asks, 1);
  assert.equal(g.misses[0].asked, "Only 15 minute crypto");
  assert.match(g.misses[0].what, /^I can't check/);
  assert.ok("orders" in g);
  assert.equal(de.shared, false); assert.ok(!("orders" in de));
});
