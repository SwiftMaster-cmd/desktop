import test from 'node:test';
import assert from 'node:assert/strict';
import { candidates, parlayCandidates, huntPrompt, hunt, startHuntSchedule } from '../local-host/kalshi/hunt.mjs';

const NOW = Date.parse('2026-12-13T21:00:00Z'); let refused = false;
const mk = (ticker, bid, ask, hoursOut) => ({ ticker, yes_sub_title: ticker.slice(-3), yes_bid_dollars: String(bid), yes_ask_dollars: String(ask), volume_24h_fp: '1000', expected_expiration_time: new Date(NOW + hoursOut * 3600_000).toISOString() });
const fetchImpl = async url => ({ json: async () => ({ markets: [mk('G-SOON', 0.4, 0.42, 3), mk('G-WIDE', 0.3, 0.4, 3), mk('G-LATER', 0.5, 0.51, 50), mk('G-DONE', 0.98, 0.99, 2)] }) });

test('hunt candidates: soon, priced and tight-spread markets only', async () => {
  const list = await candidates({ fetchImpl, now: NOW, skip: new Set() });
  assert.equal((await candidates({ fetchImpl, now: NOW, skip: new Set(['G']) })).length, 0, 'refused series are skipped');
  assert.equal(list.length, 1); assert.match(list[0], /^\[G\] G-SOON \| OON \| YES 40\/42¢/);
});

test('hunt: research-first prompt, sonnet run, one line to chat; PASS is fine', async () => {
  const runs = [], posts = [];
  const r = await hunt({ plan: {}, now: NOW, fetchImpl: async u => fetchImpl(u), rules: { judgment: { minEdgePct: 5 } }, post: async t => posts.push(t), run: async a => { runs.push(a); return { code: 0, out: 'thinking...\nPASS: lines look efficient' }; } });
  assert.equal(r.ok, true); assert.equal(runs[0].model, 'sonnet'); assert.match(runs[0].prompt, /write your own probability before weighing the price/); assert.match(runs[0].prompt, /Never bet against your own estimate/);
  assert.match(posts[0], /Kalshi hunt — PASS: lines look efficient/);
  assert.match(huntPrompt({ list: [], rules: {} }), /\(none\)/);
});

test('schedule: code checks every 15 min; Claude runs only when the board changed (or 2h passed), capped per day', async () => {
  const fs = await import('node:fs'), path = await import('node:path'), os = await import('node:os');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-')); let t = NOW, ask = 0.42; const runs = [];
  const fx = async u => ({ json: async () => ({ markets: [mk('G-SOON', ask - 0.02, ask, 3)] }) });
  const sch = startHuntSchedule({ planFn: () => ({}), dataDir, fs, path, refusedFn: () => refused, now: () => t, fetchImpl: fx, rulesFn: () => ({ approved: true }), post: async () => {}, perDay: 3, run: async a => { runs.push(a); return { code: 0, out: 'PASS: x' }; } });
  sch.stop();
  await sch.tick(); assert.equal(runs.length, 1, 'first look');
  t += 15 * 60_000; await sch.tick(); assert.equal(runs.length, 1, 'nothing moved: no model run');
  ask = 0.46; t += 15 * 60_000; await sch.tick(); assert.equal(runs.length, 2, '4¢ move: hunt');
  t += 2 * 3600_000; await sch.tick(); assert.equal(runs.length, 3, '2h forced look');
  ask = 0.6; t += 15 * 60_000; await sch.tick(); assert.equal(runs.length, 3, 'daily cap');
});

test('deploy target: under it (e.g. after a game settles) the hunter runs even when no line moved, and is told the room', async () => {
  const fs = await import('node:fs'), path = await import('node:path'), os = await import('node:os');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-')); let t = NOW, inPlay = 4; const runs = [];
  const fx = async u => ({ json: async () => ({ markets: [mk('G-SOON', 0.4, 0.42, 3)] }) });
  const sch = startHuntSchedule({ planFn: () => ({}), dataDir, fs, path, refusedFn: () => refused, now: () => t, fetchImpl: fx, rulesFn: () => ({ approved: true, caps: { deployTargetPct: 40 } }), deployedFn: async () => ({ valueUSD: 10, inPlayUSD: inPlay }), post: async () => {}, run: async a => { runs.push(a); return { code: 0, out: 'PASS: x' }; } });
  sch.stop();
  await sch.tick(); assert.equal(runs.length, 1);
  t += 15 * 60_000; await sch.tick(); assert.equal(runs.length, 1, 'fully deployed and nothing moved');
  inPlay = 1; t += 15 * 60_000; await sch.tick(); assert.equal(runs.length, 2, 'a game settled: under target, hunt');
  assert.match(runs[1].prompt, /about 40% in play.*about \$3\.00 to place now/s);
});

