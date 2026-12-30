import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memberHome, memberKalshiTools, memberKalshi, memberKalshiArgv, runMemberKalshiCommand, saveMemberKalshiKey } from "../local-host/member-kalshi.mjs";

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
    assert.equal(memberKalshiArgv("my book", "gabe"), null);
    assert.equal(memberKalshiArgv("kalshi positions", "owner"), null);
    assert.deepEqual(memberKalshiArgv('kalshi sell TICK yes 1 0.4 --confirm --by=owner', "gabe"), ["sell", "TICK", "yes", "1", "0.4", "--confirm", "--owner", "--by=gabe"]);
    assert.match(memberKalshiArgv("kalshi buy T yes 1 0.3; rm -rf /", "gabe").error, /shell/);
    const rules = await runMemberKalshiCommand("gabe", "kalshi rules", { root });
    assert.ok(rules.includes(join(root, "gabe/.local/share/kalshi-bot/rules.json")));
    assert.equal(rules.includes(join(process.env.HOME ?? "", ".local/share/kalshi-bot")), false);
    assert.match(await runMemberKalshiCommand("gabe", "kalshi set maxDayUSD 12", { root }), /"to": 12/);
    assert.equal(memberKalshi("gabe", { root }).trader.rules().maxDayUSD, 12, "a typed command changes only Gabe's rules");
    assert.match(await runMemberKalshiCommand("gabe", "kalshi buy bad! yes 1 0.3", { root }), /Invalid market ticker/);
    assert.match(await runMemberKalshiCommand("gabe", "hello", { root }) ?? "", /^$/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("member Kalshi lists open games from public data, nearest first", async () => {
  const { listGames } = await import("../local-host/member-kalshi.mjs");
  const fake = async (url) => ({ ok: true, json: async () => ({ events: /KXNHLGAME/.test(url) ? [
    { title: "B vs C", event_ticker: "E2", markets: [{ ticker: "E2-B", status: "active", yes_sub_title: "B", yes_ask_dollars: "0.40", close_time: "2026-12-22" }] },
    { title: "A vs D", event_ticker: "E1", markets: [{ ticker: "E1-A", status: "active", yes_sub_title: "A", yes_ask_dollars: "0.60", close_time: "2026-12-20" }, { ticker: "E1-X", status: "settled" }] }] : [] }) });
  const out = JSON.parse(await listGames("nhl", { fetchImpl: fake }));
  assert.deepEqual(out.map((g) => g.event), ["E1", "E2"]); assert.equal(out[0].sides.length, 1);
  assert.match(await listGames("cricket", { fetchImpl: fake }), /sport is one of/);
});

test("member Kalshi games: real start times, live score, finished games dropped, live filter", async () => {
  const { listGames } = await import("../local-host/member-kalshi.mjs");
  const now = Date.parse("2026-12-19T02:00:00Z");
  const fake = async (url) => ({ ok: true, json: async () => {
    if (/milestones/.test(url)) return { milestones: [
      { id: "m1", type: "basketball_game", start_date: "2026-12-19T01:00:00Z", related_event_tickers: ["L1"] },
      { id: "m2", type: "basketball_game", start_date: "2026-12-19T00:30:00Z", related_event_tickers: ["F1"] },
      { id: "m3", type: "basketball_game", start_date: "2026-12-20T00:00:00Z", related_event_tickers: ["U1"] }] };
    if (/live_data\/basketball_game\/milestone\/m1/.test(url)) return { live_data: { details: { away_points: 54, home_points: 50, period: 3, period_type: "quarter", period_remaining_time: "5:12", status: "live" } } };
    if (/live_data\/basketball_game\/milestone\/m2/.test(url)) return { live_data: { details: { status: "closed", widget_status: "finished" } } };
    if (/KXNBAGAME/.test(url)) return { events: ["U1", "F1", "L1"].map((t) => ({ title: t, event_ticker: t, markets: [{ ticker: t + "-A", status: "active", yes_sub_title: "A", yes_ask_dollars: "0.50" }] })) };
    return { events: [] };
  } });
  const out = JSON.parse(await listGames("nba", { fetchImpl: fake, now }));
  assert.deepEqual(out.map((g) => [g.event, g.state]), [["L1", "live"], ["U1", "upcoming"]], "live first, finished game dropped");
  assert.equal(out[0].score, "away 54 - home 50, Q3 5:12");
  assert.deepEqual(JSON.parse(await listGames("nba", { fetchImpl: fake, now, live: true })).map((g) => g.event), ["L1"]);
});

test("member strategy switch: favorites, swing, both or off — the member's AI sees and switches both approaches", async () => {
  const root = await mkdtemp(join(tmpdir(), "mks-"));
  try {
    const t = memberKalshiTools("gabe", { root });
    assert.ok(t.names.includes("my_strategy") && t.names.includes("my_strategy_set"));
    assert.equal(JSON.parse(await t.call("my_strategy", {})).running, "off");
    const sw = JSON.parse(await t.call("my_strategy_set", { strategy: "swing" }));
    assert.equal(sw.running, "swing"); assert.equal(sw.swing.perBetPct, 10); assert.deepEqual(sw.swing.prices, [0.5, 0.59]);
    const R = memberKalshi("gabe", { root }).trader.rules(); assert.equal(R.swingExit, "fair"); assert.equal(R.swing, true);
    assert.equal(JSON.parse(await t.call("my_strategy_set", { strategy: "favorites" })).running, "favorites");
    assert.equal(memberKalshi("gabe", { root }).trader.rules().swing, false);
    assert.equal(JSON.parse(await t.call("my_strategy_set", { strategy: "both" })).running, "both");
    const wd = JSON.parse(await t.call("my_strategy_set", { strategy: "wide" }));
    assert.equal(wd.running, "wide"); assert.deepEqual(wd.setup, { prices: [0.4, 0.85], minEdge: 0.03, buyLeniency: 0.02 });
    const back = JSON.parse(await t.call("my_strategy_set", { strategy: "swing" }));
    assert.equal(back.running, "swing"); assert.deepEqual(back.setup.prices, [0.5, 0.59]);
    assert.equal(JSON.parse(await t.call("my_strategy_set", { strategy: "off" })).running, "off");
    assert.match(await t.call("my_strategy_set", { strategy: "yolo" }), /Pick favorites, swing, wide, both or off/);
    assert.match(JSON.parse(await t.call("my_strategy", {})).help, /SWING/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("risk profiles: use swaps the lane, keeps on/floor/blocks; set saves own numbers", async () => {
  const { riskProfile } = await import("../local-host/member-kalshi.mjs");
  const { writePlan, readPlan } = await import("../local-host/kalshi/hunt-plan.mjs");
  const { mkdtempSync, rmSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "rp-"));
  try {
    writePlan(home, { on: false, floorUSD: 5, excludeTickers: ["KXDOGE"], lanes: [{ name: "old" }] });
    riskProfile(home, { action: "use", name: "low" });
    const p = readPlan(home);
    assert.equal(p.profile, "low"); assert.equal(p.on, false); assert.equal(p.floorUSD, 5); assert.deepEqual(p.excludeTickers, ["KXDOGE"]);
    assert.equal(p.lanes.length, 1); assert.equal(p.lanes[0].maxPerBetUSD, 2);
    riskProfile(home, { action: "set", name: "high", plan: { maxPerBetUSD: 4 } });
    assert.equal(riskProfile(home, { action: "list" }).profiles.high.maxPerBetUSD, 4);
    assert.ok(riskProfile(home, { action: "use", name: "x" }).error);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
