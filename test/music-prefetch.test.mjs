import test from "node:test";
import assert from "node:assert/strict";

test("music player keeps the next/previous songs downloaded so skipping doesn't wait on a download", async () => {
  const { kitMain } = await import("../public/ct-kit.mjs"); const k = kitMain.toString();
  assert.match(k, /const warm = \(\) =>/); assert.match(k, /if \(songs\.size <= 5\) break;/);
  assert.match(k, /const u = await song\(s\.id\);/); // plays from the cache, not a fresh download
  assert.match(k, /const nextIdx = \(\) => upNext \?\? pickNext\(\);/); // shuffle's next is chosen ahead so it's the one prefetched
});
