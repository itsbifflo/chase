import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const keys = ['s', 'a', 'r', 'n', 'i'];
const records = () => c.evaluate(`ChaseDB.list().then(items=>items.map(({id,starred,note,order,createdAt})=>({id,starred,note,order,createdAt})))`);
const press = async (key, options = {}) => {
  const code = key.length === 1 ? 'Key' + key.toUpperCase() : key;
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key,code,
    ...(key.length === 1 ? {text:key} : {}),...options});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp',key,code,modifiers:options.modifiers || 0});
};
const open = async id => {
  await c.click(`#grid .card-tile[data-id="en:${id}"]`);
  await c.wait(`history.state?.chaseViewer===${JSON.stringify('en:' + id)} && !document.querySelector('#card-action').disabled`);
};
const close = async () => {
  await press('Escape');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
const closeSheet = async () => {
  await press('Escape');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseInfo && !history.state?.chaseNote`);
};
const star = async (id, starred) => c.wait(`ChaseDB.list().then(items=>items.find(item=>item.id===${JSON.stringify('en:' + id)})?.starred===${starred}) && !document.querySelector('#star-card').disabled`);
const fixture = `
  delete Navigator.prototype.serviceWorker;
  localStorage.setItem('chase-pokemon-catalog:en',JSON.stringify({
    ids:{updatedAt:Date.now(),values:[1]},names:{updatedAt:Date.now(),values:[[1,'Bulbasaur']]}
  }));
  window.fixtureCard=id=>({id,language:'en',name:'Card '+id,localId:'1',image:null,setName:'Fixture',tcgplayerPrice:null});
  window.fixtureArtwork=fetch('/assets/icon-192.png').then(response=>response.blob());
  document.addEventListener('DOMContentLoaded',async()=>{
    await window.chaseTestDataReady;
    ChaseCards.detail=async card=>fixtureCard(card.id);
    ChaseCards.download=()=>fixtureArtwork;
    ChaseCards.imageURL=()=>'/assets/icon-192.png';
    ChaseCards.search=async()=>['A','B','C','D'].map(id=>({id:'en:'+id,card:fixtureCard(id)}));
  });
`;

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:fixture});
  await c.send('Network.setBlockedURLs', {urls:['https://*']});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`document.querySelector('#grid')?.dataset.loading==='false' && typeof ChaseDB!=='undefined'`);
  await c.evaluate(`(async()=>{
    const blob=await fixtureArtwork;
    await ChaseDB.restoreBackup(['A','B'].map((id,order)=>({id:'en:'+id,card:fixtureCard(id),blob,
      starred:id==='B',note:id==='A'?'Keep this note':'#trade',order,createdAt:1})));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  const original = await records();
  for (const key of keys) await press(key);
  assert.deepEqual(await records(), original);
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), true);
  await c.evaluate(`document.querySelector('#search').focus()`);
  for (const key of keys) await press(key);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'sarni');
  assert.deepEqual(await records(), original);
  await press('Escape');
  console.log('PASS viewer shortcuts stay inactive on the list and ordinary Search typing remains intact');

  await open('A');
  await press('s'); await star('A', true);
  await press('S', {modifiers:8}); await star('A', false);
  assert.deepEqual(await records(), original, 'Star toggling preserves order, notes and creation times');
  await press('a');
  assert.deepEqual(await records(), original, 'Add cannot remove an already-saved card');
  for (const options of [{ctrlKey:true},{metaKey:true},{altKey:true},{repeat:true},{isComposing:true},{keyCode:229}]) {
    for (const key of keys) {
      assert.equal(await c.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
        {key:${JSON.stringify(key)},bubbles:true,cancelable:true,...${JSON.stringify(options)}}))`), true);
    }
  }
  assert.deepEqual(await records(), original);
  assert.equal(await c.evaluate(`document.querySelector('#viewer-sheet-layer').hidden`), true);
  await c.evaluate(`{const event=new KeyboardEvent('keydown',{key:'r',bubbles:true,cancelable:true});event.preventDefault();document.activeElement.dispatchEvent(event);}`);
  assert.deepEqual(await records(), original);
  console.log('PASS S toggles stars in either case; Add, held keys, modifiers, composition and handled events preserve saved cards');

  await press('i');
  await c.wait(`history.state?.chaseInfo && !document.querySelector('#viewer-sheet-layer').hidden`);
  for (const key of [...keys,'ArrowRight']) await press(key);
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:A');
  assert.equal(await c.evaluate(`history.state.chaseInfo`), true);
  assert.deepEqual(await records(), original);
  assert.equal(await c.evaluate(`document.querySelector('#feedback').inert`), true, 'Card Info isolates #feedback as inert while open');
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#viewer-sheet-layer')).touchAction`), 'pan-y pinch-zoom', 'Card Info preserves native pinch zoom');
  await c.evaluate(`document.activeElement.blur()`);
  await press('Tab', { modifiers: 8 });
  assert.equal(await c.evaluate(`document.activeElement.id`), 'view-pricecharting', 'Shift+Tab with no focused control enters Card Info at its last enabled control');
  await closeSheet();
  assert.equal(await c.evaluate(`document.querySelector('#feedback').inert`), false, 'Closing Card Info restores #feedback interactivity');
  await press('n');
  await c.wait(`history.state?.chaseNote && document.activeElement.id==='card-note'`);
  await c.evaluate(`document.querySelector('#card-note').select()`);
  for (const key of keys) await press(key);
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), 'sarni');
  for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
    const allowed = await c.evaluate(`document.querySelector('#card-note').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...${JSON.stringify(options)} }))`);
    assert.equal(allowed, true, 'IME Escape stays unhandled inside Card Note');
  }
  assert.equal(await c.evaluate(`!document.querySelector('#card-note-sheet').hidden && document.querySelector('#card-note').value === 'sarni'`), true, 'IME Escape keeps Card Note open and preserves the draft');
  assert.deepEqual(await records(), original);
  await closeSheet();
  await press('n');
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), 'Keep this note');
  await closeSheet();
  assert.deepEqual(await records(), original);
  console.log('PASS Info owns shortcuts and arrows; Note accepts shortcut letters as text and Escape discards the draft');

  await c.evaluate(`document.querySelector('#restore-dialog').showModal()`);
  for (const key of keys) await press(key);
  assert.deepEqual(await records(), original);
  assert.equal(await c.evaluate(`document.querySelector('#viewer-sheet-layer').hidden`), true);
  await c.evaluate(`document.querySelector('#restore-dialog').close()`);
  for (const html of ['<input>','<textarea></textarea>','<select><option>One</option></select>','<div contenteditable="true"><span>Text</span></div>']) {
    await c.evaluate(`{const host=document.createElement('div');host.id='fixture-editor';host.innerHTML=${JSON.stringify(html)};document.querySelector('#viewer').append(host);host.firstElementChild.focus();}`);
    for (const key of keys) await press(key);
    assert.deepEqual(await records(), original);
    assert.equal(await c.evaluate(`document.querySelector('#viewer-sheet-layer').hidden`), true);
    await c.evaluate(`document.querySelector('#fixture-editor').remove()`);
  }
  for (const options of [{ altKey: true }, { metaKey: true }, { ctrlKey: true }]) {
    for (const arrow of ['ArrowLeft', 'ArrowRight']) {
      const allowed = await c.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(arrow)}, bubbles: true, cancelable: true, ...${JSON.stringify(options)} }))`);
      assert.equal(allowed, true, 'Viewer leaves modified arrow shortcuts for browser navigation');
    }
  }
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:A');
  await press('ArrowRight');
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:B');
  await press('ArrowLeft');
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:A');
  await c.evaluate(`document.querySelector('#viewer-next').focus()`);
  await press('Enter', { windowsVirtualKeyCode: 13, text: '\r' });
  await c.wait(`history.state.chaseViewer === 'en:B'`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'viewer-previous', 'Reaching the last card via Next moves focus to Previous');
  await press('Enter', { windowsVirtualKeyCode: 13, text: '\r' });
  await c.wait(`history.state.chaseViewer === 'en:A'`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'viewer-next', 'Reaching the first card via Previous moves focus to Next');
  await c.evaluate(`document.querySelector('#star-card').focus()`);
  await press('Enter', { windowsVirtualKeyCode: 13, text: '\r' });
  await star('A', true);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'star-card', 'Keyboard Star restores focus to #star-card after write');
  await press('Enter', { windowsVirtualKeyCode: 13, text: '\r' });
  await star('A', false);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'star-card', 'Repeated keyboard Star works without refocusing');
  await c.evaluate(`(() => {
    window.realToggleStar = ChaseDB.toggleStar;
    ChaseDB.toggleStar = id => new Promise(resolve => {
      window.finishSlowStar = () => window.realToggleStar(id).then(resolve);
    });
    document.querySelector('#star-card').focus();
  })()`);
  await press('Enter', { windowsVirtualKeyCode: 13, text: '\r' });
  await c.wait(`typeof window.finishSlowStar === 'function'`);
  await press('ArrowRight');
  await c.wait(`history.state.chaseViewer === 'en:B'`);
  await c.evaluate(`window.finishSlowStar(); ChaseDB.toggleStar = window.realToggleStar; delete window.realToggleStar; delete window.finishSlowStar;`);
  await c.wait(`ChaseDB.list().then(items => items.find(item => item.id === 'en:A')?.starred === true)`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'star-card', 'A finishing action from another card must not focus the new card button');
  await press('ArrowLeft');
  await c.wait(`history.state.chaseViewer === 'en:A'`);
  await press('s');
  await star('A', false);
  await c.evaluate(`document.querySelector('#card-action').focus()`);
  await press('Enter', { windowsVirtualKeyCode: 13, text: '\r' });
  await c.wait(`history.state.chaseViewer === 'en:B' && !document.querySelector('#card-action').disabled && !document.querySelector('#undo').hidden`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'card-action', 'Keyboard Remove keeps focus on #card-action');
  await press('Enter', { windowsVirtualKeyCode: 13, text: '\r', autoRepeat: true });
  assert.equal(await c.evaluate(`history.state.chaseViewer === 'en:B' && !document.querySelector('#viewer').hidden`), true,
    'Holding Enter on focused #card-action cannot delete the next card');
  await c.evaluate(`window.realUndoRemove = ChaseDB.undoRemove; ChaseDB.undoRemove = async () => { throw new Error('Retry'); }; document.querySelector('#undo').focus();`);
  await press('Enter', { windowsVirtualKeyCode: 13, text: '\r' });
  await c.wait(`document.querySelector('#toast-message').textContent === "Couldn't undo. Try again." && !document.querySelector('#undo').disabled`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'undo', 'Failed keyboard Undo restores focus to #undo for retry');
  await c.evaluate(`ChaseDB.undoRemove = window.realUndoRemove; delete window.realUndoRemove;`);
  await press('Enter', { windowsVirtualKeyCode: 13, text: '\r' });
  await c.wait(`history.state.chaseViewer === 'en:A' && document.querySelector('#undo').hidden`);
  await close();
  console.log('PASS native sheets and editable fields keep control of typing; existing viewer arrows and Escape still work');

  await c.evaluate(`document.querySelector('#search').value='fixture';document.querySelector('#search').dispatchEvent(new Event('input'))`);
  await c.click('#search-submit');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===4`);
  await open('C');
  for (const key of ['r','s','n']) await press(key);
  assert.deepEqual(await records(), original, 'Remove, Star and Note cannot act on an unsaved result');
  assert.equal(await c.evaluate(`document.querySelector('#viewer-sheet-layer').hidden`), true);
  assert.equal(await c.evaluate(`document.querySelector('#card-action').getAttribute('aria-keyshortcuts')`), 'A');
  await c.evaluate(`{
    const append=ChaseDB.append;
    window.fixtureAppends=0;
    ChaseDB.append=(...args)=>{fixtureAppends++;return new Promise(resolve=>{
      window.finishAdd=()=>{ChaseDB.append=append;resolve(append(...args));};
    });};
  }`);
  await press('a');
  await c.wait(`fixtureAppends===1 && document.querySelector('#card-action').disabled`);
  for (const key of keys.filter(key=>key!=='i')) await press(key);
  assert.equal(await c.evaluate(`fixtureAppends`), 1);
  assert.deepEqual(await records(), original);
  await c.evaluate(`finishAdd()`);
  await c.wait(`ChaseDB.list().then(items=>items.length===3) && !document.querySelector('#card-action').disabled`);
  await press('a');
  assert.equal((await records()).length, 3);
  assert.equal(await c.evaluate(`document.querySelector('#card-action').getAttribute('aria-keyshortcuts')`), 'R');
  await press('n');
  for (const key of keys) await press(key);
  await c.send('Input.insertText', {text:' #trade'});
  await press('Enter', {windowsVirtualKeyCode:13,text:'\r'});
  await c.wait(`!history.state?.chaseNote && !document.querySelector('#card-note-toggle').disabled`);
  assert.equal((await records()).find(item=>item.id==='en:C').note, 'sarni #trade');
  const beforeRemove = await records();
  await press('r');
  await c.wait(`ChaseDB.list().then(items=>items.length===2) && !document.querySelector('#card-action').disabled`);
  await press('r');
  assert.equal((await records()).length, 2, 'Remove cannot add an unsaved search result');
  await c.click('#undo');
  await c.wait(`ChaseDB.list().then(items=>items.length===3)`);
  assert.deepEqual(await records(), beforeRemove, 'Undo preserves the removed card, note and position');
  await close();
  await press('Escape');
  await c.wait(`!history.state?.chaseSearch`);
  console.log('PASS A adds once, busy controls block edits, N saves through Enter, R only removes, and existing Undo restores notes and order');

  await c.click('#starred-filter');
  await open('B');
  await press('s');
  await star('B', false);
  assert.equal(await c.evaluate(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:B' && document.querySelector('#undo').hidden`), true);
  await press('s');
  await star('B', true);
  await close();
  await c.selectList('trade');
  await open('C');
  const tagged = await records();
  await press('r');
  await c.wait(`history.state?.chaseViewer==='en:B' && !document.querySelector('#card-action').disabled`);
  await press('r', {autoRepeat:true});
  assert.equal((await records()).some(item=>item.id==='en:B'), true, 'Holding Remove cannot delete the next visible card');
  await c.click('#undo');
  await c.wait(`ChaseDB.list().then(items=>items.length===3) && history.state?.chaseViewer==='en:C'`);
  assert.deepEqual(await records(), tagged);
  await close();
  await c.selectList();
  console.log('PASS unstar in Starred stays on card without Undo; removing from a tagged list ignores repeats and Undo returns to the restored card');

  await c.evaluate(`location.href=ChaseShare.createSnapshot(location.origin,['A','D']).url`);
  await c.wait(`document.body.classList.contains('is-shared') && document.querySelectorAll('#grid .card-tile').length===2 && document.querySelector('#grid .card-tile[data-id="en:D"] img')?.alt==='Card D 1'`);
  await open('D');
  await press('a');
  await c.wait(`ChaseDB.list().then(items=>items.some(item=>item.id==='en:D')) && !document.querySelector('#star-card').disabled`);
  await press('s'); await star('D', true);
  await press('n');
  await c.send('Input.insertText', {text:'Shared card note'});
  await press('Enter', {windowsVirtualKeyCode:13,text:'\r'});
  await c.wait(`!history.state?.chaseNote && !document.querySelector('#card-note-toggle').disabled`);
  const shared = await records();
  await press('r');
  await c.wait(`ChaseDB.list().then(items=>!items.some(item=>item.id==='en:D')) && !document.querySelector('#card-action').disabled`);
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:D');
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'),tile=>tile.dataset.id)`), ['en:A','en:D']);
  await c.click('#undo');
  await c.wait(`ChaseDB.list().then(items=>items.length===4)`);
  assert.deepEqual(await records(), shared);
  await close();
  await c.click('#shared-home');
  await c.wait(`!document.body.classList.contains('is-shared')`);
  console.log('PASS shared-card shortcuts edit only the saved chase and preserve the shared list through removal and Undo');

  await c.evaluate(`(async()=>{
    ChaseCards.download=()=>new Promise(resolve=>{window.finishImport=()=>resolve(fixtureArtwork);});
    const backup=await ChaseBackup.create([{card:fixtureCard('import-E'),starred:false,note:'Initial note'}]);
    const input=document.querySelector('#backup-file');
    Object.defineProperty(input,'files',{configurable:true,value:[new File([backup],'fixture.txt',{type:'text/plain'})]});
    input.dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1 && !!window.finishImport`);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await press('s');
  await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='true' && !document.querySelector('#card-note-toggle').disabled`);
  await press('n');
  await c.wait(`history.state?.chaseNote`);
  await c.evaluate(`document.querySelector('#card-note').select()`);
  await c.send('Input.insertText', {text:'Edited note'});
  await press('Enter', {windowsVirtualKeyCode:13,text:'\r'});
  await c.wait(`!history.state?.chaseNote`);
  await press('a');
  await press('r');
  await c.wait(`document.querySelector('#viewer').hidden`);
  await c.click('#undo');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1`);
  await c.evaluate(`finishImport()`);
  await c.wait(`document.querySelector('#job-status').hidden && ChaseDB.list().then(items=>items.length===1 && items[0].hasImage)`);
  const restored = await records();
  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, 'en:import-E');
  assert.equal(restored[0].starred, true);
  assert.equal(restored[0].note, 'Edited note');
  console.log('PASS viewer shortcuts support stars, notes, removal and Undo during live restore hydration');
  assert.deepEqual(c.errors, []);
} finally {
  await c.close();
}
