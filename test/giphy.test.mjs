import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createGiphy } from "../local-host/giphy.mjs";

const gif = (id) => ({ id, title: "hi", images: { fixed_width: { url: `https://media2.giphy.com/media/${id}/200w.gif`, webp: `https://media2.giphy.com/media/${id}/200w.webp`, width: "200", height: "150" }, fixed_width_still: { url: `https://media2.giphy.com/media/${id}/200w_s.gif` } } });

test("giphy proxy keeps the key server-side, falls back to the previous key, and drops unsafe media", async () => {
  const dir = await mkdtemp(join(tmpdir(), "giphy-")), keyFile = join(dir, "g.json"), seen = [];
  await writeFile(keyFile, JSON.stringify({ apiKey: "NEWKEYNEWKEYNEWKEY", previousApiKey: "OLDKEYOLDKEYOLDKEY" }));
  const fetchImpl = async (u) => { seen.push(u); const key = new URL(u).searchParams.get("api_key");
    if (key.startsWith("NEW")) return new Response("{}", { status: 401 });
    return new Response(JSON.stringify({ data: [gif("abc123"), { id: "bad", images: { fixed_width: { url: "https://evil.example/x.gif" } } }] })); };
  try {
    const g = createGiphy({ keyFile, fetchImpl });
    assert.deepEqual(await g.config(), { configured: true });
    const r = await g.search("hello");
    assert.equal(r.gifs.length, 1); assert.equal(r.gifs[0].id, "abc123"); assert.match(r.gifs[0].url, /^https:\/\/media2\.giphy\.com\//);
    assert.doesNotMatch(JSON.stringify(r), /KEY/);
    assert.equal(seen.length, 2); // new key rejected, old key used
    await g.search("hello"); assert.equal(seen.length, 2); // cached
    const res = await g.resolve(["abc123", "../x", "abc123"]); assert.equal(res.gifs.length, 1);
    assert.match(seen.at(-1), /ids=abc123(&|$)/);
    const none = createGiphy({ keyFile: join(dir, "missing.json"), fetchImpl });
    assert.deepEqual(await none.config(), { configured: false });
    await assert.rejects(none.search("x"), /connected/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
