import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ChaseDB } from '../js/db.js';
import { ChaseBackup } from '../js/backup.js';
import { ChaseShare, ChaseSharedCache } from '../js/share.js';
import { createTransfers } from '../js/transfers.js';

const fullCard = id => ({ id, language: 'en', name: `Card ${id}`, localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: null });

function fixture() {
  const elements = new Map(), toasts = [], jobs = [];
  let savedItems = [{ id: 'en:a', card: fullCard('a'), starred: false, note: '', order: 0, createdAt: 1, hasImage: true }];
  let pauseSpritesCalls = 0, syncPokemonCalls = 0;
  const app = {
    $(id) {
      if (!elements.has(id)) elements.set(id, {
        hidden: id !== 'menu-controls', open: false, disabled: false, files: [], value: '', listeners: new Map(), attributes: new Map(), clicks: 0,
        classList: { add() {}, remove() {} },
        addEventListener(type, callback) { this.listeners.set(type, callback); },
        setAttribute(name, value) { this.attributes.set(name, String(value)); },
        getAttribute(name) { return this.attributes.get(name) ?? null; },
        querySelector() { return {}; }, click() { this.clicks++; }
      });
      return elements.get(id);
    },
    navigation: {
      bindSheetDismissal() {},
      showSheet(sheet) { sheet.open = true; },
      closeSheet(sheet, _v, cb) { sheet.open = false; cb?.(); },
      afterSheetNavigation(cb) { cb?.(); },
      isPending: () => false,
      isNavigating: () => false
    },
    collection: {
      collectionLoaded: true, sharedIds: null,
      get savedItems() { return savedItems; },
      set savedItems(items) { savedItems = items; },
      savedItem: id => savedItems.find(item => item.id === id),
      savedGeneration: 1,
      refresh() {}, render() {}, updateCardMetadata() {}, retryArtwork() {}
    },
    viewer: { showAction() {} },
    deletion: {},
    finishCardActions: async () => {},
    prepareCard: work => work(),
    getDetail: async card => fullCard(card.id),
    changed(result) {
      if (result.items) savedItems = result.items;
      else if (result.item) savedItems = savedItems.map(item => item.id === result.item.id ? result.item : item);
    },
    run: work => work(),
    toast(message, options) { toasts.push({ message, options }); },
    showJob(message) { jobs.push(message); },
    clearJob() { jobs.push(null); },
    pauseSprites() { pauseSpritesCalls++; },
    syncPokemonCatalog() { syncPokemonCalls++; }
  };
  const previousWindow = globalThis.window, previousList = ChaseDB.list, previousImport = ChaseDB.restoreBackup;
  const previousUpdate = ChaseDB.updateCard, previousSaveImage = ChaseDB.saveImage;
  const previousImage = ChaseSharedCache.image, previousCreate = ChaseBackup.create, previousRead = ChaseBackup.read;
  const previousCreateURL = URL.createObjectURL;
  const online = Object.getOwnPropertyDescriptor(navigator, 'onLine');
  globalThis.window = { addEventListener() {} };
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  ChaseDB.list = async () => savedItems;
  ChaseDB.restoreBackup = async records => ({
    items: records.map((record, order) => ({
      id: record.id, card: record.card, starred: record.starred === true,
      note: record.note || '', order, createdAt: 100 + order, hasImage: false
    }))
  });
  ChaseDB.updateCard = async (card, createdAt) => {
    let updated = null;
    savedItems = savedItems.map(item => item.id === `en:${card.id}` && item.createdAt === createdAt ? (updated = { ...item, card }) : item);
    return { value: !!updated, item: updated };
  };
  ChaseDB.saveImage = async (id, _blob, createdAt) => {
    let updated = null;
    savedItems = savedItems.map(item => item.id === id && item.createdAt === createdAt ? (updated = { ...item, hasImage: true }) : item);
    return { value: !!updated, item: updated };
  };
  ChaseSharedCache.image = async () => new Blob(['img'], { type: 'image/png' });
  URL.createObjectURL = () => 'blob:fixture';
  return { app, toasts, jobs, transfers: createTransfers(app),
    get pauseSpritesCalls() { return pauseSpritesCalls; },
    get syncPokemonCalls() { return syncPokemonCalls; },
    close() {
    globalThis.window = previousWindow;
    ChaseDB.list = previousList;
    ChaseDB.restoreBackup = previousImport;
    ChaseDB.updateCard = previousUpdate;
    ChaseDB.saveImage = previousSaveImage;
    ChaseSharedCache.image = previousImage;
    ChaseBackup.create = previousCreate;
    ChaseBackup.read = previousRead;
    URL.createObjectURL = previousCreateURL;
    if (online) Object.defineProperty(navigator, 'onLine', online); else delete navigator.onLine;
  } };
}

