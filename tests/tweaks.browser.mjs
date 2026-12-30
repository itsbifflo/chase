import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5522/';
const ids = () => c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`);
const input = query => c.evaluate(`document.querySelector('#search').value=${JSON.stringify(query)}; document.querySelector('#search').dispatchEvent(new Event('input'))`);
const back = async (query = '', viewer = false) => {
  await c.evaluate(`history.back()`);
  await c.wait(`(history.state?.chaseSearch || '')===${JSON.stringify(query)} && document.querySelector('#viewer').hidden===${!viewer}`);
};
const tap = async selector => {
  const point = await c.evaluate(`(() => { const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[point]});
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
};
const screenshot = async name => {
  const { data } = await c.send('Page.captureScreenshot', {format:'png'});
  await writeFile(`/private/tmp/chase-tweaks-${name}.png`, Buffer.from(data, 'base64'));
};
const restoreBackup = async () => {
  await c.evaluate(`(async () => {
  const backup = await ChaseBackup.create(['restored-A','restored-B'].map((id,order) => ({id:'en:'+id,card:fixtureCard(id),starred:order===0,order,createdAt:1})));
  const file = new File([backup], 'fixture.txt', {type:'text/plain'});
  Object.defineProperty(document.querySelector('#backup-file'), 'files', {configurable:true,value:[file]});
  document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:`
    delete Navigator.prototype.serviceWorker;
    const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype,'height').get;
    window.mockViewportHeight = null;
    Object.defineProperty(visualViewport,'height',{get:()=>mockViewportHeight ?? height.call(visualViewport)});
    window.resizeKeyboard = value => { mockViewportHeight=value; visualViewport.dispatchEvent(new Event('resize')); };
  `});
  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:1});
  await c.send('Network.setBlockedURLs', {urls:['https://api.tcgdex.net/*','https://assets.tcgdex.net/*']});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async () => {
    window.fixtureCard = id => ({id,language:'en',name:'Card '+id,localId:'1',image:null,setName:'',tcgplayerPrice:null});
    window.smallArtwork = await (await fetch('/assets/icon-192.png')).blob();
    window.largeArtwork = await (await fetch('/assets/icon-512.png')).blob();
    await ChaseDB.restoreBackup(Array.from({length:16},(_,order)=>({id:'en:card-'+order,card:fixtureCard('card-'+order),blob:smallArtwork,starred:false,note:'',order,createdAt:1})));
    ChaseCards.detail = async card => fixtureCard(card.id);
    ChaseCards.imageURL = () => '/assets/icon-192.png';
    window.searchCalls = 0;
    ChaseCards.search = async () => { searchCalls++; return Array.from({length:24},(_,i)=>({id:'en:card-'+i,card:fixtureCard('card-'+i)})); };
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===16`);
  const collection = await ids();
  const length = await c.evaluate(`history.length`);
  await c.evaluate(`document.querySelector('#content').scrollTop=300`);
  await input('fixture');
  await c.click('#search-submit');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===24`);
  await input('second');
  await c.click('#search-submit');
  assert.equal(await c.evaluate(`history.length`), length + 1);
  assert.equal(await c.evaluate(`history.state.chaseSearch`), 'second');

  const layout = await c.evaluate(`(() => {
    const header=document.querySelector('#search-header'),content=document.querySelector('#content');
    const before=header.getBoundingClientRect().toJSON(),form=document.querySelector('#search-form').getBoundingClientRect();
    const gapsBefore={above:form.top,cards:document.querySelector('#grid .card-tile').getBoundingClientRect().top-form.bottom,
      scroller:content.getBoundingClientRect().top-form.bottom};
    content.scrollTop=600;
    const tile=document.querySelector('#grid .card-tile').getBoundingClientRect();
    const badge=document.querySelector('.saved-badge'),icon=badge.querySelector('.icon');
    return {before,after:header.getBoundingClientRect().toJSON(), background:getComputedStyle(header).backgroundColor,
      scroller:content.scrollTop, page:scrollY, clipped:tile.top<header.getBoundingClientRect().bottom,
      gapsBefore,gapAfter:content.getBoundingClientRect().top-document.querySelector('#search-form').getBoundingClientRect().bottom,
      overflow:getComputedStyle(content).overflowY,overscroll:getComputedStyle(content).overscrollBehaviorY,
      badge:badge.offsetWidth,icon:icon.getBoundingClientRect().width};
  })()`);
  assert.deepEqual(layout.after, layout.before);
  assert.equal(layout.background, await c.evaluate('getComputedStyle(document.documentElement).backgroundColor'));
  assert.equal(layout.scroller, 600);
  assert.equal(layout.page, 0);
  assert.equal(layout.clipped, true);
  assert.deepEqual(layout.gapsBefore, {above:12,cards:12,scroller:12});
  assert.equal(layout.gapAfter, 12);
  assert.equal(layout.overflow, 'auto');
  assert.equal(layout.overscroll, 'contain');
  assert.equal(layout.badge, 56);
  assert.equal(layout.icon, 16);
  await screenshot('scrolled-mobile');
  console.log('PASS content scrolls beneath an opaque stationary header; saved corner badges use 16px icons');

  await c.evaluate(`document.querySelector('#content').scrollTop=0`);
  await c.click('#grid .card-tile');
  await c.click('#viewer-next');
  assert.equal(await c.evaluate(`history.state.chaseSearch`), 'second');
  await back('second');
  assert.equal((await ids()).length, 24);
  await back();
  assert.deepEqual(await ids(), collection);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '');
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`), 300);
  await c.evaluate(`history.forward()`);
  await c.wait(`history.state?.chaseSearch==='second' && document.querySelectorAll('#grid .card-tile').length===24`);
  assert.equal(await c.evaluate(`searchCalls`), 2);
  await c.evaluate(`history.forward()`);
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:card-1'`);
  await back('second');
  await back();
  console.log('PASS Back closes the viewer, then returns to the collection; Forward restores results and viewer');

  await c.evaluate(`ChaseCards.search = (query,signal) => new Promise(resolve => { window.pendingSearch={resolve,signal}; })`);
  await input('pending');
  await c.click('#search-submit');
  await back();
  assert.equal(await c.evaluate(`pendingSearch.signal.aborted`), true);
  await c.evaluate(`pendingSearch.resolve([{id:'en:obsolete',card:fixtureCard('obsolete')}])`);
  assert.deepEqual(await ids(), collection);
  console.log('PASS Back cancels pending searches and ignores late results');

  await input('keyboard open');
  await c.evaluate(`document.querySelector('#content').scrollTop=500`);
  await c.click('#search-submit');
  await c.evaluate(`document.querySelector('#search').focus(); resizeKeyboard(innerHeight-300)`);
  await tap('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search');
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`), 500);
  await c.evaluate(`resizeKeyboard(innerHeight)`);
  await input('keyboard dismissed');
  await c.click('#search-submit');
  await tap('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '');
  await c.evaluate(`mockViewportHeight=null`);
  console.log('PASS clear preserves an open keyboard and does not reopen a dismissed keyboard');

  await c.send('Emulation.setTouchEmulationEnabled', {enabled:false});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await c.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  await c.evaluate(`document.querySelector('#content').scrollTop=0`);
  await c.wait(`!document.querySelector('#search-header').classList.contains('is-scrolled')`);
  assert.deepEqual(await c.evaluate(`(() => {
    const form=document.querySelector('#search-form').getBoundingClientRect(),grid=document.querySelector('#grid').getBoundingClientRect();
    return {above:form.top,cards:document.querySelector('#grid .card-tile').getBoundingClientRect().top-form.bottom,left:grid.left,right:innerWidth-grid.right};
  })()`), {above:16,cards:16,left:16,right:16});
  const firstCardCenter=await c.evaluate(`(() => {const r=document.querySelector('#grid .card-tile').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',...firstCardCenter});
  await c.wait(`getComputedStyle(document.querySelector('#grid .card-tile')).rotate==='2deg'`);
  const {root}=await c.send('DOM.getDocument');
  const {nodeId}=await c.send('DOM.querySelector', {nodeId:root.nodeId,selector:'#grid .card-tile'});
  const {model}=await c.send('DOM.getBoxModel', {nodeId});
  const quad=model.border;
  const cardCenter={x:(quad[0]+quad[2]+quad[4]+quad[6])/4,y:(quad[1]+quad[3]+quad[5]+quad[7])/4};
  const raisedPoint={x:(quad[0]*0.9+quad[2]*0.1)*0.975+cardCenter.x*0.025,
    y:(quad[1]*0.9+quad[3]*0.1)*0.975+cardCenter.y*0.025};
  const headerBottom=await c.evaluate(`document.querySelector('#search-header').getBoundingClientRect().bottom`);
  assert.ok(raisedPoint.y<headerBottom, 'The hovered card reaches into the existing search gap');
  assert.equal(await c.evaluate(`document.elementFromPoint(${raisedPoint.x},${raisedPoint.y})?.closest('#grid .card-tile')===document.querySelector('#grid .card-tile')`), true,
    'The raised card is visible and interactive above the first row');
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',...raisedPoint});
  assert.equal(await c.evaluate(`document.querySelector('#grid .card-tile').matches(':hover')`), true);
  await screenshot('hover-first-row-desktop');
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:1,y:1});
  await c.evaluate(`document.querySelector('#content').scrollTop=100`);
  await c.wait(`document.querySelector('#search-header').classList.contains('is-scrolled')`);
  assert.equal(await c.evaluate(`(() => {
    const form=document.querySelector('#search-form').getBoundingClientRect(),header=document.querySelector('#search-header').getBoundingClientRect();
    return header.bottom-form.bottom===16 && document.elementFromPoint(innerWidth/2,form.bottom+8).id==='search-header' &&
      getComputedStyle(document.querySelector('#content')).clipPath==='inset(16px 0px 0px)';
  })()`), true, 'Scrolling keeps a fixed, opaque 16px gap beneath search and clips scrolled cards behind the header');
  await c.evaluate(`document.querySelector('#search').focus()`);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#content')).clipPath`), 'inset(16px 0px 0px)',
    'Focusing Search while scrolled keeps the 16px gap clipped beneath the search bar');
  await c.evaluate(`document.querySelector('#search').blur()`);
  await c.evaluate(`document.querySelector('#content').scrollTop=0`);
  await c.wait(`!document.querySelector('#search-header').classList.contains('is-scrolled')`);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#content')).clipPath`), 'none');
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',...firstCardCenter});
  await c.wait(`getComputedStyle(document.querySelector('#grid .card-tile')).rotate==='2deg'`);
  assert.equal(await c.evaluate(`document.elementFromPoint(${raisedPoint.x},${raisedPoint.y})?.closest('#grid .card-tile')===document.querySelector('#grid .card-tile')`), true);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:1,y:1});
  console.log('PASS desktop first-row hover uses the existing gap; scrolling keeps it clear and returning to the top restores hover room');
  await input('hover');
  await c.click('#search-submit');
  const point=await c.evaluate(`(() => {const r=document.querySelector('#search-clear').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',...point});
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#search-clear')).backgroundColor`), 'rgb(45, 52, 68)');
  await c.click('#search-clear');
  assert.equal(await c.evaluate(`document.querySelector('#restore-backup .icon').textContent`), 'settings_backup_restore');
  console.log('PASS clear has a desktop hover state; import uses Settings Backup Restore');

  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:1});
  await c.evaluate(`
    ChaseCards.imageURL = card => ChaseCards.valid(card) ? '/assets/icon-192.png' : '';
    window.detailRequests = [];
    ChaseCards.detail = card => new Promise((resolve,reject) => detailRequests.push({card,resolve,reject}));
    window.downloads = [];
    ChaseCards.download = card => new Promise((resolve,reject) => downloads.push({card,resolve,reject}));
    window.previewURLs = [];
    window.revokedURLs = [];
    const createURL = URL.createObjectURL, revokeURL = URL.revokeObjectURL;
    URL.createObjectURL = blob => { const url=createURL(blob); previewURLs.push(url); return url; };
    URL.revokeObjectURL = url => { revokedURLs.push(url); revokeURL(url); };
  `);
  await c.evaluate(`window.originalImport=ChaseDB.restoreBackup;ChaseDB.restoreBackup=async()=>{throw new Error('Fixture storage failed')}`);
  await restoreBackup();
  await c.wait(`!document.querySelector('#toast').hidden && document.querySelector('#toast-message').textContent==="Couldn't restore from backup."`);
  assert.equal(await c.evaluate(`document.querySelector('#toast').dataset.tone`), 'error');
  assert.deepEqual(await ids(), collection);
  await c.evaluate(`ChaseDB.restoreBackup=originalImport`);

  await restoreBackup();
  await c.wait(`detailRequests.length===2 && document.querySelectorAll('#grid .card-tile').length===2`);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-label'),label=>label.textContent)`), ['Loading card…', 'Loading card…']);
  assert.equal(await c.evaluate(`downloads.length`), 0);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items.length)`), 2);
  await c.evaluate(`ChaseCards.detail = () => Promise.reject(new Error('Fixture metadata failed')); detailRequests.forEach(request=>request.reject(new Error('Fixture metadata failed')))`);
  await c.wait(`document.querySelector('#job-status').hidden && document.querySelector('#toast-message').textContent==="Couldn't load 2 cards."`);
  assert.equal(await c.evaluate(`document.querySelector('#toast').dataset.tone`), 'error');
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-label'),label=>label.textContent)`), ['restored-A', 'restored-B']);
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile')).every(tile=>!tile.classList.contains('is-loading'))`), true);
  console.log('PASS failed storage writes preserve collection; failed metadata lookups report error and keep placeholder cards');

  await c.evaluate(`ChaseCards.detail = async card => fixtureCard(card.id); downloads=[];`);
  await restoreBackup();
  await c.wait(`downloads.length===2 && document.querySelector('#grid .card-label').textContent==='Card restored-A\\n1'`);
  assert.equal(await c.evaluate(`document.querySelector('#grid img').alt`), 'Card restored-A 1');
  await c.evaluate(`downloads[0].resolve(largeArtwork)`);
  await c.wait(`downloads.length===2 && document.querySelector('#grid img').naturalWidth===512 && !document.querySelector('#grid .card-tile').classList.contains('is-loading')`);
  assert.equal(await c.evaluate(`document.querySelector('#grid img').naturalWidth`), 512);
  await c.wait(`document.querySelector('#grid .card-tile:last-child img').naturalWidth===192 && !document.querySelector('#grid .card-tile:last-child img').hidden`);
  await screenshot('progressive-import');
  await tap('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden && document.querySelector('#viewer-image').naturalWidth===512`);
  assert.equal(await c.evaluate(`!document.querySelector('#card-action').disabled && !document.querySelector('#star-card').hidden && !document.querySelector('#star-card').disabled`), true);
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='false' && !document.querySelector('#card-action').disabled`);
  await c.click('#card-action');
  await c.wait(`history.state.chaseViewer==='en:restored-B' && document.querySelector('#viewer-image').naturalWidth===192`);
  await c.click('#undo');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2 && history.state.chaseViewer==='en:restored-A'`);
  assert.deepEqual(await ids(), ['en:restored-A','en:restored-B']);
  assert.equal(await c.evaluate(`downloads.length`), 2, 'browsing hydrating cards must not start duplicate downloads');
  await c.click('#card-info-toggle');
  assert.equal(await c.evaluate(`document.querySelector('#card-info-name').textContent`), 'Card restored-A');
  await c.click('#card-info-close');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseInfo`);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.evaluate(`downloads[1].reject(new Error('Fixture download failed'))`);
  await c.wait(`document.querySelector('#job-status').hidden`);
  console.log('PASS live stars, delete, Undo and card info work during hydration without duplicate downloads');

  await c.evaluate(`(async()=>{
    const db=await new Promise(resolve=>{const r=indexedDB.open('chase-shared-cache',1);r.onsuccess=()=>resolve(r.result);});
    const tx=db.transaction('entries','readwrite');tx.objectStore('entries').clear();await new Promise(resolve=>tx.oncomplete=resolve);db.close();
    await ChaseDB.restoreBackup([{id:'en:seed',card:fixtureCard('seed'),blob:smallArtwork,starred:false,note:'',order:0,createdAt:1}]);
    downloads=[];previewURLs=[];revokedURLs=[];
  })()`);
  await restoreBackup();
  await c.wait(`downloads.length===2`);
  await tap('#grid .card-tile:last-child');
  await c.wait(`history.state.chaseViewer==='en:restored-B'`);
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='true'`);
  await c.evaluate(`downloads[0].resolve(largeArtwork)`);
  await c.wait(`downloads.length===2 && document.querySelector('#grid img').naturalWidth===512 && !document.querySelector('#grid .card-tile').classList.contains('is-loading')`);
  const firstURL = await c.evaluate(`document.querySelector('#grid img').src`);
  await c.click('#viewer-previous');
  await c.wait(`!document.querySelector('#viewer').hidden && document.querySelector('#viewer-image').naturalWidth===512`);
  await c.click('#card-action');
  await c.wait(`history.state.chaseViewer==='en:restored-B'`);
  assert.equal(await c.evaluate(`(document.querySelector('#star-card').getAttribute('aria-pressed')==='true')`), true);
  await c.evaluate(`downloads[1].resolve(smallArtwork)`);
  await c.wait(`document.querySelector('#job-status').hidden && document.querySelector('#grid img').naturalWidth===192`);
  await c.wait(`history.state.chaseViewer==='en:restored-B' && document.querySelector('#viewer-image').naturalWidth===192 && !document.querySelector('#card-action').hidden && !document.querySelector('#card-action').disabled && !document.querySelector('#star-card').hidden`);
  assert.deepEqual(await ids(), ['en:restored-B']);
  assert.equal(await c.evaluate(`revokedURLs.includes(${JSON.stringify(firstURL)})`), true, 'removed artwork is released');
  assert.equal(await c.evaluate(`revokedURLs.includes(document.querySelector('#grid img').src)`), false);
  assert.deepEqual(await c.evaluate(`ChaseDB.list().then(items=>items.map(item=>({id:item.id,starred:item.starred,hasImage:item.hasImage})))`), [
    {id:'en:restored-B',starred:true,hasImage:true}
  ]);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.click('#starred-filter');
  assert.equal(await c.evaluate(`document.querySelector('#search-header').hidden`), true);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#content')).paddingTop`), '12px');
  await c.selectList();
  assert.equal(await c.evaluate(`document.querySelector('#search-header').hidden`), false);
  console.log('PASS successful restore preserves live deletion and stars, keeps the open viewer and releases removed artwork');
  assert.deepEqual(c.errors, []);
} finally {
  await c.close();
}
