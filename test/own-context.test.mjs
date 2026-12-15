import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseClaude, parseCodex, redact, syncOwnerContext } from '../scripts/own-context.mjs';

test('redacts likely secrets, keeps ordinary text', () => {
  assert.equal(redact('key sk-ant-abcdefghijklmnop123 ok'), 'key [redacted] ok');
  assert.match(redact('api_key=ABCDEFGHIJKLMNOP1234'), /api_key=\[redacted\]/);
  assert.equal(redact('BTC at 47,779 with 6 min left'), 'BTC at 47,779 with 6 min left');
});

test('Claude and Codex sessions become plain owner/assistant turns; tool traffic and system blocks are dropped', () => {
  const c = parseClaude([
    JSON.stringify({ type: 'user', sessionId: 's1', cwd: '/h', timestamp: 't1', message: { content: 'Hello <system-reminder>x</system-reminder>' } }),
    JSON.stringify({ type: 'assistant', sessionId: 's1', timestamp: 't2', message: { content: [{ type: 'text', text: 'Hi' }, { type: 'tool_use', name: 'Bash' }] } }),
    JSON.stringify({ type: 'user', sessionId: 's1', timestamp: 't3', message: { content: [{ type: 'tool_result', content: 'secret output' }] } }),
  ]);
  assert.deepEqual(c.turns.map(t => [t.role, t.text]), [['user', 'Hello'], ['assistant', 'Hi']]);
  const x = parseCodex([
    JSON.stringify({ type: 'session_meta', payload: { id: 'c1', cwd: '/h' } }),
    JSON.stringify({ type: 'response_item', timestamp: 't1', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'rules' }] } }),
    JSON.stringify({ type: 'response_item', timestamp: 't2', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix it' }] } }),
    JSON.stringify({ type: 'response_item', timestamp: 't3', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }] } }),
  ]);
  assert.deepEqual(x.turns.map(t => t.text), ['Fix it', 'Done']);
});

test('sync writes a private owner context folder and skips unchanged sources', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-')), out = path.join(home, 'out');
  const proj = path.join(home, '.claude/projects/p'); fs.mkdirSync(path.join(proj, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(proj, 's1.jsonl'), JSON.stringify({ type: 'user', sessionId: 's1', timestamp: '2026-12-15T01:00:00Z', message: { content: 'Plan my week' } }) + '\n');
  fs.writeFileSync(path.join(proj, 'memory/budget.md'), '---\nname: budget\n---\nWeekly limit $125.');
  const a = syncOwnerContext({ home, out }); assert.equal(a.sessions, 1); assert.equal(a.changed, 1); assert.equal(a.memory, 1);
  const ctx = fs.readFileSync(path.join(out, 'OWNER_CONTEXT.md'), 'utf8'); assert.match(ctx, /Weekly limit \$125/); assert.match(ctx, /Plan my week/);
  assert.equal(fs.statSync(path.join(out, 'OWNER_CONTEXT.md')).mode & 0o777, 0o600);
  assert.equal(syncOwnerContext({ home, out }).changed, 0);
});
