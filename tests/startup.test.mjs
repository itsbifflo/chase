import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/startup.js', import.meta.url), 'utf8');

function startup(hash = '') {
  const classes = new Set();
  const listeners = new Map();
  const cleared = [];
  let watchdog;
  let delay;
  const context = {
    URLSearchParams,
    location: { hash },
    document: { addEventListener() {}, documentElement: { classList: {
      add: value => classes.add(value),
      remove: value => classes.delete(value)
    } } },
    addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: (type, callback) => {
      if (listeners.get(type) === callback) listeners.delete(type);
    },
    setTimeout: (callback, ms) => { watchdog = callback; delay = ms; return 1; },
    clearTimeout: id => cleared.push(id)
  };
  context.window = context;
  vm.runInNewContext(source, context);
  return { classes, listeners, cleared, watchdog, delay, monitor: context.ChaseStartup };
}

test('startup recovery is armed before the module graph without requiring a body', () => {
  const page = startup();
  assert.equal(page.delay, 15000);
  assert.ok(page.classes.has('js'));
  page.listeners.get('error')({ target: { id: 'app-module' } });
  assert.ok(page.classes.has('startup-failed'));
  assert.equal(page.listeners.size, 0);
  assert.deepEqual(page.cleared, [1]);
});

test('unrelated resource errors do not replace the app with startup recovery', () => {
  const page = startup();
  page.listeners.get('error')({ target: { id: 'analytics' } });
  assert.equal(page.classes.has('startup-failed'), false);
  assert.equal(page.listeners.size, 1);
});

test('the watchdog exposes recovery when initialization stalls', () => {
  const page = startup();
  page.watchdog();
  assert.ok(page.classes.has('startup-failed'));
  assert.equal(page.listeners.size, 0);
});

test('a usable app cancels recovery and ignores late timeout or failure callbacks', () => {
  const page = startup();
  const onError = page.listeners.get('error');
  page.monitor.complete();
  page.watchdog();
  onError({ target: { id: 'app-module' } });
  page.monitor.fail();
  assert.equal(page.classes.has('startup-failed'), false);
  assert.equal(page.listeners.size, 0);
  assert.deepEqual(page.cleared, [1]);
});

test('a delayed successful startup dismisses recovery without reloading', () => {
  const page = startup();
  page.watchdog();
  page.monitor.complete();
  assert.equal(page.classes.has('startup-failed'), false);
  assert.ok(page.classes.has('js'));
  page.monitor.complete();
  assert.deepEqual(page.cleared, [1, 1]);
});

for (const hash of ['', '#', '#other', '#keep-this-context', '#shared=1', '#search']) {
  test(`non-share launch hash ${JSON.stringify(hash)} keeps normal startup chrome`, () => {
    const page = startup(hash);
    assert.ok(page.classes.has('js'));
    assert.equal(page.classes.has('startup-shared'), false);
  });
}

for (const hash of [
  '#share=v1&cards=sv03.5-176,svp-051',
  '#share=v9&cards=broken',
  '#share=v1',
  '#share=',
  '#share',
  '#extra=1&share=v1&cards=a',
  '#%73hare=v1&cards=a'
]) {
  test(`shared launch hash ${JSON.stringify(hash)} marks startup-shared until startup completes`, () => {
    const page = startup(hash);
    assert.ok(page.classes.has('js'));
    assert.ok(page.classes.has('startup-shared'));
    page.watchdog();
    assert.ok(page.classes.has('startup-failed'));
    page.monitor.complete();
    assert.equal(page.classes.has('startup-failed'), false);
    assert.equal(page.classes.has('startup-shared'), false);
    assert.ok(page.classes.has('js'));
  });
}
