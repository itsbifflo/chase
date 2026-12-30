import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5524/';
const records = () => c.evaluate('ChaseDB.list()');
const message = () => c.evaluate(`document.querySelector('#toast-message').textContent`);
const image = id => c.evaluate(`ChaseDB.image(${JSON.stringify(id)}).then(blob => blob?.text())`);
const readyUndo = () => c.wait(`!document.querySelector('#toast').hidden && !document.querySelector('#undo').hidden && !document.querySelector('#undo').disabled`);
const open = async id => {
  if (await c.evaluate(`!document.querySelector('#viewer').hidden`)) {
    await c.click('#viewer-close');
    await c.wait(`!history.state?.chaseViewer`);
  }
  await c.click(`#grid .card-tile[data-id=${JSON.stringify(id)}]`);
  await c.wait(`!document.querySelector('#viewer').hidden && !document.querySelector('#card-action').disabled`);
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete Navigator.prototype.serviceWorker;' });
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*'] });
  await c.send('Emulation.setDeviceMetricsOverride', { width:390, height:844, deviceScaleFactor:1, mobile:true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled:true, maxTouchPoints:1 });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`typeof ChaseDB !== 'undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async () => {
    window.fixtureRecord = (id, bytes = id + ' artwork', createdAt = 1) => ({
      id:'en:' + id, card:{id,language:'en',name:id,localId:id,image:null,setName:'',tcgplayerPrice:null},
      blob:bytes === null ? null : new Blob([bytes], {type:'image/png'}), starred:true, note:'Keep #fixture', createdAt
    });
    await ChaseDB.restoreBackup(['A', 'B', 'C'].map(id => fixtureRecord(id)));
    ChaseCards.detail = async card => card;
    // Model a disk-backed Blob whose backing file disappears when its record is
    // deleted; copying its bytes before deletion preserves independent artwork.
    const deleted = new WeakSet(), reads = new Map();
    window.failArtworkRead = false;
    window.holdArtworkRead = false;
    class StoredArtwork extends Blob {
      async arrayBuffer() {
        if (failArtworkRead || deleted.has(this)) throw new DOMException('Artwork cannot be read', 'NotReadableError');
        const bytes = await super.arrayBuffer();
        if (holdArtworkRead) {
          holdArtworkRead = false;
          await new Promise(resolve => { window.releaseArtworkRead = resolve; });
        }
        return bytes;
      }
    }
    const get = IDBObjectStore.prototype.get;
    const remove = IDBObjectStore.prototype.delete;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.get = function(id) {
      const request = get.call(this, id);
      if (this.name === 'card_images') request.addEventListener('success', () => {
        if (!request.result?.blob) return;
        const blob = new StoredArtwork([request.result.blob], {type:request.result.blob.type});
        if (!reads.has(id)) reads.set(id, new Set());
        reads.get(id).add(blob);
        Object.defineProperty(request, 'result', {value:{...request.result, blob}});
      });
      return request;
    };
    IDBObjectStore.prototype.delete = function(id) {
      if (this.name === 'card_images') this.transaction.addEventListener('complete', () => {
        for (const blob of reads.get(id) || []) deleted.add(blob);
        reads.delete(id);
      });
      return remove.call(this, id);
    };
    IDBObjectStore.prototype.put = function(record, ...args) {
      if (this.name === 'card_images' && deleted.has(record.blob))
        throw new DOMException('Artwork backing file was deleted', 'DataCloneError');
      return put.call(this, record, ...args);
    };
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===3`);
  const original = await records();
  await open('en:B');
  await c.click('#card-action');
  await readyUndo();
  await c.wait(`!document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:C'`);
  const point = await c.evaluate(`(() => { const r = document.querySelector('#undo').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await c.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[point]});
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  await c.wait(`!document.querySelector('#undo').disabled && history.state.chaseViewer==='en:B'`);
  assert.deepEqual(await records(), original, 'Undo restores metadata, position, stars and notes after deleting disk-backed artwork');
  assert.equal(await image('en:B'), 'B artwork');
  assert.equal(await message(), 'Card restored.');
  assert.equal(await c.evaluate(`!document.querySelector('#viewer-previous').disabled && !document.querySelector('#viewer-next').disabled`), true);
  console.log('PASS removal Undo preserves independent artwork, order, stars and notes and returns to the restored card');

  await open('en:C');
  await c.click('#card-action');
  await readyUndo();
  await c.wait(`!document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:B'`);
  await c.click('#undo');
  await c.wait(`document.querySelector('#undo').hidden && history.state.chaseViewer==='en:C'`);
  assert.equal(await c.evaluate(`!document.querySelector('#viewer-previous').disabled && document.querySelector('#viewer-next').disabled`), true);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await open('en:B');
  await c.click('#card-action');
  await readyUndo();
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.click('#undo');
  await c.wait(`document.querySelector('#undo').hidden && document.querySelectorAll('#grid .card-tile').length===3`);
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), true, 'Undo on the grid restores the card without reopening the viewer');
  await c.click('#starred-filter');
  await open('en:B');
  await c.click('#card-action');
  await readyUndo();
  await c.wait(`!document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:C'`);
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='false' && !document.querySelector('#star-card').disabled`);
  await c.click('#undo');
  await c.wait(`document.querySelector('#undo').hidden && history.state.chaseViewer==='en:B' && document.querySelectorAll('#grid .card-tile').length===2`);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`), ['en:A', 'en:B']);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.click('#list-filter');
  await c.wait(`!history.state?.chaseStarred`);
  await c.evaluate(`(async () => { await ChaseDB.toggleStar('en:C'); window.dispatchEvent(new Event('focus')); })()`);
  await c.wait(`ChaseDB.list().then(items => items.every(item => item.starred))`);
  console.log('PASS Undo returns to the last removed card, stays on the grid when closed, and drops a pinned card on jump');

  await c.click('#starred-filter');
  await open('en:B');
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='false' && !document.querySelector('#star-card').disabled`);
  await c.click('#card-action');
  await readyUndo();
  await c.wait(`!document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:C'`);
  await c.click('#undo');
  await c.wait(`document.querySelector('#undo').hidden && history.state.chaseViewer==='en:B'`);
  assert.equal(await c.evaluate(`document.querySelector('#star-card').getAttribute('aria-pressed')`), 'false');
  assert.equal(await c.evaluate(`!document.querySelector('#viewer-previous').disabled && !document.querySelector('#viewer-next').disabled`), true);
  await c.click('#viewer-next');
  await c.wait(`history.state.chaseViewer==='en:C' && document.querySelectorAll('#grid .card-tile').length===2`);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`), ['en:A', 'en:C']);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.click('#list-filter');
  await c.wait(`!history.state?.chaseStarred`);
  await c.evaluate(`(async () => { await ChaseDB.toggleStar('en:B'); window.dispatchEvent(new Event('focus')); })()`);
  await c.wait(`ChaseDB.list().then(items => items.every(item => item.starred))`);
  console.log('PASS Undo after unstarring and removing in Starred returns to the unstarred viewer until leaving');

  await open('en:B');
  await c.click('#card-action');
  await readyUndo();
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.evaluate(`
    window.realRestoreForRace = ChaseDB.undoRemove;
    ChaseDB.undoRemove = deletion => new Promise((resolve, reject) => {
      window.releasePendingRestore = () => {
        ChaseDB.undoRemove = realRestoreForRace;
        realRestoreForRace(deletion).then(resolve, reject);
      };
    });
  `);
  await c.click('#undo');
  await c.wait(`typeof window.releasePendingRestore === 'function'`);
  await c.click('#grid .card-tile[data-id="en:A"]');
  await c.wait(`history.state?.chaseViewer === 'en:A' && !document.querySelector('#viewer').hidden`);
  await c.evaluate(`releasePendingRestore(); delete window.releasePendingRestore;`);
  await c.wait(`document.querySelector('#undo').hidden && document.querySelectorAll('#grid .card-tile').length === 3`);
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:A', 'Grid Undo must not replace a viewer opened while restore is pending');
  assert.equal(await message(), 'Card restored.');
  await open('en:B');
  await c.click('#card-action');
  await readyUndo();
  await c.wait(`history.state.chaseViewer === 'en:C'`);
  await c.evaluate(`
    ChaseDB.undoRemove = deletion => new Promise((resolve, reject) => {
      window.releasePendingRestore = () => {
        ChaseDB.undoRemove = realRestoreForRace;
        realRestoreForRace(deletion).then(resolve, reject);
      };
    });
  `);
  await c.click('#undo');
  await c.wait(`typeof window.releasePendingRestore === 'function'`);
  await c.click('#viewer-previous');
  await c.wait(`history.state.chaseViewer === 'en:A'`);
  await c.click('#viewer-next');
  await c.wait(`history.state.chaseViewer === 'en:C'`);
  await c.evaluate(`releasePendingRestore(); delete window.releasePendingRestore; delete window.realRestoreForRace;`);
  await c.wait(`document.querySelector('#undo').hidden && document.querySelectorAll('#grid .card-tile').length === 3`);
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:C', 'Viewer Undo must not override navigation that returns to the same card while restore is pending');
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  console.log('PASS pending Undo never overrides a newly opened or navigated viewer');

  await c.evaluate('failArtworkRead = true');
  await open('en:B');
  await c.click('#card-action');
  await c.wait(`!document.querySelector('#card-action').disabled && document.querySelector('#toast-message').textContent === "Couldn't remove card."`);
  assert.deepEqual(await records(), original, 'An unreadable image cannot delete the saved card');
  await c.evaluate('failArtworkRead = false');
  assert.equal(await image('en:B'), 'B artwork');
  console.log('PASS failed artwork reads preserve the saved card and its artwork');

  await c.evaluate(`
    window.restoreCard = ChaseDB.undoRemove;
    window.nativeTimeout = window.setTimeout;
    window.setTimeout = (callback, delay, ...args) => nativeTimeout(callback, delay === 7000 ? 200 : delay, ...args);
    ChaseDB.undoRemove = async () => {
      await new Promise(resolve => nativeTimeout(resolve, 350));
      throw new DOMException('Fixture write failure', 'UnknownError');
    };
  `);
  await c.click('#card-action');
  await readyUndo();
  await c.wait(`!document.querySelector('#card-action').disabled`);
  await c.click('#undo');
  await c.wait(`!document.querySelector('#undo').disabled`);
  await c.evaluate('window.setTimeout = nativeTimeout');
  assert.equal(await message(), "Couldn't undo. Try again.");
  assert.equal(await c.evaluate(`document.querySelector('#toast').dataset.tone`), 'error');
  assert.equal(await c.evaluate(`document.querySelector('#undo').hidden`), false);
  await c.evaluate('ChaseDB.undoRemove = restoreCard');
  await c.click('#undo');
  await c.wait(`document.querySelector('#undo').hidden`);
  assert.deepEqual(await records(), original);
  assert.equal(await image('en:B'), 'B artwork');
  console.log('PASS slow failed Undo pauses expiry, shows feedback and preserves retry');

  await c.evaluate(`holdArtworkRead = true; window.pendingRemoval = ChaseDB.remove('en:B'); void 0;`);
  await c.wait(`typeof releaseArtworkRead === 'function'`);
  await c.evaluate(`(async () => {
    await ChaseDB.toggleStar('en:B');
    await ChaseDB.setNote('en:B', 'Edited while copying', 1);
    releaseArtworkRead();
    const result = await pendingRemoval;
    await ChaseDB.undoRemove(result.value);
  })()`);
  const concurrent = await records();
  assert.equal(concurrent[1].starred, false);
  assert.equal(concurrent[1].note, 'Edited while copying');
  assert.equal(await image('en:B'), 'B artwork');
  console.log('PASS edits made while artwork is copied survive removal and Undo');

  await c.evaluate(`releaseArtworkRead = null; holdArtworkRead = true; pendingRemoval = ChaseDB.remove('en:B'); void 0;`);
  await c.wait(`typeof releaseArtworkRead === 'function'`);
  await c.evaluate(`(async () => {
    await ChaseDB.restoreBackup(['A', 'B', 'C'].map(id => fixtureRecord(id, id + ' replacement', 2)));
    releaseArtworkRead();
    const result = await pendingRemoval;
    await ChaseDB.undoRemove(result.value);
  })()`);
  assert.equal((await records())[1].createdAt, 2);
  assert.equal(await image('en:B'), 'B replacement', 'A replacement record cannot inherit the old artwork snapshot');
  console.log('PASS concurrent record replacement retries the artwork snapshot');

  await c.evaluate(`(async () => {
    await ChaseDB.restoreBackup([fixtureRecord('A', null, 3)]);
    const removed = (await ChaseDB.remove('en:A')).value;
    await ChaseDB.undoRemove(removed);
  })()`);
  assert.equal((await records())[0].hasImage, false);
  assert.equal(await image('en:A'), undefined);
  console.log('PASS cards without artwork still support removal and Undo');

  await c.evaluate(`ChaseDB.restoreBackup(['A', 'B', 'C'].map(id => fixtureRecord(id, id + ' atomic', 4)))`);
  const beforeFailure = await records();
  const failure = await c.evaluate(`(async () => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(record, ...args) {
      if (this.name === 'cards' && record.id === 'en:C') throw new DOMException('Fixture quota', 'QuotaExceededError');
      return put.call(this, record, ...args);
    };
    try { await ChaseDB.remove('en:B'); return null; }
    catch (error) { return error.name; }
    finally { IDBObjectStore.prototype.put = put; }
  })()`);
  assert.equal(failure, 'QuotaExceededError');
  assert.deepEqual(await records(), beforeFailure);
  assert.equal(await image('en:B'), 'B atomic');
  console.log('PASS failed removal rolls back metadata and artwork together');

  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await c.evaluate(`(() => {
    const bar = document.querySelector('#toast');
    window.toastAnimations = [];
    window.originalToastAnimate = bar.animate;
    bar.animate = function(keyframes, options) {
      toastAnimations.push({ keyframes, options });
      return originalToastAnimate.call(this, keyframes, options);
    };
  })()`);
  await open('en:A');
  await c.wait(`document.querySelector('#toast').hidden`);
  await c.click('#card-action');
  await readyUndo();
  await c.wait(`!document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:B'`);
  assert.equal(await c.evaluate(`toastAnimations.length`), 0, 'Initial toast entrance relies on CSS without duplicating WAAPI');
  const toastTop = await c.evaluate(`document.querySelector('#toast').getBoundingClientRect().top`);
  await c.click('#card-action');
  await readyUndo();
  await c.wait(`!document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:C'`);
  assert.deepEqual(await c.evaluate(`toastAnimations`), [
    { keyframes: [{ opacity: 0 }, { opacity: 1 }], options: { duration: 180, easing: 'ease-out' } }
  ]);
  assert.equal(await c.evaluate(`document.querySelector('#toast').getBoundingClientRect().top`), toastTop);
  await c.click('#undo');
  await c.wait(`document.querySelector('#undo').hidden && document.querySelector('#toast-message').textContent==='Card restored.' && history.state.chaseViewer==='en:B'`);
  assert.equal(await c.evaluate(`toastAnimations.length`), 2, 'Replacing a visible toast with Card restored replays the fade-in');
  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await c.click('#card-action');
  await readyUndo();
  await c.wait(`!document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:C'`);
  assert.equal(await c.evaluate(`toastAnimations.length`), 2, 'Reduced motion skips the toast replay animation');
  await c.click('#undo');
  await c.wait(`document.querySelector('#undo').hidden && history.state.chaseViewer==='en:B'`);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await c.evaluate(`(async () => {
    document.querySelector('#toast').animate = originalToastAnimate;
    await ChaseDB.restoreBackup(['A', 'B', 'C'].map(id => fixtureRecord(id, id + ' atomic', 4)));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===3`);
  console.log('PASS consecutive toasts replay the 0 -> 1 fade-in and respect reduced motion');

  await c.evaluate(`
    window.nativeTimeout2 = window.setTimeout;
    window.setTimeout = (callback, delay, ...args) => nativeTimeout2(callback, delay === 7000 ? 1500 : delay, ...args);
    window.originalCreateBackup = ChaseBackup.create;
    ChaseBackup.create = async () => { throw new Error('Fixture export failure'); };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
  `);
  await open('en:B');
  await c.click('#card-action');
  await readyUndo();
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden`);
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.click('#save-backup');
  await c.wait(`!document.querySelector('#menu-toggle').disabled`);
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  await c.click('#share-all');
  await c.wait(`!document.querySelector('#share-dialog').open`);
  assert.equal(await c.evaluate(`!document.querySelector('#undo').hidden`), true, 'Both events happened while Undo was still active');
  await c.wait(`document.querySelector('#undo').hidden && !document.querySelector('#toast').hidden`);
  assert.equal(await message(), "Couldn't save backup.");
  assert.equal(await c.evaluate(`document.querySelector('#toast').dataset.tone`), 'error');
  await c.evaluate(`window.setTimeout = nativeTimeout2; ChaseBackup.create = originalCreateBackup;`);
  console.log('PASS neutral toasts during Undo never erase a deferred error toast');

  // If another tab re-adds the removed card, Undo clears quietly without claiming Card restored.
  await c.evaluate(`(async () => {
    await ChaseDB.restoreBackup(['A', 'B'].map(id => fixtureRecord(id, id + ' readd', 10)));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 2`);
  await open('en:B');
  await c.click('#card-action');
  await readyUndo();
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden`);
  await c.evaluate(`ChaseDB.append({ id: 'B', language: 'en', name: 'B', localId: 'B', image: null, setName: '', tcgplayerPrice: null })`);
  await c.click('#undo');
  await c.wait(`document.querySelector('#toast').hidden`);
  assert.equal(await message(), '', 'Undo does not show Card restored when another tab already re-added the card');
  console.log('PASS Undo clears quietly when another tab already re-added the card');

  assert.deepEqual(c.errors, []);
} finally { await c.close(); }
