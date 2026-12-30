import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const swipe = async () => {
  await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:330,y:400}]});
  await c.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x:90,y:400}]});
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await c.evaluate('window.lastSwipeAt=performance.now()');
};
const close = async method => {
  if (method === 'back') await c.evaluate('history.back()');
  else if (method === 'escape') await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  else await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  // Wait two frames for history scroll restoration after popstate before inspecting layout.
  await c.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
};
const visible = async (id, grid = 'grid') => {
  const position = await c.evaluate(`(()=>{
    const content=document.querySelector('#content'),viewport=content.getBoundingClientRect();
    const tile=Array.from(document.querySelector('#${grid}').children).find(tile=>tile.dataset.id===${JSON.stringify(id)});
    const r=tile.getBoundingClientRect();
    return {top:r.top,bottom:r.bottom,viewportTop:viewport.top,viewportBottom:viewport.bottom,scrollTop:content.scrollTop,page:scrollY};
  })()`);
  assert.ok(position.top >= position.viewportTop - 1 && position.bottom <= position.viewportBottom + 1,
    'Last fullscreen card is visible: '+JSON.stringify(position));
  assert.equal(position.page, 0, 'Only the list scrolls');
  return position;
};
const browse = async (method, gestures = false, grid = 'grid', steps = 20) => {
  // Wait past the 400ms post-swipe click guard before opening another card.
  await c.wait('!window.lastSwipeAt || performance.now()-lastSwipeAt>400');
  await c.evaluate(`document.querySelector('#content').scrollTop=0`);
  await c.click(`#${grid} .card-tile`);
  await c.wait(`!document.querySelector('#viewer').hidden && !!history.state?.chaseViewer`);
  for (let i=0;i<steps;i++) {
    if (gestures) await swipe();
    else await c.click('#viewer-next');
  }
  const id = await c.evaluate('history.state.chaseViewer');
  assert.equal(await c.evaluate(`Array.from(document.querySelector('#${grid}').children)[${steps}].dataset.id`), id);
  await close(method);
  assert.ok((await visible(id, grid)).scrollTop > 0);
  assert.equal(await c.evaluate(`document.querySelectorAll('[title]').length`), 0, 'Controls have no native tooltips');
  return id;
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:'delete Navigator.prototype.serviceWorker;'});
  await c.send('Network.setBlockedURLs', {urls:['https://api.tcgdex.net/*','https://assets.tcgdex.net/*']});
  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:1});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    window.fixtureCard=id=>({id,language:'en',name:id,localId:'1',image:null,setName:'Fixture',artist:'Fixture artist',tcgplayerPrice:null});
    const canvas=document.createElement('canvas');canvas.width=600;canvas.height=825;
    canvas.getContext('2d').fillRect(0,0,600,825);
    window.fixtureBlob=await new Promise(resolve=>canvas.toBlob(resolve));
    window.fixtureArtwork=URL.createObjectURL(fixtureBlob);
    ChaseCards.detail=async card=>fixtureCard(card.id);
    ChaseCards.imageURL=()=>fixtureArtwork;
    ChaseCards.download=async()=>fixtureBlob;
    ChaseCards.fallbackURL=()=>'';
    ChaseCards.search=async()=>Array.from({length:64},(_,i)=>({id:'en:result-'+i,card:fixtureCard('result-'+i)}));
    await ChaseDB.restoreBackup(Array.from({length:64},(_,order)=>({id:'en:card-'+order,card:fixtureCard('card-'+order),
      blob:fixtureBlob,starred:order%2===0,note:order<48?'#🔥':'',order,createdAt:1})));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===64 && !document.querySelector('#grid .card-tile').classList.contains('is-loading')`);
  assert.equal(await c.evaluate(`document.querySelectorAll('[title]').length`), 0);
  await browse('button', true);
  await browse('back');
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:false});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await browse('escape');
  console.log('PASS twenty mobile swipes and mobile/desktop arrow moves reveal the final saved card after Close, Back and Escape');
  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:1});

  await c.evaluate(`document.querySelector('#content').scrollTop=300`);
  await c.click('#grid .card-tile[data-id="en:card-4"]');
  await close('button');
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`), 300);
  await c.click('#grid .card-tile:last-child');
  await c.click('#viewer-next');
  await close('back');
  assert.ok((await visible('en:card-63')).scrollTop > 0);
  console.log('PASS no-navigation dismissal retains position; blocked navigation retains the final card position');

  await c.selectList('🔥');
  await browse('back', false, 'grid', 8);
  await c.click('#starred-filter');
  await browse('button', false, 'grid', 8);
  await c.selectList();
  await c.click('#starred-filter');
  await browse('escape', false, 'grid', 8);
  await c.selectList();
  console.log('PASS tag, tag/Starred and Starred views follow their own filtered card order');

  await c.evaluate(`document.querySelector('#content').scrollTop=600;
    document.querySelector('#search').value='fixture';document.querySelector('#search').dispatchEvent(new Event('input'));
    document.querySelector('#search-form').requestSubmit();`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===64 && document.querySelector('#grid .card-tile').dataset.id==='en:result-0'`);
  const lastResult = await browse('back');
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch && document.querySelector('#grid .card-tile').dataset.id==='en:card-0'`);
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`), 600, 'Search browsing preserves the separate saved-list position');
  await c.evaluate('history.forward()');
  await c.wait(`history.state?.chaseSearch==='fixture' && document.querySelector('#grid .card-tile').dataset.id==='en:result-0'`);
  await visible(lastResult);
  await c.evaluate('history.forward()');
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer===${JSON.stringify(lastResult)}`);
  await c.click('#card-info-toggle');
  await c.evaluate('history.back()');
  await c.wait(`!history.state?.chaseInfo && document.querySelector('#viewer-sheet-layer').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), false, 'Back closes information before fullscreen');
  await close('back');
  await visible(lastResult);
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);
  console.log('PASS search results retain the final card through Back/Forward while saved-list position and information history remain intact');

  await c.evaluate(`location.href=ChaseShare.createSnapshot(location.origin,Array.from({length:64},(_,i)=>'card-'+i)).url;`);
  await c.wait(`document.body.classList.contains('is-shared') && document.querySelectorAll('#grid .card-tile').length===64`);
  await browse('back');
  await c.click('#shared-home');
  await c.wait(`!document.body.classList.contains('is-shared')`);
  console.log('PASS shared lists also reveal the last fullscreen card');

  await c.evaluate(`(async()=>{
    ChaseCards.download=()=>new Promise(resolve=>{window.releaseImport=resolve;});
    const backup=await ChaseBackup.create(Array.from({length:40},(_,i)=>({card:fixtureCard('import-'+i),starred:false,note:'#🔥'})));
    const transfer=new DataTransfer();transfer.items.add(new File([backup],'fixture.txt',{type:'text/plain'}));
    document.querySelector('#backup-file').files=transfer.files;
    document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===40 && !!window.releaseImport`);
  await browse('back', false, 'grid');
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items.length)`), 40, 'Restore replaces saved storage immediately');
  assert.deepEqual(c.errors, []);
  console.log('PASS hydrating backup cards reveal their final card after direct replacement');
} finally {
  await c.close();
}