test('online restore replaces storage directly, shows progress in #job-status, and announces completion', async () => {
  const f = fixture();
  const releases = [];
  try {
    f.app.collection.savedItems = [];
    ChaseBackup.read = async () => [
      { id: 'en:c1', card: { id: 'c1', language: 'en' }, starred: true, note: 'Keep' },
      { id: 'en:c2', card: { id: 'c2', language: 'en' }, starred: false, note: '' }
    ];
    f.app.getDetail = card => new Promise(resolve => releases.push(() => resolve(fullCard(card.id))));
    f.app.$('backup-file').files = [new Blob(['fixture'])];
    f.app.$('backup-file').listeners.get('change')();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.jobs.at(-1), 'Restoring cards… 0/2');
    assert.equal(f.app.$('refresh-saved').disabled, true, 'Refresh is disabled while restore progress is active');
    assert.equal(f.transfers.hydrating('en:c1'), true);
    assert.equal(f.transfers.hydratingAny, true);
    assert.ok(f.pauseSpritesCalls > 0, 'Active sprite prefetch pauses during restore hydration');
    assert.equal(f.syncPokemonCalls, 0, 'Sprite prefetch waits until restore hydration completes');
    releases.splice(0).forEach(release => release());
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.jobs.at(-1), null);
    assert.equal(f.app.$('refresh-saved').disabled, false);
    assert.equal(f.transfers.hydratingAny, false);
    assert.equal(f.syncPokemonCalls, 1, 'Sprite prefetch resumes once after restore hydration finishes');
    assert.deepEqual(f.toasts.at(-1), { message: '2 cards restored.', options: undefined });
    assert.ok(f.app.collection.savedItems.every(item => item.card.name && item.hasImage));
  } finally { f.close(); }
});

test('a metadata failure retries once and reports Couldn\'t load while keeping the saved card', async () => {
  const f = fixture();
  let attempts = 0;
  const previousTimeout = globalThis.setTimeout;
  globalThis.setTimeout = fn => { fn(); return 0; };
  try {
    f.app.collection.savedItems = [];
    ChaseBackup.read = async () => [{ id: 'en:bad', card: { id: 'bad', language: 'en' }, starred: true, note: 'Keep me' }];
    f.app.getDetail = async () => { attempts++; throw new Error('Network error'); };
    f.app.$('backup-file').files = [new Blob(['fixture'])];
    f.app.$('backup-file').listeners.get('change')();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 2);
    assert.equal(f.jobs.at(-1), null);
    assert.deepEqual(f.toasts.at(-1), { message: "Couldn't load 1 card.", options: { tone: 'error' } });
    assert.equal(f.app.collection.savedItems.length, 1);
    assert.equal(f.app.collection.savedItems[0].note, 'Keep me');
  } finally {
    globalThis.setTimeout = previousTimeout;
    f.close();
  }
});

test('offline restore skips progress and network errors, then hydrates once back online', async () => {
  const f = fixture();
  let detailCalls = [];
  try {
    f.app.collection.savedItems = [];
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    ChaseBackup.read = async () => [{ id: 'en:off', card: { id: 'off', language: 'en' }, starred: false, note: '' }];
    f.app.getDetail = async (card, strict) => {
      detailCalls.push(strict);
      if (!strict) throw new Error('Unavailable offline');
      return fullCard(card.id);
    };
    f.app.$('backup-file').files = [new Blob(['fixture'])];
    f.app.$('backup-file').listeners.get('change')();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(detailCalls, [false]);
    assert.ok(!f.jobs.some(message => typeof message === 'string' && message.startsWith('Restoring')));
    assert.deepEqual(f.toasts.at(-1), { message: '1 card restored.', options: undefined });
    assert.equal(f.app.collection.savedItems[0].card.name, undefined);

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    f.transfers.hydrateIncompleteCards();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(detailCalls, [false, true]);
    assert.equal(f.app.collection.savedItems[0].card.name, 'Card off');
  } finally { f.close(); }
});

