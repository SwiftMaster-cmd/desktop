import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memberHome, memberKalshiTools, memberKalshi, saveMemberKalshiKey } from "../local-host/member-kalshi.mjs";

test("member Kalshi lives in its own private folder, never the owner's", async () => {
  const root = await mkdtemp(join(tmpdir(), "mk-"));
  try {
    const h = memberHome("gabe", { root });
    assert.equal(h, join(root, "gabe")); assert.equal((await stat(h)).mode & 0o777, 0o700);
    assert.throws(() => memberHome("owner", { root })); assert.throws(() => memberHome("../x", { root }));
    const { trader } = memberKalshi("gabe", { root });
    assert.equal(trader.rules().approved, false, "new member Kalshi starts unapproved");
    const t = memberKalshiTools("gabe", { root });
    assert.match(await t.call("my_kalshi_set_rule", { key: "maxOrderUSD", value: "7" }), /"to": 7/);
    assert.match(await t.call("my_kalshi_set_rule", { key: "approved", value: "true" }), /"to": true/);
    assert.equal(memberKalshi("gabe", { root }).trader.rules().maxOrderUSD, 7, "the member sets their own rules");
    assert.match(await t.call("my_kalshi", {}), /"configured": false/);
    await assert.rejects(saveMemberKalshiKey("gabe", { keyId: "x", privateKeyPem: "nope" }, { root }), /key ID/);
    await assert.rejects(saveMemberKalshiKey("gabe", { keyId: "abcdef12-3456", privateKeyPem: "nope" }, { root }), /private key/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
