import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const small = (await readFile(new URL('../assets/icon-192.png', import.meta.url))).toString('base64');
const replies = [];
c.on('Fetch.requestPaused', ({requestId}) => {
  replies.push(c.send('Fetch.fulfillRequest', {requestId,responseCode:200,body:small,
    responseHeaders:[{name:'Content-Type',value:'image/png'},{name:'Access-Control-Allow-Origin',value:'*'}]})
    .catch(error => {
      if (!String(error.message).includes('Invalid InterceptionId')) throw error;
    }));
});
try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:`delete Navigator.prototype.serviceWorker;`});
  await c.send('Network.setBlockedURLs',{urls:['https://api.tcgdex.net/*','https://raw.githubusercontent.com/*']});
  await c.send('Fetch.enable',{patterns:[{urlPattern:'https://assets.tcgdex.net/*'}]});
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.send('Page.navigate',{url:appURL});
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    window.fullArtwork=await(await fetch('/assets/icon-512.png')).blob();
    window.downloads=[];
    window.fixtureCard=id=>({id,language:'en',name:'Card '+id,localId:id.split('-')[1],setName:'Fixture',tcgplayerPrice:null,
      image:'https://assets.tcgdex.net/en/fixture/'+id});
    ChaseCards.detail=async card=>fixtureCard(card.id);
    ChaseCards.download=card=>new Promise(resolve=>downloads.push({id:card.id,resolve}));
    window.holdUpgrade=false;window.decodeWaits=[];
    const decode=HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode=function(){
      const held=holdUpgrade && this.src.startsWith('blob:');
      return decode.call(this).then(()=>held ? new Promise(resolve=>decodeWaits.push(resolve)) : undefined);
    };
    const backup=await ChaseBackup.create(Array.from({length:12},(_,i)=>({
      card:fixtureCard('restore-'+(i+1)),starred:i%2===0,note:'Private note #show'
    })));
    const file=new File([backup],'restore.txt',{type:'text/plain'});
    Object.defineProperty(document.querySelector('#backup-file'),'files',{configurable:true,value:[file]});
    document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`downloads.length===4 && document.querySelector('#grid img')?.naturalWidth===192 && !document.querySelector('#grid img').classList.contains('is-pending')`);
  await c.evaluate(`window.firstTile=document.querySelector('#grid .card-tile');window.firstPreview=firstTile.querySelector('img');
    holdUpgrade=true;downloads[0].resolve(fullArtwork);`);
  await c.wait(`decodeWaits.length>0 && downloads.length===5`);
  assert.equal(await c.evaluate(`firstTile.querySelector('img')===firstPreview && firstPreview.src.includes('low.webp') &&
    !firstPreview.hidden && !firstPreview.classList.contains('is-pending') && !firstTile.classList.contains('is-loading')`),true,
    'The decoded preview must remain visible while full artwork is decoding');
  await c.evaluate(`holdUpgrade=false;decodeWaits.splice(0).forEach(resolve=>resolve());`);
  await c.wait(`firstTile.querySelector('img').naturalWidth===512 && !firstTile.classList.contains('is-loading')`);
  console.log('PASS full-artwork upgrades keep the decoded thumbnail visible until replacement pixels are ready');

  for (let i=1;i<11;i++) {
    await c.wait(`downloads.length>=${i+1}`);
    await c.evaluate(`downloads[${i}].resolve(fullArtwork)`);
  }
  await c.wait(`downloads.length===12 && Array.from(document.querySelectorAll('#grid img')).slice(0,11).every(img=>img.naturalWidth===512&&!img.classList.contains('is-pending'))`);
  await c.evaluate(`(async()=>{
    window.beforeTiles=Array.from(document.querySelectorAll('#grid .card-tile'));
    window.beforeImages=beforeTiles.map(tile=>tile.querySelector('img'));
    window.beforeSources=beforeImages.map(img=>img.src);
    document.querySelector('#content').scrollTop=650;
    window.beforeScroll=document.querySelector('#content').scrollTop;
    window.savedImageReads=0;
    const image=ChaseDB.image;ChaseDB.image=(...args)=>{savedImageReads++;return image(...args);};
    holdUpgrade=true;downloads[11].resolve(fullArtwork);
  })()`);
  await c.wait(`decodeWaits.length>0 && document.querySelector('#job-status').hidden`);
  assert.equal(await c.evaluate(`beforeTiles.every((tile,i)=>document.querySelectorAll('#grid .card-tile')[i]===tile)`),true,
    'Finishing restore must keep the existing tiles in the saved grid');
  assert.equal(await c.evaluate(`beforeImages.slice(0,11).every((img,i)=>beforeTiles[i].querySelector('img')===img && img.src===beforeSources[i] &&
    !img.hidden && !img.classList.contains('is-pending') && !beforeTiles[i].classList.contains('is-loading'))`),true,
    'Ready images must retain their elements, sources and visible state at completion');
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`),await c.evaluate(`beforeScroll`));
  assert.equal(await c.evaluate(`savedImageReads`),0,'Restore already has the images; completion must not reread them');
  assert.equal(await c.evaluate(`beforeTiles[11].querySelector('img').naturalWidth`),192,
    'The last thumbnail remains usable after completion while its upgrade is held');
  await c.evaluate(`holdUpgrade=false;decodeWaits.splice(0).forEach(resolve=>resolve())`);
  await c.wait(`beforeTiles[11].querySelector('img').naturalWidth===512 && !beforeTiles[11].classList.contains('is-loading')`);
  console.log('PASS restore completion preserves every tile, ready image and scroll position, including an unfinished upgrade');

  await c.click('#starred-filter');
  await c.selectList();
  assert.equal(await c.evaluate(`beforeTiles.every((tile,i)=>document.querySelectorAll('#grid .card-tile')[i]===tile)`),true);
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#grid img')).every(img=>img.naturalWidth===512&&!img.classList.contains('is-pending'))`),true);
  await c.click('#grid .card-tile');
  await c.wait(`document.querySelector('#viewer-content').dataset.loading==='false'`);
  await c.click('#star-card');
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[0].starred)`),false);
  await c.click('#card-action');
  await c.wait(`ChaseDB.list().then(items=>items.length===11 && !document.querySelector('#undo').hidden && !document.querySelector('#undo').disabled)`);
  await c.click('#undo');
  await c.wait(`ChaseDB.list().then(items=>items.length===12)`);
  const saved=await c.evaluate(`ChaseDB.list()`);
  assert.equal(saved.length,12);
  assert.ok(saved.every((item,i)=>item.id==='en:restore-'+(i+1)&&item.note==='Private note #show'&&item.hasImage));
  console.log('PASS transferred tiles support filters, viewer actions, removal and Undo with notes and artwork preserved');
  await Promise.all(replies);
  assert.deepEqual(c.errors,[]);
} finally { await c.close(); }
