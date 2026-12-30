import assert from 'node:assert/strict';
import '../js/version.js';
const { CHASE_VERSION } = globalThis;
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const debugURL = process.argv[3] || 'http://127.0.0.1:9331/';
const ready = `document.querySelector('#grid')?.dataset.loading === 'false'`;
const failed = `document.documentElement.classList.contains('startup-failed')`;
const fixture = `
  delete Navigator.prototype.serviceWorker;
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  window.bootMarker = crypto.randomUUID();
  const setTimeoutBeforeStartup = window.setTimeout;
  window.setTimeout = function(callback, delay, ...args) {
    if (delay === 15000) window.fireStartupTimeout = callback;
    return setTimeoutBeforeStartup.call(this, callback, delay, ...args);
  };
`;
const open = async source => {
  const c = await browserClient(debugURL);
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: fixture + (source || '') });
  return c;
};
const storage = `(async () => ({
  records: await ChaseDB.list(),
  artwork: Array.from(new Uint8Array(await (await ChaseDB.image('en:startup-1')).arrayBuffer()))
}))()`;

const recovery = await open();
let rejectModule = true;
try {
  await recovery.send('Page.navigate', { url: appURL });
  await recovery.wait(ready).catch(async error => {
    console.error('Startup diagnostics:', recovery.errors, await recovery.evaluate(`({
      state: document.readyState, classes: document.documentElement.className,
      database: typeof ChaseDB, resources: performance.getEntriesByType('resource').map(value => value.name)
    })`));
    throw error;
  });
  await recovery.evaluate(`(async () => {
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    const card = { id: 'startup-1', language: 'en', name: 'Saved card', localId: '1',
      image: null, setName: 'Fixture', tcgplayerPrice: null };
    await ChaseDB.restoreBackup([{ id: 'en:startup-1', card, blob,
      starred: true, note: 'Keep this note #trade', order: 0, createdAt: 1 }]);
  })()`);
  const before = await recovery.evaluate(storage);
  await recovery.click('#menu-toggle');
  await recovery.click('#about-chase');
  const currentYear = String(new Date().getFullYear());
  assert.equal(await recovery.evaluate(`document.querySelector('#about-description').textContent`),
    'Chase is a simple, free Pokémon TCG wishlist. Built by indie solo builder Bifflo. Say hello, report bugs, or send feedback to hey@bifflo.com.');
  assert.equal(await recovery.evaluate(`document.querySelector('#copyright-year').textContent`), currentYear);
  assert.equal(await recovery.evaluate(`document.querySelector('#app-version').parentElement.textContent`), `v${CHASE_VERSION}\u00a0\u00a0|\u00a0\u00a0© ${currentYear} Bifflo`);
  assert.equal(await recovery.evaluate(`getComputedStyle(document.querySelector('#app-version')).fontSize`), '14px');
  await recovery.click('#about-close');
  await recovery.wait(`!document.querySelector('#about-dialog').open`);
  await recovery.evaluate(`(() => {
    window.originalGetFullYear = Date.prototype.getFullYear;
    Date.prototype.getFullYear = () => 2031;
  })()`);
  await recovery.click('#menu-toggle');
  await recovery.click('#about-chase');
  assert.equal(await recovery.evaluate(`document.querySelector('#app-version').parentElement.textContent`), `v${CHASE_VERSION}\u00a0\u00a0|\u00a0\u00a0© 2031 Bifflo`);
  await recovery.evaluate(`Date.prototype.getFullYear = window.originalGetFullYear;`);
  await recovery.evaluate('fireStartupTimeout()');
  assert.equal(await recovery.evaluate(failed), false, 'A completed startup ignores a late watchdog');
  console.log('PASS About Chase uses the readable release, dynamic copyright year, and completed startup cancels recovery');

  recovery.on('Fetch.requestPaused', event => {
    recovery.send(rejectModule ? 'Fetch.failRequest' : 'Fetch.continueRequest',
      rejectModule ? { requestId: event.requestId, errorReason: 'Failed' } : { requestId: event.requestId });
  });
  await recovery.send('Network.setCacheDisabled', { cacheDisabled: true });
  await recovery.send('Fetch.enable', { patterns: [{ urlPattern: new URL('js/app.js', appURL).href }] });
  const url = new URL(appURL);
  url.search = '?preview=keep';
  url.hash = 'keep-this-context';
  await recovery.send('Page.navigate', { url: url.href });
  await recovery.wait(failed);
  await recovery.wait(`document.documentElement.classList.contains('icons-ready')`);
  assert.equal(await recovery.evaluate(`getComputedStyle(document.querySelector('#startup-error')).display`), 'flex');
  assert.equal(await recovery.evaluate(`getComputedStyle(document.querySelector('#main')).display`), 'none');
  assert.equal(await recovery.evaluate(`document.querySelector('#startup-error p').textContent`), "Couldn't start Chase.");
  assert.equal(await recovery.evaluate(`getComputedStyle(document.querySelector('#startup-error p')).fontSize`), '14px');
  assert.deepEqual(await recovery.evaluate(`(() => {
    const button = document.querySelector('#startup-reload');
    const icon = button.querySelector('.icon');
    const label = button.querySelector('.sheet-option-label');
    button.focus();
    const style = getComputedStyle(button);
    const box = button.getBoundingClientRect();
    return {
      focused: document.activeElement === button,
      label: label?.textContent,
      icon: icon?.textContent,
      iconVisible: icon ? getComputedStyle(icon).visibility : null,
      height: Math.round(box.height),
      paddingLeft: style.paddingLeft,
      paddingRight: style.paddingRight,
      gap: style.columnGap,
      color: style.color,
      compact: box.width < innerWidth / 2,
      outline: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      shadow: style.boxShadow
    };
  })()`), {
    focused: true, label: 'Try Again', icon: 'refresh', iconVisible: 'visible',
    height: 64, paddingLeft: '16px', paddingRight: '16px', gap: '16px', color: 'rgb(241, 243, 249)', compact: true,
    outline: 'solid', outlineWidth: '2px', outlineOffset: '-2px', shadow: 'none'
  });
  const marker = await recovery.evaluate('bootMarker');
  rejectModule = false;
  await recovery.click('#startup-reload');
  await recovery.wait(ready);
  assert.notEqual(await recovery.evaluate('bootMarker'), marker);
  assert.equal(await recovery.evaluate('location.href'), url.href);
  assert.deepEqual(await recovery.evaluate(storage), before);
  assert.equal(await recovery.evaluate(failed), false);
  assert.deepEqual(recovery.errors, []);
  console.log('PASS failed module recovery reloads only on request and preserves URL, notes, stars, order, and artwork');
} finally { await recovery.close(); }

