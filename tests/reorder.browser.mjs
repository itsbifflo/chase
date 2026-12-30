import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const noticeKey = 'chase-filtered-reorder-confirmed';
const visible = () => c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id.slice(3))`);
const records = () => c.evaluate('ChaseDB.list()');
const saved = async () => (await records()).map(item => item.card.id);
const point = (id, side = .5) => c.evaluate(`(() => {
  const rect = document.querySelector('#grid .card-tile[data-id="en:${id}"]').getBoundingClientRect();
  return {x:rect.left+rect.width*${side}, y:rect.top+rect.height/2};
})()`);
const mouse = (type, point, buttons) => c.send('Input.dispatchMouseEvent', {
  type, ...point, button:'left', buttons, clickCount:1
});
const ready = () => c.wait(`document.querySelector('#grid').dataset.loading==='false' &&
  Array.from(document.querySelectorAll('#grid .card-tile')).every(tile=>tile.getAnimations().length===0)`);
const seed = async (order, untagged = false) => {
  await c.selectList();
  await c.evaluate(`(async()=>{
    window.fixtureCard=id=>({id,language:'en',name:id,localId:'1',image:null,setName:'Fixture',tcgplayerPrice:null});
    window.fixtureBlob ||= await (await fetch('/assets/icon-192.png')).blob();
    ChaseCards.detail=async card=>card;
    await ChaseDB.restoreBackup(${JSON.stringify(order)}.map((id,order)=>({
      id:'en:'+id,card:fixtureCard(id),blob:fixtureBlob,order,createdAt:order+1,
      starred:['A','B','C'].includes(id),
      note:['A','B','C'].includes(id)?${JSON.stringify(untagged ? '' : '#trade')}:${JSON.stringify(untagged ? '#trade' : '')}
    })));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`JSON.stringify(Array.from(document.querySelectorAll('#grid .card-tile'),tile=>tile.dataset.id.slice(3)))===${JSON.stringify(JSON.stringify(order))}`);
  await ready();
};
const drag = async (id, target, after, blocked = false) => {
  await ready();
  const start = await point(id), end = await point(target, after ? .75 : .25);
  await mouse('mouseMoved', start, 0);
  await mouse('mousePressed', start, 1);
  await mouse('mouseMoved', end, 1);
  await c.wait(blocked ? `document.querySelector('#reorder-dialog').open` : `document.body.classList.contains('is-dragging')`);
  await mouse('mouseReleased', end, 0);
  await c.wait(`!document.body.classList.contains('is-dragging')`);
};
const expectOrder = async order => {
  await c.wait(`ChaseDB.list().then(items=>JSON.stringify(items.map(item=>item.card.id))===${JSON.stringify(JSON.stringify(order))})`);
  assert.deepEqual(await saved(), order);
  assert.deepEqual((await records()).map(item=>item.order), order.map((_, index)=>index));
};
const key = async (key, code = key) => {
  await c.send('Input.dispatchKeyEvent', {type:'keyDown', key, code, windowsVirtualKeyCode:key==='Escape'?27:9});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp', key, code, windowsVirtualKeyCode:key==='Escape'?27:9});
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:`
    delete Navigator.prototype.serviceWorker;
    localStorage.setItem('chase-pokemon-catalog:en', JSON.stringify({
      ids:{updatedAt:Date.now(),values:[1]},names:{updatedAt:Date.now(),values:[[1,'Bulbasaur']]}
    }));
  `});
  await c.send('Network.setBlockedURLs', {urls:['https://api.tcgdex.net/*','https://assets.tcgdex.net/*']});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`typeof ChaseDB!=='undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    window.fixtureBlob=await (await fetch('/assets/icon-192.png')).blob();
    window.fixtureCard=id=>({id,language:'en',name:id,localId:'1',image:null,setName:'Fixture',tcgplayerPrice:null});
    ChaseCards.detail=async card=>card;
    await document.fonts.ready;
  })()`);

  await seed(['A','x','y','z','B','C']);
  await drag('C','B',false);
  await expectOrder(['A','x','y','z','C','B']);
  assert.equal(await c.evaluate(`document.querySelector('#reorder-dialog').open`), false);
  assert.equal(await c.evaluate(`localStorage.getItem('${noticeKey}')`), null);
  await seed(['A','x','y','z','B','C']);
  await c.click('#starred-filter');
  const tapPoint = await point('C');
  await mouse('mousePressed',tapPoint,1);
  await mouse('mouseReleased',tapPoint,0);
  await c.wait(`!document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#reorder-dialog').open`), false, 'A tap must still open the viewer');
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);

  const untouched = await records();
  for (const dismiss of ['cancel','close','escape','backdrop','back']) {
    await drag('C','B',false,true);
    assert.deepEqual(await visible(), ['A','B','C']);
    assert.deepEqual(await records(), untouched, 'Blocked attempts must not write');
    assert.equal(await c.evaluate(`document.querySelector('.drag-ghost')===null && !document.querySelector('.is-dragging')`), true);
    assert.equal(await c.evaluate('document.activeElement.id'), 'reorder-close');
    if (dismiss === 'cancel' || dismiss === 'close') await c.click('#reorder-'+dismiss);
    else if (dismiss === 'escape') await key('Escape');
    else if (dismiss === 'back') await c.evaluate('history.back()');
    else {
      await mouse('mousePressed', {x:5,y:5}, 1);
      await mouse('mouseReleased', {x:5,y:5}, 0);
    }
    await c.wait(`!document.querySelector('#reorder-dialog').open && !history.state?.chaseSheet`);
    assert.equal(await c.evaluate(`localStorage.getItem('${noticeKey}')`), null);
  }
  await c.send('Page.reload');
  await ready();
  await c.selectList('trade');
  await drag('C','B',false,true);
  assert.deepEqual(await records(), untouched, 'Dismissal followed by reload must still block');
  await c.click('#reorder-cancel');
  console.log('PASS All reorders without a notice; taps work; Cancel, Close, Escape, backdrop and reload never acknowledge or change order');

  await c.send('Emulation.setDeviceMetricsOverride', {width:375,height:812,deviceScaleFactor:1,mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:2});
  await ready();
  const start = await point('A');
  await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{...start,id:0}]});
  await c.wait(`document.querySelector('#reorder-dialog').open`);
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  assert.equal(await c.evaluate(`document.querySelector('#reorder-dialog').open`), true, 'Releasing the original hold must leave the notice open');
  assert.deepEqual(await records(), untouched);
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden && !document.body.classList.contains('is-dragging')`), true);
  await c.wait(`document.querySelector('#reorder-dialog').getAnimations().length===0`);
  const screenshot = await c.send('Page.captureScreenshot', {format:'png'});
  await writeFile('/private/tmp/chase-reorder-notice-mobile.png', Buffer.from(screenshot.data,'base64'));
  assert.equal(await c.evaluate(`document.documentElement.scrollWidth<=innerWidth`), true);
  for (const id of ['reorder-confirm','reorder-cancel','reorder-close']) {
    const styles = await c.evaluate(`(()=>{
      const button=document.querySelector('#${id}');
      const read=()=>{const s=getComputedStyle(button);return [s.outlineStyle,s.outlineWidth,s.boxShadow,s.borderColor,s.borderWidth,s.backgroundColor]};
      button.blur();const before=read();button.focus();return {before,after:read()};
    })()`);
    assert.deepEqual(styles.after, styles.before, 'Pointer-modality focus must not add a focus ring');
    assert.equal(styles.after[0], 'none');
    assert.equal(styles.after[2], 'none');
  }
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  for (const id of ['reorder-confirm','reorder-cancel','reorder-close']) {
    const styles = await c.evaluate(`(()=>{
      const button=document.querySelector('#${id}');
      const read=()=>{const s=getComputedStyle(button);return [s.outlineStyle,s.outlineWidth,s.outlineOffset,s.boxShadow,s.borderColor,s.borderWidth,s.backgroundColor]};
      button.blur();const before=read();button.focus();return {before,after:read()};
    })()`);
    assert.deepEqual(styles.after, ['solid', '2px', '-2px', ...styles.before.slice(3)], 'Keyboard focus shows the inset :focus-visible ring without shifting layout or border');
  }
  await c.click('#reorder-confirm');
  assert.equal(await c.evaluate(`localStorage.getItem('${noticeKey}')`), 'true');
  assert.deepEqual(await records(), untouched, 'Confirmation must wait for a fresh drag');
  await ready();
  const touchStart = await point('C'), touchEnd = await point('B',.25);
  await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{...touchStart,id:0}]});
  await c.wait(`document.body.classList.contains('is-dragging')`);
  await c.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{...touchEnd,id:0}]});
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await expectOrder(['A','x','y','z','C','B']);
  assert.equal(await c.evaluate(`document.querySelector('#reorder-dialog').open`), false);
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:false});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  console.log('PASS touch hold blocks before movement; phone sheet fits; focus rings follow :focus-visible; confirmation does not resume the blocked drag');

  for (const filter of ['starred','trade','starred-trade','untagged']) {
    for (const fromEnd of [true,false]) {
      await seed(fromEnd ? ['A','x','y','z','B','C'] : ['C','A','x','y','z','B'], filter === 'untagged');
      if (filter !== 'starred') await c.selectList(filter === 'untagged' ? 'untagged' : 'trade');
      if (filter === 'starred' || filter === 'starred-trade') await c.click('#starred-filter');
      assert.deepEqual(await visible(), fromEnd ? ['A','B','C'] : ['C','A','B']);
      const before = await records();
      await drag('C',fromEnd ? 'B' : 'A',!fromEnd);
      await expectOrder(fromEnd ? ['A','x','y','z','C','B'] : ['A','C','x','y','z','B']);
      assert.deepEqual(await visible(), ['A','C','B']);
      assert.equal(await c.evaluate(`document.querySelector('#reorder-dialog').open`), false);
      const withoutOrder = items => items.map(({order,...item})=>item).sort((a,b)=>a.id.localeCompare(b.id));
      assert.deepEqual(withoutOrder(await records()),withoutOrder(before), 'A move must preserve notes, stars, card metadata and creation times');
      assert.equal(await c.evaluate(`ChaseDB.image('en:C').then(blob=>blob.size)`), await c.evaluate('fixtureBlob.size'));
    }
  }
  console.log('PASS both gap placements in Starred, tags, combined filters and Untagged preserve hidden-card order and saved data');

  await seed(['head','A','x','y','z','B','C','tail']);
  await c.click('#starred-filter');
  await drag('C','A',false);
  await expectOrder(['head','C','A','x','y','z','B','tail']);
  await drag('C','B',true);
  await expectOrder(['head','A','x','y','z','B','C','tail']);
  const noMove = await records();
  await drag('C','C',true);
  assert.deepEqual(await records(),noMove, 'Dropping back in the original slot must not close hidden gaps');
  await c.send('Page.reload');
  await ready();
  await c.click('#starred-filter');
  await drag('C','B',false);
  await expectOrder(['head','A','x','y','z','C','B','tail']);
  assert.equal(await c.evaluate(`document.querySelector('#reorder-dialog').open`), false);
  console.log('PASS filtered ends anchor to visible neighbors, unchanged slots preserve gaps, and acknowledgment plus order survive reload');

  await c.evaluate(`ChaseDB.append({id:'added',language:'en',name:'Added',localId:'1',image:null,setName:'',tcgplayerPrice:null})`);
  await c.evaluate(`ChaseDB.reorder('en:C','en:A')`);
  await expectOrder(['head','C','A','x','y','z','B','tail','added']);
  const concurrent = await records();
  await c.evaluate(`ChaseDB.reorder('en:missing','en:A')`);
  await c.evaluate(`ChaseDB.reorder('en:C','en:missing')`);
  assert.deepEqual(await records(),concurrent, 'Missing dragged or destination cards must not overwrite current data');
  assert.deepEqual(c.errors,[]);
  console.log('PASS insertion preserves concurrent additions and safely ignores missing cards; no runtime errors');
} finally {
  await c.close();
}
