import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChaseDB } from '../js/db.js';
import { createReorder, groupSlotRows, targetSlot } from '../js/reorder.js';

function gridSlots(count, cols = 5, width = 200, height = 275, gap = 16, padX = 16, padY = 16) {
  return Array.from({ length: count }, (_, index) => ({
    left: padX + (index % cols) * (width + gap),
    top: padY + Math.floor(index / cols) * (height + gap),
    width, height
  }));
}

test('targetSlot maps partial-row empty space, margins, and row gaps without bouncing', () => {
  const slots = gridSlots(8);
  // Empty columns to the right of the last card on Row 1 map to the last slot.
  assert.equal(targetSlot(slots, 760, 440), 7);
  assert.equal(targetSlot(slots, 1050, 440), 7);
  // Points above Row 0 keep their column instead of snapping left to slot 0.
  assert.equal(targetSlot(slots, 332, 4), 1);
  assert.equal(targetSlot(slots, 548, -20), 2);
  // Points in the vertical gap between Row 0 (bottom 291) and Row 1 (top 307) select the closer row.
  assert.equal(targetSlot(slots, 332, 295), 1);
  assert.equal(targetSlot(slots, 332, 303), 6);
  // A 1px height difference within a row must not skew column selection.
  const subpixel = slots.map((slot, index) => index === 0 ? { ...slot, height: slot.height + 1 } : slot);
  assert.equal(targetSlot(subpixel, 548, 294), 2);
  const rows = groupSlotRows(slots);
  assert.deepEqual(rows.map(row => row.slots), [[0, 1, 2, 3, 4], [5, 6, 7]]);
  assert.equal(targetSlot(slots, 1050, 440, rows), 7);
  assert.equal(targetSlot(slots, 332, 4, rows), 1);
});

