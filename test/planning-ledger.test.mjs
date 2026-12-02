import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, utimes, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordOf, appendLedger, ledgerSummary } from '../local-host/planning-ledger.mjs';

test('the research ledger merges repeat lookups across both AIs, skips plan edits, and flags files changed since read', async t => {
  const d = await mkdtemp(join(tmpdir(), 'ledger-')), f = join(d, 'code.mjs'); t.after(() => rm(d, { recursive: true, force: true }));
  await writeFile(f, 'x');
  await appendLedger(d, [recordOf('claude', 'Read', { file_path: f }), recordOf('claude', 'Edit', { file_path: join(d, 'PLAN.md') }), recordOf('codex', 'mcp', { server: 'desktop', tool: 'list_notes', arguments: { limit: 5 } })]);
  await appendLedger(d, [recordOf('codex', 'Read', { file_path: f })]);
  const rows = JSON.parse(await readFile(join(d, 'research.json'), 'utf8'));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.find((r) => r.kind === 'file') && { by: rows.find((r) => r.kind === 'file').by, count: rows.find((r) => r.kind === 'file').count }, { by: 'both', count: 2 });
  assert.ok(!(await ledgerSummary(d)).includes('CHANGED since read'));
  await utimes(f, new Date(), new Date(Date.now() + 5000));
  assert.match(await ledgerSummary(d), /CHANGED since read/);
  assert.match(await readFile(join(d, 'RESEARCH.md'), 'utf8'), /desktop: list_notes \(limit=5\)/);
});
