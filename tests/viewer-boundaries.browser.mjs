import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const swipe = async (direction = 1) => {
  await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:direction > 0 ? 330 : 90,y:400}]});
  await c.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x:direction > 0 ? 90 : 330,y:400}]});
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
const boundaries = async (grid = 'grid', gestures = true) => {
  const ids = await c.evaluate(`Array.from(document.querySelector('#${grid}').children, tile=>tile.dataset.id)`);
  for (const direction of [-1, 1]) {
    await c.wait('!window.lastSwipeAt || performance.now()-lastSwipeAt>400');
    const index = direction < 0 ? 0 : ids.length - 1;
    const blocked = direction < 0 ? '#viewer-previous' : '#viewer-next';
    const available = direction < 0 ? '#viewer-next' : '#viewer-previous';
    await c.click(`#${grid} .card-tile[data-id="${ids[index]}"]`);
    await c.wait(`history.state?.chaseViewer===${JSON.stringify(ids[index])}`);
    assert.equal(await c.evaluate(`(document.querySelector('#toast').hidden || document.querySelector('#toast').dataset.boundary!=='true')`), true, 'Hints appear only after blocked navigation');
    assert.equal(await c.evaluate(`document.querySelector('${blocked}').disabled`), true);
    assert.equal(await c.evaluate(`document.querySelector('${available}').disabled`), ids.length === 1);
    assert.equal(await c.evaluate(`document.querySelector('${blocked}').hidden`), ids.length === 1);
    const before = await c.evaluate(`({history:history.state, scroll:document.querySelector('#content').scrollTop})`);
    for (const method of ['button', 'keyboard', ...(gestures ? ['swipe'] : [])]) {
      if (method === 'button') await c.click(blocked);
      else if (method === 'keyboard') {
        const key = direction < 0 ? 'ArrowLeft' : 'ArrowRight';
        const windowsVirtualKeyCode = direction < 0 ? 37 : 39;
        for (const type of ['keyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', {type,key,code:key,windowsVirtualKeyCode});
      } else await swipe(direction);
      assert.equal(await c.evaluate(`document.querySelector('#viewer-image').dataset.id`), ids[index], `${method} stays at the list boundary`);
      assert.deepEqual(await c.evaluate(`({history:history.state, scroll:document.querySelector('#content').scrollTop})`), before,
        'Blocked navigation preserves history and list position');
      if (method !== 'button') assert.deepEqual(await c.evaluate(`({hidden:document.querySelector('#toast').hidden,
        text:document.querySelector('#toast-message').textContent})`), {hidden:false,text:direction < 0 ? 'No previous card.' : 'No next card.'});
    }
    if (ids.length > 1) {
      await c.click(available);
      assert.equal(await c.evaluate(`(document.querySelector('#toast').hidden || document.querySelector('#toast').dataset.boundary!=='true')`), true, 'Moving away clears the hint');
      assert.equal(await c.evaluate(`history.state.chaseViewer`), ids[index - direction], 'Navigation away from the boundary still works');
      assert.equal(await c.evaluate(`document.querySelector('${blocked}').disabled`), false);
      await c.click(blocked);
      assert.equal(await c.evaluate(`history.state.chaseViewer`), ids[index]);
    }
    await close('button');
    assert.equal(await c.evaluate(`(document.querySelector('#toast').hidden || document.querySelector('#toast').dataset.boundary!=='true')`), true, 'Closing clears the hint');
    await visible(ids[index], grid);
  }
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
    ChaseCards.search=async()=>Array.from({length:6},(_,i)=>({id:'en:result-'+i,card:fixtureCard('result-'+i)}));
    await ChaseDB.restoreBackup(Array.from({length:6},(_,order)=>({id:'en:card-'+order,card:fixtureCard('card-'+order),
      blob:fixtureBlob,starred:order%2===0,note:order===0?'#🔥 #single':order<4?'#🔥':'',order,createdAt:1})));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===6 && !document.querySelector('#grid .card-tile').classList.contains('is-loading')`);
  assert.equal(await c.evaluate(`document.querySelectorAll('[title]').length`), 0);
  await boundaries();
  await c.wait('!window.lastSwipeAt || performance.now()-lastSwipeAt>400');
  await c.click('#grid .card-tile:last-child');
  await swipe();
  await c.wait(`(document.querySelector('#toast').hidden || document.querySelector('#toast').dataset.boundary!=='true')`);
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:card-5', 'The brief hint expires without changing cards');
  await c.click('#card-action');
  await c.wait(`history.state?.chaseViewer==='en:card-4' && document.querySelectorAll('#grid .card-tile').length===5 && !document.querySelector('#undo').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#viewer-next').disabled`), true, 'Removing the last card updates the boundary');
  await swipe();
  assert.deepEqual(await c.evaluate(`({boundary:document.querySelector('#toast').dataset.boundary,
    undoHidden:document.querySelector('#undo').hidden,toast:document.querySelector('#toast-message').textContent})`),
    {boundary:'false',undoHidden:false,toast:'Card removed.'}, 'Boundary feedback preserves the removal toast and Undo');
  await c.click('#undo');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===6 && history.state?.chaseViewer==='en:card-5' && document.querySelector('#viewer-next').disabled && !document.querySelector('#viewer-previous').disabled`);
  assert.equal(await c.evaluate(`(document.querySelector('#toast').hidden || document.querySelector('#toast').dataset.boundary!=='true')`), true);
  await close('button');
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:false});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await boundaries('grid', false);

  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await c.click('#grid .card-tile:last-child');
  await c.wait(`history.state?.chaseViewer==='en:card-5'`);
  await c.evaluate(`(() => {
    const bar = document.querySelector('#toast');
    window.boundaryAnimations = 0;
    window.originalToastAnimate = bar.animate;
    bar.animate = function(...args) { boundaryAnimations++; return originalToastAnimate.apply(this, args); };
  })()`);
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  await c.wait(`!document.querySelector('#toast').hidden && getComputedStyle(document.querySelector('#toast')).opacity==='1'`);
  for (let i = 0; i < 5; i++) {
    await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39,autoRepeat:true});
    assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#toast')).opacity`), '1', 'Repeated boundary key must not dip opacity');
  }
  await c.send('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  assert.equal(await c.evaluate(`boundaryAnimations`), 0, 'Repeated same-boundary toast must not restart its fade-in');
  assert.equal(await c.evaluate(`document.querySelector('#toast-message').textContent`), 'No next card.');
  await close('button');
  await c.selectList('single');
  await c.click('#grid .card-tile');
  await c.wait(`history.state?.chaseViewer==='en:card-0'`);
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowLeft',code:'ArrowLeft',windowsVirtualKeyCode:37});
  await c.wait(`!document.querySelector('#toast').hidden && document.querySelector('#toast-message').textContent==='No previous card.'`);
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  assert.equal(await c.evaluate(`document.querySelector('#toast-message').textContent`), 'No next card.');
  assert.equal(await c.evaluate(`boundaryAnimations`), 1, 'Switching from No previous card to No next card still replays the fade-in');
  await close('button');
  await c.evaluate(`document.querySelector('#toast').animate = originalToastAnimate`);
  await c.selectList();

  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:1});
  console.log('PASS buttons, keys and swipes stop at both ends; desktop arrows reflect each boundary');

  await c.selectList('🔥'); await boundaries();
  await c.click('#starred-filter'); await boundaries();
  await c.selectList(); await c.click('#starred-filter'); await boundaries();
  await c.selectList('single'); await boundaries();
  await c.selectList();
  console.log('PASS filtered and single-card lists use their own boundaries');

  await c.evaluate(`document.querySelector('#search').value='fixture';document.querySelector('#search').dispatchEvent(new Event('input'));
    document.querySelector('#search-form').requestSubmit();`);
  await c.wait(`document.querySelector('#grid .card-tile').dataset.id==='en:result-0'`);
  await boundaries();
  await c.click('#search-clear'); await c.wait(`!history.state?.chaseSearch`);
  await c.evaluate(`location.href=ChaseShare.createSnapshot(location.origin,Array.from({length:6},(_,i)=>'card-'+i)).url;`);
  await c.wait(`document.body.classList.contains('is-shared') && document.querySelectorAll('#grid .card-tile').length===6`);
  await boundaries();
  await c.click('#shared-home'); await c.wait(`!document.body.classList.contains('is-shared')`);
  console.log('PASS search results and shared lists stop at their first and last cards');

  await c.evaluate(`(async()=>{
    ChaseCards.download=()=>new Promise(resolve=>{window.releaseImport=resolve;});
    const backup=await ChaseBackup.create(Array.from({length:4},(_,i)=>({card:fixtureCard('import-'+i),starred:false,note:'#🔥'})));
    const transfer=new DataTransfer();transfer.items.add(new File([backup],'fixture.txt',{type:'text/plain'}));
    document.querySelector('#backup-file').files=transfer.files;document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`); await c.click('#restore-confirm');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===4 && !!window.releaseImport`);
  await boundaries('grid');
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items.length)`), 4, 'Restore replaces saved storage immediately');
  assert.deepEqual(c.errors, []);
  console.log('PASS hydrating backup cards preserve navigation boundaries');
} finally {
  await c.close();
}
