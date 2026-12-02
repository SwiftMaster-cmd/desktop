import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tasksFromPlan, promoteRoom } from '../local-host/together-promote.mjs';
import { DevelopmentEngine } from '../local-host/development-engine.mjs';

const PLAN = `# Plan\n\n## Goal\nTrack AI usage.\n\n## Tasks\n- [x] [Claude] T1: Done already. Verify: tests.\n- [ ] [Claude] T2: Build the ledger in \`resources.mjs\`. Verify: replay does not double count.\n- [ ] **[Codex]** T3: Read quotas without a model turn.\n  continued detail line.\n`;

test('open plan tasks become drafts with acceptance from "Verify:", done tasks are skipped', () => {
  const t = tasksFromPlan(PLAN);
  assert.deepEqual(t.map((x) => x.title), ['T2 · Build the ledger in `resources.mjs`.', 'T3 · Read quotas without a model turn.']);
  assert.equal(t[0].verify, 'replay does not double count.');
  assert.match(t[1].description, /continued detail line/);
});

test('promoting a room proposes objectives once (idempotent), linked to the room, without approving anything', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'promote-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const planDir = join(dir, 'plan'); await mkdir(planDir); await writeFile(join(planDir, 'PLAN.md'), PLAN);
  const engine = new DevelopmentEngine({ DATA_DIR: join(dir, 'data') }); t.after(() => engine.close?.());
  await engine.recover?.();
  const room = { id: '3f0c2a52-1111-4222-8333-444455556666', title: 'Resource plan', planDir };
  const first = await promoteRoom({ room, engine, repoPath: dir });
  assert.equal(first.created, 2);
  const again = await promoteRoom({ room, engine, repoPath: dir });
  assert.equal(again.created, 0); assert.equal(again.skipped, 2);
  const s = engine.snapshot().state;
  assert.equal(s.visions.length, 1); assert.equal(s.projects.length, 1);
  assert.ok(s.objectives.every((o) => o.status === 'proposed' && !o.approval && o.sourceRoomId === room.id && o.acceptanceCriteria.length === 1));
  await assert.rejects(promoteRoom({ room: { ...room, planDir: null }, engine, repoPath: dir }), /no shared plan/);
});

test('only explicit typed Verify checks become executable acceptance, and changed research creates a new proposal', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'promote-checks-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const planDir=join(dir,'plan');await mkdir(planDir);
  const md='## Goal\nTyped acceptance\n## Tasks\n- [ ] T1: Add a tracked feature. Verify: file feature.txt\n- [ ] T2: Run checks. Verify: command ["npm","test"]\n- [ ] T3: Check appearance. Verify: owner confirms the visual.\n';
  await writeFile(join(planDir,'PLAN.md'),md);const engine=new DevelopmentEngine({DATA_DIR:join(dir,'data')});t.after(()=>{engine.close();engine.db.close();engine.coordination.close();});
  const room={id:'3f0c2a52-1111-4222-8333-444455556666',title:'Typed checks',planDir};
  const first=await promoteRoom({room,engine,repoPath:dir});assert.equal(first.created,3);
  assert.deepEqual(engine.read().objectives.map(o=>o.acceptanceCriteria[0].kind),['file','command','manual']);
  assert.deepEqual(engine.read().objectives[1].acceptanceCriteria[0].command,['npm','test']);
  await writeFile(join(planDir,'PLAN.md'),md.replace('Typed acceptance','Changed goal'));
  assert.equal((await promoteRoom({room,engine,repoPath:dir})).created,3,'changed research cannot inherit old approval');
});
