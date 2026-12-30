import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5522/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const evaluate = c.evaluate;
const ids = () => evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`);
const records = () => evaluate(`ChaseDB.list().then(items => items.map(({id, starred, order}) => ({id, starred, order})))`);
const ready = () => c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
const savedStar = async (id, starred) => {
  await c.wait(`!document.querySelector('#star-card').hidden && !document.querySelector('#star-card').disabled && document.querySelector('#star-card').getAttribute('aria-pressed')===${JSON.stringify(String(starred))}`);
  assert.equal((await records()).find(item => item.id === id).starred, starred);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#star-card .icon')).fontVariationSettings`), starred ? '"FILL" 1' : '"FILL" 0');
};
const closeViewer = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
const center = selector => evaluate(`(() => { const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:`
    const post=ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage=function(message,...args){
      if(message?.type!=='cache-sprites')return post.call(this,message,...args);
    };
    localStorage.setItem('chase-pokemon-catalog:en',JSON.stringify({
      ids:{updatedAt:Date.now(),values:[1]},names:{updatedAt:Date.now(),values:[[1,'Bulbasaur']]}
    }));
  `});
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*', 'https://assets.tcgdex.net/*'] });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`typeof ChaseDB !== 'undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await evaluate(`(async () => {
    window.fixtureBlob = await (await fetch('/assets/icon-192.png')).blob();
    window.fixtureCard = id => ({id,language:'en',name:id,localId:'1',image:null,setName:'',tcgplayerPrice:null});
    ChaseCards.detail = async card => fixtureCard(card.id);
    await ChaseDB.restoreBackup(['A','hidden-1','B','hidden-2'].map((id,order)=>({
      id:'en:'+id,card:fixtureCard(id),blob:fixtureBlob,starred:false,note:'',order,createdAt:1
    })));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===4`);
  await c.click('#grid .card-tile');
  assert.equal(await evaluate(`document.querySelector('#star-card').hidden`), false);
  assert.equal(await evaluate(`document.querySelector('#star-card').getAttribute('aria-pressed')`), 'false');
  await c.click('#star-card');
  await savedStar('en:A', true);
  assert.equal(await evaluate(`(document.querySelector('#star-card').getAttribute('aria-pressed')==='true')`), true);
  await c.click('#viewer-next');
  assert.equal(await evaluate(`document.querySelector('#star-card').getAttribute('aria-pressed')`), 'false');
  await c.click('#viewer-next');
  await c.click('#star-card');
  await savedStar('en:B', true);
  await closeViewer();
  const homeState = await evaluate('JSON.stringify(history.state)');
  const documentId = await evaluate('window.starredDocument=crypto.randomUUID()');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#collection-switcher')).backgroundColor`), 'rgb(23, 26, 34)');
  for (const [selector, background, foreground, cursor] of [
    ['#list-filter', 'rgb(45, 52, 68)', 'rgb(241, 243, 249)', 'default'],
    ['#starred-filter', 'rgb(45, 52, 68)', 'rgb(154, 162, 181)', 'pointer']
  ]) {
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await center(selector) });
    const colors = await evaluate(`(() => {
      const button = document.querySelector('${selector}:hover');
      const style = getComputedStyle(button);
      return { background: style.backgroundColor, text: style.color,
        icon: getComputedStyle(button.querySelector('.icon')).color, cursor: style.cursor };
    })()`);
    assert.deepEqual(colors, { background, text: foreground, icon: foreground, cursor });
  }
  const starPoint = await center('#starred-filter');
  await evaluate(`document.querySelector('#starred-filter').disabled = true`);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#starred-filter:hover')).backgroundColor`), 'rgba(0, 0, 0, 0)');
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...starPoint, button: 'left', buttons: 1, clickCount: 1 });
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#starred-filter')).backgroundColor`), 'rgba(0, 0, 0, 0)');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...starPoint, button: 'left', buttons: 0, clickCount: 1 });
  await evaluate(`document.querySelector('#starred-filter').disabled = false`);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...starPoint, button: 'left', buttons: 1, clickCount: 1 });
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#starred-filter:active')).backgroundColor`), 'rgb(45, 52, 68)');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...starPoint, button: 'left', buttons: 0, clickCount: 1 });
  await c.wait(`document.querySelector('#starred-filter').getAttribute('aria-pressed')==='true'`);
  assert.deepEqual(await ids(), ['en:A', 'en:B']);
  assert.equal(await evaluate(`(document.querySelector('#starred-filter').getAttribute('aria-pressed')==='true')`), true);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#starred-filter')).cursor`), 'default');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#list-filter')).cursor`), 'pointer');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const listPoint = await center('#list-filter');
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...listPoint, button: 'left', buttons: 1, clickCount: 1 });
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('#list-filter:active')).backgroundColor`), 'rgba(0, 0, 0, 0)',
    'Touch devices skip inactive switcher :active fill so iOS Safari does not flash twice before click sets .is-active');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...listPoint, button: 'left', buttons: 0, clickCount: 1 });
  await c.wait(`document.querySelector('#list-filter').classList.contains('is-active')`);
  await c.click('#starred-filter');
  await c.wait(`document.querySelector('#starred-filter').classList.contains('is-active')`);
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  console.log('PASS newly saved cards start unstarred; stars persist and filter the list');

  const starredState = await evaluate('JSON.stringify(history.state)');
  await c.click('#starred-filter');
  assert.equal(await evaluate('JSON.stringify(history.state)'), starredState, 'Repeated Starred leaves the current entry intact');
  await c.click('#grid .card-tile');
  await c.click('#card-info-toggle');
  await evaluate('history.back()');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseInfo`);
  assert.equal(await evaluate(`document.querySelector('#viewer').hidden`), false, 'Back closes card information first');
  await evaluate('history.back()');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  assert.deepEqual(await ids(), ['en:A', 'en:B'], 'Back from the viewer keeps Starred selected');
  await evaluate('history.back()');
  await c.wait(`document.querySelector('#starred-filter').getAttribute('aria-pressed')==='false' && !history.state?.chaseStarred`);
  assert.deepEqual(await ids(), ['en:A','en:hidden-1','en:B','en:hidden-2']);
  assert.equal(await evaluate('JSON.stringify(history.state)'), homeState, 'Back returns to the existing All entry');
  assert.equal(await evaluate('starredDocument'), documentId, 'Back stays in the same app document');
  assert.equal(await evaluate(`document.querySelector('#search-header').hidden`), false);
  await evaluate('history.forward()');
  await c.wait(`document.querySelector('#starred-filter').getAttribute('aria-pressed')==='true' && history.state?.chaseStarred`);
  assert.deepEqual(await ids(), ['en:A', 'en:B']);
  await evaluate('history.forward()');
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:A'`);
  await evaluate('history.forward()');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden && history.state?.chaseInfo`);
  await closeViewer();
  assert.equal(await evaluate('JSON.stringify(history.state)'), starredState);
  await c.click('#list-filter');
  await c.wait(`!history.state?.chaseStarred`);
  assert.equal(await evaluate('JSON.stringify(history.state)'), homeState, 'The All button returns to the existing home entry');
  await c.click('#starred-filter');
  console.log('PASS Back closes information and the viewer before returning Starred to All; Forward restores each view');

  await c.click('#grid .card-tile');
  await c.click('#viewer-next');
  assert.equal(await evaluate(`history.state.chaseViewer`), 'en:B');
  await c.click('#star-card');
  await savedStar('en:B', false);
  assert.equal(await evaluate(`history.state.chaseViewer`), 'en:B', 'Unstarring keeps the current card open in Starred');
  assert.equal(await evaluate(`document.querySelector('#undo').hidden && document.querySelector('#toast').hidden`), true,
    'Unstarring in Starred does not show an Undo toast');
  assert.equal(await evaluate(`!document.querySelector('#viewer-previous').disabled && document.querySelector('#viewer-next').disabled`), true);
  // Re-starring before leaving keeps the card in its existing position.
  const beforeRestar = await records();
  await c.click('#star-card');
  await savedStar('en:B', true);
  assert.deepEqual((await records()).map(item => item.id), beforeRestar.map(item => item.id));
  await c.click('#star-card');
  await savedStar('en:B', false);
  await c.click('#viewer-previous');
  await c.wait(`history.state.chaseViewer==='en:A' && document.querySelectorAll('#grid .card-tile').length===1`);
  assert.deepEqual(await ids(), ['en:A'], 'Navigating away drops the unstarred card from Starred');
  assert.equal(await evaluate(`['viewer-previous','viewer-next'].every(id=>document.getElementById(id).hidden && document.getElementById(id).disabled)`), true,
    'Dropping the previous card updates single-card navigation boundaries');
  await c.click('#star-card');
  await savedStar('en:A', false);
  assert.equal(await evaluate(`!document.querySelector('#viewer').hidden && history.state.chaseViewer==='en:A'`), true,
    'Unstarring the final card keeps the viewer open until dismissed');
  await closeViewer();
  assert.deepEqual(await ids(), []);
  assert.equal(await evaluate(`document.querySelector('#empty').textContent`), 'No starred cards.');
  assert.equal(await evaluate(`document.querySelector('#main').inert`), false);
  await evaluate(`(async () => { await ChaseDB.toggleStar('en:A'); window.dispatchEvent(new Event('focus')); })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1`);
  await c.click('#grid .card-tile');
  await c.click('#star-card');
  await savedStar('en:A', false);
  await evaluate('history.back()');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer && document.querySelectorAll('#grid .card-tile').length===0`);
  assert.equal(await evaluate(`document.querySelector('#empty').textContent`), 'No starred cards.');
  await c.click('#list-filter');
  await c.wait(`!history.state?.chaseStarred && history.state?.chaseCollectionDepth===0`);
  assert.equal(await evaluate('JSON.stringify(history.state)'), homeState, 'All returns cleanly to the existing home entry');
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), []);
  await evaluate(`(async () => {await ChaseDB.toggleStar('en:A'); await ChaseDB.toggleStar('en:B'); window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  await c.click('#grid .card-tile:nth-child(2)');
  await c.wait(`history.state.chaseViewer==='en:B'`);
  await c.click('#star-card');
  await savedStar('en:B', false);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer && document.querySelectorAll('#grid .card-tile').length===1`);
  assert.equal(await evaluate(`document.activeElement.dataset.id`), 'en:A', 'Escape from an unstarred viewer moves focus to the neighboring tile');
  await evaluate(`(async () => { await ChaseDB.toggleStar('en:B'); window.dispatchEvent(new Event('focus')); })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  await c.click('#grid .card-tile:nth-child(1)');
  await c.wait(`history.state.chaseViewer==='en:A'`);
  await c.click('#star-card');
  await savedStar('en:A', false);
  await evaluate('history.back()');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer && document.querySelectorAll('#grid .card-tile').length===1`);
  assert.equal(await evaluate(`document.activeElement.dataset.id`), 'en:B', 'Browser Back from an unstarred viewer moves focus to the neighboring tile');
  await evaluate(`(async () => { await ChaseDB.toggleStar('en:A'); window.dispatchEvent(new Event('focus')); })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  console.log('PASS unstarring keeps the current card open in Starred, drops it on leave/close, and restores tile focus');

  const start = await center('#grid .card-tile');
  const end = await center('#grid .card-tile:nth-child(2)');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: end.x + 20, y: end.y, button: 'left', buttons: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x + 20, y: end.y, button: 'left', buttons: 0, clickCount: 1 });
  await c.wait(`document.querySelector('#reorder-dialog').open`);
  assert.deepEqual(await ids(), ['en:A', 'en:B']);
  await c.click('#reorder-confirm');
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: end.x + 20, y: end.y, button: 'left', buttons: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x + 20, y: end.y, button: 'left', buttons: 0, clickCount: 1 });
  await c.wait(`document.querySelector('#grid .card-tile').dataset.id==='en:B' && !document.body.classList.contains('is-dragging')`);
  await c.wait(`ChaseDB.list().then(items => items[1].id==='en:B')`);
  assert.deepEqual((await records()).map(item => item.id), ['en:hidden-1', 'en:B', 'en:A', 'en:hidden-2']);
  await evaluate(`(async () => {const item=(await ChaseDB.list()).find(item=>item.id==='en:B');await ChaseDB.updateCard({...item.card,setName:'Refreshed metadata'});window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`ChaseDB.list().then(items => items[1].card.setName==='Refreshed metadata')`);
  assert.equal((await records())[1].starred, true);
  // Wait past the 400ms post-drag click suppression guard.
  await new Promise(resolve => setTimeout(resolve, 450));
  console.log('PASS filtered drag requires acknowledgment and inserts beside its destination; metadata updates preserve stars');

  await c.selectList();
  await c.wait(`!history.state?.chaseStarred`);
  await evaluate(`
    ChaseCards.search=async()=>[{id:'en:new',card:fixtureCard('new')},{id:'en:hidden-1',card:fixtureCard('hidden-1')}];
    ChaseCards.imageURL=()=>'/assets/icon-192.png';
    ChaseCards.fallbackURL=()=>'';
    ChaseCards.download=async()=>fixtureBlob;
    document.querySelector('#search').value='fixture';document.querySelector('#search').dispatchEvent(new Event('input'));
    document.querySelector('#search-form').requestSubmit();
  `);
  await ready();
  assert.deepEqual(await ids(), ['en:new', 'en:hidden-1']);
  assert.equal(await evaluate(`document.querySelector('#collection-switcher').hidden`), true);
  await c.click('#grid .card-tile');
  assert.equal(await evaluate(`document.querySelector('#star-card').hidden`), true);
  await c.click('#card-action');
  await savedStar('en:new', false);
  assert.equal(await evaluate(`document.querySelector('#star-card').hidden`), false);
  await closeViewer();
  await c.click('#search-clear');
  assert.equal(await evaluate(`document.querySelector('#starred-filter').getAttribute('aria-pressed')`), 'false');
  assert.equal((await ids()).at(-1), 'en:new');
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), ['en:B', 'en:A']);
  console.log('PASS switching to all cards allows searching; adding stays unstarred; switching back restores Starred');

  await c.click('#grid .card-tile');
  await c.click('#card-action');
  await c.wait(`!document.querySelector('#undo').hidden && !document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:A'`);
  assert.deepEqual(await ids(), ['en:A']);
  await c.click('#undo');
  await c.wait(`document.querySelector('#undo').hidden && document.querySelectorAll('#grid .card-tile').length===2 && history.state.chaseViewer==='en:B'`);
  assert.deepEqual(await ids(), ['en:B', 'en:A']);
  assert.equal((await records()).find(item=>item.id==='en:B').starred, true);
  await closeViewer();
  console.log('PASS removal and Undo restore the star, original order and viewed card');

  await c.click('#grid .card-tile');
  await evaluate(`window.originalToggle=ChaseDB.toggleStar; ChaseDB.toggleStar=async()=>{throw new Error('fixture storage failure')}`);
  await c.click('#star-card');
  await c.wait(`!document.querySelector('#star-card').disabled && document.querySelector('#toast-message').textContent==="Couldn't save changes."`);
  assert.equal(await evaluate(`document.querySelector('#star-card').getAttribute('aria-pressed')`), 'true');
  assert.equal((await records()).find(item=>item.id==='en:B').starred, true);
  await evaluate(`ChaseDB.toggleStar=originalToggle`);
  await closeViewer();
  await evaluate(`(async()=>{await Promise.all([ChaseDB.toggleStar('en:B'),ChaseDB.toggleStar('en:B')]);await ChaseDB.toggleStar('en:missing');})()`);
  assert.equal((await records()).find(item=>item.id==='en:B').starred, true);
  assert.equal((await records()).length, 5);
  console.log('PASS failed writes leave stars intact; concurrent toggles are atomic; missing cards stay absent');

  assert.equal(await evaluate(`(async()=>{
    window.otherChannel=new BroadcastChannel('chase-changes');
    const observer=new BroadcastChannel('chase-changes');
    const list=ChaseDB.list;
    let reads=0;
    ChaseDB.list=(...args)=>{reads++;return list(...args);};
    try {
      const received=new Promise(resolve=>{observer.onmessage=resolve;});
      otherChannel.postMessage({type:'changed'});
      await received;
      return reads;
    } finally {
      observer.close();
      ChaseDB.list=list;
    }
  })()`), 0, 'Unknown channel messages do not refresh saved cards');
  await evaluate(`(async()=>{await ChaseDB.toggleStar('en:A');otherChannel.postMessage('changed');})()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1`);
  assert.deepEqual(await ids(), ['en:B']);
  await evaluate(`(async()=>{await ChaseDB.toggleStar('en:A');otherChannel.postMessage('changed');otherChannel.close();})()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  assert.deepEqual(await ids(), ['en:B', 'en:A']);
  console.log('PASS star changes from another channel refresh the filtered list');

  const beforeBackup = await records();
  assert.equal(await evaluate(`(async()=>{
    const items=await ChaseBackup.read(await ChaseBackup.create(await ChaseDB.list()));items[1].starred='true';
    try {await ChaseDB.restoreBackup(items);return false;} catch {return true;}
  })()`), true);
  assert.deepEqual(await records(), beforeBackup);
  await evaluate(`(async()=>{
    const backup=await ChaseBackup.create(await ChaseDB.list());
    const file=new File([backup],'starred.txt',{type:'text/plain'});
    Object.defineProperty(document.querySelector('#backup-file'),'files',{configurable:true,value:[file]});
    document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`document.querySelector('#job-status').hidden && ChaseDB.list().then(items=>items.length===5 && items.every(item=>item.card.name && item.hasImage))`);
  assert.deepEqual(await records(), beforeBackup);
  console.log('PASS TXT and database restore preserve starred and unstarred cards');

  await c.wait(`navigator.serviceWorker.ready.then(() => caches.has('chase-shell-' + CHASE_VERSION))`);
  await c.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await c.send('Page.reload', {});
  await c.wait(`typeof ChaseDB !== 'undefined' && document.querySelectorAll('#grid .card-tile').length===5`);
  assert.deepEqual(await records(), beforeBackup);
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), ['en:B', 'en:A']);
  await c.click('#grid .card-tile');
  await c.wait(`document.querySelector('#viewer-image').naturalWidth>0 && document.querySelector('#star-card').getAttribute('aria-pressed')==='true'`);
  await c.click('#star-card');
  await c.wait(`ChaseDB.list().then(items=>items[0].starred===false)`);
  assert.equal(await evaluate(`history.state.chaseViewer`), 'en:B');
  await closeViewer();
  assert.deepEqual(await ids(), ['en:A']);
  await c.send('Page.reload', {});
  await c.wait(`typeof ChaseDB !== 'undefined' && document.querySelectorAll('#grid .card-tile').length===5`);
  assert.equal((await records())[0].starred, false);
  console.log('PASS offline reload retains stars and artwork; offline star edits survive another reload');
  assert.deepEqual(c.errors, []);
} finally {
  await c.close();
}
