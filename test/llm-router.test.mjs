import test from 'node:test';
import assert from 'node:assert/strict';
import { pickModel, stripRouteTag } from '../local-host/llm-router.mjs';

const cfg = { model: 'qwen3.5:4b', deep: 'gemma4:12b', fastCtx: 16384, deepCtx: 16384 };
test('quick asks and live alerts stay on the fast model; thinking asks go deep', () => {
  assert.equal(pickModel({ cfg, text: "what's my kalshi balance" }).model, 'qwen3.5:4b');
  assert.equal(pickModel({ cfg, text: 'sell the BTC position', purpose: 'tools' }).model, 'qwen3.5:4b');
  assert.equal(pickModel({ cfg, text: 'explain why the cheap-side bets lost and plan what to change', purpose: 'wake' }).model, 'qwen3.5:4b');
  assert.equal(pickModel({ cfg, text: 'Explain why the cheap-side bets lost and what I should change' }).model, 'gemma4:12b');
  assert.equal(pickModel({ cfg, text: 'x'.repeat(700) }).tier, 'deep');
  assert.equal(pickModel({ cfg, text: '/deep hi' }).model, 'gemma4:12b');
  assert.equal(pickModel({ cfg, text: '/fast explain everything in detail' }).model, 'qwen3.5:4b');
  assert.equal(stripRouteTag('/deep  plan my week'), 'plan my week');
});
test('never picks a deep model that is not configured', () => {
  assert.equal(pickModel({ cfg: { model: 'qwen3:8b' }, text: 'explain in detail' }).model, 'qwen3:8b');
});
test('one fixed context window per model (changing it would reload the model)', () => {
  assert.equal(pickModel({ cfg, text: 'hi', messages: [{ content: 'hi' }] }).numCtx, 16384);
  assert.equal(pickModel({ cfg, text: 'hi', messages: [{ content: 'x'.repeat(200000) }] }).numCtx, 16384);
  assert.equal(pickModel({ cfg: { ...cfg, fastCtx: 32768 }, text: 'hi' }).numCtx, 32768);
  assert.equal(pickModel({ cfg: { model: 'qwen3:8b' }, text: 'hi' }).numCtx, undefined, 'members keep their host default');
});
