import test from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from '../local-host/kalshi/cli.mjs';

test('Kalshi CLI only dispatches account reads in the exact selected environment', async () => {
  const calls = [], output = [];
  const connection = { status: async mode => { calls.push(['status', mode]); return { state: 'missing', mode }; }, snapshot: async mode => { calls.push(['snapshot', mode]); return { mode, state: 'connected', connected: true, checkedAt: '2026-12-13T05:00:00Z', coverage: { positions: true }, positions: [{ ticker: 'example', position_fp: '1.00' }], fills: [], settlements: [], orders: [] }; } };
  await runCli(['status'], { connection, stdout: x => output.push(x) });
  const positions = await runCli(['positions', '--mode=demo'], { connection, stdout: x => output.push(x) });
  await runCli(['history', '--mode=live'], { connection, stdout: x => output.push(x) });
  assert.deepEqual(calls, [['status', 'live'], ['snapshot', 'demo'], ['snapshot', 'live']]);
  assert.equal(positions.mode, 'demo'); assert.equal(positions.readOnly, true);
  assert.deepEqual(positions.positions, [{ ticker: 'example', position_fp: '1.00' }]);
  const count = calls.length;
  for (const args of [['trade'], ['cancel'], ['setup'], ['account', '--mode=LIVE'], ['account', '--mode=live', '--mode=demo'], ['status', '--key=secret'], ['account', 'https://evil.test']]) await assert.rejects(runCli(args, { connection, stdout: () => {} }), /All commands are read-only/);
  assert.equal(calls.length, count);
});
