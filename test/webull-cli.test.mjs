import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../local-host/webull/cli.mjs';
test('Webull readiness and stop work before private keys without any broker operation',async t=>{const home=await mkdtemp(join(tmpdir(),'webull-cli-'));t.after(()=>rm(home,{recursive:true,force:true}));let calls=0;const options={home,runtimeFactory:async()=>{calls++;throw Error('Must not call broker.');}};const r=await runCli(['status'],options);assert.equal(r.keysInstalled,false);assert.equal(r.rulesApproved,false);assert.equal(r.automationEnabled,false);assert.equal(r.connection,'waiting-for-private-keys');assert.equal((await runCli(['setup'],options)).keysInChat,false);await runCli(['stop'],options);for(const suffix of['','paper'])assert.ok(JSON.parse(await readFile(join(home,'.local/state/webull-bot',suffix,'STOPPED'),'utf8')).at);assert.equal(calls,0);});
