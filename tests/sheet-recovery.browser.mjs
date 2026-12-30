import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const png = (await readFile(new URL('../assets/icon-192.png', import.meta.url))).toString('base64');
const requests = [], pending = new Set();
// Fail all sprites initially to simulate an uncached offline list.
let missing = null;
const index = async () => (await c.send('Page.getNavigationHistory')).currentIndex;
const mouse = (type, point, buttons) => c.send('Input.dispatchMouseEvent', {
  type, ...point, button: 'left', buttons, clickCount: 1
});
const openExplorer = async () => {
  await c.click('#menu-toggle');
  await c.click('#explore-pokedex');
  await c.wait(`document.querySelector('#explore-dialog').open && document.querySelectorAll('.explore-row').length > 0`);
};

try {
  await c.installServiceWorker(appURL);
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('chase-pokemon-catalog:en', JSON.stringify({
      ids: { updatedAt: Date.now(), values: [1] },
      names: { updatedAt: Date.now(), values: Array.from({ length: 1205 }, (_, i) => [i + 1, 'Pokemon ' + (i + 1)]) }
    }));
    // Keep automatic background downloads out of the sprite network fixture.
    const post = ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage = function(message, ...args) {
      if (message?.type !== 'cache-sprites') return post.call(this, message, ...args);
    };
  ` });
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*', 'https://assets.tcgdex.net/*'] });
  await c.send('Network.setBypassServiceWorker', { bypass: true });
  c.on('Fetch.requestPaused', event => {
    const id = Number(event.request.url.match(/\/(\d+)\.png$/)[1]);
    requests.push(id);
    const failed = missing === null || missing.has(id);
    const work = c.send('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: failed ? 503 : 200,
      responseHeaders: [{ name: 'Content-Type', value: failed ? 'text/plain' : 'image/png' },
        { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Cache-Control', value: 'no-store' }],
      body: failed ? '' : png });
    pending.add(work);
    work.finally(() => pending.delete(work));
  });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/*.png' }] });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send('Page.navigate', { url: appURL });
  // Network.setBypassServiceWorker keeps requests out of the worker, which was installed on the neutral document without claiming it.
  await c.wait(`document.querySelector('#grid').dataset.loading === 'false'`);
  await c.evaluate(`(async () => {
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup(['A', 'B'].map((id, order) => ({ id: 'en:' + id,
      card: { id, language: 'en', name: id, localId: '1', image: null, setName: '', tcgplayerPrice: null },
      blob, starred: false, note: '#keep', order, createdAt: 1 })));
    window.otherChannel = new BroadcastChannel('chase-changes');
    window.dispatchEvent(new Event('focus'));
    await document.fonts.ready;
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 2`);

  // Other-tab edits remove the selected tag while a sheet is above the filter.
  // Checking the actual history index catches a duplicate All entry even when its label is right.
  for (const [sheet, remainingNote] of [['lists-dialog', '#keep'], ['reorder-dialog', '#keep'],
    ['explore-dialog', '#keep'], ['lists-dialog', '']]) {
    const baseline = await index();
    await c.evaluate(`(async () => {
      await ChaseDB.setNote('en:A', '#keep #vanishing', 1);
      await ChaseDB.setNote('en:B', '#keep #vanishing', 1);
      otherChannel.postMessage('changed');
    })()`);
    await c.selectList('vanishing');
    if (sheet === 'lists-dialog') await c.click('#list-filter');
    else if (sheet === 'explore-dialog') await openExplorer();
    else {
      await c.wait(`Array.from(document.querySelectorAll('#grid .card-tile')).every(tile => tile.getAnimations().length === 0)`);
      const points = await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => {
        const r = tile.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })`);
      await mouse('mousePressed', points[0], 1);
      await mouse('mouseMoved', points[1], 1);
      await mouse('mouseReleased', points[1], 0);
    }
    await c.wait(`document.querySelector('#${sheet}').open`);
    assert.equal(await index(), baseline + 2, 'A filter and its sheet add two entries, including the transition from the menu to the explorer');
    await c.evaluate(`(async () => {
      await ChaseDB.setNote('en:A', ${JSON.stringify(remainingNote)}, 1);
      await ChaseDB.setNote('en:B', ${JSON.stringify(remainingNote)}, 1);
      otherChannel.postMessage('changed');
    })()`);
    await c.wait(`document.querySelector('#list-label').textContent === 'All' && !history.state?.chaseTag && !document.querySelector('dialog[open]')`);
    assert.equal(await index(), baseline, 'Tag removal returns to the original All entry without an extra Back step');
    assert.equal(await c.evaluate(`document.querySelectorAll('#grid .card-tile').length`), 2);
    console.log('PASS tag removal with ' + sheet + ' open returns to the existing All entry' + (remainingNote ? '' : ', including removal of all tags'));
  }

  for (const remainingNote of ['#keep', '']) {
    const beforeListSwitch = await index();
    await c.evaluate(`(async () => {
      await ChaseDB.setNote('en:A', '#vanishing', 1);
      await ChaseDB.setNote('en:B', '', 1);
      otherChannel.postMessage('changed');
    })()`);
    await c.wait(`document.querySelector('#list-filter').hasAttribute('aria-haspopup')`);
    await c.click('#list-filter');
    await c.wait(`document.querySelector('#lists-dialog').open && document.querySelector('#lists-options [data-tag="vanishing"]')`);
    await c.evaluate(`(() => {
      const back = history.back;
      history.back = () => {
        window.finishListNavigation = () => {
          history.back = back;
          delete window.finishListNavigation;
          back.call(history);
        };
      };
    })()`);
    await c.click('#lists-options button[data-tag="vanishing"]');
    await c.wait(`document.querySelector('#list-label').textContent === 'vanishing' && !document.querySelector('#lists-dialog').open`);
    await c.click('#list-filter');
    await c.evaluate(`(async () => {
      await ChaseDB.setNote('en:A', '', 1);
      await ChaseDB.setNote('en:B', ${JSON.stringify(remainingNote)}, 1);
      otherChannel.postMessage('changed');
    })()`);
    await c.wait(`document.querySelector('#list-label').textContent === 'All' &&
      document.querySelector('#list-filter').hasAttribute('aria-haspopup') === ${!!remainingNote}`);
    await c.evaluate(`new Promise(resolve => {
      window.addEventListener('popstate', resolve, { once: true });
      finishListNavigation();
    })`);
    assert.equal(await c.evaluate(`document.querySelector('#lists-dialog').open`), !!remainingNote);
    if (remainingNote) {
      assert.equal(await c.evaluate(`document.querySelector('#lists-options [data-tag="keep"] output')?.textContent`), '1');
      assert.equal(await c.evaluate(`document.querySelector('#lists-options [data-tag="vanishing"]')`), null);
      await c.click('#lists-close');
      await c.wait(`!history.state?.chaseSheet`);
    }
    assert.equal(await index(), beforeListSwitch, 'Removing the newly selected tag keeps the original All entry');
  }
  console.log('PASS a queued reopen uses current list counts and stays closed when all tags are gone');

  await c.evaluate(`Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })`);
  await openExplorer();
  await c.evaluate(`document.querySelector('#explore-body').scrollTop = 227 * 72`);
  await c.wait(`(document.querySelector('#explore-list button[data-explore-index="227"] img') && getComputedStyle(document.querySelector('#explore-list button[data-explore-index="227"] img')).visibility) === 'hidden' &&
    (document.querySelector('#explore-list button[data-explore-index="228"] img') && getComputedStyle(document.querySelector('#explore-list button[data-explore-index="228"] img')).visibility) === 'hidden'`);
  await c.evaluate(`window.recoveryRow = document.querySelector('#explore-list button[data-explore-index="227"]');
    window.recoverySprite = recoveryRow.querySelector('img'); recoveryRow.focus({ preventScroll: true });
    window.recoveryScroll = document.querySelector('#explore-body').scrollTop`);
  const beforeReconnect = requests.length;
  missing = new Set([229]);
  await c.evaluate(`Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); window.dispatchEvent(new Event('online'))`);
  await c.wait(`recoverySprite.naturalWidth > 0 && getComputedStyle(recoverySprite).visibility !== 'hidden'`);
  await c.wait(`document.querySelector('#explore-list button[data-explore-index="228"] img').complete &&
    getComputedStyle(document.querySelector('#explore-list button[data-explore-index="228"] img')).visibility === 'hidden'`);
  assert.ok(requests.length > beforeReconnect && requests.length - beforeReconnect < 30, 'Retry work stays bounded to rendered rows');
  assert.equal(await c.evaluate(`document.querySelector('#explore-list button[data-explore-index="227"] img') === recoverySprite &&
    document.activeElement === recoveryRow && document.querySelector('#explore-body').scrollTop === recoveryScroll`), true);
  console.log('PASS reconnect retries failed sprites with the same catalog, row, focus and scroll position');

  const beforeCache = requests.length;
  missing.clear();
  await c.evaluate(`navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'sprites-cached', complete: true } }))`);
  await c.wait(`document.querySelector('#explore-list button[data-explore-index="228"] img').naturalWidth > 0 &&
    getComputedStyle(document.querySelector('#explore-list button[data-explore-index="228"] img')).visibility !== 'hidden'`);
  assert.deepEqual(requests.slice(beforeCache), [229], 'Cache completion retries failed sprites without reloading successful ones');
  assert.equal(await c.evaluate(`document.activeElement === recoveryRow && document.querySelector('#explore-body').scrollTop === recoveryScroll`), true);
  assert.ok(await c.evaluate(`document.querySelectorAll('.explore-row').length < 30`));
  assert.deepEqual(c.errors, []);
  console.log('PASS sprite-cache completion recovers a failed row without catalog changes or rebuilding the list');
} finally {
  await Promise.allSettled(pending);
  await c.close();
}