const dependency = await open();
try {
  const iconFontURL = new URL('./assets/material-symbols-rounded.woff2', appURL).href;
  let heldFont;
  dependency.on('Fetch.requestPaused', event => {
    if (event.request.url === iconFontURL) { heldFont = event.requestId; return; }
    dependency.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' });
  });
  await dependency.send('Network.setCacheDisabled', { cacheDisabled: true });
  await dependency.send('Fetch.enable', { patterns: [
    { urlPattern: new URL('js/viewer.js', appURL).href },
    { urlPattern: iconFontURL }
  ] });
  await dependency.send('Page.navigate', { url: appURL });
  await dependency.wait(failed);
  await dependency.wait(`typeof document.fonts !== 'undefined'`);
  assert.equal(await dependency.evaluate(`getComputedStyle(document.querySelector('#startup-error')).display`), 'flex');
  assert.equal(await dependency.evaluate(`document.documentElement.classList.contains('icons-ready')`), false);
  const beforeFont = await dependency.evaluate(`(() => {
    const button = document.querySelector('#startup-reload');
    const icon = button.querySelector('.icon');
    const label = button.querySelector('.sheet-option-label');
    return {
      iconVisible: getComputedStyle(icon).visibility,
      button: button.getBoundingClientRect().toJSON(),
      label: label.getBoundingClientRect().toJSON()
    };
  })()`);
  assert.equal(beforeFont.iconVisible, 'hidden');
  assert.ok(heldFont, 'Icon font request is held while measuring startup recovery geometry');
  await dependency.send('Fetch.continueRequest', { requestId: heldFont });
  await dependency.wait(`document.documentElement.classList.contains('icons-ready')`);
  const afterFont = await dependency.evaluate(`(() => {
    const button = document.querySelector('#startup-reload');
    const icon = button.querySelector('.icon');
    const label = button.querySelector('.sheet-option-label');
    return {
      iconVisible: getComputedStyle(icon).visibility,
      button: button.getBoundingClientRect().toJSON(),
      label: label.getBoundingClientRect().toJSON()
    };
  })()`);
  assert.equal(afterFont.iconVisible, 'visible');
  assert.deepEqual(afterFont.button, beforeFont.button, 'Startup Try Again button must not shift when the icon font loads');
  assert.deepEqual(afterFont.label, beforeFont.label, 'Startup Try Again label must not shift when the icon font loads');
  console.log('PASS a failed imported UI module exposes the independent recovery screen without shifting when icons load');
} finally { await dependency.close(); }

