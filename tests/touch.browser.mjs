import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5522/';
const debugURL = process.argv[3] || 'http://127.0.0.1:9331/';
const c = await browserClient(debugURL);
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const center=selector=>c.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
const tap=async selector=>{const p=await center(selector);await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});await pause(64);await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await pause(100)};
const count=()=>c.evaluate(`(async()=> (await ChaseDB.list()).length)()`);
const clicks=selector=>c.evaluate(`window.activations.filter(e=>e.id===${JSON.stringify(selector.slice(1))})`);
async function open() {
  if(await c.evaluate(`document.querySelector('#viewer').hidden`)) {await c.wait(`!history.state?.chaseViewer`);await pause(450);await c.click('#grid .card-tile')}
  await c.wait(`!document.querySelector('#viewer').hidden && !document.querySelector('#card-action').disabled`);
  await c.evaluate(`activations=[]`);
}
try {
  await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    delete Navigator.prototype.serviceWorker;
    window.dropNativeTouchClick=true;
    window.activations=[];
    document.addEventListener('click',event=>{
      const control=event.target.closest('#viewer button, #viewer a, #undo');
      if(!control)return;
      // Reproduce Android touch taps where touch events arrive without a native click.
      if(window.dropNativeTouchClick && event.isTrusted && event.pointerType==='touch') {
        event.preventDefault();event.stopImmediatePropagation();return;
      }
      activations.push({id:control.id,trusted:event.isTrusted});
    },true);
  `});
  await c.send('Network.setBlockedURLs',{urls:['https://api.tcgdex.net/*']});
  await c.send('Emulation.setDeviceMetricsOverride',{width:448,height:875,deviceScaleFactor:1,mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
  await c.send('Page.navigate',{url:appURL});
  await c.wait(`typeof ChaseDB !== 'undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    const blob=await (await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup([0,1,2].map(i=>({id:'en:test-'+i,card:{id:'test-'+i,language:'en',name:'Test '+i,localId:String(i),image:null,setName:'',tcgplayerPrice:{amount:12,productId:517034,updated:null}},blob,starred:false,note:'',order:i,createdAt:1})));
    ChaseCards.detail=async card=>card;
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===3`);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#grid .card-tile')).touchAction`), 'manipulation');
  for(const drop of [true,false]) {
    await c.evaluate(`dropNativeTouchClick=${drop}`);
    await open();
    await tap('#viewer-close');
    assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`),true);
    assert.equal((await clicks('#viewer-close')).length,1);
    await open();
    await tap('#star-card');
    await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='true' && !document.querySelector('#star-card').disabled`);
    assert.equal((await clicks('#star-card')).length,1);
    await tap('#star-card');
    await c.wait(`document.querySelector('#star-card').getAttribute('aria-pressed')==='false' && !document.querySelector('#star-card').disabled`);
    assert.equal((await clicks('#star-card')).length,2);
    console.log('PASS star toggles exactly once:',drop?'native click absent':'normal native touch pipeline');
    await tap('#card-note-toggle');
    await c.wait(`history.state?.chaseNote && !document.querySelector('#card-note-form').hidden`);
    assert.equal((await clicks('#card-note-toggle')).length,1);
    await tap('#card-note-close');
    await c.wait(`!history.state?.chaseNote && document.querySelector('#viewer-sheet-layer').hidden`);
    assert.equal((await clicks('#card-note-close')).length,1);
    assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`),false);
    console.log('PASS Note opens and closes exactly once:',drop?'native click absent':'normal native touch pipeline');
    await tap('#card-action');
    await c.wait(`!document.querySelector('#undo').hidden && !document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:test-1'`);
    assert.equal(await count(),2);
    assert.equal((await clicks('#card-action')).length,1);
    await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:350,y:400}]});
    await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:150,y:400}]});
    await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    assert.equal(await c.evaluate(`history.state.chaseViewer`),'en:test-2');
    await tap('#undo');
    await c.wait(`document.querySelector('#undo').hidden && history.state.chaseViewer==='en:test-0'`);
    assert.equal(await count(),3);
    assert.equal((await clicks('#undo')).length,1);
    await tap('#card-action');
    await c.wait(`!document.querySelector('#undo').hidden && !document.querySelector('#card-action').disabled`);
    await tap('#viewer-close');
    await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
    await tap('#undo');
    await c.wait(`document.querySelector('#undo').hidden`);
    assert.equal(await count(),3);
    assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`),true);
    assert.equal((await clicks('#undo')).length,2);
    console.log('PASS delete -> swipe -> Undo and closed-viewer Undo activate exactly once:',drop?'native click absent':'normal native touch pipeline');
    await open();
    for(const selector of ['#tcgplayer-price','#cardmarket-price']) {
      const url='about:blank#chase-'+selector.slice(1)+'-test';
      await c.evaluate(`activations=[];document.querySelector(${JSON.stringify(selector)}).href=${JSON.stringify(url)}`);
      const targets=(await c.send('Target.getTargets')).targetInfos.map(t=>t.targetId);
      await tap(selector);
      const popups=(await c.send('Target.getTargets')).targetInfos.filter(t=>!targets.includes(t.targetId));
      assert.equal(popups.length,1,'price must open exactly one new tab from the touch gesture');
      assert.equal(popups[0].url,url);
      assert.equal((await clicks(selector)).length,1);
      await c.send('Target.closeTarget',{targetId:popups[0].targetId});
    }
    console.log('PASS close, delete, and external link activate exactly once:',drop?'native click absent':'normal native touch pipeline');
  }
  const reseed = async () => {
    await c.evaluate(`(async()=>{
      const blob=await (await fetch('/assets/icon-192.png')).blob();
      await ChaseDB.restoreBackup([0,1,2].map(i=>({id:'en:test-'+i,card:{id:'test-'+i,language:'en',name:'Test '+i,localId:String(i),image:null,setName:'',tcgplayerPrice:{amount:12,productId:517034,updated:null}},blob,starred:false,note:'',order:i,createdAt:1})));
      window.dispatchEvent(new Event('focus'));
    })()`);
    await c.wait(`document.querySelectorAll('#grid .card-tile').length===3 && document.querySelector('#undo').hidden`);
  };
  for(const drop of [true,false]) {
    const mode = drop ? 'native click absent' : 'normal native touch pipeline';
    await c.evaluate(`dropNativeTouchClick=${drop}`);
    for(const kind of ['movement','long-press','cancel','multitouch','different-card']) {
      await open();
      if(kind==='different-card') {
        while (!await c.evaluate(`document.querySelector('#viewer-previous').disabled`)) await c.click('#viewer-previous');
      }
      await c.evaluate(`activations=[]`);
      const p=await center('#card-action');
      await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...p,id:1}]});
      if(kind==='movement') await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:p.x+22,y:p.y,id:1}]});
      if(kind==='long-press') await pause(550);
      if(kind==='multitouch') await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...p,id:1},{x:250,y:400,id:2}]});
      if(kind==='different-card') await c.click('#viewer-next');
      await c.send('Input.dispatchTouchEvent',{type:kind==='cancel'?'touchCancel':'touchEnd',touchPoints:[]});
      await pause(100);
      assert.equal(await count(),3,kind+' must not delete ('+mode+')');
      assert.equal((await clicks('#card-action')).length,0,kind+' must not activate ('+mode+')');
    }
    console.log('PASS ignored movement, long-press, cancel, multitouch, and different-card on delete:',mode);
    await open();
    while (!await c.evaluate(`document.querySelector('#viewer-previous').disabled`)) await c.click('#viewer-previous');
    await tap('#card-action');
    await c.wait(`!document.querySelector('#undo').hidden && !document.querySelector('#card-action').disabled && history.state.chaseViewer==='en:test-1'`);
    for(const kind of ['movement','long-press','cancel','multitouch']) {
      await c.evaluate(`activations=[]`);
      const p=await center('#undo');
      await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...p,id:1}]});
      if(kind==='movement') await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:p.x+22,y:p.y,id:1}]});
      if(kind==='long-press') await pause(550);
      if(kind==='multitouch') await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...p,id:1},{x:250,y:400,id:2}]});
      await c.send('Input.dispatchTouchEvent',{type:kind==='cancel'?'touchCancel':'touchEnd',touchPoints:[]});
      await pause(100);
      assert.equal(await count(),2,kind+' must not undo ('+mode+')');
      assert.equal((await clicks('#undo')).length,0,kind+' must not activate undo ('+mode+')');
    }
    await c.evaluate(`activations=[]`);
    const undoPoint=await center('#undo');
    const startedAt=Date.now();
    await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...undoPoint,id:1}]});
    await c.click('#card-action');
    await c.wait(`history.state.chaseViewer==='en:test-2' && !document.querySelector('#card-action').disabled && !document.querySelector('#undo').hidden`);
    assert.ok(Date.now()-startedAt<500,'stale-deletion touch should release before the long-press cutoff');
    await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await pause(100);
    assert.equal(await count(),1,'stale Undo touch must not restore the newer deletion ('+mode+')');
    assert.equal((await clicks('#undo')).length,0,'stale Undo touch must not fire a click ('+mode+')');
    assert.equal(await c.evaluate(`document.querySelector('#undo').hidden`),false);
    await tap('#undo');
    await c.wait(`document.querySelector('#undo').hidden && history.state.chaseViewer==='en:test-1'`);
    assert.equal(await count(),2,'fresh Undo tap still restores the newer deletion ('+mode+')');
    assert.equal((await clicks('#undo')).length,1);
    await reseed();
    console.log('PASS ignored movement, long-press, cancel, multitouch, and stale deletion on Undo:',mode);
  }
  await c.evaluate(`dropNativeTouchClick=true`);
  await open();
  // Start at the first card so swiping forward does not stop at the end of the list.
  while (!await c.evaluate(`document.querySelector('#viewer-previous').disabled`)) await c.click('#viewer-previous');
  const before=await c.evaluate(`history.state.chaseViewer`);
  await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:350,y:400}]});
  await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:150,y:400}]});
  await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  assert.notEqual(await c.evaluate(`history.state.chaseViewer`),before);
  await tap('#viewer-close');
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`),true);
  console.log('PASS swipe followed immediately by first-tap close');
  await open();
  await c.send('Emulation.setTouchEmulationEnabled',{enabled:false});
  await c.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await c.evaluate(`document.querySelector('#viewer-close').focus()`);
  await c.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await c.send('Input.dispatchKeyEvent',{type:'char',text:'\r',unmodifiedText:'\r',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await c.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`),true);
  await open();
  const p=await center('#viewer-close');
  await c.send('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',buttons:1,clickCount:1});
  await c.send('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',buttons:0,clickCount:1});
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`),true);
  console.log('PASS keyboard and mouse activation');
  assert.deepEqual(c.errors,[]);
} finally {
  await c.close();
}