test('releasing a drag after the placeholder settles in partial-row empty space keeps the new slot', async () => {
  const keys = ['window', 'document', 'setTimeout', 'clearTimeout', 'requestAnimationFrame',
    'cancelAnimationFrame', 'getComputedStyle', 'DOMMatrixReadOnly'];
  const previous = Object.fromEntries(keys.map(key => [key, globalThis[key]]));
  const previousReorder = ChaseDB.reorder;
  const docEvents = new Map(), gridEvents = new Map(), frames = new Map();
  let frameId = 0, animateCalls = 0;
  const slots = gridSlots(8);
  const tiles = slots.map((_, index) => ({
    dataset: { id: `en:c-${index}` }, isConnected: true, childNodes: [],
    classes: new Set(),
    classList: {
      add(name) { this.classes.add(name); },
      remove(name) { this.classes.delete(name); },
      contains(name) { return this.classes.has(name); }
    },
    closest(selector) { return selector === '.card-tile' ? this : null; },
    getBoundingClientRect() { const s = slots[grid.children.indexOf(this)]; return { ...s, right: s.left + s.width, bottom: s.top + s.height }; },
    get offsetLeft() { return slots[grid.children.indexOf(this)].left; },
    get offsetTop() { return slots[grid.children.indexOf(this)].top; },
    get offsetWidth() { return slots[grid.children.indexOf(this)].width; },
    get offsetHeight() { return slots[grid.children.indexOf(this)].height; },
    get nextElementSibling() { const i = grid.children.indexOf(this); return i >= 0 ? grid.children[i + 1] ?? null : null; },
    focus() { globalThis.document.activeElement = this; },
    getAnimations() { return []; },
    animate() { animateCalls++; return { cancel() {}, finished: Promise.resolve() }; }
  }));
  for (const tile of tiles) tile.classList.classes = tile.classes;
  let captured = null;
  const grid = {
    children: [...tiles],
    get firstElementChild() { return this.children[0] ?? null; },
    contains(node) { return node === this || this.children.includes(node); },
    addEventListener(type, callback) { gridEvents.set(type, callback); },
    setPointerCapture(id) { captured = id; },
    hasPointerCapture(id) { return captured === id; },
    releasePointerCapture(id) { if (captured === id) captured = null; },
    insertBefore(node, reference) {
      this.children = this.children.filter(child => child !== node);
      const index = reference ? this.children.indexOf(reference) : this.children.length;
      this.children.splice(index < 0 ? this.children.length : index, 0, node);
    },
    append(node) { this.insertBefore(node, null); }
  };
  const content = {
    scrollTop: 0,
    scrollBy() {},
    getBoundingClientRect() { return { left: 0, top: 0, bottom: 900 }; }
  };
  const bodyClasses = new Set();
  globalThis.window = { addEventListener() {} };
  globalThis.document = {
    addEventListener(type, callback) { docEvents.set(type, callback); },
    body: {
      classList: { add: name => bodyClasses.add(name), remove: name => bodyClasses.delete(name) },
      append() {}
    },
    createElement() {
      return { style: { setProperty() {} }, setAttribute() {}, append() {}, remove() {} };
    }
  };
  globalThis.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  globalThis.getComputedStyle = () => ({ transform: 'none' });
  globalThis.DOMMatrixReadOnly = class { constructor() { this.m41 = 0; this.m42 = 0; } };
  const commits = [];
  ChaseDB.reorder = async (id, destination, after) => { commits.push({ id, destination, after }); return { items: [] }; };
  const elements = new Map([['grid', grid], ['content', content]]);
  const app = {
    $(id) {
      if (!elements.has(id)) elements.set(id, { addEventListener() {} });
      return elements.get(id);
    },
    collection: { searchQuery: '', sharedIds: null, starredOnly: false, selectedTag: null },
    viewer: { currentId: null },
    navigation: { bindSheetDismissal() {}, isNavigating: () => false },
    prefersReducedMotion: () => true,
    animationTiming: () => ({ duration: 0, easing: 'linear' }),
    run: work => work(),
    changed() {}
  };
  try {
    createReorder(app);
    const startX = slots[4].left + 100, startY = slots[4].top + 137;
    const dropX = 760, dropY = 440;
    gridEvents.get('pointerdown')({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 1,
      clientX: startX, clientY: startY, target: tiles[4] });
    docEvents.get('pointermove')({ pointerId: 1, pointerType: 'mouse', buttons: 1, clientX: dropX, clientY: dropY, cancelable: false });
    const [firstFrame] = frames.values();
    frames.clear();
    firstFrame();
    assert.equal(grid.children.indexOf(tiles[4]), 7, 'Placeholder settles in the last slot before release');
    docEvents.get('pointerup')({ pointerId: 1, clientX: dropX, clientY: dropY });
    assert.equal(grid.children.indexOf(tiles[4]), 7, 'Releasing at the same coordinates keeps the last slot');
    assert.deepEqual(commits, [{ id: 'en:c-4', destination: 'en:c-7', after: true }]);

    commits.length = 0;
    const leftGrabX = slots[0].left + 20, leftGrabY = slots[0].top + 137;
    const centerOverSlot1X = slots[1].left + 20, centerOverSlot1Y = slots[1].top + 137;
    gridEvents.get('pointerdown')({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 2,
      clientX: leftGrabX, clientY: leftGrabY, target: tiles[0] });
    docEvents.get('pointermove')({ pointerId: 2, pointerType: 'mouse', buttons: 1,
      clientX: centerOverSlot1X, clientY: centerOverSlot1Y, cancelable: false });
    const [secondFrame] = frames.values();
    frames.clear();
    secondFrame();
    assert.equal(grid.children.indexOf(tiles[0]), 1, 'Card center moves the placeholder even when grabbed near its left edge');
    docEvents.get('pointerup')({ pointerId: 2, clientX: centerOverSlot1X, clientY: centerOverSlot1Y });
    assert.equal(grid.children.indexOf(tiles[0]), 1);
    assert.deepEqual(commits, [{ id: 'en:c-0', destination: 'en:c-1', after: true }]);

    // Desktop Chrome can fire lostpointercapture (buttons: 0) before pointermove or pointerup.
    // Deferring the fallback lets the trailing release event supply updated slot coordinates.
    commits.length = 0;
    const beforeChromeDrop = grid.children.map(tile => tile.dataset.id);
    const tile0 = grid.children[0], slot3Tile = grid.children[3];
    const fromX = slots[0].left + 100, fromY = slots[0].top + 137;
    const midX = slots[2].left + 100, midY = slots[2].top + 137;
    const finalX = slots[3].left + 100, finalY = slots[3].top + 137;
    gridEvents.get('pointerdown')({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 3,
      clientX: fromX, clientY: fromY, target: tile0 });
    docEvents.get('pointermove')({ pointerId: 3, pointerType: 'mouse', buttons: 1,
      clientX: midX, clientY: midY, cancelable: false });
    const [thirdFrame] = frames.values();
    frames.clear();
    thirdFrame();
    assert.equal(grid.children.indexOf(tile0), 2);
    captured = null;
    gridEvents.get('lostpointercapture')({ target: grid, pointerId: 3, pointerType: 'mouse', buttons: 0, clientX: 0, clientY: 0 });
    assert.equal(frames.size, 1, 'Fallback commit waits one frame for trailing release coordinates');
    docEvents.get('pointermove')({ pointerId: 3, pointerType: 'mouse', buttons: 0, clientX: finalX, clientY: finalY, cancelable: false });
    docEvents.get('pointerup')({ pointerId: 3, clientX: finalX, clientY: finalY });
    assert.equal(bodyClasses.has('is-dragging'), false);
    assert.equal(frames.size, 0, 'Trailing release disarms the deferred fallback frame');
    assert.equal(grid.children.indexOf(tile0), 3, 'Crossing a slot boundary on premature capture release keeps the final slot');
    assert.deepEqual(commits, [{ id: tile0.dataset.id, destination: slot3Tile.dataset.id, after: true }]);
    assert.notDeepEqual(grid.children.map(tile => tile.dataset.id), beforeChromeDrop);

    // If neither pointermove nor pointerup arrives after lostpointercapture (buttons: 0),
    // the deferred frame commits the drag at the last slot.
    commits.length = 0;
    const swallowedTile = grid.children[0], swallowedDest = grid.children[1];
    gridEvents.get('pointerdown')({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 7,
      clientX: slots[0].left + 100, clientY: slots[0].top + 137, target: swallowedTile });
    docEvents.get('pointermove')({ pointerId: 7, pointerType: 'mouse', buttons: 1,
      clientX: slots[1].left + 100, clientY: slots[1].top + 137, cancelable: false });
    const [swallowedDragFrame] = frames.values();
    frames.clear();
    swallowedDragFrame();
    captured = null;
    gridEvents.get('lostpointercapture')({ target: grid, pointerId: 7, pointerType: 'mouse', buttons: 0, clientX: 0, clientY: 0 });
    assert.equal(frames.size, 1);
    const [fallbackFrame] = frames.values();
    frames.clear();
    fallbackFrame();
    assert.equal(bodyClasses.has('is-dragging'), false);
    assert.equal(grid.children.indexOf(swallowedTile), 1);
    assert.deepEqual(commits, [{ id: swallowedTile.dataset.id, destination: swallowedDest.dataset.id, after: true }]);

    commits.length = 0;
    const tile1 = grid.children[1], tile3 = grid.children[3];
    const p1x = slots[1].left + 100, p1y = slots[1].top + 137;
    const p3x = slots[3].left + 100, p3y = slots[3].top + 137;
    gridEvents.get('pointerdown')({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 4,
      clientX: p1x, clientY: p1y, target: tile1 });
    docEvents.get('pointermove')({ pointerId: 4, pointerType: 'mouse', buttons: 1,
      clientX: p3x, clientY: p3y, cancelable: false });
    const [fourthFrame] = frames.values();
    frames.clear();
    fourthFrame();
    captured = null;
    gridEvents.get('lostpointercapture')({ target: grid, pointerId: 4, pointerType: 'mouse', buttons: 1, clientX: p3x, clientY: p3y });
    assert.equal(bodyClasses.has('is-dragging'), true, 'Capture loss while button stays held must not cancel');
    docEvents.get('pointerup')({ pointerId: 4, clientX: p3x, clientY: p3y });
    assert.equal(bodyClasses.has('is-dragging'), false);
    assert.equal(grid.children.indexOf(tile1), 3);
    assert.deepEqual(commits, [{ id: tile1.dataset.id, destination: tile3.dataset.id, after: true }]);

    // A button-up pointermove while dragging commits the final slot even if pointerup never arrives.
    commits.length = 0;
    const tile2Now = grid.children[2], tile0Now = grid.children[0];
    gridEvents.get('pointerdown')({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 5,
      clientX: slots[2].left + 100, clientY: slots[2].top + 137, target: tile2Now });
    docEvents.get('pointermove')({ pointerId: 5, pointerType: 'mouse', buttons: 1,
      clientX: slots[0].left + 100, clientY: slots[0].top + 137, cancelable: false });
    docEvents.get('pointermove')({ pointerId: 5, pointerType: 'mouse', buttons: 0,
      clientX: slots[0].left + 100, clientY: slots[0].top + 137, cancelable: false });
    assert.equal(bodyClasses.has('is-dragging'), false);
    assert.equal(grid.children.indexOf(tile2Now), 0);
    assert.deepEqual(commits, [{ id: tile2Now.dataset.id, destination: tile0Now.dataset.id, after: false }]);

    // Touch drag capture loss without pointerup still cancels and restores the original order.
    commits.length = 0;
    const beforeTouch = grid.children.map(tile => tile.dataset.id);
    const timers = new Map();
    let timerId = 0;
    globalThis.setTimeout = callback => { timers.set(++timerId, callback); return timerId; };
    globalThis.clearTimeout = id => timers.delete(id);
    gridEvents.get('pointerdown')({ isPrimary: true, button: 0, pointerType: 'touch', pointerId: 6,
      clientX: slots[0].left + 100, clientY: slots[0].top + 137, target: grid.children[0] });
    [...timers.values()][0]();
    docEvents.get('pointermove')({ pointerId: 6, pointerType: 'touch', buttons: 1,
      clientX: slots[2].left + 100, clientY: slots[2].top + 137, cancelable: false });
    const [touchFrame] = frames.values();
    frames.clear();
    touchFrame();
    assert.notDeepEqual(grid.children.map(tile => tile.dataset.id), beforeTouch);
    captured = null;
    gridEvents.get('lostpointercapture')({ target: grid, pointerId: 6, pointerType: 'touch', buttons: 0 });
    assert.equal(bodyClasses.has('is-dragging'), false);
    assert.deepEqual(grid.children.map(tile => tile.dataset.id), beforeTouch);
    assert.deepEqual(commits, []);
    assert.equal(animateCalls, 0, 'Zero-duration reorder skips sibling WAAPI animations');
    assert.equal(tiles.every(tile => !tile.classList.contains('is-reordering')), true);

    app.animationTiming = () => ({ duration: Number.NaN, easing: 'ease-out' });
    gridEvents.get('pointerdown')({ isPrimary: true, button: 0, pointerType: 'mouse', pointerId: 8,
      clientX: slots[0].left + 100, clientY: slots[0].top + 137, target: grid.children[0] });
    docEvents.get('pointermove')({ pointerId: 8, pointerType: 'mouse', buttons: 1,
      clientX: slots[1].left + 100, clientY: slots[1].top + 137, cancelable: false });
    const [nanFrame] = frames.values();
    frames.clear();
    nanFrame();
    docEvents.get('pointerup')({ pointerId: 8, clientX: slots[1].left + 100, clientY: slots[1].top + 137 });
    assert.equal(animateCalls, 0, 'Non-finite duration skips sibling WAAPI animations');
  } finally {
    ChaseDB.reorder = previousReorder;
    Object.assign(globalThis, previous);
  }
});
