import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const screenshot = async suffix => {
  if (!process.argv[4]) return;
  await c.evaluate(`document.fonts.ready`);
  const { data } = await c.send('Page.captureScreenshot', {format:'png'});
  await writeFile(process.argv[4]+suffix+'.png', Buffer.from(data,'base64'));
};
const note = () => c.evaluate(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:A')?.note)`);
const fill = text => c.evaluate(`document.querySelector('#card-note').value=${JSON.stringify(text)};document.querySelector('#card-note').dispatchEvent(new Event('input',{bubbles:true}));`);
const edit = async () => {
  if (await c.evaluate(`document.querySelector('#card-note-form').hidden`)) await c.click('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-form').hidden && history.state?.chaseNote`);
  await c.wait(`document.querySelector('#card-note-sheet').getAnimations().every(animation=>animation.playState==='finished')`);
};
const save = async () => { await c.click('#card-note-save'); await c.wait(`document.querySelector('#card-note-form').hidden && !history.state?.chaseNote && !document.querySelector('#card-note-toggle').disabled`); };
const closeNote = async () => {
  if (!await c.evaluate(`document.querySelector('#viewer-sheet-layer').hidden`)) await c.click('#card-note-close');
  await c.wait(`!history.state?.chaseNote && document.querySelector('#viewer-sheet-layer').hidden`);
};
const readNote = async () => { await edit(); return c.evaluate(`document.querySelector('#card-note').value`); };
const closeViewer = async () => { await c.click('#viewer-close'); await c.wait(`!history.state?.chaseViewer && document.querySelector('#viewer').hidden`); };
const press = async (key, code = key, options = {}) => {
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key,code,...options});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp',key,code,modifiers:options.modifiers || 0});
};
const enter = shift => press('Enter','Enter',{windowsVirtualKeyCode:13,modifiers:shift?8:0,text:'\r',unmodifiedText:'\r'});
const focusNote = () => c.evaluate(`(()=>{const field=document.querySelector('#card-note');field.focus();field.setSelectionRange(field.value.length,field.value.length);})()`);
const mouse = (type, x, y) => c.send('Input.dispatchMouseEvent', {type,x,y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
const rect = selector => c.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};})()`);
const dragOutside = async selector => {
  const r = await rect(selector);
  await mouse('mousePressed', r.x+80, r.y+18);
  await mouse('mouseMoved', r.x+r.width/2, r.y+18);
  await mouse('mouseMoved', 5, 5);
  await mouse('mouseReleased', 5, 5);
};
const fixture = `
  window.fixtureDocument=crypto.randomUUID();
  delete Navigator.prototype.serviceWorker;
  window.fixtureKeyboardHeight=0;
  window.fixtureKeyboardTop=0;
  Object.defineProperty(visualViewport,'height',{configurable:true,get:()=>fixtureKeyboardHeight||innerHeight});
  Object.defineProperty(visualViewport,'offsetTop',{configurable:true,get:()=>fixtureKeyboardTop});
  window.fixtureCard=id=>({id,language:'en',name:'Card '+id,localId:'1',image:null,setName:'Fixture',setId:'fixture',artist:'Fixture artist',tcgplayerPrice:null});
  window.fixtureArtwork=fetch('/assets/icon-192.png').then(response=>response.blob());
  document.addEventListener('DOMContentLoaded',async()=>{
    await window.chaseTestDataReady;
    ChaseCards.detail=async card=>fixtureCard(card.id);
    ChaseCards.download=()=>fixtureArtwork;
    ChaseCards.search=async()=>['A','unsaved-B'].map(id=>({id:'en:'+id,card:fixtureCard(id)}));
  });
`;

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:fixture});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`document.querySelector('#grid')?.dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    window.fixtureBlob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup(['A','C'].map((id,order)=>({id:'en:'+id,card:fixtureCard(id),blob:fixtureBlob,starred:false,note:'',order,createdAt:1})));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  await c.click('#grid .card-tile');
  await c.evaluate(`document.fonts.ready`);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#card-note-toggle .icon')).fontVariationSettings`), '"FILL" 0');
  await c.click('#card-info-toggle');
  assert.equal(await c.evaluate(`document.querySelector('#view-note')`), null, 'Info no longer includes Note');
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#card-info-toggle'),'::after').content`), 'none', 'Info has no note dot');
  await c.click('#card-info-close'); await c.wait(`!history.state?.chaseInfo`);
  assert.equal(await readNote(), '');
  await edit();
  assert.deepEqual(await c.evaluate(`({title:document.querySelector('#card-note-title').textContent,infoHidden:document.querySelector('#card-info-sheet').hidden,rows:document.querySelector('#card-note').rows,limit:document.querySelector('#card-note').maxLength,saveDisabled:document.querySelector('#card-note-save').disabled})`),
    {title:'Card Note',infoHidden:true,rows:5,limit:500,saveDisabled:true});
  const text = 'Target €40\nNear mint only\nSeller: Anna <img src=x onerror=alert(1)>';
  await fill(text); await save();
  assert.equal(await note(), text);
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), false, 'Save returns to the viewer');
  assert.equal(await readNote(), text);
  assert.equal(await c.evaluate(`document.querySelector('#card-note-sheet img')`), null);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#card-note-toggle .icon')).fontVariationSettings`), '"FILL" 1');
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#card-info-toggle'),'::after').content`), 'none');
  await closeNote();
  assert.equal(await c.evaluate(`document.activeElement.id`), 'card-note-toggle');
  await screenshot('-viewer');
  await edit(); await fill('Discard on Back');
  await c.evaluate(`history.back()`); await c.wait(`!history.state?.chaseNote`);
  await c.evaluate(`history.forward()`); await c.wait(`history.state?.chaseNote && !document.querySelector('#card-note-form').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), text, 'Forward reopens the saved note without the discarded draft');
  await closeNote();
  await edit(); await fill('Unsaved draft');
  await c.evaluate(`(async()=>{await ChaseDB.updateCard({...fixtureCard('A'),name:'Refreshed card'});window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`ChaseDB.list().then(items=>items[0].card.name==='Refreshed card')`);
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), 'Unsaved draft');
  assert.equal(await c.evaluate(`document.querySelector('#card-note-title').textContent`), 'Card Note');
  await c.click('#card-note-cancel');
  await c.wait(`!history.state?.chaseNote`);
  assert.equal(await note(), text);
  assert.equal(await c.evaluate(`document.querySelector('#card-note-form').hidden && document.querySelector('#viewer-sheet-layer').hidden`), true);
  console.log('PASS direct Card Note sheet, saved icon fill, no Info dot, plain-text editing, Cancel and draft preservation during refresh');

  await edit(); await focusNote(); await enter(false);
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), text);
  assert.equal(await c.evaluate(`document.querySelector('#card-note-form').hidden`), false);
  await fill('Keyboard note'); await focusNote(); await enter(true);
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), 'Keyboard note\n');
  assert.equal(await note(), text);
  await c.send('Input.insertText', {text:'Second line'});
  for (const options of [{isComposing:true},{keyCode:229},{repeat:true}]) {
    const allowed = await c.evaluate(`document.querySelector('#card-note').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,...${JSON.stringify(options)}}))`);
    assert.equal(allowed, !options.repeat);
    assert.equal(await note(), text);
    assert.equal(await c.evaluate(`document.querySelector('#card-note-form').hidden`), false);
  }
  await enter(false);
  await c.wait(`document.querySelector('#card-note-form').hidden && !history.state?.chaseNote && !document.querySelector('#card-note-toggle').disabled`);
  assert.equal(await note(), 'Keyboard note\nSecond line');

  const desktop = await c.evaluate(`({agent:navigator.userAgent,touches:navigator.maxTouchPoints})`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  for (const agent of ['Mozilla/5.0 (Linux; Android 15)','Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)','Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)','Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)']) {
    await c.evaluate(`Object.defineProperty(navigator,'userAgent',{configurable:true,value:${JSON.stringify(agent)}});Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,value:5});`);
    await edit(); await fill('Mobile note'); await focusNote(); await enter(false);
    assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), 'Mobile note\n');
    assert.equal(await c.evaluate(`document.querySelector('#card-note-form').hidden`), false);
    assert.equal(await note(), 'Keyboard note\nSecond line');
    await enter(true);
    assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), 'Mobile note\n\n');
    await c.click('#card-note-cancel');
    await c.wait(`!history.state?.chaseNote`);
  }
  await c.evaluate(`Object.defineProperty(navigator,'userAgent',{configurable:true,value:'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'});Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,value:5});`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await edit(); await fill(text); await focusNote(); await enter(false);
  await c.wait(`document.querySelector('#card-note-form').hidden && !history.state?.chaseNote && !document.querySelector('#card-note-toggle').disabled`);
  assert.equal(await note(), text, 'Touch-capable desktop still saves with Enter');
  await c.evaluate(`Object.defineProperty(navigator,'userAgent',{configurable:true,value:${JSON.stringify(desktop.agent)}});Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,value:${desktop.touches}});`);
  console.log('PASS desktop Enter saves, Shift+Enter adds a newline, composition and held Enter do not save, and mobile Enter stays a newline including iPad desktop mode');

  for (const dismiss of ['close','escape','back','backdrop']) {
    await edit(); await fill('Discard this draft');
    if (dismiss==='close') await closeNote();
    else if (dismiss==='escape') await press('Escape');
    else if (dismiss==='back') await c.evaluate(`history.back()`);
    else { await mouse('mousePressed',5,5); await mouse('mouseReleased',5,5); }
    await c.wait(`!history.state?.chaseNote && document.querySelector('#viewer-sheet-layer').hidden`);
    assert.equal(await note(), text);
    await edit();
  }
  await edit(); await dragOutside('#card-note');
  assert.equal(await c.evaluate(`!document.querySelector('#viewer-sheet-layer').hidden && !document.querySelector('#card-note-form').hidden`), true);
  assert.equal(await c.evaluate(`document.querySelector('#card-note').selectionEnd>document.querySelector('#card-note').selectionStart`), true);
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), text);
  // Drag out from the backdrop and back to the starting point so movement distinguishes it from a click.
  await mouse('mousePressed',5,5); await mouse('mouseMoved',100,5); await mouse('mouseMoved',5,5); await mouse('mouseReleased',5,5);
  assert.equal(await c.evaluate(`!document.querySelector('#viewer-sheet-layer').hidden`), true);
  assert.deepEqual(await c.evaluate(`({
    tag: document.querySelector('#viewer-sheet-dismiss').tagName,
    hidden: document.querySelector('#viewer-sheet-dismiss').getAttribute('aria-hidden'),
    focused: document.activeElement?.id === 'viewer-sheet-dismiss'
  })`), { tag: 'DIV', hidden: 'true', focused: false });
  console.log('PASS every dismissal discards drafts; mouse selection ending outside the field/sheet and backdrop drags keep the sheet open');

  await edit(); await fill('');
  await c.evaluate(`document.querySelector('#card-note').focus()`);
  await c.send('Input.insertText', {text:'x'.repeat(501)});
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value.length`), 500);
  await save();
  assert.equal(await note(), 'x'.repeat(500));
  await edit();
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#viewer-sheet-dismiss')).cursor`), 'default');
  assert.equal(await c.evaluate(`document.querySelector('#card-note-save').disabled`), true);
  await fill('Retry this note');
  await c.evaluate(`window.originalSetNote=ChaseDB.setNote;ChaseDB.setNote=()=>new Promise((_,reject)=>{window.rejectNoteSave=()=>reject(new Error('Fixture storage failure'));});`);
  await c.click('#card-note-save');
  await c.wait(`typeof window.rejectNoteSave==='function'`);
  assert.deepEqual(await c.evaluate(`(() => {
    const close = document.querySelector('#card-note-close');
    const noteField = document.querySelector('#card-note-field');
    const noteInput = document.querySelector('#card-note');
    return {
      closeDisabled: close.disabled,
      closeOpacity: getComputedStyle(close).opacity,
      closeCursor: getComputedStyle(close).cursor,
      cancelDisabled: document.querySelector('#card-note-cancel').disabled,
      saveDisabled: document.querySelector('#card-note-save').disabled,
      inputDisabled: noteInput.disabled,
      inputCursor: getComputedStyle(noteInput).cursor,
      fieldOpacity: getComputedStyle(noteField).opacity
    };
  })()`), {
    closeDisabled: true,
    closeOpacity: '0.5',
    closeCursor: 'default',
    cancelDisabled: true,
    saveDisabled: true,
    inputDisabled: true,
    inputCursor: 'default',
    fieldOpacity: '0.5'
  });
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await c.evaluate(`document.querySelector('#card-note-sheet').hidden`), false, 'Escape and Tab cannot dismiss or break a saving note sheet');
  await c.evaluate(`window.rejectNoteSave(); delete window.rejectNoteSave;`);
  await c.wait(`!document.querySelector('#card-note-error').hidden && !document.querySelector('#card-note-save').disabled && !document.querySelector('#card-note-close').disabled`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'card-note', 'Failed note save restores focus to the note field');
  assert.equal(await c.evaluate(`document.querySelector('#card-note-error').textContent`), "Couldn't save note. Try again.");
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), 'Retry this note');
  assert.equal(await note(), 'x'.repeat(500));
  await c.click('#card-note-save');
  await c.wait(`typeof window.rejectNoteSave==='function'`);
  await c.evaluate(`history.back()`);
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden`);
  await c.evaluate(`window.rejectNoteSave(); delete window.rejectNoteSave;`);
  await c.wait(`!document.querySelector('#toast').hidden && document.querySelector('#toast').dataset.tone==='error'`);
  assert.equal(await c.evaluate(`document.querySelector('#toast-message').textContent`), "Couldn't save changes.");
  await c.evaluate(`ChaseDB.setNote=originalSetNote;`);
  await edit(); await fill('Retry this note'); await save();
  await edit(); await fill(' \n\t'); await save();
  assert.equal(await note(), '');
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#card-note-toggle .icon')).fontVariationSettings`), '"FILL" 0');
  await edit(); await fill(text); await save(); await closeNote();
  await c.click('#card-action');
  await c.wait(`ChaseDB.list().then(items=>!items.some(item=>item.id==='en:A'))`);
  await c.click('#undo'); await c.wait(`ChaseDB.list().then(items=>items.some(item=>item.id==='en:A'))`);
  assert.equal(await note(), text);
  await closeViewer();
  console.log('PASS native 500-character input limit, unchanged Save, failed-save retry, clear-to-delete and removal Undo');

  const storage = await c.evaluate(`(async()=>{
    await ChaseDB.toggleStar('en:A');await ChaseDB.toggleStar('en:A');
    await ChaseDB.updateCard(fixtureCard('A'));await ChaseDB.reorder('en:C','en:A');
    await ChaseDB.append(fixtureCard('image-E'));const imageRecord=(await ChaseDB.list()).find(item=>item.id==='en:image-E');
    await ChaseDB.setNote(imageRecord.id,'Keep during artwork write',imageRecord.createdAt);
    await ChaseDB.saveImage(imageRecord.id,fixtureBlob,imageRecord.createdAt);
    const before=await ChaseDB.list();let rejected=0;
    for(const note of [null,123,'x'.repeat(501)]){
      try{await ChaseDB.setNote('en:A',note,1);}catch{rejected++;}
      try{await ChaseDB.restoreBackup([{...before[0],blob:fixtureBlob,note}]);}catch{rejected++;}
    }
    try{await ChaseDB.setNote('en:A','Wrong record',2);}catch{rejected++;}
    return {rejected,before,after:await ChaseDB.list(),backup:JSON.parse(await(await ChaseBackup.create(await ChaseDB.list())).text())};
  })()`);
  assert.equal(storage.rejected, 7);
  assert.deepEqual(storage.after, storage.before);
  assert.equal(storage.after.find(item=>item.id==='en:A').note, text);
  assert.equal(storage.after.find(item=>item.id==='en:image-E').note, 'Keep during artwork write');
  assert.equal(storage.backup.cards.find(item=>item.id==='A').note, text);
  console.log('PASS note preservation through stars, metadata, order and artwork writes; atomic validation and note backups');

  await c.evaluate(`document.querySelector('#search').value='fixture';document.querySelector('#search').dispatchEvent(new Event('input'));`);
  await c.click('#search-submit'); await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  await c.click('#grid .card-tile'); await edit();
  assert.equal(await readNote(), text);
  await closeNote(); await closeViewer(); await c.click('#search-clear');
  await c.wait(`document.querySelector('#search').value===''`);
  const sharedURL = await c.evaluate(`ChaseShare.createSnapshot(location.origin,['C','new-D','A']).url`);
  await c.send('Page.navigate', {url:sharedURL});
  await c.wait(`document.body.classList.contains('is-shared') && document.querySelectorAll('#grid .card-tile').length===3`);
  await c.click('#grid .card-tile[data-id="en:A"]'); await edit();
  assert.equal(await readNote(), text);
  await edit(); await fill('Own note edited from shared list'); await save(); await closeNote();
  await c.click('#star-card');
  await c.wait(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:A').starred)`);
  assert.equal(await c.evaluate(`(document.querySelector('#star-card').getAttribute('aria-pressed')==='true')`), true);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'),el=>el.dataset.id)`), ['en:C','en:new-D','en:A']);
  assert.equal(new URL(await c.evaluate(`location.href`)).hash, new URL(sharedURL).hash);
  assert.equal(await c.evaluate(`(async()=>{const db=await new Promise(resolve=>{const r=indexedDB.open('chase-shared-cache');r.onsuccess=()=>resolve(r.result);});const tx=db.transaction('entries');const r=tx.objectStore('entries').getAll();await new Promise(resolve=>tx.oncomplete=resolve);db.close();return r.result.some(entry=>entry.value?.note!==undefined);})()`), false);
  await closeViewer(); await c.click('#grid .card-tile:nth-child(2)');
  assert.equal(await c.evaluate(`document.querySelector('#card-note-toggle').hidden && document.querySelector('#star-card').hidden`), true);
  await closeNote(); await c.click('#card-action');
  await c.wait(`!document.querySelector('#star-card').hidden && !document.querySelector('#star-card').disabled`);
  assert.equal(await c.evaluate(`document.querySelector('#card-note-toggle').hidden`), false);
  await closeNote(); await closeViewer();
  console.log('PASS own notes from search and shared cards, local shared-view stars, unchanged shared snapshots and private shared cache');

  await c.click('#grid .card-tile[data-id="en:A"]'); await edit();
  for (const [width,height] of [[320,568],[390,844],[844,390]]) {
    await c.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
    await c.wait(`innerWidth===${width} && document.querySelector('#card-note-sheet').style.getPropertyValue('--viewer-sheet-viewport-height')==='${height}px'`);
    assert.equal(await c.evaluate(`(()=>{const r=document.querySelector('#card-note-sheet').getBoundingClientRect();return r.left>=19 && r.right<=innerWidth-19 && r.top>=19 && r.bottom<=innerHeight-19 && document.documentElement.scrollWidth<=innerWidth;})()`), true);
  }
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  await c.wait(`document.querySelector('#card-note-sheet').style.getPropertyValue('--viewer-sheet-viewport-height')==='844px'`);
  assert.equal(await c.evaluate(`(() => {
    const noteTouch = getComputedStyle(document.querySelector('#viewer-sheet-layer')).touchAction;
    const viewerTouch = getComputedStyle(document.querySelector('#viewer')).touchAction;
    return noteTouch === 'manipulation' && viewerTouch === 'manipulation';
  })()`), true, 'Card Note preserves native pinch zoom alongside horizontal and vertical panning');
  // Simulate visualViewport shrink from pinch zoom without a keyboard, then with a simulated keyboard while zoomed.
  await c.evaluate(`(() => {
    Object.defineProperty(visualViewport, 'scale', { configurable: true, get: () => 2 });
    fixtureKeyboardHeight = 422;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.deepEqual(await c.evaluate(`({
    height: document.querySelector('#card-note-sheet').style.getPropertyValue('--viewer-sheet-viewport-height'),
    offset: document.querySelector('#card-note-sheet').style.getPropertyValue('--viewer-sheet-keyboard-offset')
  })`), { height: '844px', offset: '0px' }, 'Pinch zoom without a keyboard does not shift Card Note');
  await c.evaluate(`(() => {
    fixtureKeyboardHeight = 210;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.deepEqual(await c.evaluate(`({
    height: document.querySelector('#card-note-sheet').style.getPropertyValue('--viewer-sheet-viewport-height'),
    offset: document.querySelector('#card-note-sheet').style.getPropertyValue('--viewer-sheet-keyboard-offset')
  })`), { height: '420px', offset: '424px' }, 'Pinch zoom with an open keyboard still lifts Card Note above the keyboard');
  await c.evaluate(`(() => {
    delete visualViewport.scale;
    fixtureKeyboardHeight = 0;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  await screenshot('-editor');
  const noteHintState = () => c.evaluate(`(() => {
    const field = document.querySelector('#card-note-field');
    const input = document.querySelector('#card-note');
    const hint = document.querySelector('#card-note-hint');
    const fieldStyle = getComputedStyle(field);
    const inputStyle = getComputedStyle(input);
    const hintStyle = getComputedStyle(hint);
    const placeholderStyle = getComputedStyle(input, '::placeholder');
    const inputRect = input.getBoundingClientRect();
    const hintRect = hint.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(hint);
    const lineRects = [];
    if (hintStyle.display !== 'none') {
      for (const rect of range.getClientRects()) {
        const line = lineRects.find(entry => Math.abs(entry.top - rect.top) < 2);
        if (line) {
          line.left = Math.min(line.left, rect.left);
          line.right = Math.max(line.right, rect.right);
          line.top = Math.min(line.top, rect.top);
          line.bottom = Math.max(line.bottom, rect.bottom);
          line.x = line.left;
          line.y = line.top;
          line.width = line.right - line.left;
          line.height = line.bottom - line.top;
        } else lineRects.push(rect.toJSON());
      }
    }
    const padLeft = parseFloat(inputStyle.paddingLeft);
    const padRight = parseFloat(inputStyle.paddingRight);
    const padTop = parseFloat(inputStyle.paddingTop);
    const padBottom = parseFloat(inputStyle.paddingBottom);
    const visible = hintStyle.display !== 'none' && hintStyle.visibility === 'visible';
    const hitTarget = visible ? document.elementFromPoint(hintRect.left + padLeft + 8, hintRect.top + padTop + 8)?.id : null;
    const fitsPaddingBox = lineRects.length > 0 &&
      lineRects[0].top >= inputRect.top + padTop - 0.5 &&
      lineRects[lineRects.length - 1].bottom <= inputRect.bottom - padBottom + 0.5 &&
      lineRects.every(rect => rect.left >= inputRect.left + padLeft - 0.5 && rect.right <= inputRect.right - padRight + 0.5);
    return {
      value: input.value,
      sameCopy: hint.textContent === input.placeholder,
      ariaHidden: hint.getAttribute('aria-hidden'),
      display: hintStyle.display,
      visibility: hintStyle.visibility,
      fieldHeight: field.getBoundingClientRect().height,
      fieldBg: fieldStyle.backgroundColor.match(/\\d+/g).slice(0, 3).map(Number),
      lineRects,
      fitsPaddingBox,
      aligned:
        Math.abs(hintRect.left - inputRect.left) < 0.5 &&
        Math.abs(hintRect.right - inputRect.right) < 0.5 &&
        Math.abs(hintRect.top - inputRect.top) < 0.5 &&
        Math.abs(hintRect.bottom - inputRect.bottom) < 0.5 &&
        ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'].every(property => hintStyle[property] === inputStyle[property]),
      sameTypography: ['fontFamily', 'fontSize', 'lineHeight', 'whiteSpace'].every(property => hintStyle[property] === inputStyle[property]),
      nativeHidden: placeholderStyle.opacity === '0' && placeholderStyle.color === 'rgba(0, 0, 0, 0)',
      nativeOpacity: placeholderStyle.opacity,
      hitTarget,
      focusRing: fieldStyle.outlineStyle === 'solid' && fieldStyle.outlineWidth === '2px' && fieldStyle.outlineOffset === '-2px'
    };
  })()`);
  const savedHintState = await noteHintState();
  assert.equal(savedHintState.sameCopy, true, 'Visual note hint matches native placeholder copy');
  assert.equal(savedHintState.ariaHidden, 'true', 'Visual note hint is hidden from assistive technology');
  assert.equal(savedHintState.visibility, 'hidden', 'Visual note hint stays hidden when a saved note is loaded');
  assert.equal(savedHintState.nativeHidden, true, 'Native placeholder stays visually hidden to avoid double rendering');
  await fill('a'); await focusNote();
  await press('Backspace', 'Backspace', { windowsVirtualKeyCode: 8 });
  const clearedHintState = await noteHintState();
  assert.equal(clearedHintState.value, '');
  assert.equal(clearedHintState.visibility, 'visible', 'Deleting the last character immediately reveals the wrapped hint');
  assert.ok(clearedHintState.lineRects.length >= 2, 'Wrapped note hint spans multiple lines on a phone viewport');
  assert.equal(clearedHintState.fitsPaddingBox, true, 'Every wrapped line fits inside the textarea padding box');
  assert.equal(clearedHintState.aligned, true, 'Wrapped note hint aligns with the textarea box and padding');
  assert.equal(clearedHintState.sameTypography, true, 'Wrapped note hint matches textarea typography and whitespace wrapping');
  assert.equal(clearedHintState.hitTarget, 'card-note', 'Pointer hits pass through the hint to the textarea');
  assert.equal(clearedHintState.focusRing, true, 'Clearing the note preserves the inset focus ring');
  await c.evaluate(`document.fonts.ready`);
  const { data: clearedShot } = await c.send('Page.captureScreenshot', { format: 'png' });
  const paintedLines = await c.evaluate(`(async () => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(clearedShot)}), character => character.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d');
    context.drawImage(image, 0, 0); image.close();
    const bg = ${JSON.stringify(clearedHintState.fieldBg)};
    return ${JSON.stringify(clearedHintState.lineRects)}.map((rect, index) => {
      const startX = Math.round(rect.x + (index === 0 ? 4 : 0));
      const width = Math.max(1, Math.round(rect.width - (index === 0 ? 4 : 0)));
      const pixels = context.getImageData(startX, Math.round(rect.y), width, Math.max(1, Math.round(rect.height))).data;
      let painted = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (Math.abs(pixels[i] - bg[0]) > 20 || Math.abs(pixels[i + 1] - bg[1]) > 20 || Math.abs(pixels[i + 2] - bg[2]) > 20) painted++;
      }
      return painted;
    });
  })()`);
  assert.ok(paintedLines.every(count => count > 20), 'Every wrapped hint line paints visible text pixels after deleting the last character: ' + JSON.stringify(paintedLines));
  await c.send('Input.insertText', { text: ' ' });
  assert.equal((await noteHintState()).visibility, 'hidden', 'Whitespace-only drafts still hide the note hint');
  await press('Backspace', 'Backspace', { windowsVirtualKeyCode: 8 });
  assert.equal((await noteHintState()).visibility, 'visible', 'Deleting the space restores the note hint');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 280, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.evaluate(`document.documentElement.style.fontSize = '32px'`);
  const enlargedEmpty = await noteHintState();
  assert.ok(enlargedEmpty.lineRects.length > 5, 'Enlarged narrow text wraps past five rows');
  assert.equal(enlargedEmpty.fitsPaddingBox, true, 'Grid sizing expands the field instead of clipping wrapped hint lines');
  await fill('a');
  assert.equal((await noteHintState()).fieldHeight, enlargedEmpty.fieldHeight, 'Typing preserves the enlarged field height without layout shift');
  await c.evaluate(`document.documentElement.style.removeProperty('font-size')`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.wait(`innerWidth === 390 && document.querySelector('#card-note-sheet').style.getPropertyValue('--viewer-sheet-viewport-height') === '844px'`);
  await fill('');
  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
  const forcedColorsHint = await noteHintState();
  assert.equal(forcedColorsHint.display, 'none', 'Forced Colors hides the decorative hint');
  assert.notEqual(forcedColorsHint.nativeOpacity, '0', 'Forced Colors restores the native placeholder');
  await c.send('Emulation.setEmulatedMedia', { features: [] });
  await fill('Own note edited from shared list');
  await c.evaluate(`document.querySelector('#content').style.paddingBottom='1200px';document.querySelector('#content').scrollTop=200;`);
  const background = () => c.evaluate(`(()=>{
    const rect=selector=>{const r=document.querySelector(selector).getBoundingClientRect();return {top:r.top-fixtureKeyboardTop,height:r.height};};
    return {viewer:rect('#viewer'),artwork:rect('#viewer-content'),close:rect('#viewer-close'),
      info:rect('#card-info-toggle'),pageHeight:document.querySelector('#main').clientHeight,
      listScroll:document.querySelector('#content').scrollTop};
  })()`);
  await c.evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  const beforeKeyboard = await background();
  assert.equal(beforeKeyboard.listScroll, 200);
  await c.evaluate(`fixtureKeyboardHeight=360;visualViewport.dispatchEvent(new Event('resize'));`);
  assert.equal(await c.evaluate(`document.querySelector('#card-note-save').getBoundingClientRect().bottom<=340 && document.querySelector('#card-note-sheet').getBoundingClientRect().top>=20`), true);
  assert.deepEqual(await background(), beforeKeyboard, 'Only the note sheet moves when the keyboard shrinks the visual viewport');
  await c.evaluate(`fixtureKeyboardTop=100;visualViewport.dispatchEvent(new Event('scroll'));`);
  assert.deepEqual(await background(), beforeKeyboard, 'The viewer stays in place when the keyboard pans the visual viewport');
  assert.equal(await c.evaluate(`document.querySelector('#card-note-save').getBoundingClientRect().bottom-fixtureKeyboardTop<=340 && document.querySelector('#card-note-sheet').getBoundingClientRect().top-fixtureKeyboardTop>=20`), true);
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:360,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===360`);
  assert.deepEqual(await background(), beforeKeyboard, 'Keyboard layout resizing preserves viewer geometry and the underlying list');
  await c.click('#card-note-cancel'); await closeNote();
  assert.deepEqual(await background(), beforeKeyboard, 'Closing the note keeps the background still while the keyboard is closing');
  await c.evaluate(`fixtureKeyboardTop=40;fixtureKeyboardHeight=600;visualViewport.dispatchEvent(new Event('resize'));`);
  assert.deepEqual(await background(), beforeKeyboard, 'The background remains still during intermediate keyboard dismissal events');
  await c.evaluate(`fixtureKeyboardTop=0;fixtureKeyboardHeight=790;visualViewport.dispatchEvent(new Event('resize'));`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:790,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===790`);
  assert.deepEqual(await background(), beforeKeyboard, 'The hold lasts through the final part of the keyboard closing animation');
  await c.evaluate(`fixtureKeyboardTop=0;fixtureKeyboardHeight=0;visualViewport.dispatchEvent(new Event('scroll'));`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===844 && !document.body.classList.contains('note-viewport-locked')`);
  assert.equal(await c.evaluate(`document.body.classList.contains('note-viewport-locked')`), false, 'Viewport sizing returns to normal once the keyboard has closed');
  assert.deepEqual(await background(), beforeKeyboard, 'The normal viewport is restored without a background jump');
  await c.evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));`);
  assert.equal(await c.evaluate(`document.body.classList.contains('resume-viewport-locked')`), true, 'Backgrounding the viewer holds its pre-background height');
  await c.evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'));`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:788,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===788`);
  assert.deepEqual(await background(), beforeKeyboard, 'A transient custom-tab shrink on resume keeps the card and controls still');
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===844 && !document.body.classList.contains('resume-viewport-locked')`);
  assert.deepEqual(await background(), beforeKeyboard, 'Restoring full height releases the resume hold without a jump');
  // Resuming at a permanently shorter height and pressing N during the 400ms hold
  // must release the stale pre-background height before Card Note locks the viewport.
  await c.evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:650,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===650`);
  await c.evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'));`);
  assert.equal(await c.evaluate(`document.body.classList.contains('resume-viewport-locked')`), true);
  await press('n', 'KeyN');
  await c.wait(`!document.querySelector('#card-note-form').hidden && history.state?.chaseNote`);
  assert.equal(await c.evaluate(`document.body.classList.contains('resume-viewport-locked')`), false, 'Opening Card Note releases the resume viewport hold');
  assert.equal(await c.evaluate(`document.querySelector('#viewer').getBoundingClientRect().height`), 650, 'Card Note locks the current shorter viewport instead of the pre-background height');
  await closeNote();
  assert.equal(await c.evaluate(`document.body.classList.contains('note-viewport-locked')`), false, 'Closing Card Note releases the hold at the shorter height');
  assert.equal(await c.evaluate(`document.querySelector('#viewer').getBoundingClientRect().height`), 650);
  assert.equal(await c.evaluate(`['#card-action','#star-card','#card-note-toggle','#card-info-toggle'].every(selector => document.querySelector(selector).getBoundingClientRect().bottom <= 650)`), true, 'Viewer bottom controls stay inside the 650 px viewport');
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:788,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===788`);
  await press('n', 'KeyN');
  await c.wait(`!document.querySelector('#card-note-form').hidden && history.state?.chaseNote`);
  await c.wait(`document.querySelector('#card-note-sheet').getAnimations().every(animation=>animation.playState==='finished')`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===844 && document.querySelector('#viewer').getBoundingClientRect().height===844`);
  assert.equal(await c.evaluate(`Math.round(844 - document.querySelector('#card-note-sheet').getBoundingClientRect().bottom)`), 20, 'Card Note sits 20 px above the bottom after the viewport grows to 844 px');
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:788,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===788`);
  await closeNote();
  assert.equal(await c.evaluate(`document.body.classList.contains('note-viewport-locked')`), false, 'Closing Card Note at the original 788 px height releases immediately');
  assert.equal(await c.evaluate(`document.querySelector('#viewer').getBoundingClientRect().height`), 788);
  assert.equal(await c.evaluate(`['#card-action','#star-card','#card-note-toggle','#card-info-toggle'].every(selector => document.querySelector(selector).getBoundingClientRect().bottom <= 788)`), true, 'Viewer bottom controls stay inside the 788 px viewport');
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===844`);
  await press('n', 'KeyN');
  await c.wait(`!document.querySelector('#card-note-form').hidden && history.state?.chaseNote`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:650,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===650`);
  await closeNote();
  await c.wait(`!document.body.classList.contains('note-viewport-locked') && document.querySelector('#viewer').getBoundingClientRect().height===650`);
  assert.equal(await c.evaluate(`['#card-action','#star-card','#card-note-toggle','#card-info-toggle'].every(selector => document.querySelector(selector).getBoundingClientRect().bottom <= 650)`), true, 'Settling releases a permanent shrink so controls return on-screen');
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerHeight===844`);
  await c.evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerWidth===844`);
  await c.evaluate(`delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));`);
  assert.equal(await c.evaluate(`document.body.classList.contains('resume-viewport-locked')`), false, 'Rotation while hidden releases the resume hold immediately');
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerWidth===390 && innerHeight===844`);
  await c.evaluate(`document.querySelector('#content').style.removeProperty('padding-bottom');`);
  await c.send('Emulation.setDeviceMetricsOverride',{width:320,height:568,deviceScaleFactor:1,mobile:true});
  await screenshot('-viewer-phone');
  await closeViewer();
  await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.wait(`innerWidth===390 && innerHeight===844`);
  const assertResumeHold = async (measure, label) => {
    const before = await measure();
    await c.evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));`);
    assert.equal(await c.evaluate(`document.body.classList.contains('resume-viewport-locked')`), true, label + ' locks while hidden');
    await c.evaluate(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'));`);
    await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:788,deviceScaleFactor:1,mobile:true});
    await c.wait(`innerHeight===788`);
    assert.deepEqual(await measure(), before, label + ' stays still during transient shrink');
    await c.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await c.wait(`innerHeight===844 && !document.body.classList.contains('resume-viewport-locked')`);
    await c.evaluate(`delete document.hidden;`);
    assert.deepEqual(await measure(), before, label + ' restores without moving');
  };
  await c.evaluate(`document.querySelector('#content').style.paddingBottom='1200px';document.querySelector('#content').scrollTop=160;`);
  await assertResumeHold(() => c.evaluate(`(()=>{
    const r = document.querySelector('#shared-actions').getBoundingClientRect();
    const m = document.querySelector('#main').getBoundingClientRect();
    return {top:r.top, bottom:r.bottom, left:r.left, right:r.right, mainTop:m.top, mainHeight:m.height, scrollTop:document.querySelector('#content').scrollTop};
  })()`), 'Shared bottom bar');
  await c.evaluate(`document.querySelector('#content').style.removeProperty('padding-bottom');document.querySelector('#content').scrollTop=0;`);
  await c.click('#shared-home');
  await c.wait(`!document.body.classList.contains('is-shared')`);
  await assertResumeHold(() => c.evaluate(`(()=>{
    const r = document.querySelector('#collection-actions').getBoundingClientRect();
    const m = document.querySelector('#main').getBoundingClientRect();
    return {top:r.top, bottom:r.bottom, left:r.left, right:r.right, mainTop:m.top, mainHeight:m.height};
  })()`), 'Collection bottom bar');
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.click('#about-chase');
  await c.wait(`document.querySelector('#about-dialog').open`);
  await c.evaluate(`document.querySelector('#about-dialog').getAnimations().forEach(animation => animation.finish())`);
  await assertResumeHold(() => c.evaluate(`(()=>{
    const dialog = document.querySelector('#about-dialog');
    const r = dialog.getBoundingClientRect();
    return {top:r.top, bottom:r.bottom, left:r.left, right:r.right, backdropHeight:getComputedStyle(dialog, '::backdrop').height};
  })()`), 'About dialog');
  await c.click('#about-close');
  await c.wait(`!document.querySelector('#about-dialog').open && !history.state?.chaseSheet`);
  await c.evaluate(`Object.defineProperty(navigator,'onLine',{configurable:true,value:false});`);
  await c.click('#grid .card-tile[data-id="en:A"]'); await edit();
  await fill('Offline note'); await save();
  assert.equal(await note(), 'Offline note');
  await closeNote(); await closeViewer();
  const documentID = await c.evaluate(`fixtureDocument`);
  await c.send('Page.reload'); await c.wait(`fixtureDocument!==${JSON.stringify(documentID)} && document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await note(), 'Offline note');
  console.log('PASS narrow phones, landscape, simulated mobile keyboard, offline editing and reload persistence');

  await c.evaluate(`(async()=>{
    ChaseCards.detail=card=>new Promise(resolve=>{window.releaseImportDetails=()=>resolve(fixtureCard(card.id));});
    ChaseCards.download=()=>new Promise(resolve=>{window.releaseImportArtwork=()=>resolve(fixtureBlob);});
    window.fixtureBlob=await(await fetch('/assets/icon-192.png')).blob();
    const file=new File([await ChaseBackup.create([{card:fixtureCard('import-F'),note:'From backup'}])],'notes.txt',{type:'text/plain'});
    Object.defineProperty(document.querySelector('#backup-file'),'files',{configurable:true,value:[file]});
    document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`); await c.click('#restore-confirm');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1 && typeof releaseImportDetails==='function'`);
  await c.click('#grid .card-tile'); await edit();
  assert.equal(await readNote(), 'From backup');
  await edit(); await fill('Note before metadata'); await save();
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[0].note)`), 'Note before metadata');
  await c.evaluate(`releaseImportDetails()`); await c.wait(`typeof releaseImportArtwork==='function'`);
  assert.equal(await readNote(), 'Note before metadata');
  await edit(); await fill('Draft across hydration');
  await c.evaluate(`releaseImportArtwork()`); await c.wait(`document.querySelector('#job-status').hidden && ChaseDB.list().then(items=>items[0].hasImage)`);
  assert.equal(await c.evaluate(`document.querySelector('#card-note').value`), 'Draft across hydration');
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[0].note)`), 'Note before metadata');
  await save();
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items[0].note)`), 'Draft across hydration');
  assert.deepEqual(c.errors, []);
  console.log('PASS notes edit before metadata arrives and preserve an open draft across hydration');
} finally { await c.close(); }
