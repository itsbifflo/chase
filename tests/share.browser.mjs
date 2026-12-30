import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const ids = () => c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`);
const own = () => c.evaluate(`ChaseDB.list().then(items => items.map(item => ({id:item.id,starred:item.starred})))`);
const loaded = () => c.wait(`document.querySelector('#grid')?.dataset.loading==='false' && typeof ChaseShare!=='undefined'`);
const reload = async () => {
  const before = await c.evaluate(`window.fixtureDocument`);
  await c.send('Page.reload');
  await c.wait(`window.fixtureDocument && window.fixtureDocument!==${JSON.stringify(before)}`);
  await loaded();
};
const imagesReady = () => c.wait(`Array.from(document.querySelectorAll('#grid .card-tile img')).every(img => img.complete && img.naturalWidth && getComputedStyle(img).visibility!=='hidden')`);
const closeViewer = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
const fixture = `
  window.fixtureDocument=crypto.randomUUID();
  delete Navigator.prototype.serviceWorker;
  Object.defineProperty(navigator,'share',{configurable:true,value:async data=>{window.nativeShare=data;}});
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedLink=text;}}});
  const originalFetch=window.fetch.bind(window);
  window.fetch=async (input,options)=>{
    const url=String(input);
    if(url.startsWith('https://api.tcgdex.net/v2/en/cards/')) {
      const id=decodeURIComponent(url.split('/').at(-1));
      localStorage.fixtureDetails=String(Number(localStorage.fixtureDetails||0)+1);
      if((localStorage.fixtureFailures||'').split(',').includes(id)) throw new Error('Fixture outage');
      return Response.json({id,name:'Card '+id,localId:'1',image:'https://assets.tcgdex.net/en/test/'+id,set:{name:'Fixture'},
        variants:{normal:true},pricing:{tcgplayer:{unit:'USD',normal:{productId:101,marketPrice:Number(localStorage.fixturePrice||12.34)}},
          cardmarket:{unit:'EUR',idProduct:201,avg30:56.78}}});
    }
    if(url.startsWith('https://assets.tcgdex.net/')) {
      localStorage.fixtureImages=String(Number(localStorage.fixtureImages||0)+1);
      return originalFetch('/assets/icon-192.png');
    }
    return originalFetch(input,options);
  };
