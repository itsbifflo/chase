import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const png = (await readFile(new URL('../assets/icon-192.png', import.meta.url))).toString('base64');
const requests = [], held = new Map(), pending = new Set();
let workerSession, hold = true, missing = true;
const fulfill = event => {
  const failed = missing && event.request.url.endsWith('/3.png');
  const work = c.send('Fetch.fulfillRequest', {requestId:event.requestId,responseCode:failed ? 404 : 200,
    responseHeaders:[{name:'Content-Type',value:failed ? 'text/plain' : 'image/png'},
      {name:'Access-Control-Allow-Origin',value:'*'}],body:failed ? '' : png}, workerSession);
  pending.add(work);
  work.finally(() => pending.delete(work));
  return work;
};
const cached = () => c.evaluate(`caches.open('chase-pokemon-sprites-v1').then(cache=>cache.keys()).then(keys=>keys.map(key=>key.url))`);
const open = async id => {
  await c.click(`#grid .card-tile[data-id="en:prefetch-${id}"]`);
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden`);
};

try {
  await c.installServiceWorker(appURL);
  // Record prefetch requests to verify empty collections and shared lists stay
  // idle until returning to saved cards without Data Saver enabled.
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:`
    localStorage.setItem('chase-pokemon-catalog:en',JSON.stringify({
      ids:{updatedAt:Date.now(),values:[1]},names:{updatedAt:Date.now(),values:[[1,'Bulbasaur'],[3,'Venusaur']]}
    }));
    window.saveDataFixture=false;
    Object.defineProperty(navigator,'connection',{configurable:true,get:()=>({saveData:window.saveDataFixture})});
    window.prefetchEnabled=false;window.prefetchKickoffs=0;window.prefetchPauses=0;window.prefetchResults=[];
    const post=ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage=function(message,...args){
      if(message?.type==='pause-sprites')prefetchPauses++;
      if(message?.type==='cache-sprites'){
        prefetchKickoffs++;
        if(!prefetchEnabled)return;
        message={...message,ids:[1,2,3,4,5,6]};
      }
      return post.call(this,message,...args);
    };
    navigator.serviceWorker.addEventListener('message',event=>{
      if(event.data?.type==='sprites-cached')prefetchResults.push(event.data);
    });
  `});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`navigator.serviceWorker.controller && document.querySelector('#grid').dataset.loading==='false'`);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(await c.evaluate(`prefetchKickoffs`), 0, 'An empty collection starts no sprite prefetch');
  const targets = await c.send('Target.getTargets');
  const target = targets.targetInfos.find(target => target.type === 'service_worker');
  assert.ok(target, 'The app registered its real service worker');
  ({sessionId:workerSession} = await c.send('Target.attachToTarget', {targetId:target.targetId,flatten:true}));
  c.on('Fetch.requestPaused', event => {
    requests.push(event.request.url);
    if (hold) held.set(event.requestId, event);
    else fulfill(event);
  });
  await c.send('Fetch.enable', {patterns:[{urlPattern:'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/*.png'}]}, workerSession);
  await c.evaluate(`(async()=>{
    saveDataFixture=true;
    const blob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup([3,1].map((id,order)=>({id:'en:prefetch-'+id,card:{id:'prefetch-'+id,
      language:'en',name:id===3?'Venusaur ex':'Bulbasaur',localId:String(id),image:null,setName:'',tcgplayerPrice:null,
      category:'Pokemon',dexIds:[id]},blob,starred:false,note:'',order,createdAt:1})));
    ChaseCards.detail=async card=>card;window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(await c.evaluate(`prefetchKickoffs`), 0, 'Data Saver suppresses background sprite prefetch');
  await c.evaluate(`location.hash='share=v1&cards=prefetch-1'`);
  await c.wait(`!document.querySelector('#shared-actions').hidden`);
  await c.evaluate(`saveDataFixture=false;prefetchEnabled=true;window.dispatchEvent(new Event('online'))`);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(await c.evaluate(`prefetchKickoffs`), 0, 'A shared list suppresses sprite prefetch even with saved cards');
  await c.click('#shared-home');
  await c.wait(`document.querySelector('#shared-actions').hidden && prefetchKickoffs>0`);
  const deadline = Date.now() + 10000;
  while (requests.length < 4 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(requests.length, 4, 'Background starts four requests while the page remains usable');
  await c.evaluate(`(() => { const ch = new BroadcastChannel('chase-changes'); ch.postMessage('restored'); ch.close(); })()`);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(await c.evaluate(`prefetchPauses`), 0, 'A passive tab receiving restored does not pause shared sprite prefetch');
  await c.click('#grid .card-tile[data-id="en:prefetch-3"]');
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-label')==='Unstar card'`);
  await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden`);
  hold = false;
  await Promise.all([...held.values()].map(fulfill));
  held.clear();
  await c.wait(`prefetchResults.some(result=>result.total===6 && result.cached===5)`);
  await c.wait(`document.querySelector('#view-pokemon').hidden`);
  assert.equal((await cached()).length, 5);
  assert.equal(new Set(requests).size, requests.length, 'Foreground sprite loading shares the background cache');
  console.log('PASS empty/shared/Data Saver skip prefetch; first saved card starts four background requests with usable controls and partial cache recovery');

  missing = false;
  const beforeResume = requests.length;
  await c.evaluate(`window.dispatchEvent(new Event('online'))`);
  await c.wait(`prefetchResults.some(result=>result.complete && result.total===6)`);
  await c.wait(`!document.querySelector('#view-pokemon').hidden && document.querySelector('#card-info-sprite').naturalWidth>0`);
  assert.equal((await cached()).length, 6);
  assert.equal(requests.length, beforeResume + 1, 'Reconnection downloads only the missing sprite');
  assert.ok(requests.at(-1).endsWith('/3.png'));
  await c.evaluate(`window.dispatchEvent(new Event('online'))`);
  await c.wait(`prefetchResults.filter(result=>result.complete).length>=2`);
  assert.equal(requests.length, beforeResume + 1, 'A filled cache makes no more sprite requests');
  console.log('PASS reconnect resumes missing sprites and subsequent launches/rechecks reuse the full cache');

  // Delete the cached sprite and reload to discard decoded images before opening
  // the explorer, then let background caching recover it without online or catalog events.
  missing = true;
  await c.evaluate(`caches.open('chase-pokemon-sprites-v1').then(cache =>
    cache.delete('https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/3.png'))`);
  await c.send('Page.reload');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 2`);
  if (await c.evaluate(`!document.querySelector('#viewer').hidden`)) {
    await c.evaluate(`history.go(history.state?.chaseInfo ? -2 : -1)`);
    await c.wait(`document.querySelector('#viewer').hidden`);
  }
  await c.click('#menu-toggle');
  await c.click('#explore-pokedex');
  await c.wait(`(document.querySelector('#explore-list button[data-explore-index="1"] img') && getComputedStyle(document.querySelector('#explore-list button[data-explore-index="1"] img')).visibility) === 'hidden'`);
  await c.evaluate(`window.failedExplorerSprite = document.querySelector('#explore-list button[data-explore-index="1"] img')`);
  missing = false;
  const beforeExplorerRecovery = requests.length;
  await c.evaluate(`prefetchEnabled = true;
    navigator.serviceWorker.controller.postMessage({ type: 'cache-sprites', ids: ChasePokemon.ids })`);
  await c.wait(`prefetchResults.some(result => result.complete) && failedExplorerSprite.naturalWidth > 0 &&
    getComputedStyle(failedExplorerSprite).visibility !== 'hidden'`);
  assert.equal(requests.length, beforeExplorerRecovery + 1, 'Explorer recovery reuses the PNG cached by the background request');
  assert.equal(await c.evaluate(`document.querySelector('#explore-list button[data-explore-index="1"] img') === failedExplorerSprite`), true);
  await c.click('#explore-close');
  await c.wait(`!history.state?.chaseSheet`);
  console.log('PASS real background cache completion restores the existing explorer sprite without reconnecting or rebuilding rows');

  const beforeOffline = requests.length;
  await c.send('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await c.send('Network.setCacheDisabled', {cacheDisabled:true});
  await c.send('Page.reload');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  // Browser history can restore the previous viewer; close it before opening
  // the species whose information has never been opened online.
  if (await c.evaluate(`!document.querySelector('#viewer').hidden`)) {
    await c.evaluate(`history.go(history.state?.chaseInfo?-2:-1)`);
    await c.wait(`document.querySelector('#viewer').hidden`);
  }
  await open(1);
  await c.wait(`document.querySelector('#card-info-sprite').naturalWidth>0 && !document.querySelector('#card-info-sprite').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#card-info-sprite').src`), 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/1.png');
  assert.equal(requests.length, beforeOffline);
  assert.deepEqual(c.errors, []);
  console.log('PASS an unvisited species shows its background-cached sprite after a real offline reload');
} finally {
  await Promise.allSettled(pending);
  await c.close();
}