const delayed = await open();
let held;
try {
  delayed.on('Fetch.requestPaused', event => { held = event.requestId; });
  await delayed.send('Fetch.enable', { patterns: [{ urlPattern: new URL('js/app.js', appURL).href }] });
  await delayed.send('Page.navigate', { url: appURL });
  await delayed.wait(`typeof fireStartupTimeout === 'function' && document.querySelector('#startup-error')`);
  const marker = await delayed.evaluate('bootMarker');
  await delayed.evaluate('fireStartupTimeout()');
  assert.equal(await delayed.evaluate(failed), true);
  assert.equal(await delayed.evaluate('bootMarker'), marker, 'A stalled startup does not reload automatically');
  await delayed.send('Fetch.continueRequest', { requestId: held });
  await delayed.wait(ready);
  assert.equal(await delayed.evaluate(failed), false);
  assert.equal(await delayed.evaluate('bootMarker'), marker, 'Late success recovers within the same document');
  assert.deepEqual(delayed.errors, []);
  console.log('PASS stalled startup offers recovery and late initialization dismisses it without a reload');
} finally { await delayed.close(); }

const sharedLaunchTracker = `
  window.ownListVisibleFrames = 0;
  window.sharedTrackedFrames = 0;
  window.stopOwnListTracking = false;
  const trackOwnListChrome = () => {
    if (window.stopOwnListTracking) return;
    const controls = [
      document.querySelector('#search-header'),
      document.querySelector('#collection-actions'),
      document.querySelector('#menu-toggle'),
      document.querySelector('#list-filter'),
      document.querySelector('#starred-filter')
    ];
    if (controls.some(Boolean)) {
      window.sharedTrackedFrames++;
      if (controls.some(el => el && el.getClientRects().length > 0)) window.ownListVisibleFrames++;
    }
    requestAnimationFrame(trackOwnListChrome);
  };
  requestAnimationFrame(trackOwnListChrome);
`;

