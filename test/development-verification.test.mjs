import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verificationSandbox, runVerificationCommand } from '../local-host/development-verification.mjs';

test('verification grants only the worktree writable storage and never inherits service credentials', () => {
  const spec=verificationSandbox({command:['/bin/sh','check.sh'],workspace:'/tmp/fixture/worktree',nodePath:'/opt/node/bin/node'});
  assert.equal(spec.executable,'/usr/bin/bwrap');
  assert.ok(spec.args.includes('--unshare-all'));assert.ok(spec.args.includes('--clearenv'));
  const writable=spec.args.flatMap((arg,index)=>arg==='--bind'?[spec.args.slice(index+1,index+3)]:[]);
  assert.deepEqual(writable,[['/tmp/fixture/worktree','/tmp/fixture/worktree']]);
  assert.ok(spec.args.includes('--ro-bind'));
  assert.deepEqual(spec.args.slice(-3),['--','/bin/sh','check.sh']);
  assert.ok(!spec.args.includes('/home/misha'));
});

test('native verification confines writes and secrets, or fails closed when namespace policy denies it', async t => {
  const root=await mkdtemp(join(tmpdir(),'verification-confinement-')),workspace=join(root,'worktree'),outside=join(root,'outside');
  await mkdir(workspace);t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(workspace,'check.sh'),`printf inside > inside.txt\nprintf '%s' "\${ORCHESTRATION_TEST_SECRET-unset}" > secret.txt\nprintf escaped > '${outside}' 2>/dev/null || true\n`);
  process.env.ORCHESTRATION_TEST_SECRET='must-not-inherit';
  t.after(()=>delete process.env.ORCHESTRATION_TEST_SECRET);
  let denied=null;
  try{await runVerificationCommand({command:['/bin/sh','check.sh'],workspace,timeoutMs:5000,signal:new AbortController().signal});}
  catch(error){denied=error;}
  assert.equal(await stat(outside).then(()=>true).catch(()=>false),false,'the command cannot write outside its worktree');
  if(denied){
    assert.equal(denied.name,'VerificationSandboxError');
    assert.match(denied.message,/not run without confinement/);
    assert.equal(await stat(join(workspace,'inside.txt')).then(()=>true).catch(()=>false),false,'no host fallback executed the command');
    t.diagnostic('Native namespace initialization was denied; verified fail-closed behavior. Confinement success still needs a host that permits bubblewrap.');
  }else{
    assert.equal(await readFile(join(workspace,'inside.txt'),'utf8'),'inside');
    assert.equal(await readFile(join(workspace,'secret.txt'),'utf8'),'unset');
  }
});
