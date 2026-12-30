import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const [thumbnail, artwork] = await Promise.all(['192', '512'].map(async size =>
  (await readFile(new URL(`../assets/icon-${size}.png`, import.meta.url))).toString('base64')));
const requested = [];
const held = new Map();
const routing = new Set();
const routeErrors = [];
let holdFullImages = true;
const fulfill = (requestId, body, responseCode = 200) => c.send('Fetch.fulfillRequest', {
  requestId, responseCode, body,
  responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Cache-Control', value: 'no-store' }]
});
const release = async path => {
  await c.wait(`document.querySelector('#viewer').hidden===false`);
  assert.ok(held.has(path), `expected a pending full image: ${path}`);
  const requestId = held.get(path);
  held.delete(path);
  await fulfill(requestId, artwork);
  await c.wait(`document.querySelector('#viewer-image').naturalWidth===512 && document.querySelector('#viewer-content').dataset.loading==='false'`);
};
const closeViewer = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
c.on('Fetch.requestPaused', ({ requestId, request }) => {
  const path = new URL(request.url).pathname;
  requested.push(path);
  let operation;
  if (request.url.startsWith('https://assets.tcgdex.net/') || path === '/card-image/4.jpg') {
    operation = fulfill(requestId, '', 404);
  } else if (path.endsWith('-low.jpg')) {
    operation = fulfill(requestId, thumbnail);
  } else if (holdFullImages) {
    held.set(path, requestId);
    return;
  } else operation = fulfill(requestId, artwork);
  operation = operation.catch(error => {
    // Swapping a recovered tile to its saved blob can cancel its old request.
    if (!error.message.includes('Invalid InterceptionId.')) routeErrors.push(error);
  }).finally(() => routing.delete(operation));
  routing.add(operation);
});

