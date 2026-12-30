import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const png = (await readFile(new URL('../assets/icon-192.png', import.meta.url))).toString('base64');
const requests = [], held = [], pending = new Set();
let workerSession, hold = true;
const fulfill = event => {
  const work = c.send('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: 200,
    responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: png }, workerSession);
  pending.add(work);
  work.finally(() => pending.delete(work));
  return work;
};

try {
  await c.installServiceWorker(appURL);
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.catalogNow=Number(localStorage.getItem('fixture-catalog-clock'))||Date.now();
    Date.now=()=>catalogNow;
    window.catalogFuture=false;window.catalogBeforeDownload=null;
    window.catalogRequests=[];window.prefetchLists=[];window.prefetchResults=[];window.prefetchEnabled=false;
    const originalFetch=fetch.bind(window);
    window.fetch=async(input,options)=>{
      const url=String(input);
      if(url.endsWith('/dex-ids')){
        catalogBeforeDownload??={ids:ChasePokemon.ids,nameOnly:ChasePokemon.species({name:'Bulbasaur'}),
          byId:ChasePokemon.species({name:'Bulbasaur ex',dexIds:[1]})?.name};
        catalogRequests.push(url);return Response.json(catalogFuture?[1,1030]:[1]);
      }
      if(url.endsWith('/pokemon_species_names.csv')){
        catalogRequests.push(url);
        return new Response('pokemon_species_id,local_language_id,name,genus\\n1,9,Bulbasaur,Seed\\n'+
          (catalogFuture?'1030,9,Futuremon,Future\\n':''));
      }
      if(url.startsWith('https://api.tcgdex.net/'))return Response.json([]);
      return originalFetch(input,options);
    };
    const post=ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage=function(message,...args){
      if(message?.type==='cache-sprites'){
        prefetchLists.push(message.ids);
        if(!prefetchEnabled)return;
      }
      return post.call(this,message,...args);
    };
    navigator.serviceWorker.addEventListener('message',event=>{
      if(event.data?.type==='sprites-cached')prefetchResults.push(event.data);
    });
  ` });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`navigator.serviceWorker.controller && document.querySelector('#grid').dataset.loading==='false'`);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(await c.evaluate(`catalogRequests.length`), 0, 'An empty first launch does not fetch species catalogs');
  assert.equal(await c.evaluate(`prefetchLists.length`), 0, 'An empty first launch starts no sprite batch');
  await c.evaluate(`(async()=>{
    const blob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup([{id:'en:seed-1',card:{id:'seed-1',language:'en',name:'Bulbasaur',localId:'1',
      image:null,setName:'',tcgplayerPrice:null,category:'Pokemon',dexIds:[1]},blob,starred:false,note:'',order:0,createdAt:1}]);
    ChaseCards.detail=async card=>card;window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`prefetchLists.length && document.querySelectorAll('#grid .card-tile').length===1`);
  assert.equal(await c.evaluate(`catalogRequests.length`), 2, 'Saving the first card downloads both live catalogs');
  assert.deepEqual(await c.evaluate(`catalogBeforeDownload`), { ids: [], nameOnly: null, byId: 'Bulbasaur' });
  assert.equal(await c.evaluate(`prefetchLists.every(ids=>ids.length>0)`), true, 'No sprite batch starts before IDs are available');
  console.log('PASS saving the first card downloads the live catalog with no bundled species and starts prefetch when IDs arrive');
  const targets = await c.send('Target.getTargets');
  const target = targets.targetInfos.find(target => target.type === 'service_worker');
  assert.ok(target);
  ({ sessionId: workerSession } = await c.send('Target.attachToTarget', { targetId: target.targetId, flatten: true }));
  c.on('Fetch.requestPaused', event => {
    requests.push(event.request.url);
    if (hold) held.push(event);
    else fulfill(event);
  });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/*.png' }] }, workerSession);
  await c.evaluate(`prefetchEnabled=true;window.dispatchEvent(new Event('online'))`);
  const deadline = Date.now() + 5000;
  while (!held.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(held.length, 1);
  await c.evaluate(`catalogFuture=true;catalogNow+=24*60*60*1000;localStorage.setItem('fixture-catalog-clock',String(catalogNow));window.dispatchEvent(new Event('online'))`);
  await c.wait(`ChasePokemon.ids.includes(1030) && prefetchLists.some(ids=>ids.includes(1030))`);
  assert.equal(await c.evaluate(`catalogRequests.length`), 4);
  hold = false;
  await Promise.all(held.splice(0).map(fulfill));
  await c.wait(`prefetchResults.some(result=>result.complete && result.total===2)`);
  assert.deepEqual(requests.map(url => Number(url.match(/(\d+)\.png$/)[1])).sort((a,b)=>a-b), [1,1030]);
  await c.evaluate(`window.dispatchEvent(new Event('online'));document.dispatchEvent(new Event('visibilitychange'))`);
  await c.wait(`prefetchResults.filter(result=>result.complete).length>=2`);
  assert.equal(requests.length, 2, 'An expanded cache never redownloads existing sprites');
  assert.equal(await c.evaluate(`catalogRequests.length`), 4, 'Repeated app returns respect the daily refresh');
  console.log('PASS daily discovery adds a future species to a running background download without an app reload');

  await c.evaluate(`(async()=>{
    const blob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup([{id:'en:future-1',card:{id:'future-1',language:'en',name:'Futuremon ex',localId:'1',
      image:null,setName:'',tcgplayerPrice:null,category:'Pokemon'},blob,starred:false,note:'',order:0,createdAt:1}]);
    ChaseCards.detail=async card=>card;window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1`);
  await c.click('#grid .card-tile');
  await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#view-pokemon').hidden && document.querySelector('#card-info-sprite').naturalWidth>0`);
  assert.equal(await c.evaluate(`document.querySelector('#view-pokemon').getAttribute('aria-label')`), 'View Futuremon cards');
  await c.click('#view-pokemon');
  await c.wait(`history.state?.chaseSearch==='Futuremon ' && document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`history.back()`);
  await c.wait(`history.state?.chaseViewer==='en:future-1' && !document.querySelector('#viewer').hidden`);
  assert.equal(requests.length, 2);
  console.log('PASS the future species is recognized by name and sprite discovery uses its canonical search');

  await c.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await c.send('Network.setCacheDisabled', { cacheDisabled: true });
  await c.send('Page.reload');
  await c.wait(`typeof ChasePokemon!=='undefined' && document.querySelectorAll('#grid .card-tile').length===1 && !document.querySelector('#viewer').hidden`);
  if (await c.evaluate(`document.querySelector('#viewer-sheet-layer').hidden`)) await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#view-pokemon').hidden && document.querySelector('#card-info-sprite').naturalWidth>0`);
  assert.equal(await c.evaluate(`ChasePokemon.species({name:'Futuremon ex'}).id`), 1030);
  assert.equal(await c.evaluate(`document.querySelector('#card-info-sprite').src`), 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/1030.png');
  assert.equal(await c.evaluate(`catalogRequests.length`), 0);
  assert.equal(requests.length, 2);
  assert.deepEqual(c.errors, []);
  console.log('PASS the refreshed catalog and future sprite survive a real offline reload');
} catch (error) {
  console.error(await c.evaluate(`({controlled:!!navigator.serviceWorker.controller,ids:globalThis.ChasePokemon?.ids,
    calls:window.catalogRequests,prefetch:window.prefetchLists,stored:localStorage.getItem('chase-pokemon-catalog:en'),
    loading:document.querySelector('#grid')?.dataset.loading})`), c.errors);
  throw error;
} finally {
  await Promise.allSettled(pending);
  await c.close();
}
