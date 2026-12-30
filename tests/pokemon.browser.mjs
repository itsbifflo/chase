import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const open = async id => {
  await c.click(`#grid .card-tile[data-id="en:sprite-${id}"]`);
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:sprite-${id}'`);
  await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden`);
};
const close = async () => {
  await c.click('#card-info-close');
  await c.wait(`!history.state?.chaseInfo`);
  await c.click('#viewer-close');
  await c.wait(`!history.state?.chaseViewer && document.querySelector('#viewer').hidden`);
};
const appearance = () => c.evaluate(`(()=>{const s=getComputedStyle(document.querySelector('#view-pokemon'));return {
  background:s.backgroundColor,color:s.color,border:s.border,opacity:s.opacity,transform:s.transform,shadow:s.boxShadow};})()`);

try {
  await c.installServiceWorker(appURL);
  // Keep this test focused on an incomplete offline cache; background catalog
  // downloading is covered by sprite-prefetch.browser.mjs.
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('chase-pokemon-catalog:en',JSON.stringify({
      ids:{updatedAt:Date.now(),values:[25]},names:{updatedAt:Date.now(),values:[[25,'Pikachu']]}
    }));
    const post = ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage = function(message, ...args) {
      if (message?.type !== 'cache-sprites') return post.call(this, message, ...args);
    };
  ` });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`navigator.serviceWorker.controller && typeof ChasePokemon!=='undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    const blob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup([
      {name:'Pikachu ex',category:'Pokemon',dexIds:[25]},
      {name:'Rare Candy',category:'Trainer'},
      {name:'Basic Fire Energy',category:'Energy'},
      {name:'Pikachu & Zekrom-GX',category:'Pokemon',dexIds:[25,644]},
      {name:'Nidoran♂',category:'Pokemon',dexIds:[32]}
    ].map((species,i)=>({id:'en:sprite-'+i,card:{id:'sprite-'+i,language:'en',localId:String(i),
      image:null,setName:'',tcgplayerPrice:null,...species},blob,starred:false,note:'',order:i,createdAt:1})));
    ChaseCards.detail=async card=>card;
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===5`);
  // Seed a deterministic CORS-readable PNG for the offline browser test.
  await c.evaluate(`(async()=>{
    const response=await fetch('/assets/icon-192.png');
    const cache=await caches.open('chase-pokemon-sprites-v1');
    await cache.put(new Request(ChasePokemon.species({dexIds:[25]}).sprite,{mode:'cors'}),response);
  })()`);
  await open(0);
  await c.wait(`document.querySelector('#card-info-sprite').naturalWidth>0`);
  assert.equal(await c.evaluate(`document.querySelector('#view-pokemon').getAttribute('aria-label')`), 'View Pikachu cards');
  assert.equal(await c.evaluate(`(()=>{const r=document.querySelector('#view-pokemon').getBoundingClientRect();return r.width===64 && r.height===64;})()`), true);
  await c.click('#card-info-name');
  await c.click('#card-info-number');
  assert.equal(await c.evaluate(`history.state.chaseInfo && !document.querySelector('#viewer').hidden`), true, 'Only the sprite button is clickable');
  const before = await appearance();
  const setPoint = await c.evaluate(`(()=>{const r=document.querySelector('#view-set').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',...setPoint});
  const regularHover = await c.evaluate(`getComputedStyle(document.querySelector('#view-set')).backgroundColor`);
  await c.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...setPoint});
  const regularActive = await c.evaluate(`getComputedStyle(document.querySelector('#view-set')).backgroundColor`);
  await c.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,x:1,y:1});
  const point = await c.evaluate(`(()=>{const r=document.querySelector('#view-pokemon').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await c.send('Input.dispatchMouseEvent', {type:'mouseMoved',...point});
  const hovered = await appearance();
  assert.notEqual(hovered.background, before.background);
  assert.deepEqual(hovered, {...before, background:regularHover}, 'Sprite hover matches the regular sheet buttons');
  await c.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...point});
  const pressed = await appearance();
  assert.notEqual(pressed.background, before.background);
  assert.deepEqual(pressed, {...before, background:regularActive}, 'Sprite press matches the regular sheet buttons');
  // Release outside to avoid starting a search during this styling check.
  await c.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,x:1,y:1});
  await c.evaluate(`document.querySelector('#card-info-close').focus()`);
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await c.evaluate(`document.activeElement.id`), 'view-pokemon');
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await c.evaluate(`document.activeElement.id`), 'view-set');
  await c.click('#card-info-close'); await c.wait(`!history.state?.chaseInfo`);
  await c.click('#card-note-toggle');
  assert.equal(await c.evaluate(`document.querySelector('#card-info-sheet').hidden && !document.querySelector('#card-note-sheet').hidden`), true);
  await c.click('#card-note-cancel');
  await c.wait(`!history.state?.chaseNote`);
  await c.click('#card-info-toggle');
  await close();
  console.log('PASS regular button hover and pressed appearance, accessible keyboard navigation, and Note heading');

  for (const id of [1, 2, 3]) {
    await open(id);
    assert.equal(await c.evaluate(`document.querySelector('#card-info-sprite').hidden && document.querySelector('#view-pokemon').hidden`), true);
    await close();
  }
  await c.send('Network.setBlockedURLs', { urls: ['https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/32.png'] });
  await open(4);
  await c.wait(`document.querySelector('#card-info-sprite').hidden && document.querySelector('#view-pokemon').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#card-info-name').textContent`), 'Nidoran♂');
  await close();
  console.log('PASS Trainer, Energy, multi-Pokémon, and failed-sprite text fallbacks');

  await c.send('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await c.send('Network.setCacheDisabled', {cacheDisabled:true});
  await c.send('Page.reload');
  await c.wait(`typeof ChasePokemon!=='undefined' && document.querySelectorAll('#grid .card-tile').length===5`);
  await open(0);
  await c.wait(`document.querySelector('#card-info-sprite').naturalWidth>0 && !document.querySelector('#card-info-sprite').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#view-pokemon').dataset.query`), 'Pikachu ');
  await close();
  await open(4);
  await c.evaluate('document.fonts.ready');
  await c.send('DOM.enable');
  await c.send('CSS.enable');
  const { root } = await c.send('DOM.getDocument');
  const { nodeId } = await c.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#card-info-name' });
  const { fonts } = await c.send('CSS.getPlatformFontsForNode', { nodeId });
  assert.ok(fonts.some(font => font.familyName === 'Nidoran Symbols Rounded' && font.isCustomFont && font.glyphCount === 1),
    'The card title uses the bundled symbol after an offline reload');
  assert.deepEqual(c.errors, []);
  console.log('PASS the real service worker restores the species catalog, cached sprite and Nidoran symbol after an offline reload');
} finally { await c.close(); }