try {
  await c.installServiceWorker(appURL);
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*'] });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*/card-image/*' }, { urlPattern: 'https://assets.tcgdex.net/*' }] });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`typeof ChaseCards !== 'undefined' && document.querySelector('#grid').dataset.loading==='false' && navigator.serviceWorker.controller`);
  const legacy = await c.evaluate(`(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('chase-cards');
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    const legacy = ['A1', 'A1a', 'A2', 'A2a', 'A2b', 'A3', 'A3a', 'A3b', 'A4', 'A4a', 'B1', 'B1a', 'B2', 'B2a', 'P-A', 'P-B'].map((set, order) => ({
      id: 'en:' + set + '-037', card: { id: set + '-037', language: 'en', name: 'Pocket', localId: '037', setName: '', tcgplayerPrice: null,
        image: order % 2 ? null : 'https://assets.tcgdex.net/en/tcgp/' + set + '/037' },
      hasImage: false, starred: true, order, createdAt: 1
    }));
    const write = db.transaction('cards', 'readwrite');
    for (const item of legacy) write.objectStore('cards').put(item);
    await new Promise((resolve, reject) => { write.oncomplete = resolve; write.onabort = () => reject(write.error); });
    const listed = await ChaseDB.list();
    const changed = await ChaseDB.reorder();
    const backup = JSON.parse(await (await ChaseBackup.create(legacy)).text());
    const read = db.transaction('cards');
    const count = read.objectStore('cards').count();
    await new Promise(resolve => { read.oncomplete = resolve; });
    window.dispatchEvent(new Event('focus'));
    db.close();
    return { listed, changed: changed.items, backup: backup.cards, retained: count.result };
  })()`);
  assert.deepEqual(legacy, { listed: [], changed: [], backup: [], retained: 16 });
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===0`);
  console.log('PASS all Pocket set families stay out of saved lists and backups, including old records without artwork');
  await c.evaluate(`
    const price = productId => ({ amount: 12, productId, updated: null });
    const fixtures = ['missing', 'broken', 'known', 'failed', 'later', 'jumbo'].map((id, index) => ({
      id: 'en:' + id, card: { id, language: 'en', name: id, localId: String(index + 1), setName: '',
        image: id === 'broken' ? 'https://assets.tcgdex.net/en/test/broken' : null,
        tcgplayerPrice: index < 2 || index > 3 ? null : price(index + 1) }
    }));
    ChaseCards.search = async () => fixtures;
    ChaseCards.detail = async card => {
      const fixture = fixtures.find(item => item.card.id === card.id).card;
      return { ...fixture, tcgplayerPrice: price(['later', 'jumbo'].includes(card.id) ? null : Number(fixture.localId)),
        imageProductId: card.id === 'later' ? 562088 : card.id === 'jumbo' ? 678659 : null };
    };
    document.querySelector('#search').value = 'fixture';
    document.querySelector('#search').dispatchEvent(new Event('input'));
    document.querySelector('#search-form').requestSubmit();
  `);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===6 && Array.from(document.querySelectorAll('#grid img')).every(img=>img.complete && img.naturalWidth===192 && !img.hidden)`);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#grid img'),img=>img.getAttribute('src'))`),
    [1, 2, 3, 4, 562088, 678659].map(id => `./card-image/${id}-low.jpg`));
  assert.ok(requested.includes('/en/test/broken/low.webp'), 'broken TCGdex artwork must exercise thumbnail recovery');
  assert.deepEqual(requested.filter(path => /^\/card-image\/\d+\.jpg$/.test(path)), []);
  console.log('PASS missing, broken, and mapped artwork use only small fallback images in search');

  await c.click('#grid .card-tile:nth-child(5)');
  await c.wait(`document.querySelector('#viewer-image').getAttribute('src')==='./card-image/562088-low.jpg'`);
  for (let i = 0; i < 100 && !held.has('/card-image/562088.jpg'); i++) await new Promise(resolve => setTimeout(resolve, 50));
  await release('/card-image/562088.jpg');
  assert.equal(await c.evaluate(`document.querySelector('#viewer-image').getAttribute('src')`), './card-image/562088.jpg');
  await c.click('#card-action');
  for (let i = 0; i < 100 && !held.has('/card-image/562088.jpg'); i++) await new Promise(resolve => setTimeout(resolve, 50));
  await release('/card-image/562088.jpg');
  await c.wait(`ChaseDB.list().then(items=>items.length===1 && items[0].hasImage)`);
  const exported = await c.evaluate(`ChaseDB.list().then(items=>ChaseBackup.create(items)).then(file=>file.text())`);
  holdFullImages = false;
  assert.equal(await c.evaluate(`(async()=>{const [record]=await ChaseBackup.read(new Blob([${JSON.stringify(exported)}])); const detail=await ChaseCards.detail(record.card); const blob=await ChaseCards.download(detail); const image=await createImageBitmap(blob); const width=image.width; image.close(); return width;})()`), 512);
  await c.click('#card-action');
  await c.wait(`ChaseDB.list().then(items=>items.length===0)`);
  await closeViewer();
  holdFullImages = true;
  assert.ok(requested.every(path => !path.startsWith('/card-image/card/')));
  console.log('PASS later and jumbo mappings use the simple image proxy in thumbnails, fullscreen, saving, and backups');

  await c.click('#grid .card-tile');
  assert.equal(await c.evaluate(`document.querySelector('#viewer-image').getAttribute('src')`), './card-image/1-low.jpg');
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#viewer-image')).visibility`), 'visible');
  await c.wait(`document.querySelector('#viewer-content').dataset.loading==='true'`);
  for (let i = 0; i < 100 && !held.has('/card-image/1.jpg'); i++) await new Promise(resolve => setTimeout(resolve, 50));
  await release('/card-image/1.jpg');
  assert.equal(await c.evaluate(`document.querySelector('#viewer-image').getAttribute('src')`), './card-image/1.jpg');
  console.log('PASS fullscreen keeps the small fallback visible until the full image is decoded');

  await c.click('#viewer-next');
  assert.equal(await c.evaluate(`document.querySelector('#viewer-image').getAttribute('src')`), './card-image/2-low.jpg');
  for (let i = 0; i < 100 && !held.has('/card-image/2.jpg'); i++) await new Promise(resolve => setTimeout(resolve, 50));
  await release('/card-image/2.jpg');
  assert.ok(requested.includes('/en/test/broken/high.webp'));
  assert.equal(await c.evaluate(`document.querySelector('#viewer-image').getAttribute('src')`), './card-image/2.jpg');
  console.log('PASS broken primary fullscreen artwork also upgrades to the full fallback');

  await closeViewer();
  await c.click('#grid .card-tile:nth-child(4)');
  await c.wait(`document.querySelector('#viewer-content').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`document.querySelector('#viewer-image').getAttribute('src')`), './card-image/4-low.jpg');
  assert.equal(await c.evaluate(`document.querySelector('#viewer-placeholder').hidden`), true);
  console.log('PASS failed full artwork preserves the small fallback');

  await closeViewer();
  holdFullImages = false;
  await c.click('#grid .card-tile');
  await c.wait(`document.querySelector('#viewer-image').naturalWidth===512`);
  await c.click('#card-action');
  await c.wait(`ChaseDB.list().then(items=>items.length===1 && items[0].hasImage)`);
  assert.equal(await c.evaluate(`(async()=>{const bitmap=await createImageBitmap(await ChaseDB.image('en:missing'));const width=bitmap.width;bitmap.close();return width;})()`), 512);
  await c.wait(`document.querySelector('#grid .card-tile img').getAttribute('src')?.startsWith('blob:') && document.querySelector('#grid .card-tile img').naturalWidth===512`);
  console.log('PASS saving stores the full image and upgrades the search tile to local artwork');

  await closeViewer();
  const beforeOffline = requested.length;
  await c.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await c.send('Page.reload', {});
  try {
    await c.wait(`typeof ChaseDB !== 'undefined' && document.querySelectorAll('#grid .card-tile').length===1 && document.querySelector('#grid img').naturalWidth===512`);
  } catch (error) {
    console.log('Offline launch:', await c.evaluate(`({online:navigator.onLine,state:history.state,search:document.querySelector('#search').value,
      message:document.querySelector('#empty').textContent,tiles:document.querySelectorAll('#grid .card-tile').length,
      source:document.querySelector('#grid img')?.src,width:document.querySelector('#grid img')?.naturalWidth})`));
    throw error;
  }
  await c.wait(`!history.state?.chaseSearch`);
  await c.click('#grid .card-tile');
  await c.wait(`document.querySelector('#viewer-image').naturalWidth===512 && document.querySelector('#viewer-image').getAttribute('src')?.startsWith('blob:')`);
  assert.equal(requested.length, beforeOffline);
  await closeViewer();

  // Removing and re-adding the same card ID with a newer createdAt and new artwork invalidates the cached blob URL.
  await c.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const beforeReplaceSrc = await c.evaluate(`document.querySelector('#grid .card-tile[data-id="en:missing"] img').getAttribute('src')`);
  await c.evaluate(`(async () => {
    const smallBlob = await (await fetch('/assets/icon-192.png')).blob();
    const card = (await ChaseDB.list())[0].card;
    await ChaseDB.remove('en:missing');
    await new Promise(resolve => setTimeout(resolve, 5));
    await ChaseDB.append(card, smallBlob);
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelector('#grid .card-tile[data-id="en:missing"] img').naturalWidth === 192 &&
    document.querySelector('#grid .card-tile[data-id="en:missing"] img').getAttribute('src') !== ${JSON.stringify(beforeReplaceSrc)}`);
  console.log('PASS removing and re-adding a card with new artwork refreshes its cached blob URL');

  // Removing and re-adding the same card ID during an in-flight first artwork read recovers and loads the replacement artwork.
  await c.evaluate(`(async () => {
    const smallBlob = await (await fetch('/assets/icon-192.png')).blob();
    const bigBlob = await (await fetch('/assets/icon-512.png')).blob();
    const origImage = ChaseDB.image;
    let holdFirst = true;
    window.releaseHeldRead = null;
    ChaseDB.image = id => {
      if (id === 'en:race-replace' && holdFirst) {
        holdFirst = false;
        return new Promise(resolve => { window.releaseHeldRead = () => resolve(smallBlob); });
      }
      return origImage(id);
    };
    window.restoreImageMock = () => { ChaseDB.image = origImage; };
    const card = { id: 'race-replace', language: 'en', name: 'Race Replace', localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: null };
    await ChaseDB.restoreBackup([{ id: 'en:race-replace', card, blob: smallBlob, starred: false, note: '', order: 0, createdAt: 100 }]);
    window.dispatchEvent(new Event('focus'));
    window.replacementBlob = bigBlob;
    window.replacementCard = card;
  })()`);
  await c.wait(`typeof window.releaseHeldRead === 'function'`);
  await c.evaluate(`(async () => {
    await ChaseDB.remove('en:race-replace');
    await new Promise(resolve => setTimeout(resolve, 5));
    await ChaseDB.append(window.replacementCard, window.replacementBlob);
    window.dispatchEvent(new Event('focus'));
    window.releaseHeldRead();
  })()`);
  await c.wait(`document.querySelector('#grid .card-tile[data-id="en:race-replace"] img')?.naturalWidth === 512 &&
    !document.querySelector('#grid .card-tile[data-id="en:race-replace"] img').hidden`);
  await c.evaluate(`restoreImageMock(); delete window.releaseHeldRead; delete window.replacementBlob; delete window.replacementCard;`);
  console.log('PASS replacing a card during its first artwork read still loads the replacement artwork');

  // A metadata outage during background thumbnail recovery preserves an already-decoded remote thumbnail.
  await c.evaluate(`(async () => {
    const originalDetail = ChaseCards.detail;
    const originalImageURL = ChaseCards.imageURL;
    ChaseCards.detail = async () => { throw new Error('Metadata outage'); };
    ChaseCards.imageURL = (card, quality = 'high') => card.id === 'keep-thumb' && quality === 'low'
      ? '/assets/icon-192.png' : originalImageURL(card, quality);
    await ChaseDB.restoreBackup([{
      id: 'en:keep-thumb',
      card: { id: 'keep-thumb', language: 'en', name: 'Keep Thumb', localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: null },
      blob: null, starred: false, note: '', order: 0, createdAt: 999
    }]);
    window.dispatchEvent(new Event('focus'));
    window.restoreThumbMocks = () => { ChaseCards.detail = originalDetail; ChaseCards.imageURL = originalImageURL; };
  })()`);
  await c.wait(`document.querySelector('#grid .card-tile[data-id="en:keep-thumb"] img')?.naturalWidth === 192 &&
    !document.querySelector('#grid .card-tile[data-id="en:keep-thumb"] img').hidden`);
  await c.evaluate(`window.dispatchEvent(new Event('focus'))`);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await c.evaluate(`document.querySelector('#grid .card-tile[data-id="en:keep-thumb"] img').hidden`), false,
    'A metadata outage must not hide an already-decoded thumbnail');
  await c.evaluate(`restoreThumbMocks()`);
  console.log('PASS metadata outage preserves an already-decoded thumbnail');

  assert.deepEqual(c.errors, []);
  assert.deepEqual(routeErrors, []);
  console.log('PASS offline reload and fullscreen reuse the saved full image without artwork requests');
} finally {
  await Promise.allSettled(routing);
  await c.close();
}