`;

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: fixture });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send('Page.navigate', { url: appURL });
  await loaded();
  await c.evaluate(`(async()=>{
    const blob=await(await fetch('/assets/icon-192.png')).blob();
    const card=id=>({id,language:'en',name:'Card '+id,localId:'1',image:null,setName:'Fixture',tcgplayerPrice:null});
    await ChaseDB.restoreBackup(['shared-A','own-B','shared-C'].map((id,order)=>({id:'en:'+id,card:card(id),blob,starred:order!==1,note:'',order,createdAt:1})));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===3`);
  assert.equal(await c.evaluate(`document.querySelector('#menu-toggle').getAttribute('aria-label')`), 'Open menu');
  await c.click('#menu-toggle');
  assert.equal(await c.evaluate(`document.querySelector('#menu-toggle .icon').textContent`), 'menu');
  assert.equal(await c.evaluate(`document.querySelector('#menu-close').getAttribute('aria-label')`), 'Close menu');
  await c.wait(`document.querySelector('#menu-dialog').getAnimations().every(animation=>animation.playState==='finished')`);
  assert.equal(await c.evaluate(`document.querySelector('#menu-dialog').getBoundingClientRect().bottom===document.querySelector('#menu-toggle').getBoundingClientRect().bottom`), true);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#menu-dialog'),'::backdrop').backgroundColor`), 'rgba(0, 0, 0, 0.8)');
  await c.evaluate(`(() => {
    const list = ChaseDB.list;
    ChaseDB.list = async () => {
      ChaseDB.list = list;
      window.shareReadStarted = true;
      await new Promise(resolve => { window.finishShareRead = resolve; });
      return list();
    };
    window.shareBackdropFrames = [];
    const sample = () => {
      window.shareBackdropFrames.push(!!document.querySelector(':modal'));
      if (!document.querySelector('#share-dialog').open) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  })()`);
  await c.click('#share-list');
  await c.wait(`window.shareReadStarted`);
  assert.equal(await c.evaluate(`document.querySelector('#menu-dialog').open`), true, 'Keep the menu backdrop while the first share snapshot is loading');
  assert.equal(await c.evaluate(`document.querySelector('#share-dialog').open`), false);
  await c.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  await c.evaluate(`window.finishShareRead()`);
  await c.wait(`document.querySelector('#share-dialog').open`);
  await c.evaluate(`new Promise(resolve => requestAnimationFrame(resolve))`);
  assert.equal(await c.evaluate(`window.shareBackdropFrames.every(Boolean)`), true, 'Every painted frame retains a modal backdrop during the handoff');
  assert.equal(await c.evaluate(`document.querySelector('#menu-dialog').open`), false);
  assert.equal(await c.evaluate(`document.querySelector('#share-dialog').contains(document.activeElement)`), true, 'Keyboard focus moves into sharing');
  assert.equal(await c.evaluate(`document.querySelector('#share-starred-count').textContent`), '2');
  assert.equal(await c.evaluate(`document.querySelector('#share-all-count').textContent`), '3');
  assert.equal(await c.evaluate(`document.querySelector('#share-submit')`), null);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#share-dialog .sheet-option'),button=>button.id)`), ['share-all','share-starred']);
  await c.wait(`document.querySelector('#share-dialog').getAnimations().every(animation=>animation.playState==='finished')`);
  assert.equal(await c.evaluate(`(()=>{const r=document.querySelector('#share-dialog').getBoundingClientRect();return r.width===520 && r.bottom===innerHeight-20;})()`), true);
  await c.click('#share-starred');
  await c.wait(`!document.querySelector('#share-dialog').open && !!window.copiedLink`);
  assert.deepEqual(await c.evaluate(`ChaseShare.read(window.copiedLink)`), ['shared-A','shared-C']);
  assert.equal(await c.evaluate(`document.querySelector('#toast-message').textContent`), 'Link copied to clipboard.');
  assert.equal(await c.evaluate(`window.nativeShare`), undefined, 'Desktop copies the link even when native sharing is available');
  console.log('PASS sharing puts All cards first, shows counts, and copies directly on desktop');

  await c.click('#menu-toggle');
  await c.evaluate(`(() => {
    const list = ChaseDB.list;
    window.shareReadStarted = false;
    ChaseDB.list = () => {
      ChaseDB.list = list;
      window.shareReadStarted = true;
      return new Promise(resolve => { window.finishShareRead = () => list().then(resolve); });
    };
  })()`);
  await c.click('#share-list');
  await c.wait(`window.shareReadStarted`);
  await c.click('#menu-close');
  await c.evaluate(`window.finishShareRead().then(() => new Promise(resolve => requestAnimationFrame(resolve)))`);
  assert.equal(await c.evaluate(`document.querySelector('#share-dialog').open`), false, 'Dismissing the menu during loading cancels opening sharing');
  assert.equal(await c.evaluate(`document.querySelector('#menu-dialog').open`), false);
  console.log('PASS sharing retains its backdrop during loading and respects dismissal');

  await c.click('#menu-toggle'); await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  await c.click('#share-all');
  await c.wait(`!document.querySelector('#share-dialog').open`);
  assert.deepEqual(await c.evaluate(`ChaseShare.read(window.copiedLink)`), ['shared-A','own-B','shared-C']);

  await c.evaluate(`window.desktopUserAgent=navigator.userAgent;Object.defineProperty(navigator,'userAgent',{configurable:true,value:'Mozilla/5.0 (Linux; Android 15)'});Object.defineProperty(navigator,'share',{configurable:true,value:data=>{window.nativeShare=data;return new Promise((_,reject)=>{window.abortNativeShare=()=>reject(new DOMException('Canceled','AbortError'));});}});window.copiedLink=null;`);
  await c.click('#menu-toggle'); await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  await c.click('#share-starred');
  await c.wait(`typeof window.abortNativeShare==='function'`);
  assert.deepEqual(await c.evaluate(`(() => {
    const close = document.querySelector('#share-close');
    return { disabled: close.disabled, opacity: getComputedStyle(close).opacity, cursor: getComputedStyle(close).cursor };
  })()`), { disabled: true, opacity: '0.5', cursor: 'default' });
  await c.evaluate(`window.abortNativeShare(); delete window.abortNativeShare;`);
  await c.wait(`!!window.nativeShare && !document.querySelector('#share-starred').disabled && !document.querySelector('#share-close').disabled`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'share-starred', 'Canceling native share restores focus to the selected share option');
  assert.equal(await c.evaluate(`window.nativeShare.title`), 'Pokémon TCG Wishlist');
  assert.equal(await c.evaluate(`window.copiedLink`), null);
  assert.equal(await c.evaluate(`document.querySelector('#share-dialog').open`), true);
  await c.evaluate(`Object.defineProperty(navigator,'share',{configurable:true,value:undefined});navigator.clipboard.writeText=async()=>{throw new Error('Denied');};`);
  await c.click('#share-starred');
  await c.wait(`!document.querySelector('#share-link').hidden`);
  assert.match(await c.evaluate(`document.querySelector('#share-message').textContent`), /Copy it manually below\./);
  assert.equal(await c.evaluate(`(() => {
    const rows = document.querySelectorAll('#share-dialog .sheet-option');
    const message = document.querySelector('#share-message').getBoundingClientRect();
    const introGap = rows[0].getBoundingClientRect().top - document.querySelector('#share-explanation').getBoundingClientRect().bottom;
    const messageGap = message.top - rows[rows.length - 1].getBoundingClientRect().bottom;
    const fieldGap = document.querySelector('#share-link').getBoundingClientRect().top - message.bottom;
    return Math.abs(introGap - 20) < 0.1 && Math.abs(messageGap - 20) < 0.1 && Math.abs(fieldGap - 12) < 0.1;
  })()`), true, 'The intro gap is 20px, the copy-failure message has 20px above it, and the link field has 12px above it');
  assert.equal(await c.evaluate(`(() => {
    const link = document.querySelector('#share-link');
    return link instanceof HTMLInputElement && link.type === 'text' && link.readOnly && document.activeElement === link &&
      link.selectionStart === 0 && link.selectionEnd === link.value.length;
  })()`), true, 'The full read-only share URL is selected for manual copying');
  assert.equal(await c.evaluate(`(() => {
    const link = getComputedStyle(document.querySelector('#share-link'));
    const field = getComputedStyle(document.querySelector('#card-note-field'));
    const note = getComputedStyle(document.querySelector('#card-note'));
    const probe = document.createElement('span');
    probe.style.outlineColor = 'var(--color-focus-ring)';
    document.body.append(probe);
    const ringColor = getComputedStyle(probe).outlineColor;
    probe.remove();
    return ['backgroundColor', 'borderColor', 'borderRadius', 'borderWidth'].every(property => link[property] === field[property]) &&
      link.outlineStyle === 'solid' && link.outlineWidth === '2px' && link.outlineOffset === '-2px' && link.outlineColor === ringColor &&
      ['color', 'padding', 'fontFamily', 'fontSize', 'lineHeight', 'boxShadow'].every(property => link[property] === note[property]);
  })()`), true, 'The focused share field matches Card Note geometry and shows the unified 2px inset focus ring');
  await c.evaluate(`(async()=>{
    const items = await ChaseDB.list();
    await ChaseDB.updateCard({ ...items[0].card, artist: 'Refreshed Artist' }, items[0].createdAt);
    const originalList = ChaseDB.list;
    window.shareRefreshDone = false;
    ChaseDB.list = async (...args) => {
      const result = await originalList.apply(ChaseDB, args);
      ChaseDB.list = originalList;
      setTimeout(() => { window.shareRefreshDone = true; }, 0);
      return result;
    };
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`window.shareRefreshDone === true`);
  assert.equal(await c.evaluate(`!document.querySelector('#share-link').hidden && document.activeElement.id === 'share-link'`), true,
    'Metadata-only refresh preserves the open manual-copy share link and its focus');
  await c.click('#share-close');
  await c.wait(`!document.querySelector('#share-dialog').open && !history.state?.chaseSheet`);
  await c.click('#menu-toggle'); await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#share-message').hidden && document.querySelector('#share-link').hidden`), true,
    'Reopening Share List clears previous clipboard-failure feedback');
  await c.evaluate(`navigator.clipboard.writeText = () => new Promise((_, reject) => { window.rejectStaleCopy = () => reject(new Error('Denied')); });`);
  await c.click('#share-starred');
  await c.wait(`document.querySelector('#share-close').disabled && typeof window.rejectStaleCopy === 'function'`);
  assert.equal(await c.evaluate(`(() => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event.defaultPrevented;
  })()`), true, 'Tab stays trapped while Share List is busy with all controls disabled');
  await c.evaluate(`history.back()`);
  await c.wait(`!document.querySelector('#share-dialog').open && !history.state?.chaseSheet`);
  await c.click('#menu-toggle'); await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  assert.equal(await c.evaluate(`!document.querySelector('#share-close').disabled && !document.querySelector('#share-starred').disabled`), true,
    'A reopened Share List is immediately interactive without inheriting busy state from a closed session');
  await c.evaluate(`window.rejectStaleCopy(); delete window.rejectStaleCopy;`);
  await c.evaluate(`new Promise(resolve => setTimeout(resolve, 0))`);
  assert.equal(await c.evaluate(`document.querySelector('#share-dialog').open && document.querySelector('#share-message').hidden && document.querySelector('#share-link').hidden`), true,
    'A stale clipboard failure from a closed Share List session must not pollute a reopened dialog');
  await c.evaluate(`navigator.clipboard.writeText = () => new Promise((_, reject) => { window.rejectMutatedCopy = () => reject(new Error('Denied')); });`);
  await c.click('#share-starred');
  await c.wait(`document.querySelector('#share-close').disabled && typeof window.rejectMutatedCopy === 'function'`);
  await c.evaluate(`(async () => {
    await ChaseDB.toggleStar('en:own-B');
    const originalList = ChaseDB.list;
    window.mutatedRefreshDone = false;
    ChaseDB.list = async (...args) => {
      const result = await originalList.apply(ChaseDB, args);
      ChaseDB.list = originalList;
      setTimeout(() => { window.mutatedRefreshDone = true; }, 0);
      return result;
    };
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`window.mutatedRefreshDone === true`);
  await c.evaluate(`window.rejectMutatedCopy(); delete window.rejectMutatedCopy;`);
  await c.wait(`!document.querySelector('#share-close').disabled && !document.querySelector('#share-link').hidden`);
  assert.deepEqual(await c.evaluate(`({
    messageHidden: document.querySelector('#share-message').hidden,
    ids: ChaseShare.read(document.querySelector('#share-link').value),
    active: document.activeElement.id
  })`), { messageHidden: false, ids: ['shared-A', 'own-B', 'shared-C'], active: 'share-link' },
    'A failed clipboard write after a concurrent list change still displays and focuses the fresh manual-copy link');
  await c.evaluate(`ChaseDB.toggleStar('en:own-B').then(() => window.dispatchEvent(new Event('focus')))`);
  await c.wait(`document.querySelector('#share-starred-count').textContent === '2'`);
  await c.click('#share-close');
  await c.wait(`!document.querySelector('#share-dialog').open && !history.state?.chaseSheet`);
  console.log('PASS whole-list sharing, canceled native sharing, denied clipboard fallback, and session-scoped share lifecycle');

  for (const [agent,touches] of [['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',0],['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)',5]]) {
    await c.evaluate(`Object.defineProperty(navigator,'userAgent',{configurable:true,value:${JSON.stringify(agent)}});Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,value:${touches}});Object.defineProperty(navigator,'share',{configurable:true,value:async data=>{window.nativeShare=data;}});window.nativeShare=null;`);
    await c.click('#menu-toggle'); await c.click('#share-list');
    await c.wait(`document.querySelector('#share-dialog').open`);
    await c.click('#share-all');
    await c.wait(`!!window.nativeShare && !document.querySelector('#share-dialog').open`);
    assert.deepEqual(await c.evaluate(`ChaseShare.read(window.nativeShare.url)`), ['shared-A','own-B','shared-C']);
  }
  await c.evaluate(`Object.defineProperty(navigator,'userAgent',{configurable:true,value:desktopUserAgent});Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,value:0});`);
  console.log('PASS Android, iPhone and iPad desktop-mode use native sharing');

  const sharedLink = await c.evaluate(`ChaseShare.createSnapshot(location.origin,['shared-C','new-D','shared-A']).url`);
  await c.send('Page.navigate', { url: sharedLink }); await loaded();
  await c.wait(`document.body.classList.contains('is-shared')`);
  await imagesReady();
  assert.deepEqual(await ids(), ['en:shared-C','en:new-D','en:shared-A']);
  for (const selector of ['#search-header','#menu-controls','#collection-switcher']) assert.equal(await c.evaluate(`document.querySelector('${selector}').hidden`), true);
  assert.equal(await c.evaluate(`document.querySelector('#shared-header')`), null);
  await c.evaluate(`document.fonts.ready.then(() => true)`);
  await c.wait(`document.querySelector('#shared-about-icon').complete && document.querySelector('#shared-about-icon').naturalWidth === 192`);
  assert.equal(await c.evaluate(`(() => {
    const home = document.querySelector('#shared-home').getBoundingClientRect();
    const link = document.querySelector('#shared-about').getBoundingClientRect();
    const icon = document.querySelector('#shared-about-icon');
    const iconRect = icon.getBoundingClientRect();
    const copy = document.querySelector('#shared-about-copy');
    const label = document.querySelector('#shared-about-label');
    const title = document.querySelector('#shared-about-title');
    const labelRect = label.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    const gapTarget = document.elementFromPoint((home.right + link.left) / 2, home.top + home.height / 2);
    return home.width === 56 && home.height === 56 && home.left === 20 && home.bottom === innerHeight - 20 &&
      link.left > home.right && link.right === innerWidth - 20 && link.top === home.top && link.bottom === home.bottom &&
      icon.getAttribute('alt') === '' && iconRect.width === 32 && iconRect.height === 32 &&
      iconRect.left - link.left === 12 && iconRect.top - link.top === 12 && link.bottom - iconRect.bottom === 12 &&
      getComputedStyle(icon).borderTopLeftRadius === '999px' && Math.abs((labelRect.left - iconRect.right) - 12) < 0.1 &&
      !gapTarget.closest('#shared-actions') &&
      copy.textContent === 'Made with Chase' &&
      label.scrollWidth <= label.clientWidth && title.scrollWidth <= title.clientWidth &&
      labelRect.bottom <= titleRect.top + 0.5 && labelRect.left === titleRect.left &&
      getComputedStyle(label).fontWeight === '400' && getComputedStyle(label).fontSize === '12px' &&
      getComputedStyle(title).fontWeight === '600' && getComputedStyle(title).fontSize === '16px' &&
      getComputedStyle(label).color !== getComputedStyle(title).color;
  })()`), true, 'The product link pairs the round app icon with a two-line label opposite Home on desktop');
  assert.deepEqual(await c.evaluate(`(() => {
    const link = document.querySelector('#shared-about');
    return [link.href, link.target, link.rel];
  })()`), ['https://bifflo.com/chase', '_blank', 'noopener']);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#shared-about')).backgroundColor ===
    getComputedStyle(document.querySelector('#shared-home')).backgroundColor`), true, 'The pill and Home share the same background');
  await c.evaluate(`document.querySelector('#shared-home').focus()`);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await c.evaluate(`document.activeElement.id`), 'shared-about');
  assert.deepEqual(await c.evaluate(`(() => {
    const s = getComputedStyle(document.activeElement);
    return [s.outlineStyle, s.outlineWidth, s.outlineOffset];
  })()`), ['solid', '2px', '-2px']);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await c.evaluate(`document.activeElement.dataset.id`), 'en:shared-C', 'Shared-list Tab order moves from bottom actions into the card grid');
  assert.equal(await c.evaluate(`document.querySelector('#grid').getBoundingClientRect().top`), 16);
  assert.equal(await c.evaluate(`document.querySelectorAll('#grid .saved-badge:not([hidden])').length`), 2);
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#grid .saved-badge:not([hidden]) .icon'))
    .every(icon=>icon.textContent==='collections_bookmark')`), true);
  assert.equal((await own()).length, 3);
  const counters = await c.evaluate(`({details:localStorage.fixtureDetails,images:localStorage.fixtureImages})`);
  assert.equal(Number(counters.images), 1, 'Only the card absent from the receiver’s chase downloads artwork');
  await reload(); await imagesReady();
  assert.deepEqual(await c.evaluate(`({details:localStorage.fixtureDetails,images:localStorage.fixtureImages})`), counters);
  console.log('PASS shared view preserves snapshot order, hides list controls, reuses saved artwork and persists cache across reloads');

  const sharedDocument = await c.evaluate('fixtureDocument');
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#card-info-toggle');
  await c.wait(`history.state?.chaseInfo`);
  await c.evaluate('history.back()');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.body.classList.contains('is-shared')`), true);
  await c.evaluate('history.back()');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  assert.equal(await c.evaluate(`document.body.classList.contains('is-shared')`), true);
  await c.evaluate('history.back()');
  await c.wait(`!document.body.classList.contains('is-shared') && location.hash===''`);
  assert.deepEqual(await ids(), ['en:shared-A','en:own-B','en:shared-C']);
  assert.equal(await c.evaluate('fixtureDocument'), sharedDocument, 'Back remains in the app');
  assert.equal(await c.evaluate(`document.querySelector('#list-label').textContent`), 'All');
  await c.evaluate('history.forward()');
  await c.wait(`document.body.classList.contains('is-shared')`); await imagesReady();
  console.log('PASS Back closes shared card information and the viewer first, then opens All; Forward restores the snapshot');

  await c.click('#grid .card-tile:nth-child(2)');
  await c.wait(`!document.querySelector('#viewer').hidden && document.querySelector('#viewer-image').naturalWidth>0`);
  assert.equal(await c.evaluate(`document.querySelector('#shared-actions').getClientRects().length`), 0);
  assert.equal(await c.evaluate(`document.querySelector('#star-card').hidden`), true);
  await c.click('#card-action');
  await c.wait(`ChaseDB.list().then(items=>items.some(item=>item.id==='en:new-D'))`);
  assert.equal((await own()).find(item=>item.id==='en:new-D').starred, false);
  await c.wait(`!document.querySelector('#star-card').hidden && !document.querySelector('#star-card').disabled`);
  await c.click('#star-card');
  await c.wait(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:new-D').starred)`);
  assert.equal(await c.evaluate(`(document.querySelector('#star-card').getAttribute('aria-pressed')==='true')`), true);
  assert.equal(await c.evaluate(`location.href`), sharedLink);
  assert.deepEqual(await ids(), ['en:shared-C','en:new-D','en:shared-A']);
  await c.click('#card-action');
  await c.wait(`!document.querySelector('#undo').hidden && !document.querySelector('#card-action').disabled`);
  assert.deepEqual(await ids(), ['en:shared-C','en:new-D','en:shared-A']);
  assert.equal((await own()).some(item=>item.id==='en:new-D'), false);
  await c.click('#undo');
  await c.wait(`ChaseDB.list().then(items=>items.some(item=>item.id==='en:new-D'))`);
  assert.equal((await own()).find(item=>item.id==='en:new-D').starred, true);
  await c.wait(`!document.querySelector('#star-card').disabled`);
  await c.click('#star-card');
  await c.wait(`ChaseDB.list().then(items=>!items.find(item=>item.id==='en:new-D').starred)`);
  await closeViewer();
  await c.click('#shared-home');
  await c.wait(`!document.body.classList.contains('is-shared')`);
  assert.equal(await c.evaluate(`document.querySelector('#shared-actions').hidden`), true);
  assert.equal(await c.evaluate(`location.hash`), '');
  assert.equal((await ids()).length, 4);
  await c.evaluate(`history.back()`);
  await c.wait(`document.body.classList.contains('is-shared')`);
  assert.deepEqual(await ids(), ['en:shared-C','en:new-D','en:shared-A']);
  console.log('PASS add/remove/Undo update only the receiver’s chase, and Home/Back restores the shared snapshot');

  await c.send('Emulation.setDeviceMetricsOverride', {width:200,height:600,deviceScaleFactor:1,mobile:true});
  assert.equal(await c.evaluate(`(() => {
    const home = document.querySelector('#shared-home').getBoundingClientRect();
    const pill = document.querySelector('#shared-about').getBoundingClientRect();
    const icon = document.querySelector('#shared-about-icon').getBoundingClientRect();
    const copy = document.querySelector('#shared-about-copy');
    const label = document.querySelector('#shared-about-label');
    const title = document.querySelector('#shared-about-title');
    const labelStyle = getComputedStyle(label);
    const titleStyle = getComputedStyle(title);
    return home.left === 20 && home.width === 56 && home.bottom === innerHeight - 20 &&
      pill.left > home.right && pill.right === innerWidth - 20 && pill.top === home.top && pill.bottom === home.bottom &&
      icon.width === 32 && icon.height === 32 && copy.getBoundingClientRect().right < pill.right &&
      label.scrollWidth > label.clientWidth && title.scrollWidth > title.clientWidth &&
      labelStyle.textOverflow === 'ellipsis' && titleStyle.textOverflow === 'ellipsis' &&
      labelStyle.color !== titleStyle.color;
  })()`), true, 'Both lines truncate cleanly with an ellipsis on very narrow widths and leave room for Home');
  for (const width of [300, 320, 390]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width,height:844,deviceScaleFactor:1,mobile:true});
    assert.equal(await c.evaluate(`(() => {
      const home = document.querySelector('#shared-home').getBoundingClientRect();
      const pill = document.querySelector('#shared-about').getBoundingClientRect();
      const icon = document.querySelector('#shared-about-icon').getBoundingClientRect();
      const label = document.querySelector('#shared-about-label');
      const title = document.querySelector('#shared-about-title');
      const labelRect = label.getBoundingClientRect();
      const titleRect = title.getBoundingClientRect();
      return pill.left > home.right && pill.right === innerWidth - 20 &&
        pill.top === home.top && pill.bottom === home.bottom &&
        icon.width === 32 && icon.height === 32 && icon.left - pill.left === 12 &&
        labelRect.left > icon.right && labelRect.bottom <= titleRect.top + 0.5 &&
        labelRect.left === titleRect.left &&
        label.scrollWidth <= label.clientWidth && title.scrollWidth <= title.clientWidth;
    })()`), true, `At ${width}px the round icon and two-line label fit without truncation`);
  }
  assert.equal(await c.evaluate(`document.documentElement.scrollWidth<=innerWidth`), true);
  await c.evaluate(`Object.defineProperty(navigator,'onLine',{configurable:true,value:false});`);
  await c.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  const beforeOffline = await c.evaluate(`({details:localStorage.fixtureDetails,images:localStorage.fixtureImages})`);
  await c.evaluate(`location.hash='';`);
  await c.wait(`!document.body.classList.contains('is-shared')`);
  await c.evaluate(`location.hash=${JSON.stringify(new URL(sharedLink).hash)};`);
  await c.wait(`document.body.classList.contains('is-shared')`); await imagesReady();
  await c.wait(`document.querySelector('#grid .card-tile:nth-child(2) img').alt==='Card new-D 1'`);
  await c.click('#grid .card-tile:nth-child(2)');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#tcgplayer-price').textContent`), '$12');
  assert.equal(await c.evaluate(`document.querySelector('#cardmarket-price').textContent`), '€57');
  await closeViewer();
  assert.deepEqual(await c.evaluate(`({details:localStorage.fixtureDetails,images:localStorage.fixtureImages})`), beforeOffline);
  await c.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await c.evaluate(`Object.defineProperty(navigator,'onLine',{configurable:true,value:true});`);
  console.log('PASS phone layout and offline reopening use cached metadata and artwork without requests');

  await c.evaluate(`(async()=>{
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('chase-shared-cache');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    await new Promise((resolve,reject)=>{const tx=db.transaction('entries','readwrite');const r=tx.objectStore('entries').openCursor();r.onsuccess=()=>{const cursor=r.result;if(cursor){if(cursor.value.key.endsWith(':details'))cursor.update({...cursor.value,at:Date.now()-ChaseSharedCache.METADATA_TTL-1000});cursor.continue();}};tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});db.close();
  })()`);
  const beforeExpiry = Number(await c.evaluate(`localStorage.fixtureDetails`));
  const imagesBeforeExpiry = Number(await c.evaluate(`localStorage.fixtureImages`));
  await c.evaluate(`localStorage.fixturePrice='78.90'`);
  await reload(); await imagesReady();
  await c.wait(`Number(localStorage.fixtureDetails)>${beforeExpiry}`);
  await c.click('#grid .card-tile:nth-child(2)');
  await c.wait(`document.querySelector('#tcgplayer-price').textContent==='$79'`);
  await closeViewer();
  assert.equal(Number(await c.evaluate(`localStorage.fixtureImages`)), imagesBeforeExpiry, 'Refreshing prices retains fresh artwork');
  console.log('PASS metadata older than one hour refreshes on reopening');

  await c.click('#shared-home');
  await c.evaluate(`(async()=>{
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('chase-shared-cache');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    await new Promise((resolve,reject)=>{const tx=db.transaction('entries','readwrite');const store=tx.objectStore('entries');const r=store.get('en:shared-A:details');r.onsuccess=()=>store.put({...r.result,at:Date.now()-ChaseSharedCache.METADATA_TTL-1000});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});db.close();
  })()`);
  await c.evaluate(`localStorage.fixturePrice='91.23'`);
  await reload();
  await c.click('#grid .card-tile[data-id="en:shared-A"]');
  await c.wait(`document.querySelector('#tcgplayer-price').textContent==='$91'`);
  await closeViewer();
  const afterRegularRefresh = Number(await c.evaluate(`localStorage.fixtureDetails`));
  await c.evaluate(`location.hash=${JSON.stringify(new URL(sharedLink).hash)}`);
  await imagesReady();
  await c.wait(`document.body.classList.contains('is-shared') && document.querySelectorAll('#grid .card-tile').length===3`);
  await reload(); await imagesReady();
  await c.click('#grid .card-tile[data-id="en:shared-A"]');
  await c.wait(`document.querySelector('#tcgplayer-price').textContent==='$91'`);
  assert.equal(Number(await c.evaluate(`localStorage.fixtureDetails`)), afterRegularRefresh, 'Regular-view price refresh updates the persistent shared cache');
  await closeViewer();
  console.log('PASS regular and shared views use the same refreshed prices, including after reload');

  await c.evaluate(`localStorage.fixtureFailures='retry-E';location.hash='#share=v1&cards=retry-E,shared-A'`);
  await c.wait(`document.querySelector('#grid .card-label').textContent.startsWith('Card unavailable')`);
  assert.deepEqual(await ids(), ['en:retry-E','en:shared-A']);
  assert.equal(await c.evaluate(`document.querySelector('#shared-retry')`), null);
  await c.evaluate(`localStorage.fixtureFailures=''`);
  await reload();
  await c.wait(`document.querySelector('#grid .card-label').textContent.startsWith('Card retry-E')`);
  await imagesReady();
  assert.deepEqual(await ids(), ['en:retry-E','en:shared-A']);
  console.log('PASS a failed card keeps its snapshot position and recovers after reloading the shared link');

  await c.evaluate(`localStorage.fixtureFailures='stale-alt-H';location.hash='#share=v1&cards=stale-alt-H,shared-A'`);
  await c.wait(`document.querySelector('#grid .card-label').textContent.startsWith('Card unavailable')`);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden && document.querySelector('#viewer-image').alt === 'Card unavailable stale-alt-H'`);
  await c.evaluate(`localStorage.fixtureFailures='';window.dispatchEvent(new Event('focus'));`);
  await c.wait(`document.querySelector('#viewer-image').alt === 'Card stale-alt-H 1' && document.querySelector('#viewer-name').textContent === 'Card stale-alt-H 1'`);
  await closeViewer();

  await c.evaluate(`location.hash='#share=v9&cards=shared-A'`);
  await c.wait(`document.querySelector('#empty').textContent.includes('broken')`);
  assert.equal(await c.evaluate(`document.querySelector('#shared-actions').hidden`), false);
  await c.evaluate(`(() => {
    window.originalShareRead = ChaseShare.read;
    window.rawShareErrorThrown = false;
    ChaseShare.read = () => {
      window.rawShareErrorThrown = true;
      throw new TypeError('Internal URL parser failure');
    };
    location.hash = '#share=v1&cards=raw-err';
  })()`);
  await c.wait(`window.rawShareErrorThrown === true`);
  assert.equal(await c.evaluate(`document.querySelector('#empty').textContent`), 'This share link is broken.', 'Unexpected share reader errors never leak raw diagnostics');
  await c.evaluate(`ChaseShare.read = originalShareRead; delete window.originalShareRead; delete window.rawShareErrorThrown;`);
  assert.equal((await own()).length, 4);
  await c.click('#shared-home');
  await c.wait(`!document.body.classList.contains('is-shared')`);
  await c.evaluate(`(async()=>{for(const item of await ChaseDB.list())if(item.starred)await ChaseDB.toggleStar(item.id);window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`ChaseDB.list().then(items=>items.every(item=>!item.starred))`);
  await c.click('#menu-toggle'); await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#share-starred').disabled`), true);
  assert.equal(await c.evaluate(`document.querySelector('#share-starred-count').textContent`), '0');
  assert.equal(await c.evaluate(`document.querySelector('#share-starred-message').hidden`), true);
  assert.equal(await c.evaluate(`document.querySelector('#share-all').disabled`), false);
  await c.wait(`document.querySelector('#share-dialog').getAnimations().every(animation=>animation.playState==='finished')`);
  assert.equal(await c.evaluate(`(()=>{const r=document.querySelector('#share-dialog').getBoundingClientRect();return r.left===20 && r.right===innerWidth-20 && r.bottom===innerHeight-20;})()`), true);
  assert.equal(await c.evaluate(`document.querySelector('#share-dialog').scrollWidth<=document.querySelector('#share-dialog').clientWidth`), true);
  await c.click('#share-close');
  await c.evaluate(`(async()=>{
    const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('chase-shared-cache');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    await new Promise((resolve,reject)=>{const tx=db.transaction('entries','readwrite');tx.objectStore('entries').put({key:'old-large-fixture',value:new Blob(['x']),bytes:ChaseSharedCache.MAX_BYTES,at:1});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});db.close();
    await ChaseSharedCache.rememberImage({id:'prune-F'},new Blob(['new'],{type:'image/png'}));
  })()`);
  assert.equal(await c.evaluate(`(async()=>{const db=await new Promise(resolve=>{const r=indexedDB.open('chase-shared-cache');r.onsuccess=()=>resolve(r.result);});return await new Promise(resolve=>{const tx=db.transaction('entries');const r=tx.objectStore('entries').get('old-large-fixture');tx.oncomplete=()=>{db.close();resolve(!!r.result);};});})()`), false);
  assert.equal((await own()).length, 4);
  await c.evaluate(`(async()=>{
    const original=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(...args){if(this.transaction.db.name==='chase-shared-cache')throw new DOMException('Fixture quota','QuotaExceededError');return original.apply(this,args);};
    try {window.quotaCard=await ChaseSharedCache.detail({id:'quota-G',language:'en'});}finally{IDBObjectStore.prototype.put=original;}
  })()`);
  assert.equal(await c.evaluate(`window.quotaCard.id`), 'quota-G');
  assert.equal((await own()).length, 4);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.evaluate(`location.hash=${JSON.stringify(new URL(sharedLink).hash)}`);
  await c.wait(`document.body.classList.contains('is-shared') && document.querySelector('#viewer').hidden`);
  await imagesReady();
  const beforeCrossTabRemove = await c.evaluate(`({
    src: document.querySelector('#grid .card-tile[data-id="en:shared-A"] img').getAttribute('src'),
    images: Number(localStorage.fixtureImages || 0)
  })`);
  assert.ok(beforeCrossTabRemove.src.startsWith('blob:'));
  await c.evaluate(`(async () => {
    await ChaseDB.remove('en:shared-A');
    const ch = new BroadcastChannel('chase-changes');
    ch.postMessage('changed');
    ch.close();
  })()`);
  await c.wait(`document.querySelector('#grid .card-tile[data-id="en:shared-A"]')?.dataset.localImage === 'false' &&
    document.querySelector('#grid .card-tile[data-id="en:shared-A"] img')?.getAttribute('src') !== ${JSON.stringify(beforeCrossTabRemove.src)}`);
  assert.equal(await c.evaluate(`(async () => {
    const src = document.querySelector('#grid .card-tile[data-id="en:shared-A"] img').getAttribute('src');
    return (await fetch(src)).ok;
  })()`), true, 'The shared tile switches to a live non-revoked thumbnail URL');
  assert.ok(await c.evaluate(`Number(localStorage.fixtureImages || 0) > ${beforeCrossTabRemove.images}`),
    'Removing the saved copy triggers loading the shared thumbnail replacement');
  await c.evaluate('history.back()');
  await c.wait(`location.hash==='' && !document.body.classList.contains('is-shared') && document.querySelector('#list-label').textContent==='All'`);
  assert.equal((await ids()).length, 3);
  assert.equal(await c.evaluate(`document.querySelector('#starred-filter').getAttribute('aria-pressed')`), 'false');
  assert.equal(await c.evaluate(`document.querySelector('#search-header').hidden`), false);
  console.log('PASS opening a shared link over a viewer still gives Back an All destination and cross-tab removal replaces revoked shared thumbnails');
  assert.equal(c.errors.length, 0, JSON.stringify(c.errors));
  console.log('PASS malformed links retain Home and the disabled Starred Cards option shows zero without a message');
  console.log('PASS cache eviction and quota failures do not alter saved cards or prevent metadata loading');
} finally { await c.close(); }

