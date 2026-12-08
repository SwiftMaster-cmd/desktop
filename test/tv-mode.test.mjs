import test from 'node:test';
import assert from 'node:assert/strict';
import { pickSession, tvWanted } from '../public/tv-mode.mjs';

test('TV mode turns on above 1080p width unless switched off; ?tv=1 forces it', () => {
  assert.equal(tvWanted(null, 2560), true);
  assert.equal(tvWanted(null, 1920), false);
  assert.equal(tvWanted('off', 2560), false);
  assert.equal(tvWanted('on', 1280), true);
});
test('the TV follows the chat that is replying, else the newest; never external sessions', () => {
  const s = [
    { id: 'ext', updatedAt: '2026-12-08T23:12:00Z', external: true },
    { id: 'old', updatedAt: '2026-12-08T20:00:00Z' },
    { id: 'new', updatedAt: '2026-12-08T22:00:00Z' },
  ];
  assert.equal(pickSession(s), 'new');
  assert.equal(pickSession([...s, { id: 'live', updatedAt: '2026-12-08T10:00:00Z', running: true }]), 'live');
  assert.equal(pickSession([]), null);
});
test('a role picked in the chat beats screen width', () => {
  assert.equal(tvWanted(null, 1366, 'tv'), true);
  assert.equal(tvWanted(null, 2560, 'laptop'), false);
  assert.equal(tvWanted('off', 2560, 'tv'), false);
});
