import test from 'node:test';
import assert from 'node:assert/strict';
import { candidates, huntPrompt, hunt } from '../local-host/kalshi/hunt.mjs';

const NOW = Date.parse('2026-12-13T21:00:00Z');
const mk = (ticker, bid, ask, hoursOut) => ({ ticker, yes_sub_title: ticker.slice(-3), yes_bid_dollars: String(bid), yes_ask_dollars: String(ask), volume_24h_fp: '1000', expected_expiration_time: new Date(NOW + hoursOut * 3600_000).toISOString() });
const fetchImpl = async url => ({ json: async () => ({ markets: url.includes('KXNFLGAME') ? [mk('G-SOON', 0.4, 0.42, 3), mk('G-WIDE', 0.3, 0.4, 3), mk('G-LATER', 0.5, 0.51, 50), mk('G-DONE', 0.98, 0.99, 2)] : [] }) });

test('hunt candidates: soon, priced and tight-spread markets only', async () => {
  const list = await candidates({ fetchImpl, now: NOW });
  assert.equal(list.length, 1); assert.match(list[0], /^G-SOON \| OON \| YES 40\/42¢/);
});

test('hunt: research-first prompt, sonnet run, one line to chat; PASS is fine', async () => {
  const runs = [], posts = [];
  const r = await hunt({ fetchImpl: async u => fetchImpl(u), rules: { judgment: { minEdgePct: 5 } }, post: async t => posts.push(t), run: async a => { runs.push(a); return { code: 0, out: 'thinking...\nPASS: lines look efficient' }; } });
  assert.equal(r.ok, true); assert.equal(runs[0].model, 'sonnet'); assert.match(runs[0].prompt, /write your own probability before weighing the price/); assert.match(runs[0].prompt, /Never force a bet/);
  assert.match(posts[0], /Kalshi hunt — PASS: lines look efficient/);
  assert.match(huntPrompt({ list: [], rules: {} }), /\(none\)/);
});
