import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const png = (await readFile(new URL('../assets/icon-192.png', import.meta.url))).toString('base64');
const frame = () => c.evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
const key = async key => {
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: { Enter:13, Escape:27, ' ':32 }[key],
    ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: { Enter:13, Escape:27, ' ':32 }[key] });
};
const point = selector => c.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
const mouse = (type, point) => c.send('Input.dispatchMouseEvent', { type, ...point, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
    window.fixtureCard=id=>({id,language:'en',name:'Card '+id,localId:'1',image:null,setName:'Fixture',tcgplayerPrice:null});
    window.highDecodeStarts=0;window.holdHigh=true;window.heldHigh=[];
    const decode=HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode=function(){
      if(holdHigh && this.src.includes('/high.webp')) {
        highDecodeStarts++;
        return new Promise((resolve,reject)=>heldHigh.push(()=>decode.call(this).then(resolve,reject)));
      }
      return decode.call(this);
    };
  ` });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`document.querySelector('#grid')?.dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    const blob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup(Array.from({length:8},(_,i)=>({id:'en:audit-'+i,card:fixtureCard('audit-'+i),blob,starred:i===0,note:'Keep #show',createdAt:1})));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===8 && Array.from(document.querySelectorAll('#grid img')).every(img=>img.naturalWidth)`);
  await c.evaluate(`document.querySelector('#grid .card-tile').focus()`);
  assert.equal(await c.evaluate(`document.activeElement.tagName`), 'BUTTON');
  assert.equal(await c.evaluate(`document.activeElement.getAttribute('aria-label')`), 'Card audit-0 1, Saved card, Starred card');
  assert.deepEqual(await c.evaluate(`(() => {
    const s = getComputedStyle(document.activeElement);
    return [s.outlineStyle, s.outlineWidth, s.outlineOffset];
  })()`), ['solid', '2px', '2px']);
  await key('Enter');
  await c.wait(`history.state?.chaseViewer==='en:audit-0' && !document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'viewer-close');
  await key('Escape');
  await c.wait(`!history.state?.chaseViewer && document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.activeElement.dataset.id`), 'en:audit-0');
  await key(' ');
  await c.wait(`history.state?.chaseViewer==='en:audit-0'`);
  await c.evaluate(`history.back()`);
  await c.wait(`!history.state?.chaseViewer && document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.activeElement.dataset.id`), 'en:audit-0');
  console.log('PASS card names expose saved/starred status; keyboard activation, Close/Escape and Back retain tile focus with :focus-visible rings');

  const origin = await point('#grid .card-tile');
  const destination = await point('#grid .card-tile:nth-child(2)');
  destination.x += 32;
  await mouse('mousePressed', origin);
  await mouse('mouseMoved', { x: origin.x + 20, y: origin.y });
  await c.wait(`document.body.classList.contains('is-dragging')`);
  assert.deepEqual(await c.evaluate(`(()=>{
    const ghost=document.querySelector('.drag-ghost'),style=getComputedStyle(ghost);
    return {tag:ghost.tagName,hidden:ghost.getAttribute('aria-hidden'),inert:ghost.inert,tabIndex:ghost.tabIndex,
      border:style.borderWidth,padding:style.padding,opacity:style.opacity,
      backgroundMatches:style.backgroundColor===getComputedStyle(document.querySelector('#grid .card-tile:not(.is-dragging)')).backgroundColor};
  })()`), {tag:'DIV',hidden:'true',inert:true,tabIndex:-1,border:'0px',padding:'0px',opacity:'1',backgroundMatches:true});
  assert.equal(await c.evaluate(`(()=>{const g=document.querySelector('.drag-ghost');return Math.abs(g.offsetHeight/g.offsetWidth-825/600)<0.01})()`), true);
  await mouse('mouseMoved', destination);
  await frame();
  const order = await c.evaluate(`Array.from(document.querySelector('#grid').children,t=>t.dataset.id)`);
  assert.equal(order[1], 'en:audit-0', 'The gesture has moved its tile before metadata arrives');
  await c.evaluate(`(async()=>{await ChaseDB.updateCard({...fixtureCard('audit-0'),name:'Updated during drag'});window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`document.querySelector('#grid .card-tile[data-id="en:audit-0"] .card-label').textContent.includes('Updated during drag')`);
  assert.equal(await c.evaluate(`document.body.classList.contains('is-dragging')`), true);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelector('#grid').children,t=>t.dataset.id)`), order);
  await mouse('mouseReleased', destination);
  await c.wait(`!document.body.classList.contains('is-dragging')`);
  await c.wait(`ChaseDB.list().then(items=>items[1].id==='en:audit-0')`);
  console.log('PASS metadata updates preserve a moving card and the completed drop still commits its order');

  // Row 0 has 5 cards and Row 1 has 3 cards at 1280px; dropping Row 0's last card
  // into the empty space after Row 1's last card must stay at the end on release.
  const row0End = await point('#grid .card-tile:nth-child(5)');
  const partialRowEmpty = await c.evaluate(`(()=>{
    const last=document.querySelector('#grid .card-tile:nth-child(8)').getBoundingClientRect();
    const above=document.querySelector('#grid .card-tile:nth-child(4)').getBoundingClientRect();
    return {x:above.left+above.width/2,y:last.top+last.height/2};
  })()`);
  const draggedEndId = await c.evaluate(`document.querySelector('#grid .card-tile:nth-child(5)').dataset.id`);
  await mouse('mousePressed', row0End);
  await mouse('mouseMoved', { x: row0End.x, y: row0End.y + 20 });
  await c.wait(`document.body.classList.contains('is-dragging')`);
  await mouse('mouseMoved', partialRowEmpty);
  await frame();
  const ghostCenter = await c.evaluate(`(()=>{const r=document.querySelector('.drag-ghost').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  assert.ok(Math.abs(ghostCenter.x - partialRowEmpty.x) < 1 && Math.abs(ghostCenter.y - partialRowEmpty.y) < 1,
    'Drag ghost rotation must stay centered on the pointer near the right edge: ' + JSON.stringify({ ghostCenter, partialRowEmpty }));
  assert.equal(await c.evaluate(`document.querySelector('#grid .card-tile:last-child').dataset.id`), draggedEndId);
  await mouse('mouseReleased', partialRowEmpty);
  await c.wait(`!document.body.classList.contains('is-dragging')`);
  await c.wait(`ChaseDB.list().then(items=>items.at(-1).id===${JSON.stringify(draggedEndId)})`);
  console.log('PASS dropping a card into partial-row empty space keeps its new slot on release');

  // Desktop Chrome can flush a button-up mouseMoved before mouseReleased, causing
  // Blink to fire lostpointercapture on #grid before pointerup. Even when the
  // release crosses into the next slot, the drop must commit to the final slot.
  const desyncOrigin = await point('#grid .card-tile:nth-child(1)');
  const desyncMid = await point('#grid .card-tile:nth-child(2)');
  const desyncDest = await point('#grid .card-tile:nth-child(3)');
  const desyncId = await c.evaluate(`document.querySelector('#grid .card-tile:nth-child(1)').dataset.id`);
  await mouse('mousePressed', desyncOrigin);
  await mouse('mouseMoved', { x: desyncOrigin.x + 20, y: desyncOrigin.y });
  await c.wait(`document.body.classList.contains('is-dragging')`);
  await mouse('mouseMoved', desyncMid);
  await frame();
  assert.equal(await c.evaluate(`document.querySelector('#grid .card-tile:nth-child(2)').dataset.id`), desyncId);
  await c.evaluate(`(() => {
    window.desyncEvents = [];
    const grid = document.querySelector('#grid');
    grid.addEventListener('lostpointercapture', e => { if (e.target === grid) desyncEvents.push('lostpointercapture'); }, { capture: true, once: true });
    document.addEventListener('pointerup', () => desyncEvents.push('pointerup'), { capture: true, once: true });
  })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: desyncDest.x, y: desyncDest.y, button: 'none', buttons: 0, clickCount: 1 });
  await mouse('mouseReleased', desyncDest);
  await c.wait(`!document.body.classList.contains('is-dragging')`);
  assert.deepEqual(await c.evaluate(`desyncEvents`), ['lostpointercapture', 'pointerup']);
  assert.equal(await c.evaluate(`document.querySelector('#grid .card-tile:nth-child(3)').dataset.id`), desyncId);
  await c.wait(`ChaseDB.list().then(items=>items[2].id===${JSON.stringify(desyncId)})`);
  console.log('PASS premature lostpointercapture on desktop release still commits the final dropped slot');

  const nextOrigin = await point('#grid .card-tile');
  await mouse('mousePressed', nextOrigin);
  await mouse('mouseMoved', { x: nextOrigin.x + 20, y: nextOrigin.y });
  await c.wait(`document.body.classList.contains('is-dragging')`);
  await c.evaluate(`(async()=>{
    window.oldDraggedTile=document.querySelector('#grid .is-dragging');
    const records=await ChaseDB.list();
    const blob=await(await fetch('/assets/icon-512.png')).blob();
    await ChaseDB.restoreBackup(records.map(item=>({...item,blob,createdAt:2})));
    const channel=new BroadcastChannel('chase-changes');channel.postMessage('restored');channel.close();
  })()`);
  await c.wait(`!document.body.classList.contains('is-dragging') && Array.from(document.querySelectorAll('#grid img')).every(img=>img.naturalWidth===512)`);
  assert.equal(await c.evaluate(`oldDraggedTile.isConnected`), false, 'A replacement must not reattach the old drag snapshot');
  await mouse('mouseReleased', nextOrigin);
  console.log('PASS collection replacement cancels an active drag and replaces its tiles and artwork');

  await c.evaluate(`(async()=>{await ChaseDB.append(fixtureCard('imageless-1'));window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`document.querySelector('#grid .card-tile[data-id="en:imageless-1"] .card-label')?.hidden===false`);
  const missing = await point('#grid .card-tile[data-id="en:imageless-1"]');
  await mouse('mousePressed', missing);
  await mouse('mouseMoved', {x:missing.x+20,y:missing.y});
  await c.wait(`document.body.classList.contains('is-dragging')`);
  assert.equal(await c.evaluate(`(()=>{
    const g=document.querySelector('.drag-ghost'),label=g.querySelector('.card-label');
    const slot=document.querySelector('#grid .is-dragging'),source=slot.querySelector('.card-label');
    const ghostBorder=getComputedStyle(g,'::after');
    slot.classList.add('is-loading');
    const slotShimmer=getComputedStyle(slot,'::before').content;
    slot.classList.remove('is-loading');
    return !label.hidden && label.textContent==='Card imageless-1\\n1' && getComputedStyle(label).position==='absolute' &&
      getComputedStyle(label).display==='flex' && getComputedStyle(label).color===getComputedStyle(source).color &&
      getComputedStyle(source).display==='none' && slotShimmer==='none' &&
      getComputedStyle(slot).outlineStyle==='dashed' && getComputedStyle(slot,'::after').content==='none' &&
      ghostBorder.content!=='none' && ghostBorder.borderTopWidth==='1px' && ghostBorder.borderTopStyle==='solid' &&
      Math.abs(g.offsetHeight/g.offsetWidth-825/600)<0.01;
  })()`), true);
  await key('Escape');
  await mouse('mouseReleased', missing);
  await c.wait(`!document.querySelector('.drag-ghost')`);
  console.log('PASS artwork and imageless drag ghosts preserve card geometry and fallback labels without native controls');

  await c.send('Fetch.enable', { patterns: [{ urlPattern: 'https://assets.tcgdex.net/*' }] });
  c.on('Fetch.requestPaused', event => c.send('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: 200,
    responseHeaders: [{ name: 'Content-Type', value: 'image/png' }], body: png }));
  await c.evaluate(`
    Object.defineProperty(navigator,'onLine',{configurable:true,value:true});
    ChaseCards.detail=async card=>card;
    ChaseCards.search=async()=>[{id:'en:resize-1',card:{...fixtureCard('resize-1'),image:'https://assets.tcgdex.net/en/fixture/resize/1'}}];
    document.querySelector('#search').value='resize';
    document.querySelector('#search').dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('#search-form').requestSubmit();
  `);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1 && document.querySelector('#grid img').naturalWidth`);
  const resizeTile = await point('#grid .card-tile');
  await mouse('mousePressed', resizeTile);
  await mouse('mouseReleased', resizeTile);
  await c.wait(`highDecodeStarts===1`);
  for (const width of [1100, 1000, 900]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await frame();
  }
  assert.equal(await c.evaluate(`highDecodeStarts`), 1, 'Resizing preserves the in-flight artwork load');
  await c.evaluate(`holdHigh=false;heldHigh.splice(0).forEach(release=>release())`);
  await c.wait(`document.querySelector('#viewer-content').dataset.loading==='false' && document.querySelector('#viewer-image').src.endsWith('/high.webp')`);
  assert.equal(c.errors.length, 0, JSON.stringify(c.errors));
  console.log('PASS viewer resizes fit geometry without restarting a pending full-artwork decode');
} catch (error) {
  console.error('Interaction diagnostics:', c.errors, await c.evaluate(`({history:history.state,focus:{tag:document.activeElement?.tagName,id:document.activeElement?.id,card:document.activeElement?.dataset.id},viewerHidden:document.querySelector('#viewer')?.hidden})`));
  throw error;
} finally { await c.close(); }
