import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { saveSetup, loadSetup, listSetups } from '../local-host/kalshi/rulesets.mjs';
test('setups snapshot rules + plan and load back, keeping the target approval and mode', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-')), file = path.join(dir, 's.json');
  const a = path.join(dir, 'a'), b = path.join(dir, 'b'), kb = (h) => path.join(h, '.local/share/kalshi-bot');
  for (const h of [a, b]) fs.mkdirSync(kb(h), { recursive: true });
  fs.writeFileSync(path.join(kb(a), 'rules.json'), JSON.stringify({ approved: true, mode: 'live', maxDayUSD: 25, splits: [{ name: 'x', pct: 50 }] }));
  fs.writeFileSync(path.join(kb(a), 'hunt-plan.json'), JSON.stringify({ mode: 'rule', minPrice: 0.6 }));
  fs.writeFileSync(path.join(kb(b), 'rules.json'), JSON.stringify({ approved: false, mode: 'demo', maxDayUSD: 99 }));
  saveSetup({ name: 'worked low risk', by: 'owner', from: 'a', home: a }, { file });
  assert.equal(listSetups({ file })[0].name, 'worked low risk');
  loadSetup({ name: 'Worked Low Risk', home: b }, { file });
  const r = JSON.parse(fs.readFileSync(path.join(kb(b), 'rules.json'), 'utf8'));
  assert.deepEqual([r.maxDayUSD, r.approved, r.mode, r.splits.length], [25, false, 'demo', 1]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(kb(b), 'hunt-plan.json'), 'utf8')).minPrice, 0.6);
  assert.throws(() => loadSetup({ name: 'nope', home: b }, { file }), /No setup/);
});
