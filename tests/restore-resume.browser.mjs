import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5530/';
const choose = async ids => c.evaluate(`(async () => {
  const backup=await ChaseBackup.create(${JSON.stringify(ids)}.map(id=>({card:fixtureCard(id),starred:false,note:'Original note'})));
  Object.defineProperty(document.querySelector('#backup-file'),'files',{configurable:true,value:[new File([backup],'restore.txt')]});
  document.querySelector('#backup-file').dispatchEvent(new Event('change'));
})()`);
const closeViewer = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    if(sessionStorage.probeOffline==='yes') Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    window.fixtureCard=id=>({id,language:'en',name:'Card '+id,localId:id.split('-').at(-1),image:null,setName:'Fixture',tcgplayerPrice:null});
    window.fixtureArtwork=id=>new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="40" height="60"><text y="20">'+id+'</text></svg>'],{type:'image/svg+xml'});
    window.seedDetail=async card=>{
      const bytes=new TextEncoder().encode(JSON.stringify(card)).byteLength;
      const db=await new Promise((resolve,reject)=>{
        const r=indexedDB.open('chase-shared-cache',1);
        r.onupgradeneeded=()=>r.result.createObjectStore('entries',{keyPath:'key'}).createIndex('at','at');
        r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
      });
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('entries','readwrite');
        tx.objectStore('entries').put({key:'en:'+card.id+':details',value:card,bytes,at:Date.now()});
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
      });
      db.close();
    };
    window.heldDetails=new Map();window.heldImages=new Map();window.imageActive=0;window.imagePeak=0;
    const count=(kind,id)=>{
      const key='probe-'+kind+'-'+id;
      localStorage.setItem(key,String(Number(localStorage.getItem(key)||0)+1));
    };
    let adapter;
    Object.defineProperty(window,'ChaseCards',{configurable:true,get:()=>adapter,set:value=>{
      adapter=value;
      value.detail=async card=>{
        count('details',card.id);
        if(card.id==='restore-8') await new Promise(resolve=>heldDetails.set(card.id,resolve));
        if(card.id==='retry-2' && sessionStorage.failMetadata==='yes') throw new Error('Connection lost');
        return fixtureCard(card.id);
      };
      value.download=async card=>{
        count('images',card.id);imagePeak=Math.max(imagePeak,++imageActive);
        try {
          if(!sessionStorage.resumed && ['restore-2','restore-3','restore-4'].includes(card.id))
            await new Promise(resolve=>heldImages.set(card.id,resolve));
          return fixtureArtwork(card.id);
        } finally {imageActive--;}
      };
    }});
  ` });
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*','https://raw.githubusercontent.com/*'] });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    await ChaseDB.restoreBackup([{id:'en:original-1',card:fixtureCard('original-1'),blob:fixtureArtwork('original'),starred:true,note:'Keep this',createdAt:1}]);
    await seedDetail(fixtureCard('restore-5'));
    await ChaseSharedCache.rememberImage(fixtureCard('restore-5'),fixtureArtwork('restore-5'));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await choose(Array.from({ length: 8 }, (_, i) => `restore-${i+1}`));
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`heldImages.size===3 && heldDetails.has('restore-8') &&
    ChaseDB.list().then(items=>items.length===8 && items.filter(item=>item.hasImage).length===4)`);
  assert.equal(await c.evaluate('imagePeak'), 4);
  assert.equal(await c.evaluate(`(async()=>{
    const db=await new Promise(resolve=>{const r=indexedDB.open('chase-shared-cache',1);r.onsuccess=()=>resolve(r.result);});
    const tx=db.transaction('entries');const r=tx.objectStore('entries').get('en:restore-1:image:high');
    return new Promise(resolve=>{tx.oncomplete=()=>{db.close();resolve(!!r.result);};});
  })()`),false,'Restored images save to ChaseDB without a duplicate optional cache entry');

  await c.click('#grid [data-id="en:restore-3"]');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='true' && !document.querySelector('#card-note-toggle').disabled`);
  await c.click('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden`);
  await c.evaluate(`document.querySelector('#card-note').value='Saved during restore #show';document.querySelector('#card-note').dispatchEvent(new Event('input'))`);
  await c.click('#card-note-save');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  await closeViewer();
  await c.click('#grid [data-id="en:restore-4"]');
  await c.click('#card-action');
  await closeViewer();
  await c.wait(`ChaseDB.list().then(items=>!items.some(item=>item.id==='en:restore-4') &&
    items.find(item=>item.id==='en:restore-3').note==='Saved during restore #show')`);
  console.log('PASS direct restore replaces storage immediately, caps concurrency at four, and supports live stars, notes, and removal');

  await c.evaluate(`sessionStorage.resumed='yes'`);
  await c.send('Page.reload');
  await c.wait(`heldDetails.has('restore-8') && document.querySelectorAll('#grid .card-tile').length===7`);
  for (const id of ['restore-1','restore-5','restore-6','restore-7']) {
    const expected = id==='restore-5' ? 0 : 1;
    assert.equal(await c.evaluate(`Number(localStorage.getItem('probe-details-${id}'))`), expected, 'Completed or cached metadata is not requested again');
    assert.equal(await c.evaluate(`Number(localStorage.getItem('probe-images-${id}'))`), expected, 'Completed or cached images are not downloaded again');
  }
  await c.evaluate(`heldDetails.get('restore-8')()`);
  await c.wait(`ChaseDB.list().then(items=>items.length===7 && items.every(item=>item.card.name && item.hasImage))`);
  const saved = await c.evaluate(`ChaseDB.list()`);
  assert.deepEqual(saved.map(item=>item.id), ['en:restore-1','en:restore-2','en:restore-3','en:restore-5','en:restore-6','en:restore-7','en:restore-8']);
  assert.equal(saved[2].starred, true);
  assert.equal(saved[2].note, 'Saved during restore #show');
  assert.equal(await c.evaluate(`ChaseDB.image('en:restore-1').then(blob=>blob.text()).then(text=>text.includes('restore-1'))`), true);
  await c.evaluate(`ChaseDB.setNote('en:restore-1','Edited after completion',${saved[0].createdAt})`);
  await c.send('Page.reload');
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[0].note)`), 'Edited after completion');
  console.log('PASS reopening hydrates only incomplete cards, preserves live edits and order, and never repeats finished work');

  await c.evaluate(`sessionStorage.failMetadata='yes'`);
  await choose(['retry-1','retry-2','retry-3']);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`document.querySelector('#job-status').hidden && !document.querySelector('#toast').hidden &&
    document.querySelector('#toast-message').textContent==="Couldn't load 1 card."`);
  assert.equal(await c.evaluate(`document.querySelector('#toast').dataset.tone`), 'error');
  assert.equal(await c.evaluate(`Number(localStorage.getItem('probe-details-retry-1'))`), 1);
  assert.equal(await c.evaluate(`Number(localStorage.getItem('probe-details-retry-2'))`), 2);
  assert.equal(await c.evaluate(`document.querySelector('#grid [data-id="en:retry-2"] .card-label').textContent`), 'retry-2');
  assert.equal(await c.evaluate(`document.querySelector('#grid [data-id="en:retry-2"]').classList.contains('is-loading')`), false);
  await c.send('Emulation.setDeviceMetricsOverride', { width:320,height:700,deviceScaleFactor:1,mobile:true });
  await c.click('#grid [data-id="en:retry-2"]');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='true' && !document.querySelector('#card-note-toggle').disabled`);
  await c.click('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden`);
  await c.evaluate(`document.querySelector('#card-note').value='Edited while placeholder';document.querySelector('#card-note').dispatchEvent(new Event('input'))`);
  const saveHit = await c.evaluate(`(()=>{
    const button=document.querySelector('#card-note-save'),r=button.getBoundingClientRect();
    const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return {disabled:button.disabled,hitsSave:button.contains(hit)};
  })()`);
  assert.deepEqual(saveHit,{disabled:false,hitsSave:true},'Feedback bar must sit behind Card Note at 320px');
  await c.click('#card-note-save');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  await closeViewer();
  const beforeReconnect = await c.evaluate(`Number(localStorage.getItem('probe-details-retry-2'))`);
  await c.evaluate(`sessionStorage.failMetadata='no'; window.dispatchEvent(new Event('online'));`);
  await c.wait(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:retry-2')?.card.name==='Card retry-2' && items.find(item=>item.id==='en:retry-2')?.hasImage)`);
  assert.equal(await c.evaluate(`Number(localStorage.getItem('probe-details-retry-1'))`), 1);
  assert.equal(await c.evaluate(`Number(localStorage.getItem('probe-details-retry-2'))`), beforeReconnect + 1);
  const retried = await c.evaluate(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:retry-2'))`);
  assert.equal(retried.starred, true);
  assert.equal(retried.note, 'Edited while placeholder');
  console.log('PASS failed metadata auto-retries once, reports error toast, keeps placeholder card editable, and hydrates on reconnect');

  const atomic = await c.evaluate(`(async()=>{
    const before=JSON.stringify(await ChaseDB.list());
    let rejected=0;
    for (const field of ['card','starred','note']) {
      const record={id:'en:atomic-1',card:fixtureCard('atomic-1'),starred:false,note:''};
      delete record[field];
      try{await ChaseDB.restoreBackup([record]);}catch{rejected++;}
    }
    return {rejected,intact:JSON.stringify(await ChaseDB.list())===before};
  })()`);
  assert.deepEqual(atomic, { rejected:3, intact:true });
  await choose([]);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`ChaseDB.list().then(items=>items.length===0) && document.querySelector('#toast-message').textContent==='0 cards restored.'`);
  console.log('PASS invalid backup writes reject atomically and empty backups clear storage');

  // Offline restore preserves stored metadata and artwork for matching IDs without an optional-cache entry,
  // clears removed images, reuses cached entries for other cards, and keeps an open note draft across reconnect.
  await c.evaluate(`(async()=>{
    const db=await new Promise(resolve=>{const r=indexedDB.open('chase-shared-cache',1);r.onsuccess=()=>resolve(r.result);});
    const tx=db.transaction('entries','readwrite');tx.objectStore('entries').clear();await new Promise(resolve=>tx.oncomplete=resolve);db.close();
    await ChaseDB.restoreBackup([
      {id:'en:offline-drop',card:fixtureCard('offline-drop'),blob:fixtureArtwork('offline-drop'),starred:false,note:'',order:0,createdAt:1},
      {id:'en:offline-keep',card:fixtureCard('offline-keep'),blob:fixtureArtwork('offline-keep'),starred:false,note:'Old note',order:1,createdAt:2}
    ]);
    await seedDetail(fixtureCard('offline-1'));
    await ChaseSharedCache.rememberImage(fixtureCard('offline-1'),fixtureArtwork('offline-1'));
    sessionStorage.probeOffline='yes';
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`ChaseDB.list().then(items=>items.length===2 && items[1].id==='en:offline-keep')`);
  await c.evaluate(`(async()=>{
    const backup=await ChaseBackup.create([
      {card:fixtureCard('offline-keep'),starred:true,note:'Updated from backup'},
      {card:fixtureCard('offline-1'),starred:false,note:'Original note'},
      {card:fixtureCard('offline-2'),starred:false,note:'Original note'}
    ]);
    Object.defineProperty(document.querySelector('#backup-file'),'files',{configurable:true,value:[new File([backup],'restore.txt')]});
    document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`!document.querySelector('#toast').hidden && document.querySelector('#toast-message').textContent==='3 cards restored.'`);
  assert.equal(await c.evaluate(`document.querySelector('#toast').dataset.tone`), 'neutral');
  assert.equal(await c.evaluate(`document.querySelector('#job-status').hidden`), true);
  assert.equal(await c.evaluate(`Number(localStorage.getItem('probe-details-offline-keep'))`), 0);
  assert.equal(await c.evaluate(`Number(localStorage.getItem('probe-details-offline-1'))`), 0);
  assert.equal(await c.evaluate(`Number(localStorage.getItem('probe-details-offline-2'))`), 0);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[0].id==='en:offline-keep' && items[0].card.name==='Card offline-keep' && items[0].hasImage && items[0].starred && items[0].note==='Updated from backup')`), true,
    'Offline restore must keep existing IndexedDB metadata and artwork for matching IDs while applying backup order, star, and note');
  assert.equal(await c.evaluate(`ChaseDB.image('en:offline-keep').then(blob=>blob.text()).then(text=>text.includes('offline-keep'))`), true);
  assert.equal(await c.evaluate(`ChaseDB.image('en:offline-drop')`), null, 'Removed card artwork must be cleared');
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[1].card.name==='Card offline-1' && items[1].hasImage)`), true);
  assert.equal(await c.evaluate(`document.querySelector('#grid [data-id="en:offline-2"] .card-label').textContent`), 'offline-2');
  assert.equal(await c.evaluate(`document.querySelector('#grid [data-id="en:offline-2"]').classList.contains('is-loading')`), false);

  await c.click('#grid [data-id="en:offline-2"]');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden`);
  await c.evaluate(`document.querySelector('#card-note').value='Keep my unsaved draft';document.querySelector('#card-note').dispatchEvent(new Event('input'))`);
  await c.evaluate(`delete sessionStorage.probeOffline; Object.defineProperty(navigator,'onLine',{configurable:true,value:true}); window.dispatchEvent(new Event('online'));`);
  await c.wait(`ChaseDB.list().then(items=>items[2].card.name==='Card offline-2' && items[2].hasImage)`);
  assert.equal(await c.evaluate(`!document.querySelector('#card-note-sheet').hidden && document.querySelector('#card-note').value === 'Keep my unsaved draft'`), true,
    'Hydrating on reconnect must not close Card Note or discard an unsaved draft');
  await c.click('#card-note-save');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[2].note)`), 'Keep my unsaved draft');
  await closeViewer();

  // Returning online while an offline restore is still reading cache must not drop the online event.
  await c.evaluate(`(async()=>{
    sessionStorage.probeOffline='yes';
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    const originalDetail=ChaseSharedCache.detail;
    ChaseSharedCache.detail=(card,options)=>{
      if(card.id==='offline-race' && options?.strict===false){
        return new Promise((_,reject)=>{window.releaseOfflineCacheRead=()=>reject(new Error('Cache miss'));});
      }
      return originalDetail(card,options);
    };
    window.restoreSharedDetail=()=>{ChaseSharedCache.detail=originalDetail;};
  })()`);
  await choose(['offline-race']);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`typeof releaseOfflineCacheRead==='function'`);
  await c.evaluate(`delete sessionStorage.probeOffline; Object.defineProperty(navigator,'onLine',{configurable:true,value:true}); window.dispatchEvent(new Event('online')); releaseOfflineCacheRead(); restoreSharedDetail();`);
  await c.wait(`ChaseDB.list().then(items=>items.length===1 && items[0].card.name==='Card offline-race' && items[0].hasImage)`);

  // Returning online while an offline restore has cached details but is reading a missing image still downloads the image.
  await c.evaluate(`(async()=>{
    await seedDetail(fixtureCard('offline-img-race'));
    sessionStorage.probeOffline='yes';
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    const originalImage=ChaseSharedCache.image;
    ChaseSharedCache.image=(card,quality,options)=>{
      if(card.id==='offline-img-race' && navigator.onLine===false){
        return new Promise((_,reject)=>{window.releaseOfflineImageRead=()=>reject(new Error('Image cache miss'));});
      }
      return originalImage(card,quality,options);
    };
    window.restoreSharedImage=()=>{ChaseSharedCache.image=originalImage;};
  })()`);
  await choose(['offline-img-race']);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`typeof releaseOfflineImageRead==='function'`);
  await c.evaluate(`delete sessionStorage.probeOffline; Object.defineProperty(navigator,'onLine',{configurable:true,value:true}); window.dispatchEvent(new Event('online')); releaseOfflineImageRead(); restoreSharedImage();`);
  await c.wait(`ChaseDB.list().then(items=>items.length===1 && items[0].id==='en:offline-img-race' && items[0].card.name==='Card offline-img-race' && items[0].hasImage)`);

  // A simulated cross-tab restore that keeps the same card metadata and image closes an open Card Note bound to the old record.
  await c.click('#grid [data-id="en:offline-img-race"]');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden`);
  await c.evaluate(`document.querySelector('#card-note').value='Stale draft from before other-tab restore';document.querySelector('#card-note').dispatchEvent(new Event('input'))`);
  await c.evaluate(`(async()=>{
    const backup=await ChaseBackup.create([{card:fixtureCard('offline-img-race'),starred:false,note:'From other window'}]);
    await ChaseDB.restoreBackup(await ChaseBackup.read(backup));
    const channel=new BroadcastChannel('chase-changes');
    channel.postMessage('restored');
    channel.close();
  })()`);
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  await c.click('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden && document.querySelector('#card-note').value==='From other window'`);
  await c.evaluate(`document.querySelector('#card-note').value='Saved after other-tab restore';document.querySelector('#card-note').dispatchEvent(new Event('input'))`);
  await c.click('#card-note-save');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[0].note)`), 'Saved after other-tab restore');
  await closeViewer();

  // Returning online after an offline restore finishes still downloads full artwork even when the tile already shows a small preview.
  await c.evaluate(`(async()=>{
    await seedDetail(fixtureCard('offline-img-after'));
    sessionStorage.probeOffline='yes';
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    const originalImageURL=ChaseCards.imageURL;
    ChaseCards.imageURL=(card,quality='high')=>card.id==='offline-img-after' && quality==='low' ? '/assets/icon-192.png' : originalImageURL(card,quality);
    window.restoreImageURL=()=>{ChaseCards.imageURL=originalImageURL;};
  })()`);
  await choose(['offline-img-after']);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`!document.querySelector('#toast').hidden && document.querySelector('#toast-message').textContent==='1 card restored.' &&
    document.querySelector('#grid [data-id="en:offline-img-after"] img')?.naturalWidth===192 &&
    !document.querySelector('#grid [data-id="en:offline-img-after"] img').classList.contains('is-pending') &&
    !document.querySelector('#grid [data-id="en:offline-img-after"]').classList.contains('is-loading')`);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items.length===1 && items[0].card.name==='Card offline-img-after' && !items[0].hasImage)`), true);
  await c.evaluate(`delete sessionStorage.probeOffline; Object.defineProperty(navigator,'onLine',{configurable:true,value:true}); window.dispatchEvent(new Event('online'));`);
  await c.wait(`ChaseDB.list().then(items=>items.length===1 && items[0].id==='en:offline-img-after' && items[0].hasImage &&
    Boolean(document.querySelector('#grid [data-id="en:offline-img-after"] img')?.getAttribute('src')?.startsWith('blob:')))`);
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), true, 'Full artwork downloads on reconnect without opening the card');
  await c.evaluate(`restoreImageURL()`);

  // In a shared list, a simulated cross-tab restore that keeps the same card metadata and image also closes an open Card Note bound to the old record.
  await c.evaluate(`location.hash='#share=v1&cards=offline-img-after'`);
  await c.wait(`!document.querySelector('#shared-actions').hidden && document.querySelector('#grid [data-id="en:offline-img-after"] .saved-badge')?.hidden === false`);
  await c.click('#grid [data-id="en:offline-img-after"]');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden`);
  await c.evaluate(`document.querySelector('#card-note').value='Stale shared draft before other-tab restore';document.querySelector('#card-note').dispatchEvent(new Event('input'))`);
  await c.evaluate(`(async()=>{
    const backup=await ChaseBackup.create([{card:fixtureCard('offline-img-after'),starred:false,note:'From other window in shared'}]);
    await ChaseDB.restoreBackup(await ChaseBackup.read(backup));
    const channel=new BroadcastChannel('chase-changes');
    channel.postMessage('restored');
    channel.close();
  })()`);
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  await c.click('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-sheet').hidden && document.querySelector('#card-note').value==='From other window in shared'`);
  await c.evaluate(`document.querySelector('#card-note').value='Saved in shared view after other-tab restore';document.querySelector('#card-note').dispatchEvent(new Event('input'))`);
  await c.click('#card-note-save');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
  assert.equal(await c.evaluate(`document.querySelector('#card-note-error').hidden`), true);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[0].note)`), 'Saved in shared view after other-tab restore');
  await closeViewer();
  await c.click('#shared-home');
  await c.wait(`document.querySelector('#shared-actions').hidden`);
  console.log('PASS offline restore preserves existing matching cards, handles detail/image reconnect timing, and closes stale note editors after other-tab restore in collection and shared views');
  assert.deepEqual(c.errors, []);
} finally { await c.close(); }
