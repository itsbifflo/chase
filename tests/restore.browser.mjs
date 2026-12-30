import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5526/';
const [small, full] = await Promise.all(['192','512'].map(async size =>
  (await readFile(new URL(`../assets/icon-${size}.png`, import.meta.url))).toString('base64')));
const held = new Map();
const requests = [];
const errors = [];
let failedFull = false;
const reply = (requestId, body, responseCode = 200) => c.send('Fetch.fulfillRequest', {
  requestId, body, responseCode, responseHeaders:[{name:'Content-Type',value:'image/png'},
    {name:'Access-Control-Allow-Origin',value:'*'},{name:'Cache-Control',value:'no-store'}]
});
const ids = () => c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'),tile=>tile.dataset.id)`);
const closeViewer = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
c.on('Fetch.requestPaused', ({requestId,request}) => {
  const path = new URL(request.url).pathname;
  requests.push(path);
  if (path.endsWith('low.webp')) reply(requestId, small).catch(error=>errors.push(error));
  else if (path.includes('/134/') && failedFull) reply(requestId, full).catch(error=>errors.push(error));
  else held.set(path,requestId);
});

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`delete Navigator.prototype.serviceWorker;`});
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.send('Network.setBlockedURLs',{urls:['https://api.tcgdex.net/*']});
  await c.send('Fetch.enable',{patterns:[{urlPattern:'https://assets.tcgdex.net/*'}]});
  await c.send('Page.navigate',{url:appURL});
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    window.cardFixture=id=>({id,language:'en',name:id==='30th-134'?'Toxtricity':'Card '+id,
      localId:id.split('-')[1],setName:'30th Celebration',tcgplayerPrice:null,imageProductId:null,
      image:'https://assets.tcgdex.net/en/me/30th/'+id.split('-')[1]});
    const blob=await (await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup([{id:'en:old-1',card:{...cardFixture('old-1'),image:null},blob,starred:false,note:'',order:0,createdAt:1}]);
    ChaseCards.detail=async card=>cardFixture(card.id);
    window.dispatchEvent(new Event('focus'));
    window.confirm=()=>{throw new Error('Restore must use the bottom sheet')};
    const decode=HTMLImageElement.prototype.decode;
    window.interruptedDecode=false;
    HTMLImageElement.prototype.decode=function(){
      if(!interruptedDecode&&this.getAttribute('src')?.includes('/134/low.webp')){
        interruptedDecode=true;return Promise.reject(new DOMException('Fixture interrupted decode','EncodingError'));
      }
      return decode.call(this);
    };
    window.chooseRestoreBackup=async(ids=['30th-134','30th-155','30th-156'])=>{
      const backup=await ChaseBackup.create(ids.map((id,index)=>({card:cardFixture(id),starred:index===0})));
      const file=new File([backup],'restore.txt',{type:'text/plain'});
      Object.defineProperty(document.querySelector('#backup-file'),'files',{configurable:true,value:[file]});
      document.querySelector('#backup-file').dispatchEvent(new Event('change'));
    };
    await chooseRestoreBackup();
  })()`);
  const original = await c.evaluate(`ChaseDB.list()`);
  for (const dismiss of ['cancel','close','escape','backdrop','back']) {
    await c.wait(`document.querySelector('#restore-dialog').open`);
    assert.match(await c.evaluate(`document.querySelector('#restore-explanation').textContent`), /3 cards from the backup.*can't be undone/);
    assert.equal(await c.evaluate(`document.activeElement.id`), 'restore-close');
    assert.equal(requests.length, 0, 'no restore artwork should load before confirmation');
    if (dismiss === 'cancel' || dismiss === 'close') await c.click('#restore-'+dismiss);
    else if (dismiss === 'escape') {
      await c.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await c.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    } else if (dismiss === 'back') await c.evaluate('history.back()');
    else {
      await c.send('Input.dispatchMouseEvent',{type:'mousePressed',x:5,y:5,button:'left',clickCount:1});
      await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:5,y:5,button:'left',clickCount:1});
    }
    await c.wait(`!document.querySelector('#restore-dialog').open && !document.querySelector('#menu-toggle').disabled`);
    assert.equal(await c.evaluate(`document.activeElement.id`), 'menu-toggle', 'Dismissing restore (' + dismiss + ') restores focus to Menu');
    assert.deepEqual(await c.evaluate(`ChaseDB.list()`), original);
    await c.evaluate(`chooseRestoreBackup()`);
  }
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.wait(`document.querySelector('#restore-dialog').getAnimations().every(animation=>animation.playState==='finished')`);
  assert.equal(await c.evaluate(`(()=>{const r=document.querySelector('#restore-dialog').getBoundingClientRect();return r.left===20&&r.right===innerWidth-20&&r.bottom===innerHeight-20;})()`), true);
  await c.click('#restore-confirm');
  console.log('PASS restore sheet matches phone layout, focuses Cancel, and preserves the list on every dismissal');
  await c.wait(`document.querySelector('#grid .card-tile[data-id="en:30th-134"] img')?.naturalWidth===192 && !document.querySelector('#grid .card-tile[data-id="en:30th-134"] img').hidden && !document.querySelector('#grid .card-tile[data-id="en:30th-134"]').classList.contains('is-loading')`);
  assert.equal(await c.evaluate(`interruptedDecode`), true);
  assert.ok(held.has('/en/me/30th/134/high.webp'));
  assert.deepEqual(await c.evaluate(`ChaseDB.list().then(items=>items.map(item=>item.id))`), ['en:30th-134','en:30th-155','en:30th-156']);
  await c.evaluate(`window.firstThumbnail=document.querySelector('#grid img')`);
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), ['en:30th-134']);
  await c.selectList();
  assert.deepEqual(await ids(), ['en:30th-134','en:30th-155','en:30th-156']);
  assert.equal(await c.evaluate(`document.querySelector('#grid img')===firstThumbnail`), true);
  assert.equal(requests.filter(path=>path==='/en/me/30th/134/low.webp').length, 1);
  console.log('PASS small restore previews recover interrupted decoding and persist across All/Starred switches');

  await c.click('#starred-filter');
  await c.click('#grid .card-tile');
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='false' && !document.querySelector('#star-card').disabled`);
  assert.equal(await c.evaluate(`!document.querySelector('#viewer').hidden && document.querySelector('#undo').hidden`), true);
  await closeViewer();
  assert.deepEqual(await ids(), []);
  assert.equal(await c.evaluate(`document.querySelector('#empty').hidden`), false);
  await c.selectList();
  await c.click('#grid .card-tile:nth-child(1)');
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='true'`);
  await c.click('#viewer-next');
  await c.click('#star-card');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='true'`);
  await closeViewer();
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), ['en:30th-134','en:30th-155']);
  console.log('PASS Starred filter keeps unstarred viewer until close, handles empty results and live stars during restore');

  await c.evaluate(`
    window.progressMoves=0;
    window.progressObserver=new MutationObserver(records=>progressMoves+=records.length);
    progressObserver.observe(document.querySelector('#grid'),{childList:true});
  `);
  failedFull = true;
  await reply(held.get('/en/me/30th/134/high.webp'), '', 503);
  held.delete('/en/me/30th/134/high.webp');
  await c.wait(`document.querySelectorAll('#grid img')[1].naturalWidth===192 && !document.querySelectorAll('#grid img')[1].hidden`);
  assert.ok(held.has('/en/me/30th/155/high.webp'));
  assert.equal(await c.evaluate(`document.querySelector('#grid img').naturalWidth`), 192);
  assert.equal(await c.evaluate(`document.querySelector('#grid img').hidden`), false, 'failed full artwork must preserve the small preview');
  assert.equal(await c.evaluate(`progressMoves`), 0, 'metadata and artwork progress must not move grid tiles');
  await c.evaluate(`progressObserver.disconnect()`);
  await c.click('#grid .card-tile');
  await c.wait(`document.querySelector('#viewer-image').naturalWidth===192 && document.querySelector('#viewer-placeholder').hidden`);
  await closeViewer();
  await c.selectList();
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), ['en:30th-134','en:30th-155']);
  await c.click('#grid .card-tile');
  await c.wait(`document.querySelector('#viewer-content').dataset.loading==='false'`);
  await c.evaluate(`
    window.unrelatedMutations=0;
    window.unrelatedObserver=new MutationObserver(records=>unrelatedMutations+=records.length);
    unrelatedObserver.observe(document.querySelector('#grid'),{childList:true});
    unrelatedObserver.observe(document.querySelector('#grid .card-tile'),{subtree:true,attributes:true,childList:true});
    unrelatedObserver.observe(document.querySelector('#viewer-image'),{attributes:true});
  `);
  await reply(held.get('/en/me/30th/155/high.webp'), full);
  held.delete('/en/me/30th/155/high.webp');
  await c.wait(`document.querySelectorAll('#grid img')[1].naturalWidth===512`);
  assert.ok(held.has('/en/me/30th/156/high.webp'));
  assert.equal(await c.evaluate(`unrelatedMutations`), 0, 'a different card finishing must leave the open viewer and other tiles untouched');
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:30th-134');
  await c.evaluate(`unrelatedObserver.disconnect()`);
  await closeViewer();
  console.log('PASS restore progress updates only the affected tile and leaves an unrelated open viewer untouched');
  await reply(held.get('/en/me/30th/156/high.webp'), full);
  held.delete('/en/me/30th/156/high.webp');
  await c.wait(`document.querySelector('#job-status').hidden`);
  assert.deepEqual(await ids(), ['en:30th-134','en:30th-155']);
  await c.wait(`ChaseDB.list().then(items=>items.every(item=>item.hasImage))`);
  assert.deepEqual(await c.evaluate(`ChaseDB.list().then(items=>items.map(item=>[item.id,item.starred]))`), [['en:30th-134',true],['en:30th-155',true],['en:30th-156',false]]);
  assert.equal(await c.evaluate(`interruptedDecode`), true, 'the artwork must recover without a page reload');
  console.log('PASS failed full artwork stays visible during restore and upgrades without reload; final storage preserves the complete list and selected filter');
  assert.deepEqual(errors, []);
  assert.deepEqual(c.errors, []);
} finally { await c.close(); }