const sharedCold = await open(sharedLaunchTracker + `
  const nativeOpen = indexedDB.open.bind(indexedDB);
  let holdStorage = true;
  window.storageOpenHeld = false;
  indexedDB.open = (...args) => {
    if (args[0] !== 'chase-cards' || !holdStorage) return nativeOpen(...args);
    holdStorage = false;
    window.storageOpenHeld = true;
    const fake = {};
    window.releaseStorageOpen = () => {
      const real = nativeOpen(...args);
      real.onupgradeneeded = event => { fake.result = real.result; fake.transaction = real.transaction; fake.onupgradeneeded?.(event); };
      real.onsuccess = event => { fake.result = real.result; fake.onsuccess?.(event); };
      real.onerror = event => { fake.error = real.error; fake.onerror?.(event); };
      real.onblocked = event => fake.onblocked?.(event);
    };
    return fake;
  };
`);
let heldSharedApp;
try {
  await sharedCold.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  sharedCold.on('Fetch.requestPaused', event => { heldSharedApp = event.requestId; });
  await sharedCold.send('Fetch.enable', { patterns: [{ urlPattern: new URL('js/app.js', appURL).href }] });
  const sharedURL = new URL(appURL);
  sharedURL.hash = 'share=v1&cards=startup-shared-1';
  await sharedCold.send('Page.navigate', { url: sharedURL.href });
  await sharedCold.wait(`document.querySelector('#collection-actions') && window.sharedTrackedFrames >= 2`);
  assert.deepEqual(await sharedCold.evaluate(`({
    startupShared: document.documentElement.classList.contains('startup-shared'),
    searchDisplay: getComputedStyle(document.querySelector('#search-header')).display,
    actionsDisplay: getComputedStyle(document.querySelector('#collection-actions')).display,
    sharedActionsRects: document.querySelector('#shared-actions').getClientRects().length,
    ownListVisibleFrames: window.ownListVisibleFrames
  })`), {
    startupShared: true,
    searchDisplay: 'none',
    actionsDisplay: 'none',
    sharedActionsRects: 0,
    ownListVisibleFrames: 0
  }, 'Own-list chrome stays hidden while app.js is still loading on a cold shared link');
  assert.ok(heldSharedApp, 'app.js request is held during cold shared startup check');
  await sharedCold.send('Fetch.continueRequest', { requestId: heldSharedApp });
  await sharedCold.wait(`window.storageOpenHeld === true`);
  await sharedCold.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  assert.deepEqual(await sharedCold.evaluate(`({
    startupShared: document.documentElement.classList.contains('startup-shared'),
    searchRects: document.querySelector('#search-header').getClientRects().length,
    actionsRects: document.querySelector('#collection-actions').getClientRects().length,
    ownListVisibleFrames: window.ownListVisibleFrames,
    fPrevented: (() => {
      const event = new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    })()
  })`), {
    startupShared: true,
    searchRects: 0,
    actionsRects: 0,
    ownListVisibleFrames: 0,
    fPrevented: false
  }, 'Own-list chrome stays hidden and F is not intercepted while saved storage is still opening');
  await sharedCold.evaluate(`window.releaseStorageOpen()`);
  await sharedCold.wait(`${ready} && document.body.classList.contains('is-shared') && !document.querySelector('#shared-actions').hidden`);
  await sharedCold.evaluate(`new Promise(resolve => requestAnimationFrame(resolve))`);
  assert.deepEqual(await sharedCold.evaluate(`({
    startupShared: document.documentElement.classList.contains('startup-shared'),
    searchHidden: document.querySelector('#search-header').hidden,
    actionsHidden: document.querySelector('#collection-actions').hidden,
    sharedActionsHidden: document.querySelector('#shared-actions').hidden,
    tileCount: document.querySelectorAll('#grid .card-tile').length,
    ownListVisibleFrames: window.ownListVisibleFrames
  })`), {
    startupShared: false,
    searchHidden: true,
    actionsHidden: true,
    sharedActionsHidden: false,
    tileCount: 1,
    ownListVisibleFrames: 0
  }, 'Valid shared link renders without flashing own-list chrome and clears startup-shared');
  await sharedCold.evaluate(`window.stopOwnListTracking = true`);
  await sharedCold.evaluate(`history.back()`);
  await sharedCold.wait(`location.hash === '' && !document.body.classList.contains('is-shared')`);
  assert.deepEqual(await sharedCold.evaluate(`({
    searchVisible: document.querySelector('#search-header').getClientRects().length > 0,
    menuVisible: document.querySelector('#menu-toggle').getClientRects().length > 0,
    allVisible: document.querySelector('#list-filter').getClientRects().length > 0,
    starredVisible: document.querySelector('#starred-filter').getClientRects().length > 0,
    sharedHidden: document.querySelector('#shared-actions').hidden
  })`), {
    searchVisible: true,
    menuVisible: true,
    allVisible: true,
    starredVisible: true,
    sharedHidden: true
  }, 'Back from a cold-opened shared link restores own-list chrome');
  await sharedCold.evaluate(`history.forward()`);
  await sharedCold.wait(`document.body.classList.contains('is-shared') && !document.querySelector('#shared-actions').hidden`);
  await sharedCold.click('#shared-home');
  await sharedCold.wait(`location.hash === '' && !document.body.classList.contains('is-shared')`);
  assert.equal(await sharedCold.evaluate(`document.querySelector('#search-header').getClientRects().length > 0 && document.querySelector('#collection-actions').getClientRects().length > 0`), true,
    'Home from a cold-opened shared link restores own-list chrome');
  assert.deepEqual(sharedCold.errors, []);
  console.log('PASS cold open of a valid shared link never flashes own-list chrome and Home/Back restore it');
} finally { await sharedCold.close(); }