test('returning online while an offline restore is reading cache still hydrates incomplete cards afterward', async () => {
  const f = fixture();
  let releaseOfflineRead;
  let onlineCalls = 0;
  try {
    f.app.collection.savedItems = [];
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    ChaseBackup.read = async () => [{ id: 'en:race', card: { id: 'race', language: 'en' }, starred: false, note: '' }];
    f.app.getDetail = (card, strict) => {
      if (!strict) return new Promise((_, reject) => { releaseOfflineRead = () => reject(new Error('Cache miss')); });
      onlineCalls++;
      return Promise.resolve(fullCard(card.id));
    };
    f.app.$('backup-file').files = [new Blob(['fixture'])];
    f.app.$('backup-file').listeners.get('change')();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof releaseOfflineRead, 'function');

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    f.transfers.hydrateIncompleteCards();
    releaseOfflineRead();
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.equal(onlineCalls, 1, 'Incomplete card hydrates automatically without needing a second online event');
    assert.equal(f.app.collection.savedItems[0].card.name, 'Card race');
    assert.equal(f.app.collection.savedItems[0].hasImage, true);
  } finally { f.close(); }
});

test('returning online while an offline restore is reading a cached image schedules artwork retry', async () => {
  const f = fixture();
  let releaseImageRead;
  const retried = [];
  f.app.collection.retryArtwork = item => retried.push(item.id);
  try {
    f.app.collection.savedItems = [];
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    ChaseBackup.read = async () => [{ id: 'en:img-race', card: { id: 'img-race', language: 'en' }, starred: false, note: '' }];
    f.app.getDetail = async card => fullCard(card.id);
    ChaseSharedCache.image = () => new Promise((_, reject) => { releaseImageRead = () => reject(new Error('Image cache miss')); });
    f.app.$('backup-file').files = [new Blob(['fixture'])];
    f.app.$('backup-file').listeners.get('change')();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof releaseImageRead, 'function');

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    f.transfers.hydrateIncompleteCards();
    releaseImageRead();
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.deepEqual(retried, ['en:img-race']);
  } finally { f.close(); }
});

test('returning online after an offline restore finishes schedules artwork retry for cards with cached details', async () => {
  const f = fixture();
  const retried = [];
  f.app.collection.retryArtwork = item => retried.push(item.id);
  try {
    f.app.collection.savedItems = [];
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    ChaseBackup.read = async () => [{ id: 'en:img-after', card: { id: 'img-after', language: 'en' }, starred: false, note: '' }];
    f.app.getDetail = async card => fullCard(card.id);
    ChaseSharedCache.image = async () => { throw new Error('Image cache miss'); };
    f.app.$('backup-file').files = [new Blob(['fixture'])];
    f.app.$('backup-file').listeners.get('change')();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.app.collection.savedItems[0].card.name, 'Card img-after');
    assert.equal(f.app.collection.savedItems[0].hasImage, false);
    assert.deepEqual(retried, []);

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    f.transfers.hydrateIncompleteCards();
    assert.deepEqual(retried, ['en:img-after']);
  } finally { f.close(); }
});

test('failing to open sharing closes the menu before showing the error toast', async () => {
  const f = fixture();
  try {
    f.app.$('menu-dialog').open = true;
    ChaseDB.list = async () => { throw new Error('Storage busy'); };
    await f.app.$('share-list').listeners.get('click')();
    assert.equal(f.app.$('menu-dialog').open, false);
    assert.deepEqual(f.toasts, [{ message: "Couldn't open sharing.", options: { tone: 'error' } }]);
  } finally { f.close(); }
});

