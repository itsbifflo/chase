import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const tile = id => `document.querySelector('#grid .card-tile[data-id="en:loading-${id}"]')`;
const readyWithin = (ahead = 0) => `(()=>{
  const root=document.querySelector('#content').getBoundingClientRect();
  return Array.from(document.querySelectorAll('#grid .card-tile')).filter(tile=>{
    const r=tile.getBoundingClientRect();return r.bottom>root.top && r.top<root.bottom+${ahead};
  }).every(tile=>!tile.classList.contains('is-loading') && tile.querySelector('img').complete &&
    tile.querySelector('img').naturalWidth>0 && getComputedStyle(tile.querySelector('img')).visibility!=='hidden');
})()`;
const visibleReady = () => c.evaluate(readyWithin());
const release = () => c.evaluate(`(async()=>{
  holdDecodeId=null;
  await Promise.all(releaseDecodes.splice(0).map(resolve=>resolve()));
})()`);

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    window.holdDecodeId='en:loading-0';window.releaseDecodes=[];
    const decode=HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode=function(){
      const image=this;
      return decode.call(image).then(()=>image.closest('#grid .card-tile')?.dataset.id===holdDecodeId
        ? new Promise(resolve=>releaseDecodes.push(resolve)) : undefined);
    };
    let db;
    Object.defineProperty(window,'ChaseDB',{get:()=>db,set:value=>{
      db=value;const image=value.image;
      window.localReads=[];window.activeReads=0;window.peakReads=0;
      value.image=async id=>{
        localReads.push(id);activeReads++;peakReads=Math.max(peakReads,activeReads);
        try {await new Promise(resolve=>setTimeout(resolve,60));return await image(id);}
        finally {activeReads--;}
      };
    }});
  ` });
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*','https://assets.tcgdex.net/*'] });
  await c.send('Emulation.setDeviceMetricsOverride', { width:375,height:812,deviceScaleFactor:1,mobile:true });
  await c.send('Page.navigate', { url:appURL });
  await c.wait(`typeof ChaseDB!=='undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    const blob=await(await fetch('/assets/icon-512.png')).blob();
    await ChaseDB.restoreBackup(Array.from({length:40},(_,i)=>({id:'en:loading-'+i,
      card:{id:'loading-'+i,language:'en',name:'Card '+i,localId:String(i),image:null,setName:'',tcgplayerPrice:null},
      blob,starred:i%2===0,note:'',order:i,createdAt:1})));
  })()`);
  // Reload to exercise saved-card startup with only IndexedDB artwork available.
  await c.send('Page.reload');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===40 && releaseDecodes.length>0`);
  assert.equal(await c.evaluate(`${tile(0)}.classList.contains('is-loading')`), true,
    'The load event must not reveal an image before its decode promise resolves');
  assert.equal(await c.evaluate(`getComputedStyle(${tile(0)}.querySelector('img')).visibility`), 'hidden');
  assert.equal(await c.evaluate(`${tile(0)}.querySelector('.card-label').hidden`), true);
  await release();
  await c.wait(`!${tile(0)}.classList.contains('is-loading')`);
  console.log('PASS cached startup keeps its placeholder until image decoding completes');

  const ahead = await c.evaluate(`(()=>{
    const edge=document.querySelector('#content').getBoundingClientRect().bottom;
    return Array.from(document.querySelectorAll('#grid .card-tile')).find(tile=>{
      const distance=tile.getBoundingClientRect().top-edge;return distance>300 && distance<800;
    }).dataset.id;
  })()`);
  await c.wait(`(()=>{const tile=document.querySelector('#grid .card-tile[data-id="${ahead}"]');
    return !tile.classList.contains('is-loading') && tile.querySelector('img').naturalWidth===512;})()`);
  await c.wait(readyWithin(600));
  assert.equal(await c.evaluate(`localReads.includes(${JSON.stringify(ahead)})`), true);
  assert.equal(await c.evaluate(`localReads.includes('en:loading-39')`), false);
  assert.ok(await c.evaluate(`localReads.length<20 && peakReads<=4`), 'Preloading stays nearby and bounded');
  assert.equal(await visibleReady(), true);
  await c.evaluate(`document.querySelector('#content').scrollTop=600`);
  assert.equal(await visibleReady(), true, 'The next rows are already decoded when scrolling starts');
  console.log('PASS saved images preload below the scrollport before entering view, without reading the whole list');

  // Starred packs later cards into its first screen. Warm those rows before
  // checking that switching filters preserves their existing decoded images.
  await c.wait(`Array.from(document.querySelectorAll('#grid .card-tile')).slice(0,16).every(tile=>
    !tile.classList.contains('is-loading') && tile.querySelector('img').naturalWidth===512)`);
  await c.evaluate(`document.querySelector('#content').scrollTop=0;
    window.readyImage=${tile(1)}.querySelector('img');window.cachedReads=localReads.filter(id=>id==='en:loading-1').length;`);
  await c.click('#starred-filter');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===20`);
  assert.equal(await visibleReady(), true, 'The initial Starred rows reuse decoded saved artwork');
  await c.selectList();
  assert.equal(await c.evaluate(`${tile(1)}.querySelector('img')===readyImage`), true);
  assert.equal(await c.evaluate(`${tile(1)}.classList.contains('is-loading')`), false);
  assert.equal(await c.evaluate(`localReads.filter(id=>id==='en:loading-1').length===cachedReads`), true);
  assert.equal(await visibleReady(), true);
  console.log('PASS All/Starred switches reuse ready image elements without rereading or hiding cached artwork');

  // Reload cold to verify Starred preloads its own offscreen rows without relying on All's warm cache.
  await c.send('Page.reload');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===40 && releaseDecodes.length>0`);
  await release();
  await c.click('#starred-filter');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===20`);
  const starredAhead = await c.evaluate(`(()=>{
    const edge=document.querySelector('#content').getBoundingClientRect().bottom;
    return Array.from(document.querySelectorAll('#grid .card-tile')).find(tile=>{
      const distance=tile.getBoundingClientRect().top-edge;return distance>300 && distance<800;
    }).dataset.id;
  })()`);
  await c.wait(`(()=>{const tile=document.querySelector('#grid .card-tile[data-id="${starredAhead}"]');
    return !tile.classList.contains('is-loading') && tile.querySelector('img').naturalWidth===512;})()`);
  await c.wait(readyWithin(500));
  await c.evaluate(`document.querySelector('#content').scrollTop=500`);
  assert.equal(await visibleReady(), true);
  console.log('PASS the Starred list also preloads and decodes upcoming cached rows');

  await c.evaluate(`(async()=>{
    window.oldTile=${tile(0)};
    const card=(await ChaseDB.list())[0].card;
    const blob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup([{id:'en:loading-0',card,blob,starred:true,note:'',order:0,createdAt:1}]);
    const channel=new BroadcastChannel('chase-changes');channel.postMessage('restored');channel.close();
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1 && ${tile(0)}.querySelector('img').naturalWidth===192`);
  assert.equal(await c.evaluate(`${tile(0)}===oldTile`), false);
  console.log('PASS restoring the same card ID discards its old cached artwork');

  await c.selectList();
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden && !document.querySelector('#card-action').disabled`);
  await c.click('#card-action');
  await c.wait(`!document.querySelector('#toast').hidden && !document.querySelector('#undo').hidden && document.querySelector('#viewer').hidden`);
  const before = await c.evaluate(`document.querySelector('#toast').getBoundingClientRect().top`);
  await c.click('#menu-toggle');
  assert.equal(await c.evaluate(`document.querySelector('#toast').getBoundingClientRect().top`), before);
  await c.click('#menu-close');
  assert.equal(await c.evaluate(`document.querySelector('#toast').getBoundingClientRect().top`), before);
  await c.click('#undo');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1`);
  console.log('PASS opening and closing the menu keeps the toast fixed and Undo works');
  assert.deepEqual(c.errors, []);
} finally { await c.close(); }