for (const brokenHash of ['share=v9&cards=broken', 'share=']) {
  const brokenShared = await open(sharedLaunchTracker);
  let heldBrokenApp;
  try {
    await brokenShared.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    brokenShared.on('Fetch.requestPaused', event => { heldBrokenApp = event.requestId; });
    await brokenShared.send('Fetch.enable', { patterns: [{ urlPattern: new URL('js/app.js', appURL).href }] });
    const brokenURL = new URL(appURL);
    brokenURL.hash = brokenHash;
    await brokenShared.send('Page.navigate', { url: brokenURL.href });
    await brokenShared.wait(`document.querySelector('#collection-actions') && window.sharedTrackedFrames >= 2`);
    assert.equal(await brokenShared.evaluate(`document.documentElement.classList.contains('startup-shared') && window.ownListVisibleFrames === 0`), true,
      `Own-list chrome stays hidden while loading broken link #${brokenHash}`);
    await brokenShared.send('Fetch.continueRequest', { requestId: heldBrokenApp });
    await brokenShared.wait(`${ready} && document.querySelector('#empty').textContent === 'This share link is broken.'`);
    await brokenShared.evaluate(`new Promise(resolve => requestAnimationFrame(resolve))`);
    assert.deepEqual(await brokenShared.evaluate(`({
      startupShared: document.documentElement.classList.contains('startup-shared'),
      sharedActionsHidden: document.querySelector('#shared-actions').hidden,
      ownListVisibleFrames: window.ownListVisibleFrames
    })`), { startupShared: false, sharedActionsHidden: false, ownListVisibleFrames: 0 });
    await brokenShared.evaluate(`window.stopOwnListTracking = true`);
    await brokenShared.click('#shared-home');
    await brokenShared.wait(`location.hash === '' && !document.body.classList.contains('is-shared')`);
    assert.equal(await brokenShared.evaluate(`document.querySelector('#search-header').getClientRects().length > 0 && document.querySelector('#collection-actions').getClientRects().length > 0`), true);
    assert.deepEqual(brokenShared.errors, []);
  } finally { await brokenShared.close(); }
}
console.log('PASS cold open of broken shared links never flashes own-list chrome and Home restores it');

