import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5522/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const thumbnail = (await readFile(new URL('../assets/icon-192.png', import.meta.url))).toString('base64');
const artwork = (await readFile(new URL('../assets/icon-512.png', import.meta.url))).toString('base64');
const requests = new Map();
const routing = new Set();
const routeErrors = [];
let holdThumbnails = true;
const fulfill = (requestId, body = artwork, responseCode = 200) => {
  for (const [path, id] of requests) if (id === requestId) requests.delete(path);
  return c.send('Fetch.fulfillRequest', {
    requestId, responseCode, body,
    responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Cache-Control', value: 'no-store' }]
  });
};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const swipe = async (direction = 1) => {
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: direction > 0 ? 350 : 100, y: 400 }] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: direction > 0 ? 100 : 350, y: 400 }] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};
const state = () => c.evaluate(`(() => {
  const image = document.querySelector('#viewer-image'), content = document.querySelector('#viewer-content');
  return { id: history.state?.chaseViewer, source: image.getAttribute('src'), visible: getComputedStyle(image).visibility !== 'hidden',
    placeholder: !document.querySelector('#viewer-placeholder').hidden, name: document.querySelector('#viewer-name').textContent,
    status: document.querySelector('#viewer-status').textContent, busy: content.dataset.loading,
    animations: content.getAnimations().filter(animation => !(animation instanceof CSSAnimation)).length,
    tcgplayerPrice: document.querySelector('#tcgplayer-price').textContent, cardmarketPrice: document.querySelector('#cardmarket-price').textContent };
})()`);
const backdrop = () => c.evaluate(`Array.from(document.querySelectorAll('#viewer-backdrop canvas'), layer => ({
  visible: layer.classList.contains('is-visible'), artwork: layer.toDataURL()
}))`);
const waitRequest = async path => {
  for (let i = 0; i < 100; i++) {
    if (requests.has(path)) return requests.get(path);
    await pause(50);
  }
  throw new Error('No artwork request: ' + path);
};
c.on('Fetch.requestPaused', ({ requestId, request }) => {
  const path = new URL(request.url).pathname;
  if (path.endsWith('-low.png') && !holdThumbnails) {
    const operation = fulfill(requestId, thumbnail).catch(error => routeErrors.push(error)).finally(() => routing.delete(operation));
    routing.add(operation);
  } else requests.set(path, requestId);
});

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `delete Navigator.prototype.serviceWorker;` });
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*', 'https://assets.tcgdex.net/*'] });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*/swipe-fixture/*' }] });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 448, height: 875, deviceScaleFactor: 1, mobile: true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`typeof ChaseCards !== 'undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`
    window.detailCalls = []; window.releaseDetails = {};
    ChaseCards.search = async () => [0,1,2,3].map(i => ({id:'en:swipe-'+i,
      card:{id:'swipe-'+i,language:'en',name:'Card '+i,localId:String(i),image:null,setName:'',tcgplayerPrice:null}}));
    ChaseCards.imageURL = (card, quality='high') => quality==='low' && card.id==='swipe-3' ? '' : '/swipe-fixture/'+card.id+'-'+quality+'.png';
    ChaseCards.fallbackURL = card => card.tcgplayerPrice?.productId ? '/swipe-fixture/fallback-'+card.id+'.png' : '';
    ChaseCards.detail = card => {
      detailCalls.push(card.id);
      return new Promise(resolve => { releaseDetails[card.id] = () => resolve({...card,
        tcgplayerPrice:{amount:20+Number(card.localId),productId:100+Number(card.localId),updated:null},
        cardmarketPrice:{amount:30+Number(card.localId),productId:200+Number(card.localId),updated:null}}); });
    };
    document.querySelector('#search').value='fixture'; document.querySelector('#search').dispatchEvent(new Event('input'));
    document.querySelector('#search-form').requestSubmit();
  `);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===4`);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-label'), label => ({text:label.textContent,visible:!label.hidden}))`),
    [0,1,2,3].map(i => ({text:`Card ${i}\n${i}`,visible:true})));
  holdThumbnails = false;
  for (const [path, requestId] of [...requests]) if (path.endsWith('-low.png')) await fulfill(requestId, thumbnail);
  await c.wait(`Array.from(document.querySelectorAll('#grid .card-tile')).slice(0,3).every(tile=>tile.querySelector('img').complete && tile.querySelector('img').naturalWidth && tile.querySelector('.card-label').hidden)`);
  assert.equal(await c.evaluate(`document.querySelector('#grid .card-tile:last-child').classList.contains('is-loading')`), true);
  console.log('PASS pending thumbnails show names and numbers over shimmer; ready images hide labels');
  await c.click('#grid .card-tile');
  assert.equal((await state()).source, '/swipe-fixture/swipe-0-low.png');
  assert.equal((await state()).visible, true);
  assert.equal((await state()).tcgplayerPrice, '$');
  assert.equal((await state()).cardmarketPrice, '€');
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('.price-button')).every(button => button.getAttribute('aria-busy') === 'true' && button.getAttribute('aria-label').endsWith(': loading'))`), true);
  await waitRequest('/swipe-fixture/swipe-0-high.png');
  await swipe();
  let current = await state();
  assert.equal(current.id, 'en:swipe-1');
  assert.equal(current.source, '/swipe-fixture/swipe-1-low.png');
  assert.equal(current.visible, true);
  assert.ok(current.animations > 0, 'the wipe must start while full artwork is still held');
  await swipe();
  current = await state();
  assert.equal(current.id, 'en:swipe-2');
  assert.equal(current.source, '/swipe-fixture/swipe-2-low.png');
  assert.equal(current.visible, true);
  await c.wait(`document.querySelector('#viewer-content').getAnimations().filter(animation => !(animation instanceof CSSAnimation)).length===0 && detailCalls.includes('swipe-2')`);
  assert.equal((await state()).source, '/swipe-fixture/swipe-2-low.png');
  assert.equal((await state()).tcgplayerPrice, '$');
  assert.equal((await state()).cardmarketPrice, '€');
  assert.equal(await c.evaluate(`detailCalls.includes('swipe-1')`), false, 'rapidly passed cards should not request prices');
  console.log('PASS mobile swipes show the next thumbnail and animate while artwork and prices are stalled');

  const thumbnailBackdrop = await backdrop();
  assert.equal(thumbnailBackdrop.filter(layer => layer.visible).length, 1);
  await fulfill(await waitRequest('/swipe-fixture/swipe-2-high.png'));
  await c.wait(`document.querySelector('#viewer-image').getAttribute('src')==='/swipe-fixture/swipe-2-high.png'`);
  assert.equal((await state()).busy, 'false');
  assert.deepEqual(await backdrop(), thumbnailBackdrop, 'Full artwork must not redraw or switch the thumbnail backdrop');
  await c.evaluate(`releaseDetails['swipe-2']()`);
  await c.wait(`document.querySelector('#tcgplayer-price').textContent==='$22'`);
  assert.equal((await state()).cardmarketPrice, '€32');
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('.price-button')).every(button => button.getAttribute('aria-busy') === 'false')`), true);
  assert.deepEqual(await backdrop(), thumbnailBackdrop, 'Metadata updates must retain the current backdrop');
  console.log('PASS full artwork upgrades after the wipe with a stable background; prices update independently');

  await swipe();
  current = await state();
  assert.equal(current.id, 'en:swipe-3');
  assert.equal(current.placeholder, true);
  assert.equal(current.name, 'Card 3 3');
  assert.equal(current.status, 'Loading image…');
  assert.equal((await backdrop()).some(layer => layer.visible), false, 'A pending card without a thumbnail must clear the previous glow');
  await c.wait(`document.querySelector('#viewer-content').getAnimations().filter(animation => !(animation instanceof CSSAnimation)).length===0`);
  await fulfill(await waitRequest('/swipe-fixture/swipe-3-high.png'));
  await c.wait(`document.querySelector('#viewer-placeholder').hidden && document.querySelector('#viewer-image').getAttribute('src')==='/swipe-fixture/swipe-3-high.png'`);
  assert.equal((await backdrop()).filter(layer => layer.visible).length, 1, 'Full artwork may establish the first glow when no thumbnail was available');
  console.log('PASS missing thumbnails show a fullscreen loading placeholder and upgrade when ready');

  await swipe(-1);
  await c.evaluate(`releaseDetails['swipe-3']()`);
  await pause(250);
  current = await state();
  assert.equal(current.id, 'en:swipe-2');
  assert.equal(current.tcgplayerPrice, '$22');
  assert.equal(current.cardmarketPrice, '€32');
  assert.match(current.source, /swipe-2-/);
  console.log('PASS late metadata cannot replace the current card or price');

  await swipe(-1);
  await c.wait(`detailCalls.includes('swipe-1')`);
  await fulfill(await waitRequest('/swipe-fixture/swipe-1-high.png'), '', 404);
  await c.evaluate(`releaseDetails['swipe-1']()`);
  await fulfill(await waitRequest('/swipe-fixture/fallback-swipe-1.png'), '', 404);
  await c.wait(`document.querySelector('#viewer-content').dataset.loading==='false'`);
  current = await state();
  assert.equal(current.visible, true);
  assert.equal(current.placeholder, false);
  assert.equal(current.source, '/swipe-fixture/swipe-1-low.png');
  console.log('PASS failed full artwork and fallback preserve a usable thumbnail');

  await c.evaluate(`
    document.querySelector('#grid .card-tile:last-child img').hidden=true;
    const originalImageURL=ChaseCards.imageURL, originalFallbackURL=ChaseCards.fallbackURL;
    ChaseCards.imageURL=(card,quality='high')=>card.id==='swipe-3' && quality==='high' ? '/swipe-fixture/missing-swipe-3-high.png' : originalImageURL(card,quality);
    ChaseCards.fallbackURL=card=>card.id==='swipe-3' ? '/swipe-fixture/missing-fallback-swipe-3.png' : originalFallbackURL(card);
  `);
  await c.click('#viewer-next'); await c.click('#viewer-next');
  await fulfill(await waitRequest('/swipe-fixture/missing-swipe-3-high.png'), '', 404);
  await fulfill(await waitRequest('/swipe-fixture/missing-fallback-swipe-3.png'), '', 404);
  await c.wait(`document.querySelector('#viewer-status').textContent==='Image unavailable'`);
  assert.equal((await state()).placeholder, true);
  console.log('PASS a card with no usable artwork keeps its name and shows Image unavailable');

  await c.evaluate(`
    const beforeRetry=ChaseCards.imageURL;
    ChaseCards.imageURL=(card,quality='high')=>card.id==='swipe-3' && quality==='high' ? '/swipe-fixture/retry-swipe-3-high.png' : beforeRetry(card,quality);
    ChaseCards.fallbackURL=card=>card.id==='swipe-3' ? '/swipe-fixture/recovered-swipe-3.png' : originalFallbackURL(card);
    window.dispatchEvent(new Event('online'));
  `);
  assert.equal((await state()).status, 'Loading image…');
  await fulfill(await waitRequest('/swipe-fixture/retry-swipe-3-high.png'), '', 404);
  await fulfill(await waitRequest('/swipe-fixture/recovered-swipe-3.png'));
  await c.wait(`document.querySelector('#viewer-image').getAttribute('src')==='/swipe-fixture/recovered-swipe-3.png' && document.querySelector('#viewer-placeholder').hidden`);
  console.log('PASS reconnecting recovers missing artwork through the product fallback');

  // Reduced motion skips outgoing clones, wipe masks, and zero-duration WAAPI animations.
  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await c.evaluate(`(() => {
    const content = document.querySelector('#viewer-content');
    window.reducedWipeAnimations = 0;
    window.originalViewerAnimate = content.animate;
    content.animate = function(...args) { reducedWipeAnimations++; return originalViewerAnimate.apply(this, args); };
  })()`);
  await c.click('#viewer-previous');
  assert.deepEqual(await c.evaluate(`({
    id: history.state?.chaseViewer,
    wipeAnimations: reducedWipeAnimations,
    outgoing: document.querySelectorAll('.viewer-outgoing').length,
    wiping: document.querySelector('#viewer-content').classList.contains('viewer-wiping'),
  })`), { id: 'en:swipe-2', wipeAnimations: 0, outgoing: 0, wiping: false });
  await c.evaluate(`document.querySelector('#viewer-content').animate = originalViewerAnimate`);
  await c.send('Emulation.setEmulatedMedia', { features: [] });

  // Enabling reduced motion mid-wipe removes outgoing clones and exits the wipe state.
  assert.equal(await c.evaluate(`(() => {
    document.querySelector('#viewer-next').click();
    const content = document.querySelector('#viewer-content');
    const animations = content.getAnimations();
    animations.forEach(animation => animation.pause());
    return animations.length > 0 && document.querySelectorAll('.viewer-outgoing').length > 0 && content.classList.contains('viewer-wiping');
  })()`), true);
  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await c.wait(`document.querySelectorAll('.viewer-outgoing').length === 0 && !document.querySelector('#viewer-content').classList.contains('viewer-wiping')`);
  await c.send('Emulation.setEmulatedMedia', { features: [] });

  // Check safe-area CSS rules on #viewer and .viewer-outgoing, then verify asymmetric padding in landscape and portrait.
  const safeRules = await c.evaluate(`(() => {
    const rules = Array.from(document.styleSheets).flatMap(sheet => Array.from(sheet.cssRules || []));
    const paddingRule = rules.find(rule => rule.selectorText === '#viewer')?.cssText || '';
    const outgoingRule = rules.find(rule => rule.selectorText === '.viewer-outgoing')?.cssText || '';
    return {
      viewerUsesSafeArea: ['top', 'right', 'bottom', 'left'].every(side => paddingRule.includes('env(safe-area-inset-' + side + ')')),
      outgoingUsesSafeArea: ['top', 'right', 'bottom', 'left'].every(side => outgoingRule.includes('env(safe-area-inset-' + side + ')'))
    };
  })()`);
  assert.deepEqual(safeRules, { viewerUsesSafeArea: true, outgoingUsesSafeArea: true });
  for (const [width, height, axis, expectedSize] of [[844, 390, 'height', 348], [390, 844, 'width', 302]]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
    const safeFit = await c.evaluate(`(() => {
      const viewer = document.querySelector('#viewer');
      const content = document.querySelector('#viewer-content');
      const image = document.querySelector('#viewer-image');
      viewer.style.padding = '8px 44px 34px 44px';
      window.dispatchEvent(new Event('resize'));
      const viewerRect = viewer.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      const fittedHeight = parseFloat(content.style.getPropertyValue('--viewer-height'));
      const fittedWidth = parseFloat(content.style.getPropertyValue('--viewer-width'));
      const naturalRatio = (image.naturalWidth || 600) / (image.naturalHeight || 825);
      viewer.style.removeProperty('padding');
      window.dispatchEvent(new Event('resize'));
      return {
        fitted: Math.abs((${JSON.stringify(axis)} === 'height' ? fittedHeight : fittedWidth) - ${expectedSize}) < 0.5,
        aspectMatches: Math.abs(fittedWidth / fittedHeight - naturalRatio) < 0.01,
        leftClear: contentRect.left - viewerRect.left >= 43.5,
        rightClear: viewerRect.right - contentRect.right >= 43.5,
        topClear: contentRect.top - viewerRect.top >= 7.5,
        bottomClear: viewerRect.bottom - contentRect.bottom >= 33.5
      };
    })()`);
    assert.deepEqual(safeFit, { fitted: true, aspectMatches: true, leftClear: true, rightClear: true, topClear: true, bottomClear: true });
  }
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

  await c.click('#viewer-previous');
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await pause(250);
  assert.equal(await c.evaluate(`document.querySelector('#viewer-image').hasAttribute('src')`), false);
  assert.equal(await c.evaluate(`document.querySelectorAll('.viewer-outgoing').length`), 0);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(routeErrors, []);
  assert.equal((await backdrop()).some(layer => layer.visible), false, 'Close must clear the glow despite late artwork');
  console.log('PASS closing clears obsolete artwork, background, and animations without late updates');
} finally {
  await Promise.allSettled(routing);
  await c.close();
}
