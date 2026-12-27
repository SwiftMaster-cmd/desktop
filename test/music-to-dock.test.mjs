import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const kit = fs.readFileSync(new URL("../public/ct-kit.mjs", import.meta.url), "utf8");
const page = fs.readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8");

test("music started from a reply plays in the top-bar player; the reply keeps a small card", () => {
  assert.match(kit, /if \(wants && !opts\.compact\) \{/);
  assert.match(kit, /parent\.postMessage\(\{ ctView: ID, musicToDock: ask \}, "\*"\)/);
  assert.match(kit, /card\.addEventListener\("click", send\); if \(live\) send\(\);/); // old replies wait for a tap
  assert.match(kit, /if \(c\.op === "queue" && Array\.isArray\(c\.queue\) && c\.queue\.length\) \{ setQueue\(/);
});

test("the page plays reply music in the dock and only accepts safe song ids", () => {
  assert.match(page, /if \(e\.data\.musicToDock\) \{ const m = e\.data\.musicToDock, queue = cleanQueue\(m\.queue\);/);
  assert.match(page, /function dockMusic\(o\) \{/);
  const m = /const cleanQueue = (\(list\) => [^\n]+);/.exec(page); assert.ok(m);
  const cleanQueue = eval(m[1]);
  assert.deepEqual(cleanQueue([{ id: "ok_1", title: "x", art: "al-1" }, { id: "../x" }, { id: "a b" }]).map((x) => x.id), ["ok_1"]);
  assert.equal(cleanQueue(Array.from({ length: 400 }, (_, i) => ({ id: "s" + i }))).length, 300);
});