const sharedDelayed = await open(sharedLaunchTracker);
let heldSharedDelayed;
try {
  sharedDelayed.on('Fetch.requestPaused', event => { heldSharedDelayed = event.requestId; });
  await sharedDelayed.send('Fetch.enable', { patterns: [{ urlPattern: new URL('js/app.js', appURL).href }] });
  const sharedDelayedURL = new URL(appURL);
  sharedDelayedURL.hash = 'share=v1&cards=startup-recover-1';
  await sharedDelayed.send('Page.navigate', { url: sharedDelayedURL.href });
  await sharedDelayed.wait(`typeof fireStartupTimeout === 'function' && window.sharedTrackedFrames >= 2`);
  await sharedDelayed.evaluate('fireStartupTimeout()');
  assert.equal(await sharedDelayed.evaluate(`${failed} && getComputedStyle(document.querySelector('#startup-error')).display === 'flex' && getComputedStyle(document.querySelector('#main')).display === 'none'`), true);
  await sharedDelayed.send('Fetch.continueRequest', { requestId: heldSharedDelayed });
  await sharedDelayed.wait(`${ready} && document.body.classList.contains('is-shared') && !document.querySelector('#shared-actions').hidden`);
  await sharedDelayed.evaluate(`new Promise(resolve => requestAnimationFrame(resolve))`);
  assert.deepEqual(await sharedDelayed.evaluate(`({
    failed: document.documentElement.classList.contains('startup-failed'),
    startupShared: document.documentElement.classList.contains('startup-shared'),
    ownListVisibleFrames: window.ownListVisibleFrames
  })`), { failed: false, startupShared: false, ownListVisibleFrames: 0 });
  assert.deepEqual(sharedDelayed.errors, []);
  console.log('PASS stalled startup recovery and late completion on a shared link keep own-list chrome hidden');
} finally { await sharedDelayed.close(); }

