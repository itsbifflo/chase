import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReorder } from '../js/reorder.js';

for (const destination of ['search', 'viewer', 'shared', 'navigation']) {
  test(`a delayed touch hold cannot start dragging after entering ${destination}`, () => {
    const keys = ['window', 'document', 'setTimeout', 'clearTimeout', 'cancelAnimationFrame'];
    const previous = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
    const elements = new Map(), timers = new Map();
    let timerId = 0, appended = 0, navigating = false;
    globalThis.window = { addEventListener() {} };
    globalThis.document = { addEventListener() {}, body: { append() { appended++; } } };
    globalThis.setTimeout = callback => { timers.set(++timerId, callback); return timerId; };
    globalThis.clearTimeout = id => timers.delete(id);
    globalThis.cancelAnimationFrame = () => {};
    const tile = { isConnected: true };
    const app = {
      $(id) {
        if (!elements.has(id)) elements.set(id, { children: [tile], events: new Map(),
          addEventListener(type, callback) { this.events.set(type, callback); } });
        return elements.get(id);
      },
      collection: { searchQuery: '', sharedIds: null },
      viewer: { currentId: null },
      navigation: { bindSheetDismissal() {}, isNavigating: () => navigating }
    };
    try {
      const reorder = createReorder(app);
      app.$('grid').events.get('pointerdown')({ isPrimary: true, button: 0, pointerType: 'touch',
        pointerId: 1, clientX: 100, clientY: 100, target: { closest: () => tile } });
      assert.equal(reorder.dragging, true);
      if (destination === 'search') app.collection.searchQuery = 'same card';
      if (destination === 'viewer') app.viewer.currentId = 'same-card';
      if (destination === 'shared') app.collection.sharedIds = ['same-card'];
      if (destination === 'navigation') navigating = true;
      [...timers.values()][0]();
      assert.equal(reorder.dragging, false);
      assert.equal(appended, 0);
    } finally { Object.assign(globalThis, previous); }
  });
}
