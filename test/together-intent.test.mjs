import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHandoffIntent } from '../local-host/together-intent.mjs';

test('explicit owner imperatives hand the current plan to Development', () => {
  for (const prompt of [
    'Send to Development', 'send this plan to dev', 'Send the shared plan to the development queue.',
    'Please submit the open tasks to Development', 'Queue this work to dev now!',
    'hand off to development', 'hand this plan off to development', 'Handoff the plan to dev',
    'Send it to Development for execution', 'send the current plan to dev to implement',
  ]) assert.deepEqual(parseHandoffIntent(prompt), { agent: null }, prompt);
});

test('an explicit named handoff preserves the requested provider', () => {
  for (const [prompt, agent] of [
    ['Send the need for update to codex', 'codex'],
    ['Hand off to Codex', 'codex'], ['Hand off to Claude', 'claude'],
    ['Please send this plan to @Codex.', 'codex'],
    ['send the update request to Claude for execution', 'claude'],
    ['hand it off to Codex now', 'codex'], ['submit the tasks to claude please', 'claude'],
    ['Send this to Codex', 'codex'], ['send the fix to codex', 'codex'],
  ]) assert.deepEqual(parseHandoffIntent(prompt), { agent }, prompt);
});

test('questions, negation, examples and conditions do not authorize execution', () => {
  for (const prompt of [
    '', '   ', null, {}, 'Can you send this to Codex?', 'Could you send the plan to Development',
    'Should we hand off to Codex?', 'Send to Development?', 'Do not send to Development',
    "Don't send the plan to codex", 'Never send to Development', 'Please do not send it to Codex',
    'If ready, send the plan to dev', 'When ready send it to Codex', 'Send it to Codex if ready',
    'We should send the plan to dev', 'I might send it to Codex', 'I will send it to Codex',
    'Discuss sending this to Codex', 'Explain how to send to Development',
    'Update the plan for Codex', 'Edit the Codex brief', 'Prepare a handoff to Codex',
    'Tell Codex what to fix', 'Send the message to Claude', 'Send a question to Codex',
    'Send this plan to Codex, but do not start work', 'Send to Development. Wait for approval.',
    'Send to Development\nDo not start yet.', 'Send to\nDevelopment',
    '"Send to Development"', "'Send to Development'", '`Send to Development`',
    '> Send to Development', 'Example: Send to Development', 'Say: send to Development',
    'Send to Development and deploy it', 'Send the plan to Codex or Claude',
    'Send the plan to Codex tomorrow', 'Send this plan to dev after we finish discussing',
    '@codex review the plan', 'Another round',
  ]) assert.equal(parseHandoffIntent(prompt), null, String(prompt));
});

test('only the explicit full-loop action authorizes integration and push',()=>{
 assert.deepEqual(parseHandoffIntent('Send, integrate and push'),{agent:null,release:{integrate:true,push:true}});
 for(const text of ['Can you send, integrate and push?','Do not send, integrate and push','Send, integrate and push if ready','"Send, integrate and push"'])assert.equal(parseHandoffIntent(text),null);
 assert.deepEqual(parseHandoffIntent('Send to Development'),{agent:null});
});