test('after a Kalshi insufficient_balance refusal the hunter pauses (buying power), then resumes', async () => {
  const fs = await import('node:fs'), path = await import('node:path'), os = await import('node:os');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-')); const runs = []; refused = true;
  const fx = async u => ({ json: async () => ({ markets: [mk('G-SOON', 0.4, 0.42, 3)] }) });
  const sch = startHuntSchedule({ planFn: () => ({}), dataDir, fs, path, refusedFn: () => refused, now: () => NOW, fetchImpl: fx, rulesFn: () => ({ approved: true }), post: async () => {}, run: async a => { runs.push(a); return { code: 0, out: 'PASS: x' }; } });
  sch.stop(); await sch.tick(); assert.equal(runs.length, 0);
  refused = false; await sch.tick(); assert.equal(runs.length, 1);
});

test('parlayCandidates scans 2-7 leg MVE parlays, excludes 8+ legs and missed-leg promos', async () => {
  const mkP = (ticker, nLegs, bid, ask, hrs, extra = {}) => ({
    ticker, title: `${nLegs}-leg combo`, yes_bid_dollars: String(bid), yes_ask_dollars: String(ask), volume_24h_fp: '0',
    expected_expiration_time: new Date(NOW + hrs * 3600_000).toISOString(),
    mve_selected_legs: Array.from({ length: nLegs }, (_, i) => ({ market_ticker: `L${i}`, side: 'yes' })),
    ...extra,
  });
  const fx = async url => ({
    json: async () => ({
      markets: String(url).includes('mve_filter=only')
        ? [mkP('KXMVE-3', 3, 0.25, 0.27, 8), mkP('KXMVE-7', 7, 0.08, 0.1, 14), mkP('KXMVE-8', 8, 0.05, 0.07, 10), mkP('KXMVE-MISS', 4, 0.2, 0.22, 6, { allowed_leg_misses: 1 })]
        : [mk('G-SOON', 0.4, 0.42, 3)],
    }),
  });
  const ps = await parlayCandidates({ fetchImpl: fx, now: NOW, maxLegs: 7 });
  assert.equal(ps.length, 2);
  assert.match(ps[0], /^\[PARLAY 3-leg\] KXMVE-3 \| 3-leg combo \| YES 25\/27¢/);
  assert.match(ps[1], /^\[PARLAY 7-leg\] KXMVE-7 \| 7-leg combo \| YES 8\/10¢/);
  const all = await candidates({ fetchImpl: fx, now: NOW, skip: new Set(), parlayMaxLegs: 7 });
  assert.equal(all.length, 3);
  assert.match(huntPrompt({ list: all, rules: { caps: { parlayMaxLegs: 7 } } }), /2 up to 7 legs/);
});

test('owner rule-mode plan runs the code hunter (no AI, no daily slot) and posts its line', async () => {
  const posts = [], calls = [];
  const fsm = { readFileSync: () => { throw new Error('none'); }, writeFileSync: () => { throw new Error('should not write'); } };
  const sch = startHuntSchedule({ dataDir: '/x', fs: fsm, path: { join: (...a) => a.join('/') }, post: async (t) => posts.push(t),
    rulesFn: () => ({ approved: true }), planFn: () => ({ on: true, mode: 'rule', everyMin: 1 }),
    run: async () => { throw new Error('AI must not run'); }, ruleHunt: async (plan) => { calls.push(plan.mode); return { line: 'BET: YES KXT 3@80¢' }; } });
  sch.stop(); await sch.tick();
  assert.deepEqual(calls, ['rule']); assert.match(posts[0], /Rule hunt — BET: YES KXT/);
});