// Use a separate context with the real service worker enabled to verify offline relaunch of the cached shell.
const shell = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
try {
  await shell.send('Page.addScriptToEvaluateOnNewDocument', {source:fixture.replace('delete Navigator.prototype.serviceWorker;', '')});
  const url = new URL(appURL);
  url.hash = 'share=v1&cards=shell-A,shell-B';
  await shell.send('Page.navigate', {url:url.href});
  await shell.wait(`typeof ChaseShare!=='undefined' && document.querySelectorAll('#grid img').length===2 && Array.from(document.querySelectorAll('#grid img')).every(img=>img.complete&&img.naturalWidth)`);
  await shell.evaluate('navigator.serviceWorker.ready.then(() => true)');
  await shell.wait(`caches.open('chase-shell-' + CHASE_VERSION).then(cache=>cache.match(new URL('./js/share.js',location.href).href)).then(Boolean)`);
  const counters = await shell.evaluate(`({details:localStorage.fixtureDetails,images:localStorage.fixtureImages})`);
  const historyLength = await shell.evaluate('history.length');
  const before = await shell.evaluate(`window.fixtureDocument`);
  await shell.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await shell.send('Page.reload');
  await shell.wait(`window.fixtureDocument!==${JSON.stringify(before)} && typeof ChaseShare!=='undefined' && document.body.classList.contains('is-shared') && document.querySelectorAll('#grid img').length===2 && Array.from(document.querySelectorAll('#grid img')).every(img=>img.complete&&img.naturalWidth)`);
  assert.deepEqual(await shell.evaluate(`({details:localStorage.fixtureDetails,images:localStorage.fixtureImages})`), counters);
  assert.equal(await shell.evaluate('history.length'), historyLength, 'Reloading a directly opened share adds no extra home entries');
  await shell.evaluate('history.back()');
  await shell.wait(`location.hash==='' && !document.body.classList.contains('is-shared') && !document.querySelector('#search-header').hidden`);
  assert.equal(await shell.evaluate(`document.querySelector('#list-label').textContent`), 'All');
  await shell.evaluate('history.forward()');
  await shell.wait(`document.body.classList.contains('is-shared') && document.querySelectorAll('#grid img').length===2`);
  assert.deepEqual(await shell.evaluate(`({details:localStorage.fixtureDetails,images:localStorage.fixtureImages})`), counters);
  assert.equal(shell.errors.length, 0, JSON.stringify(shell.errors));
  console.log('PASS directly opened shared links return home with Back, preserve Forward, and relaunch offline without duplicate history entries');
} finally { await shell.close(); }
