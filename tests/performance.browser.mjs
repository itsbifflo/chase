import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5522/';
const evaluate = c.evaluate;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const ids = () => evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`);
const settled = () => c.wait(`Array.from(document.querySelectorAll('#grid .card-tile')).every(tile => tile.getAnimations().length === 0)`);
const records = () => evaluate(`ChaseDB.list()`);
const snapshot = () => evaluate(`(async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('chase-cards');
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  const stores = Array.from(db.objectStoreNames);
  const tx = db.transaction(stores);
  const cards = tx.objectStore('cards').getAll();
  const images = stores.includes('card_images') ? tx.objectStore('card_images').getAll() : null;
  await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
  db.close();
  return { version: db.version, cards: cards.result,
    images: await Promise.all((images?.result || []).map(async ({id, blob}) => ({id, type: blob.type, bytes: await blob.text()}))) };
})()`);
const center = selector => evaluate(`(() => {
  const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
  return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2};
})()`);
const mouse = (type, point, buttons = 1) => c.send('Input.dispatchMouseEvent', {
  type, ...point, button: 'left', buttons, clickCount: 1
});

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    localStorage.setItem('chase-pokemon-catalog:en',JSON.stringify({
      ids:{updatedAt:Date.now(),values:[1]},names:{updatedAt:Date.now(),values:[[1,'Bulbasaur']]}
    }));
  ` });
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*', 'https://assets.tcgdex.net/*'] });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 448, height: 875, deviceScaleFactor: 1, mobile: true });
  for (const version of [1, 2]) {
    await c.send('Page.navigate', { url: new URL('manifest.json', appURL).href });
    await c.wait(`location.pathname.endsWith('/manifest.json')`);
    await evaluate(`(async () => {
      const stores = ${JSON.stringify(version === 1 ? ['cards'] : ['cards', 'card_images'])};
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('chase-cards', ${version});
        request.onupgradeneeded = () => {
          for (const name of stores) request.result.createObjectStore(name, { keyPath: 'id' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const id = 'en:retired';
      const card = { id: 'retired', language: 'en', name: 'Retired card', localId: '1', image: null, setName: '', tcgplayerPrice: null };
      const tx = db.transaction(stores, 'readwrite');
      const hasImage = stores.includes('card_images');
      tx.objectStore('cards').put({ id, card, hasImage, starred: true, note: 'Retired note', order: 0, createdAt: 1 });
      if (hasImage) tx.objectStore('card_images').put({ id, blob: new Blob(['retired artwork'], { type: 'image/png' }) });
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
      db.close();
    })()`);
    const retired = await snapshot();
    await c.send('Page.navigate', { url: appURL });
    await c.wait(`typeof ChaseDB !== 'undefined' && document.querySelector('#storage-retry')?.hidden === false`);
    assert.deepEqual(await snapshot(), retired);
    await evaluate(`new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase('chase-cards');
      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Test database is still open'));
    })`);
  }
  await c.click('#storage-retry');
  await c.wait(`document.querySelector('#storage-retry').hidden`);
  assert.deepEqual(await records(), []);
  assert.deepEqual(await snapshot(), { version: 1, cards: [], images: [] });
  console.log('PASS retired schemas stay intact until deletion; retry creates an empty version 1 database');
  await evaluate(`(async () => {
    window.fixtureCard = id => ({id, language:'en', name:id, localId:'1', image:null, setName:'', tcgplayerPrice:null});
    window.fixtureRecord = (id, blob, starred = false, order = 0) => ({id:'en:'+id, card:fixtureCard(id), blob, starred, note:'', order, createdAt:1});
    ChaseCards.detail = async card => card;
    await ChaseDB.restoreBackup(['A', 'hidden', 'B', 'C'].map((id, order) =>
      fixtureRecord(id, new Blob([id+' artwork'], {type:'image/png'}), id==='A', order)));
    await ChaseDB.list();
  })()`);
  const stored = await snapshot();
  assert.equal(stored.version, 1);
  assert.ok(stored.cards.every(item => item.hasImage && !('blob' in item)));
  assert.deepEqual(stored.images.map(item => item.bytes), ['A artwork', 'B artwork', 'C artwork', 'hidden artwork']);
  assert.equal(stored.cards.find(item => item.id === 'en:A').starred, true);
  assert.equal(stored.cards.find(item => item.id === 'en:C').starred, false);
  console.log('PASS the current database stores artwork separately from metadata and preserves stars and order');

  await evaluate(`
    window.imageOps = [];
    const originals = new Map();
    for (const name of ['get', 'getAll', 'put', 'delete', 'clear']) {
      const original = IDBObjectStore.prototype[name]; originals.set(name, original);
      IDBObjectStore.prototype[name] = function (...args) {
        if (this.name === 'card_images') imageOps.push({name, id:args[0]?.id || args[0]});
        return original.apply(this, args);
      };
    }
    window.restoreStoreMethods = () => { for (const [name, original] of originals) IDBObjectStore.prototype[name] = original; };
  `);
  const edited = await evaluate(`(async () => {
    await ChaseDB.toggleStar('en:B');
    await ChaseDB.updateCard({...fixtureCard('A'), setName:'Updated metadata'});
    await ChaseDB.reorder('en:B', 'en:A');
    await Promise.all([ChaseDB.toggleStar('en:A'), ChaseDB.toggleStar('en:A')]);
    const items = await ChaseDB.list();
    await ChaseBackup.create(items);
    return {items, imageOps};
  })()`);
  assert.deepEqual(edited.imageOps, []);
  assert.deepEqual(edited.items.map(item => item.id), ['en:B', 'en:A', 'en:hidden', 'en:C']);
  assert.ok(edited.items.every(item => !('blob' in item)));
  assert.equal(edited.items[1].starred, true);
  assert.deepEqual((await snapshot()).images, stored.images);
  console.log('PASS listing, stars, price updates, filtered ordering, and export never access images');

  const removed = await evaluate(`(async () => {
    imageOps = [];
    window.deletion = (await ChaseDB.remove('en:B')).value;
    return {id:deletion.item.id, index:deletion.index, bytes:await deletion.item.blob.text(), imageOps};
  })()`);
  assert.deepEqual(removed, {id:'en:B', index:0, bytes:'B artwork', imageOps:[{name:'get', id:'en:B'}, {name:'delete', id:'en:B'}]});
  assert.equal(await evaluate(`ChaseDB.image('en:B')`), null);
  await evaluate(`ChaseDB.undoRemove(deletion)`);
  const restored = await snapshot();
  assert.deepEqual(await records(), edited.items);
  assert.deepEqual(restored.images, stored.images);

  const rejected = await evaluate(`(async () => {
    let invalid = false, quota = false;
    try { await ChaseDB.restoreBackup([fixtureRecord('new', new Blob(['new'])), {...fixtureRecord('invalid', new Blob(['bad'])), card:null}]); }
    catch { invalid = true; }
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (item, ...args) {
      if (this.name === 'card_images' && item.id === 'en:quota') throw new DOMException('Fixture quota', 'QuotaExceededError');
      return put.call(this, item, ...args);
    };
    try { await ChaseDB.append(fixtureCard('quota'), new Blob(['image'], {type:'image/png'})); }
    catch { quota = true; }
    finally { IDBObjectStore.prototype.put = put; }
    return {invalid, quota};
  })()`);
  assert.deepEqual(rejected, {invalid:true, quota:true});
  assert.deepEqual(await snapshot(), restored);
  await evaluate(`ChaseDB.append(fixtureCard('B'), new Blob(['replacement'], {type:'image/png'}))`);
  assert.deepEqual(await snapshot(), restored);
  await evaluate(`ChaseDB.restoreBackup([fixtureRecord('replacement', new Blob(['replacement artwork'], {type:'image/png'}))])`);
  assert.deepEqual((await snapshot()).images, [{id:'en:replacement', type:'image/png', bytes:'replacement artwork'}]);
  await evaluate(`ChaseDB.restoreBackup([])`);
  assert.deepEqual((await snapshot()).images, []);
  await evaluate(`restoreStoreMethods()`);
  console.log('PASS delete/Undo preserve artwork; failed writes roll back both stores; imports remove obsolete images');

  await evaluate(`(async () => {
    window.smallArtwork = await (await fetch('/assets/icon-192.png')).blob();
    window.largeArtwork = await (await fetch('/assets/icon-512.png')).blob();
    window.originalImage = ChaseDB.image;
    window.localReads = [];
    ChaseDB.image = id => { localReads.push(id); return originalImage(id); };
    await ChaseDB.restoreBackup(Array.from({length:40}, (_, i) => fixtureRecord('card-'+i, smallArtwork, false, i)));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 40 && document.querySelector('#grid img').naturalWidth === 192`);
  const nearby = await evaluate(`localReads`);
  assert.ok(nearby.length > 0 && nearby.length < 20, 'load nearby artwork instead of the full collection');
  assert.ok(!nearby.includes('en:card-39'));
  await c.click('#grid .card-tile:last-child');
  await c.wait(`document.querySelector('#viewer-image').dataset.id === 'en:card-39' && document.querySelector('#viewer-image').naturalWidth === 192`);
  assert.ok((await evaluate(`localReads`)).includes('en:card-39'));
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  console.log('PASS only nearby tiles load artwork; the viewer can load an offscreen saved card');

  // Closing the viewer reveals the last card; scroll the drag fixtures back into view.
  await evaluate(`document.querySelector('#grid .card-tile').scrollIntoView({block:'nearest', behavior:'instant'})`);
  const start = await center('#grid .card-tile');
  const end = await center('#grid .card-tile:nth-child(2)');
  const beforeDrag = await ids();
  await evaluate(`
    window.geometryReads = 0;
    const descriptors = new Map();
    for (const name of ['offsetLeft', 'offsetTop', 'offsetWidth', 'offsetHeight']) {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name); descriptors.set(name, descriptor);
      Object.defineProperty(HTMLElement.prototype, name, {...descriptor, get() {
        if (this.parentElement?.id === 'grid') geometryReads++;
        return descriptor.get.call(this);
      }});
    }
    const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
    let sequence = 0; const frames = new Map();
    window.requestAnimationFrame = callback => { frames.set(++sequence, callback); return sequence; };
    window.cancelAnimationFrame = id => frames.delete(id);
    window.flushDragFrame = () => { const [id, callback] = frames.entries().next().value; frames.delete(id); callback(performance.now()); };
    window.restoreDragInstrumentation = () => {
      for (const [name, descriptor] of descriptors) Object.defineProperty(HTMLElement.prototype, name, descriptor);
      window.requestAnimationFrame = request; window.cancelAnimationFrame = cancel;
    };
    document.querySelector('#grid').addEventListener('pointerdown', event => {window.dragPointerId = event.pointerId;}, {once:true});
  `);
  await mouse('mousePressed', start);
  await mouse('mouseMoved', {x:start.x+12, y:start.y});
  const initialReads = await evaluate(`geometryReads`);
  assert.equal(initialReads, beforeDrag.length * 4);
  await evaluate(`
    for (let i=0; i<100; i++) document.dispatchEvent(new PointerEvent('pointermove', {
      bubbles:true, pointerId:dragPointerId, pointerType:'mouse', isPrimary:true,
      clientX:${start.x}+12+i/20, clientY:${start.y}, buttons:1
    }));
  `);
  assert.equal(await evaluate(`geometryReads`), initialReads);
  await evaluate(`flushDragFrame()`);
  assert.equal(await evaluate(`geometryReads`), initialReads, 'steady dragging must use cached geometry');
  assert.equal(await evaluate(`(() => {
    const style = getComputedStyle(document.querySelector('.drag-ghost'));
    const position = new DOMMatrixReadOnly(style.transform);
    return Math.abs(position.m41 - parseFloat(style.getPropertyValue('--drag-x'))) < 0.01 &&
      Math.abs(position.m42 - parseFloat(style.getPropertyValue('--drag-y'))) < 0.01;
  })()`), true, 'The drag ghost renders at the current pointer position');
  await mouse('mouseMoved', {x:end.x+20, y:end.y});
  await mouse('mouseReleased', {x:end.x+20, y:end.y}, 0);
  assert.equal(await evaluate(`geometryReads`), initialReads * 2, 'remeasure once after an actual slot change');
  await evaluate(`restoreDragInstrumentation()`);
  const expectedDrag = [beforeDrag[1], beforeDrag[0], ...beforeDrag.slice(2)];
  await c.wait(`ChaseDB.list().then(items => items[0].id === ${JSON.stringify(expectedDrag[0])})`);
  assert.deepEqual(await ids(), expectedDrag);
  assert.deepEqual((await records()).map(item => item.id), expectedDrag);
  console.log('PASS pointer bursts use cached geometry; a queued final move persists on release');

  await settled();
  const scrollStart = await center('#grid .card-tile');
  await mouse('mousePressed', scrollStart);
  await mouse('mouseMoved', {x:scrollStart.x, y:860});
  try {
    await c.wait(`document.querySelector('#content').scrollTop > 1200 && Array.from(document.querySelectorAll('#grid .card-tile')).findIndex(tile => tile.dataset.id === ${JSON.stringify(expectedDrag[0])}) > 5`);
  } catch (error) {
    console.log('Auto-scroll state:', await evaluate(`({scroll:document.querySelector('#content').scrollTop, height:innerHeight, dragging:document.body.classList.contains('is-dragging'), viewer:!document.querySelector('#viewer').hidden, order:Array.from(document.querySelectorAll('#grid .card-tile'), tile=>tile.dataset.id)})`));
    throw error;
  }
  await mouse('mouseReleased', {x:scrollStart.x, y:860}, 0);
  const scrolledOrder = await ids();
  await c.wait(`ChaseDB.list().then(items => JSON.stringify(items.map(item => item.id)) === ${JSON.stringify(JSON.stringify(scrolledOrder))})`);
  await evaluate(`document.querySelector('#content').scrollTo(0, 0)`);
  await settled();
  const cancelStart = await center('#grid .card-tile');
  const cancelEnd = await center('#grid .card-tile:nth-child(2)');
  await mouse('mousePressed', cancelStart);
  await mouse('mouseMoved', {x:cancelEnd.x+20, y:cancelEnd.y});
  await c.wait(`document.body.classList.contains('is-dragging') && document.querySelector('#grid .card-tile').dataset.id !== ${JSON.stringify(scrolledOrder[0])}`);
  await c.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
  await mouse('mouseReleased', cancelEnd, 0);
  assert.deepEqual(await ids(), scrolledOrder);
  assert.deepEqual((await records()).map(item => item.id), scrolledOrder);
  console.log('PASS stationary-pointer auto-scroll advances slots; cancel restores the original order');

  await settled();
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:2});
  const touchStart = await center('#grid .card-tile');
  const touchEnd = await center('#grid .card-tile:nth-child(2)');
  await c.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[touchStart]});
  await c.wait(`document.body.classList.contains('is-dragging')`);
  await c.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:[{x:touchEnd.x+20, y:touchEnd.y}]});
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
  const touchOrder = [scrolledOrder[1], scrolledOrder[0], ...scrolledOrder.slice(2)];
  await c.wait(`ChaseDB.list().then(items => items[0].id === ${JSON.stringify(touchOrder[0])})`);
  assert.deepEqual(await ids(), touchOrder);
  console.log('PASS touch hold-and-drag preserves the final slot');

  await evaluate(`(async () => {
    window.fixtureChannel = new BroadcastChannel('chase-changes');
    let held = false;
    ChaseDB.image = async id => {
      const blob = await originalImage(id);
      if (id === 'en:race' && !held) {
        held = true;
        return new Promise(resolve => {window.releaseOldImage = () => resolve(blob);});
      }
      return blob;
    };
    await ChaseDB.restoreBackup([fixtureRecord('race', smallArtwork)]);
    fixtureChannel.postMessage('restored');
  })()`);
  await c.wait(`typeof releaseOldImage === 'function'`);
  await evaluate(`(async () => {
    await ChaseDB.restoreBackup([fixtureRecord('race', largeArtwork)]);
    fixtureChannel.postMessage('restored');
  })()`);
  await c.wait(`document.querySelector('#grid img').naturalWidth === 512`);
  await evaluate(`releaseOldImage()`);
  await pause(100);
  assert.equal(await evaluate(`document.querySelector('#grid img').naturalWidth`), 512);
  // Wait past the 400ms post-drag click suppression guard before opening the viewer.
  await pause(450);
  await c.click('#grid .card-tile');
  await c.wait(`document.querySelector('#viewer-image').naturalWidth === 512`);
  console.log('PASS an old image read cannot overwrite artwork restored under the same card ID');

  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.send('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  for (const trigger of ['channel', 'focus']) {
    await evaluate(`(async () => {
      await ChaseDB.restoreBackup([fixtureRecord('${trigger}-artwork', null)]);
      fixtureChannel.postMessage('restored');
    })()`);
    await c.wait(`document.querySelector('#grid .card-tile')?.dataset.id==='en:${trigger}-artwork' && document.querySelector('#grid .card-tile').dataset.localImage==='false'`);
    await evaluate(`(async () => {
      await ChaseDB.saveImage('en:${trigger}-artwork', largeArtwork, 1);
      ${trigger === 'channel' ? "fixtureChannel.postMessage('changed')" : "window.dispatchEvent(new Event('focus'))"};
    })()`);
    await c.wait(`document.querySelector('#grid .card-tile').dataset.localImage==='true' && document.querySelector('#grid img').naturalWidth===512`);
    assert.deepEqual((await records()).map(item=>[item.id,item.starred,item.order,item.createdAt]), [[`en:${trigger}-artwork`,false,0,1]]);
  }
  await evaluate(`fixtureChannel.close()`);
  console.log('PASS artwork-only changes refresh on another tab notification and focus, including offline');

  await c.send('Network.emulateNetworkConditions', {offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await evaluate(`(async () => {
    window.raceChannel = new BroadcastChannel('chase-changes');
    const origImageURL = ChaseCards.imageURL;
    const origDownload = ChaseCards.download;
    const origDecode = HTMLImageElement.prototype.decode;
    window.holdPreviewDecode = true;
    window.previewDecodeWaits = [];
    ChaseCards.imageURL = (card, quality = 'high') => card.id === 'decode-race' && quality === 'low'
      ? '/assets/icon-192.png' : origImageURL(card, quality);
    ChaseCards.download = () => new Promise(() => {});
    HTMLImageElement.prototype.decode = function() {
      if (window.holdPreviewDecode && this.getAttribute('src') === '/assets/icon-192.png') {
        return new Promise(resolve => { window.previewDecodeWaits.push(resolve); });
      }
      return origDecode.call(this);
    };
    window.restoreRaceMocks = () => {
      ChaseCards.imageURL = origImageURL;
      ChaseCards.download = origDownload;
      HTMLImageElement.prototype.decode = origDecode;
    };
    await ChaseDB.restoreBackup([fixtureRecord('decode-race', null)]);
    raceChannel.postMessage('restored');
  })()`);
  await c.wait(`window.previewDecodeWaits.length > 0 && document.querySelector('#grid .card-tile')?.dataset.localImage === 'false'`);
  await evaluate(`(async () => {
    await ChaseDB.saveImage('en:decode-race', largeArtwork, 1);
    raceChannel.postMessage('changed');
  })()`);
  await c.wait(`document.querySelector('#grid .card-tile')?.dataset.localImage === 'true'`);
  await evaluate(`window.holdPreviewDecode = false; window.previewDecodeWaits.splice(0).forEach(resolve => resolve());`);
  await c.wait(`document.querySelector('#grid img').getAttribute('src')?.startsWith('blob:') && document.querySelector('#grid img').naturalWidth === 512 && !document.querySelector('#grid .card-tile').classList.contains('is-loading')`);
  await evaluate(`restoreRaceMocks(); raceChannel.close();`);
  console.log('PASS local artwork arriving mid-preview-decode still upgrades to the saved blob');

  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await evaluate(`(() => {
    window.broadcastEvents = [];
    window.broadcastObserver = new BroadcastChannel('chase-changes');
    broadcastObserver.onmessage = ({ data }) => broadcastEvents.push({ data, at: performance.now() });
    window.starClickAt = performance.now();
  })()`);
  await c.click('#star-card');
  await c.wait(`window.broadcastEvents.length === 1 && window.broadcastEvents[0].data === 'changed'`);
  assert.ok(await evaluate(`window.broadcastEvents[0].at - window.starClickAt < 90`), 'Single saves notify sibling tabs immediately without waiting for a trailing timer');
  await evaluate(`broadcastObserver.close()`);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  console.log('PASS single-action writes notify sibling tabs immediately on the leading edge');

  assert.deepEqual(c.errors, []);
} finally {
  await c.close();
}
