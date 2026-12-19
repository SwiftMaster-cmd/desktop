import test from "node:test";
import assert from "node:assert/strict";
import { grokGuardArgs, grokLaneText, memberStateRoot } from "../local-host/grok-lane.mjs";

const home = "/home/x";
const has = (args, rule) => args.includes(rule);

test("owner Grok can read both rule sets and cannot write Gabe's account or any vault", () => {
  const args = grokGuardArgs({ role: "owner", name: "Bossman" }, { home });
  assert.equal(args[args.indexOf("--permission-mode") + 1], "auto");
  assert.ok(!args.includes("--sandbox"));
  assert.ok(has(args, "Read(/home/x/Vault/**)"));
  assert.ok(has(args, "Edit(/home/x/.local/state/desktop-members/*/**)"));
  assert.ok(has(args, "Write(/home/x/.local/state/desktop-members/*/**)"));
  assert.ok(!has(args, "Read(/home/x/.local/state/desktop-members/*/**)"), "Bossman can still read Gabe's rules");
  assert.ok(!args.includes("Read(/home/x/.local/share/kalshi-bot/**)"), "Bossman can still read his own rules");
  const text = grokLaneText({ role: "owner", name: "Bossman" });
  assert.match(text, /Your lane is the checker/);
  assert.match(text, /Bossman is the owner/);
  assert.match(text, /Gabe is the member/);
  assert.match(text, /Gabe's account is read-only on this turn/);
});

test("member Grok is sandboxed to their own account and cannot read Bossman's Kalshi or code", () => {
  const args = grokGuardArgs({ role: "member", name: "Gabe", book: "gabe", workspace: "/data/gabe" }, { home, workspace: "/data/gabe" });
  assert.equal(args[args.indexOf("--sandbox") + 1], "strict");
  assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
  assert.ok(args.includes("--no-memory") && args.includes("--disallowed-tools"));
  assert.equal(args[args.indexOf("--add-dir") + 1], memberStateRoot(home));
  assert.ok(args.includes("/data/gabe"));
  assert.ok(has(args, "Read(/home/x/Documents/**)"));
  assert.ok(has(args, "Read(/home/x/.local/share/kalshi-bot/**)"));
  assert.ok(has(args, "Read(/home/x/**/kalshi-readonly-live.json)"));
  assert.match(grokLaneText({ role: "member", name: "Gabe", book: "gabe" }), /only Gabe's own Kalshi rules/);
});
