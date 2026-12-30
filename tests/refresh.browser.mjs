import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331');
const loaded = () => c.wait(`!!window.ChaseDB && document.querySelector('#grid') && !document.querySelector('#empty').hidden`);
const toastMessage = () => c.evaluate(`document.querySelector('#toast-message').textContent`);
const jobMessage = () => c.evaluate(`document.querySelector('#job-message').textContent`);
const counts = () => c.evaluate(`JSON.parse(localStorage.requests || '{}')`);
const openRefresh = async () => {
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.click('#refresh-saved');
  await c.wait(`document.querySelector('#refresh-dialog').open && !document.querySelector('#menu-dialog').open`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'refresh-close');
};
const startRefresh = async () => {
  await openRefresh();
  await c.click('#refresh-confirm');
  await c.wait(`!document.querySelector('#refresh-dialog').open && !history.state?.chaseSheet`);
};
const finished = () => c.wait(`!document.querySelector('#refresh-saved').disabled && (!document.querySelector('#toast').hidden || !document.querySelector('#job-status').hidden)`);
const seedDetail = async card => c.evaluate(`(async () => {
  const value = ${JSON.stringify(card)};
  const bytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('chase-shared-cache', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('entries', { keyPath: 'key' }).createIndex('at', 'at');
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction('entries', 'readwrite');
    tx.objectStore('entries').put({ key: 'en:' + value.id + ':details', value, bytes, at: Date.now() });
    tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
  }); db.close();
})()`);
const age = async (ids, minutes) => c.evaluate(`(async () => {
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('chase-shared-cache'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction('entries', 'readwrite'); const store = tx.objectStore('entries');
    for (const id of ${JSON.stringify(ids)}) {
      const r = store.get('en:' + id + ':details');
      r.onsuccess = () => { if (r.result) store.put({ ...r.result, at: Date.now() - ${minutes} * 60000 }); };
    }
    tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
  }); db.close();
})()`);
const fixture = `
  const originalFetch = window.fetch.bind(window);
  window.heldDetails = [];
  window.activeDetails = 0;
  window.maxDetails = 0;
  window.fetch = async (input, options) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('https://api.tcgdex.net/v2/en/cards/')) {
      const id = decodeURIComponent(url.split('/').at(-1));
      const requests = JSON.parse(localStorage.requests || '{}');
      requests[id] = (requests[id] || 0) + 1; localStorage.requests = JSON.stringify(requests);
      window.maxDetails = Math.max(window.maxDetails, ++window.activeDetails);
      const price = Number(localStorage.fixturePrice || 20);
      try {
        if (localStorage.hold === 'true') await new Promise(resolve => window.heldDetails.push(resolve));
        if ((localStorage.failures || '').split(',').includes(id)) throw new Error('Fixture outage');
        return Response.json({ id, name: 'Card ' + id, localId: '1', image: 'https://assets.tcgdex.net/en/fixture/' + id,
          set: { name: 'Fixture' }, variants: { normal: true },
          pricing: { tcgplayer: { unit: 'USD', normal: { productId: 101, marketPrice: id === 'refresh-E' ? null : price } },
            cardmarket: { unit: 'EUR', idProduct: 201, avg30: 30 } } });
      } finally { window.activeDetails--; }
    }
    if (url.startsWith('https://api.tcgdex.net/')) return Response.json([]);
    if (url.includes('pokemon_species_names.csv')) return new Response('pokemon_species_id,local_language_id,name,genus\\n');
    if (url.startsWith('https://assets.tcgdex.net/')) {
      localStorage.imageRequests = String(Number(localStorage.imageRequests || 0) + 1);
      if (localStorage.failImages === 'true') throw new Error('Fixture artwork outage');
      return originalFetch('/assets/icon-192.png');
    }
    return originalFetch(input, options);
  };
`;
const ids = Array.from('ABCDEFGH', letter => 'refresh-' + letter);

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: fixture });
  c.on('Fetch.requestPaused', event => c.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' }));
  await c.send('Fetch.enable', { patterns: [{ urlPattern: 'https://assets.tcgdex.net/*' }, { urlPattern: appURL + '/card-image/*' }] });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send('Page.navigate', { url: appURL }); await loaded();
  assert.equal(await c.evaluate(`document.querySelector('#refresh-saved').disabled`), true, 'Empty collections cannot refresh');
  await c.evaluate(`(async () => {
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    const card = id => ({ id, language: 'en', name: 'Card ' + id, localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: { amount: 1, productId: 101, updated: null } });
    await ChaseDB.restoreBackup(${JSON.stringify(ids)}.map((id, order) => ({ id: 'en:' + id, card: card(id), blob, starred: false, note: 'Original note', order, createdAt: 1 })));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await seedDetail({ id: 'refresh-C', language: 'en', name: 'Card refresh-C', localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: { amount: 1, productId: 101, updated: null } });
  await age(['refresh-C'], 61);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 8 && !document.querySelector('#refresh-saved').disabled`);
  await openRefresh();
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#menu-dialog .sheet-option'), button => button.id).slice(2, 5)`),
    ['share-list', 'refresh-saved', 'save-backup']);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#refresh-dialog .sheet-option'), button => button.textContent.trim())`),
    ['refreshRefresh', 'closeCancel']);
  await c.click('#refresh-cancel'); await c.wait(`!document.querySelector('#refresh-dialog').open && !history.state?.chaseSheet`);
  for (const action of ['close', 'escape', 'backdrop', 'back']) {
    await openRefresh();
    if (action === 'close') await c.click('#refresh-close');
    if (action === 'escape') await c.evaluate(`document.querySelector('#refresh-dialog').dispatchEvent(new Event('cancel', { cancelable: true }))`);
    if (action === 'backdrop') await c.evaluate(`document.querySelector('#refresh-dialog').dispatchEvent(new MouseEvent('click', { clientX: 1, clientY: 1, bubbles: true }))`);
    if (action === 'back') await c.evaluate(`history.back()`);
    await c.wait(`!document.querySelector('#refresh-dialog').open && !history.state?.chaseSheet`);
  }
  assert.deepEqual(await counts(), {}, 'Opening and dismissing the confirmation makes no requests');
  console.log('PASS menu placement, empty collection, confirmation and every dismissal');

  await c.evaluate(`localStorage.hold = 'true'; localStorage.failures = 'refresh-C,refresh-F';
    window.originalUpdate = ChaseDB.updateCard;
    ChaseDB.updateCard = (card, createdAt) => card.id === 'refresh-D' && !window.allowSave
      ? Promise.reject(new Error('Fixture storage failure')) : window.originalUpdate(card, createdAt);`);
  await startRefresh();
  await c.wait(`window.heldDetails.length === 4`);
  assert.equal(await jobMessage(), 'Refreshing cards… 0/8');
  await c.evaluate(`new Promise(resolve => setTimeout(resolve, 3000))`);
  assert.equal(await c.evaluate(`document.querySelector('#job-status').hidden`), false, 'Progress stays visible through slow requests');
  await c.evaluate(`(async () => {
    await ChaseDB.setNote('en:refresh-A', 'Edited while refreshing #trade', 1);
    await ChaseDB.toggleStar('en:refresh-B');
    await ChaseDB.reorder('en:refresh-H', 'en:refresh-A');
    window.dispatchEvent(new Event('focus'));
    localStorage.hold = 'false'; window.heldDetails.splice(0).forEach(resolve => resolve());
  })()`);
  await finished();
  assert.equal(await toastMessage(), "Couldn't refresh 3 cards.");
  assert.equal(await c.evaluate(`document.querySelector('#toast').dataset.tone`), 'error');
  assert.equal(await c.evaluate(`document.querySelector('#job-status').hidden`), true);
  assert.equal(await c.evaluate(`window.maxDetails`), 4, 'At most four requests run concurrently');
  const saved = await c.evaluate(`ChaseDB.list()`);
  assert.equal(saved[0].id, 'en:refresh-H');
  assert.equal(saved.find(item => item.id === 'en:refresh-A').note, 'Edited while refreshing #trade');
  assert.equal(saved.find(item => item.id === 'en:refresh-B').starred, true);
  assert.equal(saved.find(item => item.id === 'en:refresh-C').card.tcgplayerPrice.amount, 1, 'Failed stale fallback does not count as refreshed');
  assert.equal(saved.find(item => item.id === 'en:refresh-D').card.tcgplayerPrice.amount, 1, 'Failed writes retain saved data');
  assert.equal(saved.find(item => item.id === 'en:refresh-E').card.tcgplayerPrice.amount, null, 'Unavailable upstream prices count as valid refreshed data');
  assert.equal(await c.evaluate(`Number(localStorage.imageRequests || 0)`), 0, 'Existing full artwork is retained');
  console.log('PASS bounded progress, auto-retry on partial failures, N/A prices and concurrent private edits');

  await c.evaluate(`localStorage.failures = ''; window.allowSave = true;`);
  await startRefresh(); await finished();
  assert.equal(await toastMessage(), 'All cards refreshed.');
  assert.equal(await c.evaluate(`document.querySelector('#job-status').hidden`), true);
  const afterRetry = await counts();
  for (const id of ids) assert.equal(afterRetry[id], ['refresh-C', 'refresh-F'].includes(id) ? 3 : 1, 'Auto-retry and subsequent refresh only fetch failed requests; failed writes reuse their successful fetch');
  await startRefresh(); await finished(); assert.deepEqual(await counts(), afterRetry);
  await c.send('Page.reload');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 8 && !document.querySelector('#refresh-saved').disabled`);
  await startRefresh(); await finished(); assert.deepEqual(await counts(), afterRetry, 'Successful times persist across reloads');
  await age(ids, 30); await startRefresh(); await finished(); assert.deepEqual(await counts(), afterRetry, 'Thirty-minute-old data is reused');
  await age(['refresh-A'], 61);
  await c.evaluate(`localStorage.fixturePrice = '45'`);
  await startRefresh(); await finished();
  assert.deepEqual(await counts(), { ...afterRetry, 'refresh-A': afterRetry['refresh-A'] + 1 });
  console.log('PASS failed-only retry and one-hour freshness across reloads');

  const beforeShared = await counts();
  const shared = await c.evaluate(`ChaseShare.createSnapshot(location.origin, ${JSON.stringify(ids)}).url`);
  await c.evaluate(`location.hash = ${JSON.stringify(new URL(shared).hash)}`);
  await c.wait(`document.body.classList.contains('is-shared') && document.querySelectorAll('#grid .card-tile').length === 8`);
  await c.evaluate(`ChaseSharedCache.detail({ id: 'refresh-A', language: 'en' })`);
  assert.deepEqual(await counts(), beforeShared, 'Shared views reuse saved-card checks');
  await age(['refresh-C'], 61);
  await c.evaluate(`localStorage.fixturePrice = '55'; window.dispatchEvent(new Event('online'))`);
  await c.wait(`JSON.parse(localStorage.requests)['refresh-C'] === ${beforeShared['refresh-C'] + 1}`);
  await c.evaluate(`ChaseSharedCache.detail({ id: 'refresh-C', language: 'en' })`);
  const afterShared = await counts();
  await c.click('#shared-home');
  await c.wait(`!document.body.classList.contains('is-shared') && !document.querySelector('#menu-controls').hidden`);
  await startRefresh(); await finished();
  assert.deepEqual(await counts(), afterShared, 'Saved refresh also reuses shared checks');
  assert.equal(await c.evaluate(`ChaseDB.list().then(items => items.find(item => item.id === 'en:refresh-C').card.tcgplayerPrice.amount)`), 55);
  console.log('PASS shared and saved cards reuse successful checks in both directions');

  await c.evaluate(`Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })`);
  await startRefresh(); await finished(); assert.equal(await toastMessage(), 'All cards refreshed.');
  await age(['refresh-B'], 61); await startRefresh(); await finished();
  assert.equal(await toastMessage(), "Couldn't refresh 1 card.");
  assert.equal(await c.evaluate(`document.querySelector('#job-status').hidden`), true);
  assert.deepEqual(await counts(), afterShared, 'Offline refresh makes no requests');
  await c.evaluate(`Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })`);
  await c.evaluate(`const base = window.fetch; let failedOnce = false; window.fetch = async (input, options) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!failedOnce && url.endsWith('/refresh-B')) { failedOnce = true; throw new Error('Transient blip'); }
    return base(input, options);
  };`);
  await startRefresh(); await finished();
  assert.equal(await toastMessage(), 'All cards refreshed.');
  assert.equal((await counts())['refresh-B'], afterShared['refresh-B'] + 1, 'Offline failure recovers automatically on transient retry');
  console.log('PASS offline freshness, transient auto-retry and failed-only refresh after reconnection');

  await age(['refresh-A'], 61);
  await c.evaluate(`localStorage.hold = 'true'`);
  await startRefresh(); await c.wait(`window.heldDetails.length === 1`);
  await c.click('#grid .card-tile[data-id="en:refresh-A"]');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#card-action');
  await c.wait(`document.querySelector('#toast-message').textContent === 'Card removed.' && !document.querySelector('#undo').hidden`);
  await c.click('#viewer-close'); await c.wait(`document.querySelector('#viewer').hidden`);
  await c.evaluate(`(async () => {
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    const card = { id: 'refresh-A', language: 'en', name: 'Replacement A', localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: { amount: 999, productId: 101, updated: null } };
    await ChaseDB.append(card, blob);
    window.dispatchEvent(new Event('focus'));
    localStorage.hold = 'false'; window.heldDetails.splice(0).forEach(resolve => resolve());
  })()`);
  await c.wait(`!document.querySelector('#refresh-saved').disabled && window.activeDetails === 0`);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items => items.find(item => item.id === 'en:refresh-A').card.tcgplayerPrice.amount)`), 999,
    'Late bulk and viewer requests cannot overwrite a removed and re-added record');
  assert.equal(await toastMessage(), 'Card removed.', 'Refresh preserves the active Undo message');
  assert.equal(await c.evaluate(`document.querySelector('#undo').hidden`), false);
  await c.click('#undo');
  await c.wait(`document.querySelector('#toast-message').textContent === 'All cards refreshed.' && document.querySelector('#undo').hidden`);
  console.log('PASS removal/re-addition protects replacement metadata and refresh preserves Undo');

  await age(ids, 61); await c.evaluate(`localStorage.hold = 'true'`);
  await startRefresh(); await c.wait(`window.heldDetails.length === 4`);
  await c.evaluate(`(async () => {
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    const card = { id: 'refresh-A', language: 'en', name: 'Restored A', localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: { amount: 777, productId: 101, updated: null } };
    await ChaseDB.restoreBackup([{ id: 'en:refresh-A', card, blob, starred: true, note: 'Restored note', order: 0, createdAt: 123 }]);
    window.restoreChannel = new BroadcastChannel('chase-changes'); window.restoreChannel.postMessage('restored');
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 1 && !document.querySelector('#refresh-saved').disabled`);
  await c.evaluate(`localStorage.hold = 'false'; window.heldDetails.splice(0).forEach(resolve => resolve()); window.restoreChannel.close()`);
  await c.wait(`window.activeDetails === 0`);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items => items[0].card.tcgplayerPrice.amount)`), 777);
  await seedDetail({ id: 'refresh-A', language: 'en', name: 'Restored A', localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: { amount: 777, productId: 101, updated: null } });
  console.log('PASS restore cancels the batch and late responses preserve restored cards');

  await c.evaluate(`(async () => {
    localStorage.failImages = 'true';
    const card = { id: 'refresh-missing', language: 'en', name: 'Missing artwork', localId: '1', image: 'https://assets.tcgdex.net/en/fixture/refresh-missing', setName: 'Fixture', tcgplayerPrice: null };
    await ChaseDB.append(card);
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`Number(localStorage.imageRequests) > 0 && document.querySelector('#grid .card-tile[data-id="en:refresh-missing"] img').hidden && !document.querySelector('#grid .card-tile[data-id="en:refresh-missing"]').classList.contains('is-loading')`);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items => items.find(item => item.id === 'en:refresh-missing').hasImage)`), false);
  await c.evaluate(`localStorage.failImages = 'false'`);
  await startRefresh(); await finished();
  await c.wait(`document.querySelector('#grid .card-tile[data-id="en:refresh-missing"]').dataset.localImage === 'true'`);
  assert.equal(await c.evaluate(`ChaseDB.image('en:refresh-missing').then(blob => blob instanceof Blob)`), true);
  console.log('PASS explicit refresh retries recently failed missing artwork without replacing existing images');

  const savedForFailure = await c.evaluate(`ChaseDB.list().then(items => items.find(item => item.id === 'en:refresh-A').card)`);
  await seedDetail({ ...savedForFailure, tcgplayerPrice: { ...savedForFailure.tcgplayerPrice, amount: 111 } });
  await c.evaluate(`localStorage.failures = 'refresh-A';`);
  await age(['refresh-A'], 61);
  const beforeViewerFailure = (await counts())['refresh-A'];
  await c.click('#grid .card-tile[data-id="en:refresh-A"]');
  await c.wait(`JSON.parse(localStorage.requests)['refresh-A'] > ${beforeViewerFailure} && window.activeDetails === 0`);
  await c.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  assert.equal(await c.evaluate(`document.querySelector('#tcgplayer-price').textContent`), '$777', 'Automatic failure preserves saved prices over an older shared fallback');
  assert.equal(await c.evaluate(`ChaseDB.list().then(items => items[0].card.tcgplayerPrice.amount)`), 777);
  await c.click('#viewer-close'); await c.wait(`document.querySelector('#viewer').hidden`);
  await c.evaluate(`localStorage.failures = ''`);
  console.log('PASS failed automatic refresh keeps the last saved price even with an older shared cache');

  await c.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 640, deviceScaleFactor: 1, mobile: true });
  await openRefresh();
  await c.wait(`document.querySelector('#refresh-dialog').getAnimations().every(animation => animation.playState === 'finished')`);
  assert.equal(await c.evaluate(`(() => {
    const sheet = document.querySelector('#refresh-dialog'); const r = sheet.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && sheet.scrollWidth <= sheet.clientWidth;
  })()`), true);
  const titlePoint = await c.evaluate(`(() => { const r = document.querySelector('#refresh-title').getBoundingClientRect(); return { x: r.x + 10, y: r.y + 10 }; })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...titlePoint, button: 'left', buttons: 1, clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...titlePoint, button: 'left', buttons: 0, clickCount: 1 });
  for (const id of ['refresh-confirm', 'refresh-cancel', 'refresh-close']) {
    assert.equal(await c.evaluate(`(() => {
      const button = document.getElementById('${id}'); button.focus(); const style = getComputedStyle(button);
      return style.outlineStyle === 'none' && style.boxShadow === 'none';
    })()`), true, 'Pointer-modality focus shows no focus rings or focus-only shadows');
  }
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  for (const id of ['refresh-confirm', 'refresh-cancel', 'refresh-close']) {
    assert.equal(await c.evaluate(`(() => {
      const button = document.getElementById('${id}'); button.focus(); const style = getComputedStyle(button);
      return style.outlineStyle === 'solid' && style.outlineWidth === '2px' && style.outlineOffset === '-2px' && style.boxShadow === 'none';
    })()`), true, 'Keyboard focus shows the inset :focus-visible ring without shadows');
  }
  await c.click('#refresh-cancel'); await c.wait(`!history.state?.chaseSheet`);
  assert.equal(c.errors.length, 0, JSON.stringify(c.errors));
  console.log('PASS narrow phone layout, functional keyboard focus and keyboard-only focus rings');

  await c.evaluate('navigator.serviceWorker.ready.then(() => true)');
  const beforeOfflineReload = await counts();
  await c.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await c.send('Page.reload');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 2 && Array.from(document.querySelectorAll('#grid img')).every(img => img.complete && img.naturalWidth)`);
  await c.click('#grid .card-tile[data-id="en:refresh-A"]');
  await c.wait(`document.querySelector('#tcgplayer-price').textContent === '$777'`);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items => items[0].note)`), 'Restored note');
  assert.deepEqual(await counts(), beforeOfflineReload);
  console.log('PASS real offline reload retains refreshed prices, full artwork and private data');
} finally { await c.close(); }
