import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { enableCodexSystemAccess, isDesktopServiceCgroup, parseSystemAccessArgs, reloadCodexHost, scheduleHostReload } from '../scripts/enable-codex-system-access.mjs';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'codex-access-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  return { dataDir, file: join(dataDir, 'codex-chat/access.json') };
}

test('host activation writes the private opt-in atomically before waiting for safe reload', async t => {
  const f = await fixture(t), order = [];
  const result = await enableCodexSystemAccess({ dataDir: f.dataDir,
    probe: async () => { order.push('probe'); return { stdout: 'active\n' }; },
    now: () => '2026-12-02T22:40:00.000Z',
    runReload: async () => {
      order.push('reload');
      assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')), { schema: 1, autoFullAccess: true, updatedAt: '2026-12-02T22:40:00.000Z' });
      assert.equal((await stat(f.file)).mode & 0o777, 0o600);
      assert.deepEqual(await readdir(join(f.dataDir, 'codex-chat')), ['access.json']);
    },
  });
  assert.deepEqual(order, ['probe', 'reload']); assert.equal(result.reloadCompleted, true); assert.equal(result.file, f.file);
});

test('denied service access writes nothing and never calls reload', async t => {
  const f = await fixture(t);
  await assert.rejects(enableCodexSystemAccess({ dataDir: f.dataDir, probe: async () => { throw Error('Operation not permitted'); }, runReload: async () => assert.fail('No host access') }), /no access setting was changed/);
  assert.deepEqual(await readdir(f.dataDir), []);
});

test('an inactive or unrecognized host state cannot change access', async t => {
  const f = await fixture(t);
  for (const state of ['inactive', 'failed', 'activating', '', undefined]) {
    await assert.rejects(enableCodexSystemAccess({ dataDir: f.dataDir, probe: async () => ({ stdout: state }), runReload: async () => assert.fail('Inactive host') }), /not active/);
    assert.deepEqual(await readdir(f.dataDir), []);
  }
});

test('disable replaces an existing setting privately and performs the same safe reload', async t => {
  const f = await fixture(t); await mkdir(join(f.dataDir, 'codex-chat')); await writeFile(f.file, JSON.stringify({ schema: 1, autoFullAccess: true }), { mode: 0o644 });
  let reloads = 0;
  const result = await enableCodexSystemAccess({ enabled: false, dataDir: f.dataDir, probe: async () => 'active', runReload: async () => { reloads++; } });
  assert.equal(JSON.parse(await readFile(f.file, 'utf8')).autoFullAccess, false);
  assert.equal((await stat(f.file)).mode & 0o777, 0o600); assert.equal(reloads, 1); assert.equal(result.autoFullAccess, false);
});

test('a failed reload is reported without claiming activation or erasing the saved owner choice', async t => {
  const f = await fixture(t);
  await assert.rejects(enableCodexSystemAccess({ dataDir: f.dataDir, probe: async () => 'active', runReload: async () => { throw Error('Reload failed'); } }), /Reload failed/);
  assert.equal(JSON.parse(await readFile(f.file, 'utf8')).autoFullAccess, true);
});

test('only an empty argument list and --disable are accepted', () => {
  assert.deepEqual(parseSystemAccessArgs([]), { enabled: true });
  assert.deepEqual(parseSystemAccessArgs(['--disable']), { enabled: false });
  for (const args of [['--enable'], ['--unknown'], ['--disable', '--disable'], ['--disable', 'extra']]) assert.throws(() => parseSystemAccessArgs(args), /Usage:/);
});

test('service cgroup detection matches the exact service component on cgroup v1 and v2', () => {
  for (const cgroup of [
    '0::/user.slice/user-1000.slice/user@1000.service/app.slice/bossmans-desktop-local.service\n',
    '2:cpu,cpuacct:/user.slice/bossmans-desktop-local.service/child\n1:name=systemd:/other\n',
  ]) assert.equal(isDesktopServiceCgroup(cgroup), true);
  for (const cgroup of ['', '0::/app.slice/terminal.scope', '0::/bossmans-desktop-local.service-other', '0::/other-bossmans-desktop-local.service']) {
    assert.equal(isDesktopServiceCgroup(cgroup), false);
  }
});

