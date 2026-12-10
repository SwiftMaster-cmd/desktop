import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { kitMain } from '../public/ct-kit.mjs';

// Run the real render lifecycle without stubbing the rest of the kit's UI.
const source = kitMain.toString();
const lifecycle = source.slice(source.indexOf('const ID = window.__VIEW_ID;'), source.indexOf('document.addEventListener("click",'));

function fixture({ visible = true, width = 390, children = ['DIV'] } = {}) {
  const events = new Map(), timers = [], messages = [];
  const state = { visible, width };
  const child = (tagName) => ({ tagName, getBoundingClientRect: () => ({ height: state.visible ? 100 : 0 }) });
  const body = {
    children: children.map(child),
    getClientRects: () => state.visible ? [{}] : [],
    getBoundingClientRect: () => ({ width: state.visible ? state.width : 0, height: state.visible ? 104 : 0 }),
  };
  const context = vm.createContext({
    window: { __VIEW_ID: 'view-test' }, document: { body },
    parent: { postMessage: (message) => messages.push(JSON.parse(JSON.stringify(message))) },
    performance: { now: () => 123.4 },
    addEventListener: (name, callback) => {
      const list = events.get(name) ?? []; list.push(callback); events.set(name, list);
    },
    setTimeout: (callback) => timers.push(callback),
  });
  vm.runInContext(`${lifecycle}\nglobalThis.renderLifecycle = { check: uxRender, use: name => uxUsed.add(name) };`, context);
  const emit = (name, value = {}) => { for (const callback of events.get(name) ?? []) callback(value); };
  return {
    state, body, messages, child, emit,
    check: () => context.renderLifecycle.check(),
    use: (name) => context.renderLifecycle.use(name),
    flush: () => { while (timers.length) timers.shift()(); },
    renders: () => messages.filter((message) => message.ux[0] === 'render').map((message) => message.ux),
  };
}

test('a hidden exchange waits for measurable layout and reports its rendered pieces once when revealed', () => {
  const f = fixture({ visible: false });
  f.use('title'); f.use('board'); f.emit('load'); f.flush();
  assert.deepEqual(f.messages, []);
  f.check(); assert.deepEqual(f.renders(), []);
  f.state.visible = true; f.check();
  assert.deepEqual(f.renders(), [['render', 1, 123, 0, 'title', 'board']]);
  f.state.visible = false; f.check();
  f.state.visible = true; f.check(); f.emit('load'); f.flush();
  assert.equal(f.renders().length, 1, 'folding and reopening the exchange must not duplicate its render');
});

test('a zero-width iframe waits for usable layout even when its body has client rects', () => {
  const f = fixture({ width: 0 }); f.emit('load'); f.flush();
  assert.deepEqual(f.renders(), []);
  f.state.width = 900; f.check();
  assert.equal(f.renders()[0][1], 1);
});

test('layout before load does not commit an empty render while the reply is still loading', () => {
  const f = fixture({ children: ['SCRIPT', 'STYLE', 'TEMPLATE'] });
  f.check(); assert.deepEqual(f.renders(), []);
  f.body.children.push(f.child('DIV')); f.use('stats'); f.emit('load'); f.flush();
  assert.deepEqual(f.renders(), [['render', 1, 123, 0, 'stats']]);
});

test('an actual script error remains a failed render even when its error card has visible height', () => {
  const f = fixture({ children: ['SCRIPT'] });
  f.emit('error', { error: new TypeError('private reply text') });
  f.body.children.push(f.child('DIV')); // The real kit appends its visible View error card.
  f.emit('load'); f.flush();
  assert.equal(f.renders()[0][1], 0);
  assert.equal(f.renders()[0][3], 1);
  assert.equal(f.messages[0].ux[0], 'err');
  assert.equal(f.messages[0].ux[1], 'TypeError');
  assert.doesNotMatch(JSON.stringify(f.messages), /private reply text/);
});

test('a measurable empty view still reports failure instead of waiting indefinitely', () => {
  const f = fixture({ children: ['SCRIPT', 'STYLE', 'TEMPLATE'] }); f.emit('load'); f.flush();
  assert.deepEqual(f.renders(), [['render', 0, 123, 0]]);
  f.check(); assert.equal(f.renders().length, 1);
});