const storageFailure = await open(`
  const nativeOpen = indexedDB.open.bind(indexedDB);
  let failOpen = true;
  window.allowStorageOpen = () => { failOpen = false; };
  indexedDB.open = (...args) => {
    if (args[0] === 'chase-cards' && failOpen) {
      throw new Error('Storage fixture');
    }
    return nativeOpen(...args);
  };
`);
try {
  await storageFailure.send('Page.navigate', { url: appURL });
  await storageFailure.wait(`document.querySelector('#storage-retry')?.hidden === false && document.documentElement.classList.contains('icons-ready')`);
  await storageFailure.evaluate('fireStartupTimeout()');
  assert.equal(await storageFailure.evaluate(failed), false);
  await storageFailure.evaluate(`(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    ChaseCards.search = async () => { throw new Error('Search fixture'); };
    const input = document.querySelector('#search');
    input.value = 'Pikachu';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#search-form').requestSubmit();
  })()`);
  await storageFailure.wait(`document.querySelector('#empty').textContent === "Couldn't search."`);
  assert.deepEqual(await storageFailure.evaluate(`({
    storageRetryHidden: document.querySelector('#storage-retry').hidden,
    searchRetryHidden: document.querySelector('#search-retry').hidden,
    clearHidden: document.querySelector('#search-clear').hidden
  })`), { storageRetryHidden: true, searchRetryHidden: false, clearHidden: false },
    'Storage Try Again stays hidden beneath a search error while search Clear and Try Again remain usable');
  await storageFailure.click('#search-clear');
  await storageFailure.wait(`document.querySelector('#empty').textContent === "Couldn't open saved cards." && !document.querySelector('#storage-retry').hidden && document.querySelector('#search-retry').hidden`);
  assert.equal(await storageFailure.evaluate(`document.querySelector('#empty').classList.contains('is-error')`), true);
  await storageFailure.evaluate('allowStorageOpen()');
  const retryPoint = await storageFailure.evaluate(`(() => {
    const empty = document.querySelector('#empty');
    const button = document.querySelector('#storage-retry');
    const icon = button.querySelector('.icon');
    const label = button.querySelector('.sheet-option-label');
    button.focus();
    const style = getComputedStyle(button);
    const emptyBox = empty.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return {
      isSheetOption: button.classList.contains('sheet-option'),
      label: label?.textContent,
      icon: icon?.textContent,
      iconVisible: icon ? getComputedStyle(icon).visibility : null,
      height: Math.round(box.height),
      paddingLeft: style.paddingLeft,
      paddingRight: style.paddingRight,
      gap: style.columnGap,
      radius: style.borderRadius,
      compact: box.width < innerWidth / 2,
      inViewport: box.top >= emptyBox.bottom && box.bottom <= innerHeight,
      belowTextGap: Math.round(box.top - emptyBox.bottom),
      outline: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      shadow: style.boxShadow,
      x: box.x + box.width / 2,
      y: box.y + box.height / 2
    };
  })()`);
  assert.equal(retryPoint.isSheetOption, true);
  assert.equal(retryPoint.label, 'Try Again');
  assert.equal(retryPoint.icon, 'refresh');
  assert.equal(retryPoint.iconVisible, 'visible');
  assert.equal(retryPoint.height, 64);
  assert.equal(retryPoint.paddingLeft, '16px');
  assert.equal(retryPoint.paddingRight, '16px');
  assert.equal(retryPoint.gap, '16px');
  assert.equal(retryPoint.radius, '16px');
  assert.equal(retryPoint.compact, true);
  assert.equal(retryPoint.inViewport, true);
  assert.equal(retryPoint.belowTextGap, 20);
  assert.equal(retryPoint.outline, 'solid');
  assert.equal(retryPoint.outlineWidth, '2px');
  assert.equal(retryPoint.outlineOffset, '-2px');
  assert.equal(retryPoint.shadow, 'none');
  await storageFailure.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: retryPoint.x, y: retryPoint.y });
  assert.equal(await storageFailure.evaluate(`getComputedStyle(document.querySelector('#storage-retry:hover')).backgroundColor`), 'rgb(45, 52, 68)');
  await storageFailure.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: retryPoint.x, y: retryPoint.y, button: 'left', buttons: 1, clickCount: 1 });
  assert.equal(await storageFailure.evaluate(`getComputedStyle(document.querySelector('#storage-retry:active')).backgroundColor`), 'rgb(45, 52, 68)');
  await storageFailure.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: retryPoint.x, y: retryPoint.y, button: 'left', buttons: 0, clickCount: 1 });
  await storageFailure.wait(`document.querySelector('#storage-retry').hidden && ${ready}`);
  assert.deepEqual(storageFailure.errors, []);
  console.log('PASS the usable storage-retry screen completes startup and retains its existing retry behavior');
} finally { await storageFailure.close(); }

const sharedStorageFailure = await open(`
  const nativeOpen = indexedDB.open.bind(indexedDB);
  indexedDB.open = (...args) => {
    if (args[0] === 'chase-cards') throw new Error('Storage fixture');
    return nativeOpen(...args);
  };
`);
try {
  const sharedURL = new URL(appURL);
  sharedURL.hash = 'share=v1&cards=startup-shared-1';
  await sharedStorageFailure.send('Page.navigate', { url: sharedURL.href });
  await sharedStorageFailure.wait(`${ready} && document.body.classList.contains('is-shared') && document.querySelectorAll('#grid .card-tile').length === 1`);
  assert.deepEqual(await sharedStorageFailure.evaluate(`({
    startupShared: document.documentElement.classList.contains('startup-shared'),
    sharedActionsHidden: document.querySelector('#shared-actions').hidden,
    storageRetryHidden: document.querySelector('#storage-retry').hidden,
    toast: document.querySelector('#toast-message').textContent,
    cardId: document.querySelector('#grid .card-tile')?.dataset?.id
  })`), {
    startupShared: false,
    sharedActionsHidden: false,
    storageRetryHidden: true,
    toast: "Couldn't open saved cards.",
    cardId: 'en:startup-shared-1'
  }, 'A valid shared link still renders when the recipient local saved database is unavailable');
  assert.deepEqual(sharedStorageFailure.errors, []);
  console.log('PASS a valid shared link still opens when the recipient local database fails');
} finally { await sharedStorageFailure.close(); }

