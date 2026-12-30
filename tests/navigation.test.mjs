import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNavigation } from '../js/navigation.js';

test('a sheet cannot replace another pending traversal and its completed Back leaves navigation usable', async () => {
  const previous = Object.fromEntries(['window', 'document', 'history', 'location'].map(key => [key, globalThis[key]]));
  const listeners = new Map(), traversals = [];
  const sheet = { id: 'about-dialog', token: 'fixture' };
  const dialog = { id: sheet.id, open: true, close() { this.open = false; } };
  const nextDialog = { id: 'menu-dialog', open: false, showModal() { this.open = true; } };
  globalThis.window = { addEventListener: (type, callback) => listeners.set(type, callback) };
  globalThis.document = { querySelectorAll: () => dialog.open ? [dialog] : [] };
  globalThis.location = { hash: '', href: 'https://chase.example/' };
  globalThis.history = {
    state: { chaseSheet: sheet },
    go: steps => traversals.push(steps), back: () => traversals.push(-1),
    pushState(state) { this.state = state; }, replaceState(state) { this.state = state; }
  };
  const app = { $() {},
    collection: { searchQuery: '', sharedHash: '', starredOnly: false, selectedTag: null },
    viewer: { currentId: null }
  };
  try {
    const navigation = createNavigation(app);
    navigation.activeSheet = sheet;
    navigation.go('viewer');
    navigation.closeSheet(dialog);
    assert.deepEqual(traversals, [-1], 'Closing the sheet must not request a second Back');
    assert.equal(dialog.open, true);
    assert.equal(navigation.isPending('viewer'), true);
    history.state = {};
    await listeners.get('popstate')({ state: history.state });
    assert.equal(dialog.open, false);
    assert.equal(navigation.isNavigating(), false);
    navigation.showSheet(nextDialog);
    assert.equal(nextDialog.open, true, 'The same-view sheet return must not leave future navigation blocked');
  } finally { Object.assign(globalThis, previous); }
});

test('sheet backdrop dismissal skips layout reads for events targeting sheet contents', () => {
  const previous = Object.fromEntries(['window'].map(key => [key, globalThis[key]]));
  const dialogListeners = new Map();
  let reads = 0;
  let closes = 0;
  const dialog = {
    addEventListener: (type, callback) => dialogListeners.set(type, callback),
    getBoundingClientRect: () => { reads++; return { left: 20, right: 300, top: 200, bottom: 600 }; }
  };
  const option = {};
  globalThis.window = { addEventListener() {} };
  try {
    const navigation = createNavigation({ $() {} });
    navigation.bindSheetDismissal(dialog, () => { closes++; });
    dialogListeners.get('pointerdown')({ target: option, isPrimary: true, button: 0, pointerId: 1, clientX: 50, clientY: 250 });
    dialogListeners.get('pointerup')({ target: option, pointerId: 1, clientX: 50, clientY: 250 });
    dialogListeners.get('click')({ target: option, detail: 1, clientX: 50, clientY: 250 });
    assert.equal(reads, 0, 'Clicks on controls inside a sheet must not force a dialog layout read');
    assert.equal(closes, 0);
    dialogListeners.get('pointerdown')({ target: dialog, isPrimary: true, button: 0, pointerId: 2, clientX: 10, clientY: 10 });
    dialogListeners.get('pointerup')({ target: dialog, pointerId: 2, clientX: 10, clientY: 10 });
    dialogListeners.get('click')({ target: dialog, detail: 1, clientX: 10, clientY: 10 });
    assert.equal(closes, 1, 'Stationary backdrop taps still dismiss the sheet');
  } finally { Object.assign(globalThis, previous); }
});

test('missing viewer cleanup and pushViewer strip leftover sheet flags and flush afterNavigation callbacks', async () => {
  const previous = Object.fromEntries(['window', 'document', 'history', 'location'].map(key => [key, globalThis[key]]));
  const listeners = new Map();
  let idleRuns = 0;
  globalThis.window = { addEventListener: (type, callback) => listeners.set(type, callback) };
  globalThis.document = { querySelectorAll: () => [] };
  globalThis.location = { hash: '', href: 'https://chase.example/' };
  globalThis.history = {
    state: { chaseViewer: 'en:missing', chaseInfo: true, chaseNote: true },
    go() {}, back() {},
    pushState(state) { this.state = state; },
    replaceState(state) { this.state = state; }
  };
  const app = {
    $() {},
    collection: {
      searchQuery: '', sharedHash: '', sharedIds: null, starredOnly: false, selectedTag: null,
      collectionSession: 'session-1', items: [],
      rememberSearch() {}, syncSharedView() {}, restoreHistory() {}
    },
    viewer: { currentId: null, dismissViewer() {} }
  };
  try {
    const navigation = createNavigation(app);
    navigation.go('viewer');
    navigation.afterNavigation(() => { idleRuns++; });
    assert.equal(idleRuns, 0);
    await listeners.get('popstate')({ state: history.state });
    assert.equal(idleRuns, 1);
    assert.equal(history.state.chaseViewer, undefined);
    assert.equal(history.state.chaseInfo, undefined);
    assert.equal(history.state.chaseNote, undefined);

    history.state = { chaseInfo: true, chaseNote: true };
    navigation.pushViewer('en:next');
    assert.equal(history.state.chaseViewer, 'en:next');
    assert.equal(history.state.chaseInfo, undefined);
    assert.equal(history.state.chaseNote, undefined);
  } finally { Object.assign(globalThis, previous); }
});