test('dismissing a file picker without cancel or change does not leave restore locked', () => {
  const f = fixture();
  try {
    f.app.$('restore-backup').listeners.get('click')();
    f.app.$('restore-backup').listeners.get('click')();
    assert.equal(f.app.$('backup-file').clicks, 2);
  } finally { f.close(); }
});

test('a stale closed-menu Share List read cannot overwrite the snapshot of a newer Share List open', async () => {
  const f = fixture();
  const previousLocation = globalThis.location;
  const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const reads = [];
  const copied = [];
  globalThis.location = { origin: 'https://chase.example', href: 'https://chase.example/' };
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async url => { copied.push(url); throw new Error('Copy blocked'); } }
  });
  f.app.reconcileKeyedChildren = () => {};
  f.app.$('share-dialog').querySelectorAll = () => [];
  f.app.$('share-dialog').contains = () => true;
  f.app.$('share-link').focus = () => {};
  f.app.$('share-link').select = () => {};
  const closeSheet = f.app.navigation.closeSheet;
  f.app.navigation.closeSheet = (sheet, value, cb) => {
    const wasOpen = sheet.open;
    closeSheet(sheet, value, cb);
    if (wasOpen) sheet.listeners.get('close')?.();
  };
  ChaseDB.list = () => new Promise(resolve => reads.push(resolve));
  try {
    f.transfers.setMenuOpen(true);
    const staleOpen = f.app.$('share-list').listeners.get('click')();
    await Promise.resolve();
    f.transfers.setMenuOpen(false);
    f.transfers.setMenuOpen(true);
    const currentOpen = f.app.$('share-list').listeners.get('click')();
    await Promise.resolve();
    reads[1]([
      { id: 'en:new-1', card: fullCard('new-1'), starred: false, note: '' },
      { id: 'en:new-2', card: fullCard('new-2'), starred: false, note: '' }
    ]);
    await currentOpen;
    assert.equal(f.app.$('share-all-count').textContent, '2');
    reads[0]([{ id: 'en:old-1', card: fullCard('old-1'), starred: false, note: '' }]);
    await staleOpen;
    await f.app.$('share-all').listeners.get('click')({ currentTarget: f.app.$('share-all') });
    assert.equal(copied[0], 'https://chase.example/#share=v1&cards=new-1,new-2');
    assert.equal(f.app.$('share-link').value, 'https://chase.example/#share=v1&cards=new-1,new-2');
    assert.equal(f.app.$('share-all-count').textContent, '2');
  } finally {
    globalThis.location = previousLocation;
    if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard);
    else delete navigator.clipboard;
    f.close();
  }
});

test('restore hydration creates eager blob URLs only for nearby or viewed cards', async () => {
  const f = fixture();
  const created = [];
  const changedCalls = [];
  f.app.collection.savedItems = [];
  f.app.collection.wantsReadyImage = id => id === 'en:near';
  f.app.changed = (result, restored, readyImages) => {
    if (result.items) f.app.collection.savedItems = result.items;
    else if (result.item) f.app.collection.savedItems = f.app.collection.savedItems.map(item => item.id === result.item.id ? result.item : item);
    changedCalls.push({ restored, readyIds: readyImages ? [...readyImages.keys()] : [], itemId: result.item?.id });
  };
  URL.createObjectURL = () => {
    const url = `blob:fixture-${created.length + 1}`;
    created.push(url);
    return url;
  };
  try {
    ChaseBackup.read = async () => [
      { id: 'en:near', card: { id: 'near', language: 'en' }, starred: false, note: '' },
      { id: 'en:far', card: { id: 'far', language: 'en' }, starred: false, note: '' }
    ];
    f.app.$('backup-file').files = [new Blob(['fixture'])];
    f.app.$('backup-file').listeners.get('change')();
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(created.length, 1);
    assert.deepEqual(changedCalls.filter(call => call.readyIds.length).map(call => call.readyIds), [['en:near']]);
    assert.ok(changedCalls.some(call => call.itemId === 'en:far' && call.readyIds.length === 0));
  } finally { f.close(); }
});