const search = await open(`
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  let cards;
  Object.defineProperty(window, 'ChaseCards', { get: () => cards, set: value => {
    cards = value;
    value.search = () => new Promise(resolve => { window.releaseSearch = resolve; });
  } });
`);
try {
  await search.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*', 'https://raw.githubusercontent.com/*'] });
  await search.send('Page.navigate', { url: appURL });
  await search.wait(ready);
  await search.evaluate(`history.replaceState({ ...history.state, chaseSearch: 'Slow query' }, '')`);
  await search.send('Page.reload');
  await search.wait(`typeof releaseSearch === 'function'`);
  await search.evaluate('fireStartupTimeout()');
  assert.equal(await search.evaluate(failed), false, 'Remembered searches run after the usable shell completes startup');
  await search.evaluate('releaseSearch([])');
  await search.wait(ready);
  assert.deepEqual(search.errors, []);
  console.log('PASS a held remembered search cannot trigger a false startup failure');
} finally { await search.close(); }

const noScript = await browserClient(debugURL);
try {
  await noScript.send('Emulation.setScriptExecutionDisabled', { value: true });
  await noScript.send('Page.navigate', { url: appURL });
  await noScript.wait(`document.querySelector('noscript .startup-message') &&
    getComputedStyle(document.querySelector('noscript .startup-message')).display === 'flex'`);
  assert.equal(await noScript.evaluate(`document.querySelector('noscript').textContent.trim()`), 'Enable JavaScript to use Chase.');
  assert.equal(await noScript.evaluate(`getComputedStyle(document.querySelector('noscript .startup-message')).color`), 'rgb(154, 162, 181)');
  assert.equal(await noScript.evaluate(`getComputedStyle(document.querySelector('#main')).display`), 'none');
  console.log('PASS disabled JavaScript shows the static explanation without unusable app controls');
} finally { await noScript.close(); }

const offline = await browserClient(debugURL);
try {
  await offline.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `localStorage.setItem('chase-pokemon-catalog:en', JSON.stringify({
      ids: { updatedAt: Date.now(), values: [1] },
      names: { updatedAt: Date.now(), values: [[1, 'Bulbasaur']] }
    }));`
  });
  await offline.send('Page.navigate', { url: appURL });
  await offline.wait(ready);
  await offline.evaluate('navigator.serviceWorker.ready.then(() => true)');
  const paths = ['js/startup.js', 'js/version.js', 'js/app.js'];
  for (const path of paths) assert.equal(await offline.evaluate(`caches.open('chase-shell-' + CHASE_VERSION)
    .then(cache => cache.match(new URL(${JSON.stringify(path)}, location.href))).then(Boolean)`), true);
  await offline.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await offline.send('Network.setCacheDisabled', { cacheDisabled: true });
  await offline.send('Page.reload');
  await offline.wait(ready);
  assert.equal(await offline.evaluate(failed), false);
  await offline.click('#menu-toggle');
  await offline.click('#about-chase');
  assert.equal(await offline.evaluate(`document.querySelector('#app-version').textContent`), `v${CHASE_VERSION}`);
  assert.deepEqual(offline.errors, []);
  console.log('PASS the real cached shell boots offline with startup recovery and the readable version available');
} catch (error) {
  console.error('Offline startup state:', await offline.evaluate(`(async () => ({
    state: document.readyState,
    loading: document.querySelector('#grid')?.dataset.loading,
    classes: document.documentElement.className,
    registration: await navigator.serviceWorker.getRegistration().then(value => value && ({
      active: value.active?.state, installing: value.installing?.state, waiting: value.waiting?.state
    }))
  }))()`));
  throw error;
} finally { await offline.close(); }
