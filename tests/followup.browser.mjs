import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const ids = () => c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`);
const badges = (root = '#grid', kind = 'star') => c.evaluate(`Array.from(document.querySelectorAll('${root} .${kind}-badge:not([hidden])'), badge => badge.parentElement.dataset.id)`);
const closeViewer = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
const drag = async (id, target, held = false) => {
  await c.wait(`!document.querySelector('#grid .is-reordering')`);
  const [start, end] = await c.evaluate(`['${id}', '${target}'].map(id => {
    const r = document.querySelector('#grid .card-tile[data-id="en:'+id+'"]').getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })`);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...start});
  await c.send('Input.dispatchMouseEvent', {type:'mousePressed', ...start, button:'left', buttons:1, clickCount:1});
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved', x:end.x+20, y:end.y, button:'left', buttons:1});
  await c.wait(`document.body.classList.contains('is-dragging')`);
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#grid .is-dragging .card-badge')).every(b => getComputedStyle(b).display==='none')`), true);
  await c.send('Input.dispatchMouseEvent', {type:'mouseReleased', x:end.x+20, y:end.y, button:'left', buttons:0, clickCount:1});
  try {
    await c.wait(`!document.body.classList.contains('is-dragging') && document.querySelector('#grid .card-tile[data-id="en:${id}"]').classList.contains('is-settling')`);
  } catch (error) {
    console.log(await c.evaluate(`({events:animationEvents,classes:Array.from(document.querySelectorAll('#grid .card-tile'),t=>[t.dataset.id,t.className]),viewer:document.querySelector('#viewer').hidden,errors:document.querySelector('#toast-message').textContent})`));
    throw error;
  }
  await c.evaluate(`
    window.droppedTile=document.querySelector('#grid .card-tile[data-id="en:${id}"]');
    window.settling=droppedTile.getAnimations().find(a=>a.animationName==='card-settle');
    settling.pause();
  `);
  if (held) await c.wait(`typeof releaseOrder==='function'`);
  else await c.wait(`ChaseDB.list().then(records=>{
    const visible=Array.from(document.querySelectorAll('#grid .card-tile'),tile=>tile.dataset.id);
    return JSON.stringify(records.map(record=>record.id).filter(id=>visible.includes(id)))===JSON.stringify(visible);
  })`);
};
const finishDrop = async () => {
  await c.evaluate(`settling.play()`);
  await c.wait(`!droppedTile.classList.contains('is-settling')`);
};
const badgeGeometry = async (kind, root = '#grid') => c.evaluate(`(() => {
  const badge=document.querySelector('${root} .${kind}-badge:not([hidden])');
  const tile=badge.parentElement, icon=badge.querySelector('.icon');
  const b=badge.getBoundingClientRect(),t=tile.getBoundingClientRect(),i=icon.getBoundingClientRect();
  const s=getComputedStyle(badge),is=getComputedStyle(icon);
  return {width:b.width,height:b.height,right:t.right-b.right,top:b.top-t.top,
    iconWidth:i.width,iconHeight:i.height,iconTop:i.top-b.top,iconRight:b.right-i.right,
    radius:s.borderTopRightRadius,cardRadius:getComputedStyle(tile).borderTopRightRadius,
    background:s.backgroundColor,color:s.color,primary:getComputedStyle(document.documentElement).getPropertyValue('--color-text-primary').trim(),
    clip:s.clipPath,pointerEvents:s.pointerEvents,fill:is.fontVariationSettings,
    zIndex:s.zIndex,tileIsolation:getComputedStyle(tile).isolation,tileLoading:tile.classList.contains('is-loading'),
    label:badge.getAttribute('aria-label'),symbol:icon.textContent};
})()`);
const rgba = color => {
  const srgb = color.match(/^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/);
  if (srgb) return [Math.round(srgb[1] * 255), Math.round(srgb[2] * 255), Math.round(srgb[3] * 255), Number(srgb[4] ?? 1)];
  const legacy = color.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/);
  return legacy ? [Number(legacy[1]), Number(legacy[2]), Number(legacy[3]), Number(legacy[4] ?? 1)] : null;
};
const checkGeometry = (geometry, kind) => {
  assert.equal(geometry.width, 56);
  assert.equal(geometry.height, 56);
  assert.equal(geometry.right, 0);
  assert.equal(geometry.top, 0);
  assert.equal(geometry.iconWidth, 16);
  assert.equal(geometry.iconHeight, 16);
  assert.equal(geometry.iconTop, 8);
  assert.equal(geometry.iconRight, 8);
  assert.equal(geometry.radius, geometry.cardRadius);
  assert.deepEqual(rgba(geometry.background), [16, 18, 23, 0.8]);
  assert.equal(geometry.color, 'rgb(241, 243, 249)');
  assert.equal(geometry.clip, 'polygon(0px 0px, 100% 0px, 100% 100%)');
  assert.equal(geometry.pointerEvents, 'none');
  assert.equal(geometry.zIndex, geometry.tileLoading ? '2' : 'auto');
  assert.equal(geometry.tileIsolation, geometry.tileLoading ? 'isolate' : 'auto');
  assert.equal(geometry.fill, kind === 'star' ? '"FILL" 1' : '"FILL" 0');
  assert.equal(geometry.symbol, kind === 'star' ? 'star' : 'collections_bookmark');
  assert.ok(geometry.label);
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:`delete Navigator.prototype.serviceWorker;`});
  await c.send('Network.setBlockedURLs', {urls:['https://api.tcgdex.net/*','https://assets.tcgdex.net/*']});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`typeof ChaseDB!=='undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    window.fixtureBlob=await (await fetch('/assets/icon-192.png')).blob();
    window.fixtureCard=id=>({id,language:'en',name:id,localId:'1',image:null,setName:'Fixture',tcgplayerPrice:{amount:1000,productId:1,updated:null},cardmarketPrice:{amount:1000,productId:2,updated:null}});
    ChaseCards.detail=async card=>fixtureCard(card.id);
    ChaseCards.imageURL=()=>'/assets/icon-192.png';
    ChaseCards.fallbackURL=()=>'';
    ChaseCards.download=async()=>fixtureBlob;
    await ChaseDB.restoreBackup(['A','hidden-1','B','hidden-2','C'].map((id,order)=>({
      id:'en:'+id,card:fixtureCard(id),blob:fixtureBlob,starred:['A','B','C'].includes(id),
      note:['A','B'].includes(id)?'#trade':id==='hidden-2'?'#other':'',order,createdAt:1
    })));
    window.dispatchEvent(new Event('focus'));
    document.documentElement.style.setProperty('--duration-settle','800ms');
    window.animationEvents=[];
    for(const type of ['animationstart','animationend','animationcancel']) document.querySelector('#grid').addEventListener(type,event=>{
      if(event.animationName==='card-settle')animationEvents.push({type,id:event.target.dataset.id});
    });
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===5 && Array.from(document.querySelectorAll('#grid img')).every(img=>img.naturalWidth>0) && !document.querySelector('#grid .card-tile.is-loading')`);
  await c.evaluate(`document.fonts.ready`);
  assert.deepEqual(await badges(), ['en:A','en:B','en:C']);
  const starGeometry = await badgeGeometry('star');
  assert.equal(starGeometry.tileLoading, false);
  checkGeometry(starGeometry, 'star');
  for (const selector of ['#starred-filter .icon','#share-starred .icon']) {
    assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('${selector}')).fontVariationSettings`), '"FILL" 0');
  }

  await c.evaluate(`
    window.originalReorder=ChaseDB.reorder;
    ChaseDB.reorder=async (...args)=>{const result=await originalReorder(...args);return new Promise(resolve=>{window.releaseOrder=()=>resolve(result)});};
  `);
  await drag('A','B',true);
  await c.evaluate(`
    window.gridMutations=0;
    window.gridObserver=new MutationObserver(records=>gridMutations+=records.length);
    gridObserver.observe(document.querySelector('#grid'),{childList:true});
    releaseOrder();
  `);
  await c.wait(`document.querySelector('#grid').getAnimations({subtree:true}).includes(settling) && settling.playState==='paused'`);
  // Queue a subsequent metadata write after the order save so waiting for it ensures the order-save render has finished.
  await c.evaluate(`(async()=>{const record=(await ChaseDB.list())[0];await ChaseDB.updateCard({...record.card,setName:'Updated'});window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`ChaseDB.list().then(records=>records[0].card.setName==='Updated')`);
  assert.equal(await c.evaluate(`gridMutations`), 0, 'Saving and refreshing an unchanged order must keep tiles attached');
  assert.equal(await c.evaluate(`droppedTile.getAnimations().includes(settling) && settling.playState==='paused'`), true, 'The original settling animation survives saving');
  await c.evaluate(`gridObserver.disconnect(); ChaseDB.reorder=originalReorder;`);
  await finishDrop();
  assert.equal(await c.evaluate(`animationEvents.filter(e=>e.type==='animationstart'&&e.id==='en:A').length`), 1);
  assert.equal(await c.evaluate(`animationEvents.filter(e=>e.type==='animationend'&&e.id==='en:A').length`), 1);
  const savedOrder = await ids();
  assert.deepEqual(await c.evaluate(`ChaseDB.list().then(records=>records.map(r=>r.id))`), savedOrder);
  await c.click('#starred-filter');
  assert.deepEqual(await badges(), []);
  await c.selectList('trade');
  assert.deepEqual(await badges(), ['en:B','en:A']);
  await c.selectList();
  assert.deepEqual(await ids(), savedOrder);
  assert.equal(await c.evaluate(`document.querySelectorAll('#grid .is-settling').length`), 0);
  assert.equal(await c.evaluate(`animationEvents.filter(e=>e.type==='animationstart'&&e.id==='en:A').length`), 1);
  console.log('PASS order saves keep tiles attached; settling plays once and stays finished across filters');

  for (const [id, filter] of [['hidden-1','starred'],['hidden-2','trade']]) {
    await drag(id,'C');
    if (filter === 'starred') await c.click('#starred-filter');
    else await c.selectList(filter);
    await c.wait(`!droppedTile.isConnected && !droppedTile.classList.contains('is-settling')`);
    assert.equal(await c.evaluate(`settling.playState`), 'idle');
    await c.selectList();
    assert.equal(await c.evaluate(`droppedTile.isConnected && !droppedTile.classList.contains('is-settling') && !droppedTile.getAnimations().some(a=>a.animationName==='card-settle')`), true);
    await drag(id,'B');
    await finishDrop();
  }
  // Cancel and start a newer drop within one task; the old rejection runs later.
  await drag('A','B');
  const racePoint = await c.evaluate(`(()=>{
    window.oldSettling=settling;
    document.addEventListener('pointerdown',event=>window.racePointer=event.pointerId,{once:true});
    const r=droppedTile.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  await c.send('Input.dispatchMouseEvent', {type:'mousePressed',...racePoint,button:'left',buttons:1,clickCount:1});
  await c.evaluate(`
    const tile=droppedTile,r=tile.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    document.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,isPrimary:true,pointerId:racePointer,pointerType:'mouse',buttons:1,clientX:x+20,clientY:y}));
    document.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,isPrimary:true,pointerId:racePointer,pointerType:'mouse',button:0,buttons:0,clientX:x+20,clientY:y}));
    window.settling=tile.getAnimations().find(a=>a.animationName==='card-settle');
    settling.pause();
  `);
  await c.send('Input.dispatchMouseEvent', {type:'mouseReleased',...racePoint,button:'left',buttons:0,clickCount:1});
  assert.equal(await c.evaluate(`oldSettling!==settling && oldSettling.playState==='idle' && settling.playState==='paused' && droppedTile.classList.contains('is-settling')`), true);
  await finishDrop();
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:0,y:0});
  const point = await c.evaluate(`(()=>{const r=droppedTile.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',...point});
  await c.wait(`getComputedStyle(droppedTile).rotate==='2deg' && !document.body.classList.contains('is-hover-paused')`);
  console.log('PASS hidden drops clean up on cancellation; older cleanup preserves newer drops and hover resumes');

  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:0,y:0});
  await c.click('#grid .card-tile[data-id="en:A"]');
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='false' && !document.querySelector('#star-card').disabled`);
  assert.ok(!(await badges()).includes('en:A'));
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='true' && !document.querySelector('#star-card').disabled`);
  assert.ok((await badges()).includes('en:A'));
  await closeViewer();
  await c.selectList('untagged');
  assert.deepEqual(await badges(), ['en:C']);
  await c.selectList();
  await c.evaluate(`
    ChaseCards.search=async()=>[{id:'en:A',card:fixtureCard('A')},{id:'en:new',card:fixtureCard('new')}];
    document.querySelector('#search').value='fixture';document.querySelector('#search').dispatchEvent(new Event('input'));
    document.querySelector('#search-form').requestSubmit();
  `);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2 && document.querySelector('#grid').dataset.loading==='false'`);
  assert.deepEqual(await badges(), []);
  assert.deepEqual(await badges('#grid','saved'), ['en:A']);
  checkGeometry(await badgeGeometry('saved'), 'saved');
  await c.click('#grid .card-tile[data-id="en:new"]');
  assert.equal(await c.evaluate(`document.querySelector('#star-card').hidden`), true);
  await closeViewer();
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);
  await c.evaluate(`location.hash=new URL(ChaseShare.createSnapshot(location.origin,['A','new']).url).hash`);
  await c.wait(`document.body.classList.contains('is-shared') && document.querySelectorAll('#grid .card-tile').length===2`);
  assert.deepEqual(await badges(), []);
  assert.deepEqual(await badges('#grid','saved'), ['en:A']);
  checkGeometry(await badgeGeometry('saved'), 'saved');
  await c.click('#grid .card-tile[data-id="en:A"]');
  assert.equal(await c.evaluate(`!document.querySelector('#star-card').hidden && document.querySelector('#star-card').getAttribute('aria-pressed')==='true'`), true);
  await closeViewer();
  await c.click('#shared-home');
  await c.wait(`!document.body.classList.contains('is-shared')`);
  console.log('PASS badges match geometry; stars update immediately and obey tagged, untagged, Starred, search and shared visibility');

  const allBadges = await badges();
  await c.evaluate(`(async()=>{
    const records=(await ChaseDB.list()).map(record=>({...record,card:fixtureCard(record.card.id)}));
    await ChaseDB.restoreBackup([{id:'en:old',card:fixtureCard('old'),blob:fixtureBlob,starred:false,note:'',order:0,createdAt:1}]);
    window.downloadReleases=[];
    ChaseCards.download=()=>new Promise(resolve=>downloadReleases.push(()=>resolve(fixtureBlob)));
    const file=new File([await ChaseBackup.create(records)],'fixture.txt',{type:'text/plain'});
    Object.defineProperty(document.querySelector('#backup-file'),'files',{configurable:true,value:[file]});
    document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===5 && downloadReleases.length>0`);
  assert.deepEqual(await badges('#grid'), allBadges);
  checkGeometry(await badgeGeometry('star','#grid'), 'star');
  await c.click('#starred-filter');
  assert.deepEqual(await badges('#grid'), []);
  await c.selectList('trade');
  assert.deepEqual((await badges('#grid')).sort(), ['en:A','en:B']);
  await c.click('#grid .card-tile[data-id="en:A"]');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='false' && !document.querySelector('#star-card').disabled`);
  assert.ok(!(await badges('#grid')).includes('en:A'));
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='true' && !document.querySelector('#star-card').disabled`);
  assert.ok((await badges('#grid')).includes('en:A'));
  await closeViewer();
  await c.selectList('untagged');
  assert.deepEqual(await badges('#grid'), ['en:C']);
  await c.selectList();
  await c.evaluate(`window.releaseDownloads=setInterval(()=>{downloadReleases.splice(0).forEach(release=>release());},20)`);
  await c.wait(`document.querySelector('#job-status').hidden && ChaseDB.list().then(items=>items.every(item=>item.hasImage))`);
  await c.evaluate(`clearInterval(releaseDownloads)`);
  assert.deepEqual(await badges(), allBadges);
  const restoredOrder = await ids();
  await c.send('Page.reload');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===5`);
  assert.deepEqual(await ids(), restoredOrder);
  assert.deepEqual(await badges(), allBadges);
  assert.deepEqual(c.errors, []);
  console.log('PASS restore badges follow filters and live stars; final order and badges survive reload');
} finally {
  await c.close();
}