test('share dialog formats large counts without separators and hides unexpected snapshot errors', () => {
  const f = fixture();
  const previousLocation = globalThis.location;
  const previousCreateSnapshot = ChaseShare.createSnapshot;
  const tagRows = new Map();
  globalThis.location = { origin: 'https://chase.example', href: 'https://chase.example/' };
  f.app.reconcileKeyedChildren = (_container, entries, { update }) => {
    tagRows.clear();
    for (const entry of entries) {
      const output = { textContent: '' };
      const message = { textContent: '', hidden: true };
      const button = {
        disabled: false,
        querySelector: selector => (selector === 'output' ? output : message)
      };
      update(button, entry);
      tagRows.set(entry[0], { count: output.textContent, message: message.textContent, hidden: message.hidden, disabled: button.disabled });
    }
  };
  f.app.collection.savedItems = Array.from({ length: 1200 }, (_, index) => ({
    id: `en:c-${index}`,
    card: fullCard(`c-${index}`),
    starred: index < 1005,
    note: index < 1005 ? '#bulk' : '',
    order: index,
    createdAt: 1,
    hasImage: true
  }));
  try {
    f.transfers.updateShareSnapshot();
    assert.equal(f.app.$('share-all-count').textContent, '1200');
    assert.equal(f.app.$('share-starred-count').textContent, '1005');
    assert.equal(tagRows.get('bulk').count, '1005');
    assert.equal(tagRows.get('untagged').count, '195');

    ChaseShare.createSnapshot = () => { throw new TypeError('Internal URL error'); };
    f.transfers.updateShareSnapshot();
    assert.equal(f.app.$('share-all-message').textContent, 'This share link is broken.');
    assert.equal(f.app.$('share-all').disabled, true);
    assert.equal(tagRows.get('bulk').message, 'This share link is broken.');
    assert.equal(tagRows.get('bulk').disabled, true);
  } finally {
    ChaseShare.createSnapshot = previousCreateSnapshot;
    globalThis.location = previousLocation;
    f.close();
  }
});

test('restore confirmation waits for active navigation and never deadlocks backupBusy if opening fails', async () => {
  const f = fixture();
  let navigating = true;
  const pendingIdle = [];
  let showAttempts = 0;
  f.app.navigation.isNavigating = () => navigating;
  f.app.navigation.afterNavigation = cb => { if (navigating) pendingIdle.push(cb); else cb(); };
  f.app.navigation.showSheet = () => { showAttempts++; };
  try {
    ChaseBackup.read = async () => [{ id: 'en:c1', card: { id: 'c1', language: 'en' }, starred: false, note: '' }];
    f.app.$('backup-file').files = [new Blob(['fixture'])];
    f.app.$('backup-file').listeners.get('change')();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.transfers.backupBusy, true);
    assert.equal(showAttempts, 0, 'Restore waits until active navigation finishes before opening the sheet');
    navigating = false;
    pendingIdle.splice(0).forEach(cb => cb());
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(showAttempts, 1);
    assert.equal(f.transfers.backupBusy, false, 'Blocked dialog open releases backupBusy cleanly instead of hanging');
  } finally { f.close(); }
});

test('empty-list restore prompts for confirmation when another tab adds a card before replacement', async () => {
  const f = fixture();
  let restoreCalls = 0;
  let dialogOpened = false;
  f.app.collection.savedItems = [];
  f.app.navigation.showSheet = sheet => {
    sheet.open = true;
    dialogOpened = true;
    sheet.returnValue = 'cancel';
    sheet.open = false;
    sheet.listeners.get('close')?.();
  };
  try {
    ChaseBackup.read = async () => [{ id: 'en:c1', card: { id: 'c1', language: 'en' }, starred: false, note: '' }];
    ChaseDB.restoreBackup = async (_records, options) => {
      restoreCalls++;
      if (options?.requireEmpty) return { items: [{ id: 'en:concurrent' }], value: false };
      return { items: [], value: true };
    };
    f.app.$('backup-file').files = [new Blob(['fixture'])];
    f.app.$('backup-file').listeners.get('change')();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(restoreCalls, 1);
    assert.equal(dialogOpened, true, 'A concurrent addition triggers the confirmation sheet instead of silently overwriting');
    assert.equal(f.transfers.backupBusy, false);
  } finally { f.close(); }
});