test('a Desktop terminal schedules independent reload and returns without waiting on its own terminal', async t => {
  const f = await fixture(t), order = [];
  const result = await enableCodexSystemAccess({ dataDir: f.dataDir,
    probe: async () => 'active',
    runReload: () => reloadCodexHost({
      readCgroup: async () => '0::/user.slice/bossmans-desktop-local.service',
      runReload: () => assert.fail('Must not synchronously wait for the current Desktop terminal'),
      scheduleReload: async () => {
        order.push('scheduled');
        assert.equal(JSON.parse(await readFile(f.file, 'utf8')).autoFullAccess, true);
        return { unit: 'test-reload-unit' };
      },
    }),
  });
  assert.deepEqual(order, ['scheduled']);
  assert.equal(result.reloadCompleted, false);
  assert.equal(result.reloadScheduled, true);
  assert.equal(result.reloadUnit, 'test-reload-unit');
});

test('a native terminal retains synchronous idle-safe reload', async () => {
  let reloads = 0;
  const result = await reloadCodexHost({
    readCgroup: async () => '0::/user.slice/app.slice/native-terminal.scope',
    runReload: async () => { reloads++; },
    scheduleReload: () => assert.fail('Native terminal should retain synchronous reload'),
  });
  assert.equal(reloads, 1);
  assert.deepEqual(result, { reloadCompleted: true, reloadScheduled: false });
});

test('the independent scheduler starts a user service with argument boundaries and no completion wait', async () => {
  let invocation;
  const result = await scheduleHostReload({ execCommand: async (...args) => { invocation = args; } });
  const [command, args, options] = invocation;
  assert.equal(command, 'systemd-run');
  assert.ok(args.includes('--user'));
  assert.ok(args.includes('--collect'));
  assert.ok(args.includes('--property=Type=exec'));
  assert.ok(args.includes(`--unit=${result.unit}`));
  assert.ok(args.some(arg => arg.startsWith('--setenv=DESKTOP_URL=')));
  assert.ok(args.some(arg => arg.startsWith('--working-directory=')));
  assert.equal(args.includes('--wait'), false);
  assert.equal(args.includes('--scope'), false);
  assert.equal(args.at(-2), process.execPath);
  assert.match(args.at(-1), /\/scripts\/safe-reload\.mjs$/);
  assert.equal(options.timeout, 5000);
  assert.equal(options.shell, undefined);
});

test('a failed systemd launch reports the saved setting without claiming a completed reload', async () => {
  await assert.rejects(scheduleHostReload({ execCommand: async () => { throw Error('Service denied'); } }), /setting was saved.*could not be scheduled/);
});

test('failed scheduling does not fall back to circular synchronous reload', async t => {
  const f = await fixture(t);
  await assert.rejects(enableCodexSystemAccess({ dataDir: f.dataDir,
    probe: async () => 'active',
    runReload: () => reloadCodexHost({
      readCgroup: async () => '0::/bossmans-desktop-local.service',
      runReload: () => assert.fail('Must not fall back to synchronous self-wait'),
      scheduleReload: async () => { throw Error('Scheduling failed'); },
    }),
  }), /Scheduling failed/);
  assert.equal(JSON.parse(await readFile(f.file, 'utf8')).autoFullAccess, true);
});

test('an unknown cgroup cannot accidentally start an in-service synchronous reload', async () => {
  await assert.rejects(reloadCodexHost({
    readCgroup: async () => { throw Error('Unavailable'); },
    runReload: () => assert.fail('Unknown reload context'),
    scheduleReload: () => assert.fail('Unknown reload context'),
  }), /reload context could not be checked/);
});
