import test from 'node:test';
import assert from 'node:assert/strict';
import { createParallelChatRouter } from '../public/claude-terminal.mjs';

function fixture() {
  const created = [], requests = [], remembered = [];
  const router = createParallelChatRouter({
    remember(provider, id) { remembered.push([provider, id]); },
    mount(context) {
      const state = { provider: context.provider, id: context.sessionId, messages: [], draft: '', running: false, visible: false, locked: false };
      const ui = {
        state, context,
        show(tab) { state.visible = true; state.tab = tab; },
        hide() { state.visible = false; },
        isWorking() { return state.running; },
        hasPendingInput() { return !!(state.draft || state.attachments); },
        lock() { state.locked = true; state.visible = false; state.messages = []; state.draft = ''; },
        start(id) {
          state.running = true;
          requests.push({ provider: state.provider, path: state.provider === 'codex' ? '/local/codexchat' : '/local/claude', id });
          return {
            initialized(sessionId) { state.id = sessionId; context.onIdentity(sessionId); },
            chunk(text) { if (!state.locked) state.messages.push(text); },
            complete() { state.running = false; },
          };
        },
        stop() { requests.push({ provider: state.provider, path: state.provider === 'codex' ? '/local/codexchat/stop' : '/local/claude/stop', sessionId: state.id }); state.running = false; },
      };
      created.push(ui); return ui;
    },
  });
  return { router, created, requests, remembered };
}

test('switching providers preserves independent live streams, drafts and correctly scoped Stop', async () => {
  const { router, requests, remembered } = fixture(); router.setVisible(true);
  const claude = router.select('claude'); claude.state.draft = 'Claude draft';
  const claudeStream = claude.start('run-claude');
  const codex = router.select('codex'); codex.state.draft = 'Codex draft';
  const codexStream = codex.start('run-codex');
  await Promise.all([
    Promise.resolve().then(() => { claudeStream.initialized('claude-session'); claudeStream.chunk('Claude result'); }),
    Promise.resolve().then(() => { codexStream.initialized('codex-session'); codexStream.chunk('Codex result'); }),
  ]);
  assert.equal(claude.state.visible, false); assert.equal(codex.state.visible, true);
  assert.deepEqual(claude.state.messages, ['Claude result']); assert.deepEqual(codex.state.messages, ['Codex result']);
  assert.deepEqual(remembered, [['claude', 'claude-session'], ['codex', 'codex-session']]);
  assert.equal(router.select('claude'), claude); assert.equal(claude.state.draft, 'Claude draft');
  claude.stop(); assert.equal(codex.state.running, true);
  assert.deepEqual(requests.at(-1), { provider: 'claude', path: '/local/claude/stop', sessionId: 'claude-session' });
  assert.equal(router.isWorking(), true); codexStream.complete(); assert.equal(router.isWorking(), false);
});

test('new conversations can run alongside older conversations and reopening returns the original controller', () => {
  const { router, created } = fixture(); router.setVisible(true);
  const first = router.select('codex'), firstStream = first.start('first-run');
  firstStream.initialized('first-session');
  const second = first.context.onNew();
  assert.notEqual(first, second); second.state.draft = 'Second draft';
  const secondStream = second.start('second-run'); secondStream.initialized('second-session');
  firstStream.chunk('Older background answer'); secondStream.chunk('New answer');
  assert.equal(first.state.running, true); assert.equal(second.state.running, true);
  assert.deepEqual(second.state.messages, ['New answer']); assert.equal(created.length, 2);
  assert.equal(second.context.onSession('first-session'), first);
  assert.equal(first.state.visible, true); assert.equal(second.state.visible, false);
  assert.deepEqual(first.state.messages, ['Older background answer']);
  assert.equal(router.size, 2);
});

test('hiding the entire chat does not stop or resubmit background work; lock discards old UI updates', () => {
  const { router, requests } = fixture(); router.setVisible(true);
  const old = router.select('claude'), stream = old.start('one-run'); stream.initialized('old-session');
  router.setVisible(false); stream.chunk('Background result');
  assert.equal(old.state.running, true); assert.equal(old.state.visible, false); assert.equal(requests.length, 1);
  router.setVisible(true); assert.equal(old.state.visible, true); assert.equal(requests.length, 1);
  router.lock(); stream.chunk('Private late result');
  assert.deepEqual(old.state.messages, []); assert.equal(router.size, 0); assert.equal(router.current, null);
  const next = router.select('claude'); assert.notEqual(next, old); assert.deepEqual(next.state.messages, []);
});

test('opening a saved conversation uses one provider-specific controller and rejects unknown providers', () => {
  const { router, created } = fixture();
  const claude = router.select('claude', { sessionId: 'saved' });
  const antigravity = router.select('antigravity', { sessionId: 'saved' });
  const codex = router.select('codex', { sessionId: 'saved' });
  assert.notEqual(claude, codex);
  assert.notEqual(claude, antigravity);
  assert.notEqual(antigravity, codex);
  assert.equal(router.select('claude', { sessionId: 'saved' }), claude);
  assert.equal(router.select('antigravity', { sessionId: 'saved' }), antigravity);
  assert.equal(created.length, 3);
  assert.throws(() => router.select('other'), /Unknown chat provider/);
});

test('automatic refresh detects unsent text and attachments in hidden conversations across providers',()=>{
  const {router}=fixture();router.setVisible(true);const claude=router.select('claude');claude.state.draft='Unsent';
  const codex=router.select('codex');assert.equal(claude.state.visible,false);assert.equal(router.hasPendingInput(),true);assert.equal(codex.context.hasAnyPendingInput(),true);
  claude.state.draft='';claude.state.attachments=1;assert.equal(router.hasPendingInput(),true);claude.state.attachments=0;assert.equal(router.hasPendingInput(),false);
});
