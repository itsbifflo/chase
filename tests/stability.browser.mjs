import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const warnings = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const ready = `Array.from(document.querySelectorAll('#grid img')).every(img=>!img.hidden && img.naturalWidth && !img.classList.contains('is-pending'))`;
const open = async mode => {
  await c.click('#menu-toggle'); await c.click('#explore-' + mode);
  await c.wait(`document.querySelector('#explore-dialog').open && document.querySelectorAll('.explore-row').length>0`);
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    localStorage.setItem('chase-pokemon-catalog:en',JSON.stringify({
      ids:{updatedAt:Date.now(),values:[1]},
      names:{updatedAt:Date.now(),values:Array.from({length:1200},(_,i)=>[i+1,'Pokemon '+(i+1)])}
    }));
    window.historyWrites=0;
    const replace=history.replaceState.bind(history);
    history.replaceState=(...args)=>{historyWrites++;return replace(...args);};
    const nativeOpen=indexedDB.open.bind(indexedDB);
    indexedDB.open=(...args)=>{
      if(args[0]==='chase-cards') {
        if(sessionStorage.storageFailure==='throw') throw new DOMException('Temporary storage failure','UnknownError');
        if(sessionStorage.storageFailure==='hang') return {};
      }
      return nativeOpen(...args);
    };
    const nativeTimer=setTimeout;
    window.setTimeout=(fn,ms,...args)=>nativeTimer(fn, (ms===10000 && sessionStorage.storageFailure==='hang') ||
      (window.fastTimeouts && [10000,15000,30000].includes(ms)) ? 250 : ms,...args);
    const nativeDecode=HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode=function(){
      return window.holdDecodes && this.closest('#grid .card-tile')?.dataset.id?.match(/stability-[0-3]$/)
        ? new Promise(()=>{}) : nativeDecode.call(this);
    };
  ` });
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*','https://raw.githubusercontent.com/*','https://assets.tcgdex.net/*'] });
  await c.send('Log.enable');
  c.on('Log.entryAdded', ({entry}) => { if (/Throttling navigation/.test(entry.text)) warnings.push(entry.text); });
  await c.send('Emulation.setDeviceMetricsOverride', { width:390, height:844, deviceScaleFactor:1, mobile:true });
  await c.send('Page.navigate', { url:appURL });
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    window.blob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup(Array.from({length:16},(_,i)=>({
      id:'en:stability-'+i, card:{id:'stability-'+i,language:'en',name:'Saved card '+i,localId:String(i),image:null,setName:'',tcgplayerPrice:null},
      blob,starred:i===2,note:'Keep this note #show',createdAt:123,order:i
    })));
    window.originalImage=ChaseDB.image;
    ChaseDB.image=async()=>{throw new Error('Temporary read failure');};
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===16 && Array.from(document.querySelectorAll('#grid img')).every(img=>img.hidden)`);
  await c.evaluate(`ChaseDB.image=originalImage;window.dispatchEvent(new Event('online'));`);
  await c.wait(ready);
  console.log('PASS failed saved artwork recovers on reconnection without reloading');

  await c.evaluate(`(async()=>{
    document.querySelector('#grid .card-tile[data-id="en:stability-1"]').focus();
    const removed = await ChaseDB.remove('en:stability-0');
    window.focusedBeforeRefresh = document.activeElement.dataset.id;
    window.dispatchEvent(new Event('focus'));
    window.restoreStability0 = removed.value;
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===15`);
  assert.equal(await c.evaluate(`document.activeElement.dataset.id`), 'en:stability-1', 'Deleting an earlier card must not blur a surviving focused tile');
  await c.evaluate(`ChaseDB.undoRemove(window.restoreStability0).then(() => window.dispatchEvent(new Event('focus')))`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===16`);
  await c.evaluate(`(async()=>{
    document.querySelector('#grid .card-tile[data-id="en:stability-1"]').focus();
    await ChaseDB.reorder('en:stability-1', 'en:stability-0', false);
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelector('#grid .card-tile')?.dataset.id==='en:stability-1'`);
  assert.equal(await c.evaluate(`document.activeElement.dataset.id`), 'en:stability-1', 'Reordering cards from another tab must not blur a moved focused tile');
  await c.evaluate(`ChaseDB.reorder('en:stability-0', 'en:stability-1', false).then(() => window.dispatchEvent(new Event('focus')))`);
  await c.wait(`document.querySelector('#grid .card-tile')?.dataset.id==='en:stability-0'`);
  await c.wait(ready);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  const dragPoints = await c.evaluate(`(() => {
    const first = document.querySelector('#grid .card-tile[data-id="en:stability-0"]');
    const third = document.querySelector('#grid .card-tile[data-id="en:stability-2"]');
    first.focus();
    const r0 = first.getBoundingClientRect(), r2 = third.getBoundingClientRect();
    return {
      start: { x: r0.x + r0.width / 2, y: r0.y + r0.height / 2 },
      target: { x: r2.x + r2.width * 0.75, y: r2.y + r2.height / 2 }
    };
  })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...dragPoints.start, button: 'left', buttons: 0, clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...dragPoints.start, button: 'left', buttons: 1, clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...dragPoints.target, button: 'left', buttons: 1, clickCount: 1 });
  await c.wait(`document.body.classList.contains('is-dragging') && document.querySelector('#grid .card-tile:nth-child(3)')?.dataset.id === 'en:stability-0'`);
  await c.evaluate(`(() => {
    window.cancelMovedIds = [];
    window.cancelObserver = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) window.cancelMovedIds.push(node.dataset?.id);
    });
    window.cancelObserver.observe(document.querySelector('#grid'), { childList: true });
  })()`);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...dragPoints.target, button: 'left', buttons: 0, clickCount: 1 });
  await c.wait(`!document.body.classList.contains('is-dragging')`);
  assert.deepEqual(await c.evaluate(`(() => {
    window.cancelObserver.disconnect();
    delete window.cancelObserver;
    return {
      firstId: document.querySelector('#grid .card-tile')?.dataset?.id,
      movedIds: window.cancelMovedIds,
      active: document.activeElement?.dataset?.id
    };
  })()`), { firstId: 'en:stability-0', movedIds: ['en:stability-0'], active: 'en:stability-0' },
    'Canceling a displaced reorder moves only the dragged tile back and keeps focus on it');
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer === 'en:stability-0'`);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  console.log('PASS cross-tab deletion, reordering, and drag cancellation preserve tile focus and keyboard activation');

  for (const failure of ['throw','hang']) {
    await c.evaluate(`sessionStorage.storageFailure=${JSON.stringify(failure)}`);
    await c.send('Page.reload');
    await c.wait(`document.querySelector('#storage-retry')?.hidden===false`);
    assert.match(await c.evaluate(`document.querySelector('#empty').textContent`), /Couldn't open saved cards/);
    await c.evaluate(`delete sessionStorage.storageFailure`);
    if (failure==='throw') await c.click('#storage-retry');
    else await c.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await c.wait(`document.querySelectorAll('#grid .card-tile').length===16 && document.querySelector('#storage-retry').hidden`);
    await c.wait(ready);
  }
  console.log('PASS failed and stalled startup storage opens recover through Try Again or resume with all saved data');

  // Hold an actual IndexedDB writer so Chase's write times out while queued.
  await c.evaluate(`(async()=>{
    fastTimeouts=true;
    window.lockDB=await new Promise((resolve,reject)=>{
      const r=indexedDB.open('chase-cards',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    window.keepLock=true;
    const tx=lockDB.transaction('cards','readwrite'),store=tx.objectStore('cards');
    const spin=()=>{const r=store.get('en:stability-0');r.onsuccess=()=>{if(keepLock)spin();};};spin();
    window.lockDone=new Promise(resolve=>{tx.oncomplete=resolve;});
    window.writeOutcome='pending';
    ChaseDB.toggleStar('en:stability-0').then(()=>writeOutcome='saved',()=>writeOutcome='failed');
  })()`);
  await c.wait(`writeOutcome==='failed'`);
  await c.evaluate(`keepLock=false;lockDone.then(()=>lockDB.close())`);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[0].starred)`), false);
  await c.evaluate(`ChaseDB.toggleStar('en:stability-0')`);
  const records = await c.evaluate(`ChaseDB.list()`);
  assert.equal(records[0].starred,true);
  assert.ok(records.every((item,i)=>item.id==='en:stability-'+i && item.note==='Keep this note #show' && item.hasImage && item.createdAt===123));
  assert.equal(await c.evaluate(`ChaseDB.image('en:stability-0').then(blob=>blob.size)`), await c.evaluate(`fetch('/assets/icon-192.png').then(r=>r.blob()).then(b=>b.size)`));
  console.log('PASS a stalled write aborts atomically, later writes work, and order, stars, notes and artwork survive');

  // Stall four decodes indefinitely to verify queued local images still receive decode capacity.
  await c.evaluate(`holdDecodes=true;window.recoveryChannel=new BroadcastChannel('chase-changes');recoveryChannel.postMessage('restored');`);
  await c.wait(`Array.from(document.querySelectorAll('#grid .card-tile')).slice(0,4).every(tile=>tile.querySelector('img').hidden)`);
  await c.wait(`Array.from(document.querySelectorAll('#grid img')).slice(4).every(img=>!img.hidden&&img.naturalWidth&&!img.classList.contains('is-pending'))`);
  await c.evaluate(`holdDecodes=false;window.dispatchEvent(new Event('focus'));`);
  await c.wait(ready);
  await c.evaluate(`fastTimeouts=false;recoveryChannel.close();ChaseCards.sets=async()=>ChaseCards.cachedSets;
    Object.defineProperty(ChaseCards,'cachedSets',{get:()=>Array.from({length:350},(_,i)=>({id:'set'+i,name:'Set '+i,releaseYear:2023}))});`);
  console.log('PASS stalled image decodes free the queue and recover on resume');

  for (const mode of ['pokedex','sets']) {
    await open(mode);
    const result = await c.evaluate(`(async()=>{
      historyWrites=0;
      const body=document.querySelector('#explore-body');
      let peakRows=0;
      for(let i=0;i<350;i++){
        body.scrollTop=(i*240)%(body.scrollHeight-body.clientHeight);
        await new Promise(requestAnimationFrame);
        peakRows=Math.max(peakRows,document.querySelectorAll('.explore-row').length);
      }
      return {writes:historyWrites,peakRows,position:body.scrollTop};
    })()`);
    assert.ok(result.writes<12,JSON.stringify(result));
    assert.ok(result.peakRows<30,JSON.stringify(result));
    await c.wait(`history.state?.chaseSheet?.scrollTop===${result.position}`);
    // Navigate back before the 500ms history debounce fires to verify leaving still saves the latest scroll position.
    await c.evaluate(`document.querySelector('#explore-body').scrollTop=7777`);
    await pause(60);
    await c.evaluate('history.back()');
    await c.wait(`!document.querySelector('#explore-dialog').open && !history.state?.chaseSheet`);
    await c.evaluate('history.forward()');
    await c.wait(`document.querySelector('#explore-dialog').open && document.querySelector('#explore-body').scrollTop===7777`);
    await c.click('#explore-close');
    await c.wait(`!document.querySelector('#explore-dialog').open && !history.state?.chaseSheet`);
    console.log('PASS heavy '+mode+' scrolling avoids navigation throttling and preserves Back/Forward and Close',result);
  }
  assert.deepEqual(warnings,[]);
  assert.equal(c.errors.length,0,JSON.stringify(c.errors));
} finally { await c.close(); }
