import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { kitOpenTarget } from "../public/kit-open-target.mjs";

test("outside https links open in the browser view, not a new tab", () => {
  const u = "https://itunes.apple.com/us/tv-season/american-dad-season-15/id1504960654";
  assert.equal(kitOpenTarget(u), "/local/browser?open=" + encodeURIComponent(u));
  assert.doesNotMatch(readFileSync(new URL("../public/claude-terminal.mjs", import.meta.url), "utf8"), /window\.open\(u, "_blank"/);
});
test("same-site pages pass through; junk is ignored", () => {
  assert.equal(kitOpenTarget("/local/browser?open=https://x.com"), "/local/browser?open=https://x.com");
  assert.equal(kitOpenTarget("javascript:alert(1)"), null);
  assert.equal(kitOpenTarget("//evil.com"), null);
  assert.equal(kitOpenTarget(null), null);
});