test('document keydown traps Tab and Shift+Tab inside an open modal dialog, even from body or when all controls are disabled', () => {
  const previous = Object.fromEntries(['window', 'document'].map(key => [key, globalThis[key]]));
  const documentListeners = new Map();
  let focused = null;
  const control = (id, { hidden = false, tabIndex = 0, hiddenAncestor = false } = {}) => ({
    id, hidden, tabIndex,
    closest: () => hiddenAncestor ? {} : null,
    focus() { focused = this; globalThis.document.activeElement = this; }
  });
  const close = control('menu-close');
  const roving = control('explore-row', { tabIndex: -1 });
  const hidden = control('hidden-item', { hidden: true });
  const hiddenParent = control('nested-hidden', { hiddenAncestor: true });
  const last = control('about-chase');
  let dialogControls = [close, roving, hidden, hiddenParent, last];
  const dialog = { open: true, querySelectorAll: () => dialogControls };
  const body = { id: 'body' };
  globalThis.window = { addEventListener() {} };
  globalThis.document = {
    body,
    activeElement: close,
    addEventListener: (type, callback) => documentListeners.set(type, callback),
    querySelector: selector => selector === 'dialog[open]' && dialog.open ? dialog : null
  };
  try {
    createNavigation({ $() {}, isComposing: event => !!event.isComposing });
    const dispatch = options => {
      let prevented = false;
      documentListeners.get('keydown')({ key: 'Tab', preventDefault() { prevented = true; }, ...options });
      return prevented;
    };
    assert.equal(dispatch({ shiftKey: true }), true);
    assert.equal(focused, last, 'Shift+Tab from the first control wraps to the last visible tabbable control');
    assert.equal(dispatch({ shiftKey: false }), true);
    assert.equal(focused, close, 'Tab from the last control wraps back to the first control');
    globalThis.document.activeElement = body;
    assert.equal(dispatch({ shiftKey: false }), true);
    assert.equal(focused, close, 'Tab from body while a dialog is open enters at the first control');
    globalThis.document.activeElement = body;
    assert.equal(dispatch({ shiftKey: true }), true);
    assert.equal(focused, last, 'Shift+Tab from body while a dialog is open enters at the last control');
    dialogControls = [];
    globalThis.document.activeElement = body;
    focused = null;
    assert.equal(dispatch({ shiftKey: false }), true, 'Tab stays trapped even when every control is temporarily disabled');
    assert.equal(focused, null);
    assert.equal(dispatch({ ctrlKey: true }), false, 'Ctrl+Tab is left to the browser');
    assert.equal(dispatch({ isComposing: true }), false, 'IME composition Tab is not hijacked');
  } finally { Object.assign(globalThis, previous); }
});

test('stripping an unavailable viewer from a search entry preserves chaseSearchDepth', async () => {
  const previous = Object.fromEntries(['window', 'document', 'history', 'location'].map(key => [key, globalThis[key]]));
  const listeners = new Map();
  globalThis.window = { addEventListener: (type, callback) => listeners.set(type, callback) };
  globalThis.document = { querySelectorAll: () => [] };
  globalThis.location = { hash: '', href: 'https://chase.example/' };
  globalThis.history = {
    state: { chaseSearch: 'Pikachu', chaseSearchToken: 'tok-1', chaseViewer: 'en:missing' },
    go() {}, back() {},
    pushState(state) { this.state = state; },
    replaceState(state) { this.state = state; }
  };
  const app = {
    $() {},
    collection: {
      searchQuery: 'Pikachu', searchToken: 'tok-1', sharedHash: '', sharedIds: null,
      starredOnly: false, selectedTag: null, collectionSession: 'session-1', items: [],
      rememberSearch() {}, syncSharedView() {}, restoreHistory() {}
    },
    viewer: { currentId: null, dismissViewer() {} }
  };
  try {
    const navigation = createNavigation(app);
    await listeners.get('popstate')({ state: history.state });
    assert.equal(history.state.chaseViewer, undefined);
    assert.equal(history.state.chaseSearchDepth, 2);

    const steps = [];
    history.go = value => steps.push(value);
    navigation.go('search', -(history.state.chaseSearchDepth || 1));
    assert.deepEqual(steps, [-2], 'Clear pops both the stripped viewer slot and the search entry beneath it');
    history.state = {};
    await listeners.get('popstate')({ state: history.state });

    history.state = { chaseSearch: 'Pikachu', chaseSearchToken: 'tok-1', chaseSearchDepth: 2 };
    navigation.pushViewer('en:next');
    assert.equal(history.state.chaseSearchDepth, 3);
    navigation.pushViewerSheet('info');
    assert.equal(history.state.chaseSearchDepth, 4);
    navigation.pushDiscovery('set:151');
    assert.equal(history.state.chaseSearchDepth, undefined);
  } finally { Object.assign(globalThis, previous); }
});
