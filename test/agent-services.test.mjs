import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentLaunches } from '../local-host/agent-launch.mjs';
import { sharedServiceInstructions } from '../local-host/agent-services.mjs';

test('both owner providers receive shared source discovery in new and resumed turns from another folder', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-service-guide-'));
  const cwd = join(dir, 'unrelated-project');
  await mkdir(cwd);
  const launches = createAgentLaunches({ DATA_DIR: join(dir, 'private') });
  t.after(async () => { launches.coordination.close(); await rm(dir, { recursive: true, force: true }); });
  const guide = sharedServiceInstructions();
  for (const provider of ['claude', 'codex']) {
    for (const sessionId of [undefined, 'resumed-owner-session']) {
      const launch = await launches.prepare({ provider, sessionId, prompt: 'How was my sleep?', cwd, mode: 'read-only' });
      assert.ok(launch.instructions.startsWith(guide));
      assert.equal(launch.workspace.cwd, cwd);
      assert.equal(launch.task.mode, 'read-only');
      assert.equal(launch.processEnv.DESKTOP_TASK_ID, launch.task.id);
      launches.coordination.finish(launch.task.id, 'completed', 'Synthetic launch only; no provider calls.');
    }
  }
});

test('the guide points outside arbitrary task workspaces to its installed catalog without embedding credentials', async () => {
  const guide = sharedServiceInstructions();
  const catalogPath = JSON.parse(guide.match(/shared service catalog at ("[^"]+")/)[1]);
  const catalog = await readFile(catalogPath, 'utf8');
  assert.ok(catalog.includes('sleep.stale'));
  assert.ok(catalog.includes('daily-verse-widget'));
  assert.ok(catalog.includes('alpaca status'));
  assert.ok(guide.includes('Honor each source’s own access checks'));
  assert.doesNotMatch(guide, /Bearer [A-Za-z0-9]|sk-[A-Za-z0-9]|DESKTOP_TASK_TOKEN=/);
});
