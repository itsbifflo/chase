import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const ids = () => c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`);
const counters = () => c.evaluate(`({details:fixtureRequests.filter(url=>new URL(url).pathname.includes('/cards/')).length,
  searches:fixtureRequests.filter(url=>new URL(url).pathname.endsWith('/cards')).length,
  sets:fixtureRequests.filter(url=>new URL(url).pathname.endsWith('/sets')).length})`);
const back = async () => {
  const before = await c.evaluate(`JSON.stringify(history.state)`);
  await c.evaluate(`history.back()`);
  await c.wait(`JSON.stringify(history.state)!==${JSON.stringify(before)}`);
};
const close = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
const info = async () => {
  await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden && history.state?.chaseInfo`);
};
const submit = async query => {
  await c.evaluate(`document.querySelector('#search').value=${JSON.stringify(query)};document.querySelector('#search').dispatchEvent(new Event('input'));`);
  await c.click('#search-submit');
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
};
const clear = async () => {
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch && document.querySelector('#viewer').hidden`);
};
const open = async id => {
  await c.click(`#grid .card-tile[data-id="en:${id}"]`);
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:${id}'`);
};
const tap = async selector => {
  const point = await c.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await c.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{...point,id:1}]});
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
};
const discoverWithoutFlash = async (selector, activate = c.click) => {
  const query = await c.evaluate(`document.querySelector(${JSON.stringify(selector)}).dataset.query`);
  await c.evaluate(`window.originalHistoryBack=history.back.bind(history);
    history.back=()=>setTimeout(originalHistoryBack,200);
    window.discoveryFrames=[];
    window.captureDiscovery=()=>{
      discoveryFrames.push({covered:!document.querySelector('#viewer-sheet-layer').hidden,
        viewerHidden:document.querySelector('#viewer').hidden,
        searching:document.body.classList.contains('is-searching'),query:document.querySelector('#search').value});
      window.discoveryFrame=requestAnimationFrame(captureDiscovery);
    };
    captureDiscovery();`);
  await activate(selector);
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#search').value===${JSON.stringify(query)} &&
    document.querySelector('#grid').dataset.loading==='false'`);
  // Thumbnail recovery also loads metadata. Let that background work finish
  // before later assertions compare the requests made by another discovery.
  await c.wait(`Array.from(document.querySelectorAll('#grid .card-tile')).every(tile => !tile.classList.contains('is-loading'))`);
  const frames = await c.evaluate(`cancelAnimationFrame(discoveryFrame);
    history.back=originalHistoryBack;delete window.originalHistoryBack;discoveryFrames`);
  assert.ok(frames.length > 1, 'Capture the Info-link transition while history navigation is delayed');
  assert.ok(frames.every(frame=>frame.covered || (frame.viewerHidden && frame.searching && frame.query === query)),
    selector+' must keep Info visible until the destination search replaces the viewer');
};

const fixture = `
  delete Navigator.prototype.serviceWorker;
  localStorage.setItem('chase-pokemon-catalog:en',JSON.stringify({
    ids:{updatedAt:Date.now(),values:[25,61,81,355]},names:{updatedAt:Date.now(),values:[[25,'Pikachu'],[61,'Poliwhirl'],[81,'Magneton'],[355,'Duskull']]}
  }));
  window.fixtureRequests=[];
  window.holdSearch=false;
  window.searchOutcome='normal';
  const originalFetch=fetch.bind(window);
  const catalog=[{id:'sv08',name:'Surging Sparks'},{id:'sv03.5',name:'151'},
    {id:'swsh12tg',name:'Silver Tempest Trainer Gallery'},{id:'base1',name:'Base Set'},
    {id:'sv06.5',name:'Shrouded Fable'},{id:'svp',name:'SVP Black Star Promos'}];
  const make=(id,name,artist,rarity,official)=>({id,name,illustrator:artist,rarity,
    localId:id.slice(id.lastIndexOf('-')+1),image:'https://assets.tcgdex.net/en/test/'+id,
    set:{id:id.slice(0,id.lastIndexOf('-')),name:catalog.find(set=>id.startsWith(set.id+'-')).name,
      cardCount:{official,total:official+42}}});
  window.fixtureCards=[make('sv03.5-176','Poliwhirl','Gemi','Illustration rare',165),
    make('sv03.5-061','Poliwhirl','Gemi','Common',165),make('sv08-238','Pikachu ex','Gemi','Special illustration rare',191),
    make('swsh12tg-TG10','Pikachu','Tomokazu Komiya','Full Art Trainer',30),make('base1-58','Pikachu',null,'Common',102),
    make('sv06.5-001','Duskull','Shinji Kanda','Common',64),make('svp-159','Magneton','Shinji Kanda','Promo',225)];
  window.fetch=async(input,options)=>{
    const url=String(input);
    if(url.startsWith('https://assets.tcgdex.net/'))return originalFetch('/assets/icon-192.png');
    if(!url.startsWith('https://api.tcgdex.net/'))return originalFetch(input,options);
    fixtureRequests.push(url);
    const parsed=new URL(url);
    if(parsed.pathname.endsWith('/sets'))return Response.json(catalog);
    if(parsed.pathname.endsWith('/cards')){
      if(searchOutcome==='failed')return new Response(null,{status:503});
      if(searchOutcome==='empty')return Response.json([]);
      const p=parsed.searchParams;
      const match=(value,filter)=>!filter||(filter.startsWith('eq:')?filter.slice(3).split('|').includes(value)
        :String(value||'').toLowerCase().includes(filter.toLowerCase()));
      const cards=fixtureCards.filter(card=>match(card.id,p.get('id'))&&match(card.name,p.get('name'))&&
        match(card.localId,p.get('localId'))&&match(card.illustrator,p.get('illustrator'))&&match(card.rarity,p.get('rarity'))&&
        match(card.set.id,p.get('set.id'))&&(!p.has('set')||match(card.set.id,p.get('set'))||match(card.set.name,p.get('set'))));
      const response=()=>Response.json(cards.map(({id,name,localId,image})=>({id,name,localId,image})));
      if(holdSearch)return new Promise(resolve=>{window.finishSearch=()=>resolve(response());});
      return response();
    }
    return Response.json(fixtureCards.find(card=>card.id===decodeURIComponent(parsed.pathname.split('/').at(-1))));
  };
`;

try {
  const sprite = (await readFile(new URL('../assets/icon-192.png', import.meta.url))).toString('base64');
  c.on('Fetch.requestPaused', event => {
    c.send('Fetch.fulfillRequest', {requestId:event.requestId,responseCode:200,
      responseHeaders:[{name:'Content-Type',value:'image/png'},{name:'Access-Control-Allow-Origin',value:'*'}],body:sprite});
  });
  await c.send('Fetch.enable', {patterns:[
    {urlPattern:'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/*.png'},
    {urlPattern:'https://assets.tcgdex.net/*'}
  ]});
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:fixture});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`typeof ChaseDB!=='undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async()=>{
    const blob=await(await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup(['sv03.5-176','swsh12tg-TG10','base1-58'].map((id,order)=>{
      const data=fixtureCards.find(card=>card.id===id);
      return {id:'en:'+id,card:{id,language:'en',name:data.name,localId:data.localId,image:data.image,setName:data.set.name,tcgplayerPrice:null},
        blob,starred:order===0,note:'',order,createdAt:1};
    }));window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===3`);
  await open('sv03.5-176');
  await info();
  assert.equal(await c.evaluate(`document.querySelector('#card-info-toggle .icon').textContent`), 'info');
  await c.wait(`ChaseDB.list().then(items=>items[0].card.artist==='Gemi')`);
  const beforeInfo = await counters();
  assert.equal(beforeInfo.details, 1, 'Opening info before metadata arrives reuses the usual single viewer request');
  assert.equal(await c.evaluate(`document.querySelector('#card-info-name').textContent`), 'Poliwhirl');
  assert.equal(await c.evaluate(`document.querySelector('#card-info-number').textContent`), '176/165\u00a0\u00a0|\u00a0\u00a0Illustration rare');
  assert.equal(await c.evaluate(`document.querySelector('#card-info-set').textContent`), '151');
  assert.equal(await c.evaluate(`document.querySelector('#card-info-artist').textContent`), 'Gemi');
  await c.wait(`document.querySelector('#card-info-sprite').complete && document.querySelector('#card-info-sprite').naturalWidth>0`);
  assert.equal(await c.evaluate(`document.querySelector('#card-info-sprite').src`), 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/61.png');
  assert.equal(await c.evaluate(`document.querySelector('#view-pokemon').getAttribute('aria-label')`), 'View Poliwhirl cards');
  assert.deepEqual(await counters(), beforeInfo, 'The panel must not request metadata');
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:sv03.5-176', 'The open panel pauses card navigation');
  const image = await c.evaluate(`document.querySelector('#viewer-image').src`);
  await back();
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#viewer-image').src`), image);
  await c.evaluate(`history.forward()`);
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden`);
  await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await c.wait(`!history.state?.chaseInfo && !document.querySelector('#viewer').hidden`);
  await info();
  await c.click('#viewer-sheet-dismiss');
  await c.wait(`!history.state?.chaseInfo`);
  assert.deepEqual(await counters(), beforeInfo);
  console.log('PASS panel metadata, printed denominator, zero requests, outside dismissal, and Back/Forward/Escape');

  await info();
  const beforePokemon = await counters();
  await discoverWithoutFlash('#view-pokemon');
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Poliwhirl ');
  assert.deepEqual(await ids(), ['en:sv03.5-061','en:sv03.5-176']);
  assert.equal((await counters()).searches, beforePokemon.searches + 1);
  await back();
  await c.wait(`!document.querySelector('#viewer').hidden && history.state.chaseViewer==='en:sv03.5-176'`);
  console.log('PASS sprite discovery searches the whole species and Back restores the source card');

  await info();
  const beforeSet = await counters();
  await discoverWithoutFlash('#view-set');
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"151"');
  assert.deepEqual(await ids(), ['en:sv03.5-061','en:sv03.5-176']);
  assert.deepEqual(await counters(), {...beforeSet,searches:beforeSet.searches+1});
  await back();
  await c.wait(`!document.querySelector('#viewer').hidden && history.state.chaseViewer==='en:sv03.5-176'`);
  await close();
  assert.equal((await ids()).length, 3, 'Closing after Back must return directly to the collection');
  console.log('PASS set discovery uses one search and the existing set-list request; Back returns to the source card');

  await submit('poliwhirl IR');
  await open('sv03.5-176'); await info();
  await c.click('#view-set');
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  assert.deepEqual(await ids(), ['en:sv03.5-061','en:sv03.5-176'], 'Whole set clears the original name and rarity');
  await back();
  await c.wait(`!document.querySelector('#viewer').hidden && document.querySelector('#search').value==='poliwhirl IR'`);
  assert.deepEqual(await ids(), ['en:sv03.5-176']);
  await info();
  const beforeArtist = await counters();
  await discoverWithoutFlash('#view-artist');
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'artist:"Gemi"');
  assert.deepEqual(await ids(), ['en:sv08-238','en:sv03.5-061','en:sv03.5-176']);
  assert.deepEqual(await counters(), {...beforeArtist,searches:beforeArtist.searches+1});
  await back();
  await c.wait(`!document.querySelector('#viewer').hidden && document.querySelector('#search').value==='poliwhirl IR'`);
  await close(); await clear();
  console.log('PASS discoveries clear prior filters, restore the source search, and reuse cached card metadata');

  await submit('set:151');
  await open('sv03.5-176'); await info();
  await c.evaluate(`holdSearch=true`);
  await c.click('#view-set');
  await c.wait(`typeof finishSearch==='function' && document.querySelector('#viewer').hidden`);
  await back();
  await c.wait(`!document.querySelector('#viewer').hidden && document.querySelector('#search').value==='set:151'`);
  await c.evaluate(`finishSearch();holdSearch=false`);
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:sv03.5-176');
  assert.deepEqual(await ids(), ['en:sv03.5-061','en:sv03.5-176']);
  await close(); await clear();
  console.log('PASS Back cancels discovery and ignores late results');

  await submit('set:"151"');
  await open('sv03.5-176'); await info();
  await c.evaluate(`holdSearch=true;delete window.finishSearch`);
  await c.click('#view-set');
  await c.wait(`typeof finishSearch==='function' && document.querySelector('#viewer').hidden`);
  await back();
  await c.wait(`!document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`finishSearch();holdSearch=false`);
  await close(); await clear();
  console.log('PASS even an identical pending discovery restores the source card immediately');

  await submit('pikachu SIR');
  await open('sv08-238'); await info();
  assert.equal(await c.evaluate(`document.querySelector('#view-pokemon').dataset.query`), 'Pikachu ');
  await c.click('#view-pokemon');
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  assert.deepEqual(await ids(), ['en:sv08-238','en:swsh12tg-TG10','en:base1-58']);
  await back(); await c.wait(`!document.querySelector('#viewer').hidden && document.querySelector('#search').value==='pikachu SIR'`);
  await close(); await clear();
  console.log('PASS Pokémon discovery removes ex and prior rarity filters and restores the original search');

  await c.click('#starred-filter');
  await open('sv03.5-176'); await info(); await c.click('#view-set');
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  await back();
  await c.wait(`!document.querySelector('#viewer').hidden`);
  assert.deepEqual(await ids(), ['en:sv03.5-176']);
  await close();
  assert.equal(await c.evaluate(`document.querySelector('#search-header').hidden`), true);
  await c.selectList();
  await open('swsh12tg-TG10');
  await c.wait(`document.querySelector('#card-info-artist').textContent==='Tomokazu Komiya'`);
  await info();
  assert.equal(await c.evaluate(`document.querySelector('#card-info-number').textContent`), 'TG10/TG30\u00a0\u00a0|\u00a0\u00a0Full Art Trainer');
  await back(); await close();
  await open('base1-58'); await info();
  assert.equal(await c.evaluate(`document.querySelector('#view-artist').hidden`), true);
  await back(); await close();
  console.log('PASS Starred source restoration, gallery denominators, and missing artist metadata');

  for (const [id,number] of [['sv06.5-001','001/064\u00a0\u00a0|\u00a0\u00a0Common'],['svp-159','159\u00a0\u00a0|\u00a0\u00a0Promo']]) {
    await submit(id); await open(id);
    await c.wait(`document.querySelector('#card-info-artist').textContent==='Shinji Kanda'`);
    await info();
    assert.equal(await c.evaluate(`document.querySelector('#card-info-number').textContent`), number);
    await back(); await close(); await clear();
  }
  console.log('PASS printed leading zeros and promo numbers without an invented denominator');

  await c.evaluate(`Object.defineProperty(navigator,'onLine',{configurable:true,value:false});`);
  const beforeOffline = await counters();
  await open('sv03.5-176'); await info();
  assert.equal(await c.evaluate(`document.querySelector('#card-info-number').textContent`), '176/165\u00a0\u00a0|\u00a0\u00a0Illustration rare');
  assert.equal(await c.evaluate(`document.querySelector('#card-info-artist').textContent`), 'Gemi');
  assert.deepEqual(await counters(), beforeOffline);
  await back(); await close();
  await c.evaluate(`Object.defineProperty(navigator,'onLine',{configurable:true,value:true});`);

  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:5});
  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.evaluate(`document.addEventListener('click',event=>{
    if(event.isTrusted && event.sourceCapabilities?.firesTouchEvents){event.preventDefault();event.stopImmediatePropagation();}
  },true);`);
  await open('sv03.5-176');
  await tap('#card-info-toggle');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden`);
  await c.wait(`document.querySelector('#card-info-sheet').getAnimations().every(animation=>animation.playState==='finished')`);
  for (const [width,height] of [[390,844],[320,568],[844,390]]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:true});
    assert.equal(await c.evaluate(`(()=>{const panel=document.querySelector('#card-info-sheet'),r=panel.getBoundingClientRect();
      return r.left>=20 && r.right<=innerWidth-20 && r.bottom===innerHeight-20 && r.width===Math.min(520,innerWidth-40) && panel.scrollWidth<=panel.clientWidth;})()`), true);
  }
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#viewer-sheet-layer')).backgroundColor`), 'rgba(0, 0, 0, 0.8)');
  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  await c.wait(`document.querySelector('#card-info-sheet').style.getPropertyValue('--viewer-sheet-viewport-height') === '844px'`);
  await c.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  const beforeTouch = await counters();
  await discoverWithoutFlash('#view-pokemon', tap);
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  assert.deepEqual(await counters(), {...beforeTouch,searches:beforeTouch.searches+1});
  await back(); await c.wait(`!document.querySelector('#viewer').hidden`);
  await tap('#card-info-toggle'); await c.wait(`history.state?.chaseInfo`);
  await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x:10,y:100,id:1}]});
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await c.wait(`!history.state?.chaseInfo`);
  await close();
  console.log('PASS cached offline info, narrow/landscape layouts, and touch actions without native clicks');

  await c.click('#menu-toggle');
  await c.click('#explore-pokedex');
  const poliwhirl = '#explore-list button[aria-label="Poliwhirl, Pokédex number 61"]';
  await c.wait(`document.querySelector('#explore-dialog').open && document.querySelector(${JSON.stringify(poliwhirl)})`);
  await c.click(poliwhirl);
  await c.wait(`document.querySelector('#search').value==='Poliwhirl ' && document.querySelector('#grid').dataset.loading==='false'`);
  await open('sv03.5-176');
  await info();
  await c.click('#view-pokemon');
  await c.wait(`!history.state?.chaseViewer && document.querySelector('#viewer').hidden && document.querySelector('#grid').dataset.loading==='false'`);
  const afterDiscovery = await counters();
  await c.click('#search-clear');
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:sv03.5-176' && !history.state?.chaseInfo`);
  await close();
  assert.deepEqual(await ids(), ['en:sv03.5-061','en:sv03.5-176']);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Poliwhirl ');
  assert.equal(await c.evaluate(`document.querySelector('#search-clear').hidden`), false);
  assert.equal((await counters()).searches, afterDiscovery.searches);
  await c.click('#search-clear');
  await c.wait(`document.querySelector('#explore-dialog').open && !history.state?.chaseSearch`);
  await c.click('#explore-close');
  await c.wait(`!history.state?.chaseSheet`);
  console.log('PASS clearing an identical sprite search restores the card, original search controls, and Pokédex');

  await c.click('#menu-toggle');
  await c.click('#explore-sets');
  const set151 = '#explore-list button[aria-label^="151,"]';
  await c.wait(`document.querySelector(${JSON.stringify(set151)})`);
  await c.click(set151);
  await c.wait(`history.state?.chaseSetSelection?.id==='sv03.5' && !document.querySelector('#search-count').hidden`);
  await open('sv03.5-176'); await info();
  await c.evaluate(`searchOutcome='empty'`);
  await c.click('#view-set');
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#search-count').textContent==='0'`);
  const afterEmptySet = await counters();
  await c.click('#search-clear');
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:sv03.5-176'`);
  await close();
  assert.deepEqual(await ids(), ['en:sv03.5-061','en:sv03.5-176']);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"151"');
  assert.equal(await c.evaluate(`document.querySelector('#search-clear').hidden`), false);
  assert.equal((await counters()).searches, afterEmptySet.searches);
  await c.click('#search-clear');
  await c.wait(`document.querySelector('#explore-dialog').open && !history.state?.chaseSearch`);
  await c.click('#explore-close');
  await c.wait(`!history.state?.chaseSheet`);
  await c.evaluate(`searchOutcome='normal'`);
  console.log('PASS an empty set discovery leaves the original set results, card and Clear action available');

  await submit('artist:"Gemi"');
  const originalArtistCards = await ids();
  await open('sv03.5-176'); await info();
  await c.evaluate(`searchOutcome='failed'`);
  await c.click('#view-artist');
  await c.wait(`document.querySelector('#viewer').hidden && !document.querySelector('#search-retry').hidden && !document.querySelector('#search-clear').hidden`);
  const afterFailedArtist = await counters();
  await back();
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:sv03.5-176'`);
  await c.evaluate('history.forward()');
  await c.wait(`document.querySelector('#viewer').hidden && !document.querySelector('#search-retry').hidden && !document.querySelector('#search-clear').hidden`);
  assert.deepEqual(await ids(), [], 'Forward restores the failed search instead of the original results');
  await back();
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:sv03.5-176'`);
  await close();
  assert.deepEqual(await ids(), originalArtistCards);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'artist:"Gemi"');
  assert.equal(await c.evaluate(`document.querySelector('#search-clear').hidden`), false);
  assert.equal((await counters()).searches, afterFailedArtist.searches);
  await clear();
  await c.evaluate(`searchOutcome='normal'`);
  console.log('PASS Back and Forward keep the failed artist discovery separate from the original typed search and Clear action');

  const shared = await c.evaluate(`ChaseShare.createSnapshot(location.origin,['sv03.5-176','base1-58']).url`);
  await c.send('Page.navigate', {url:shared});
  await c.wait(`document.body.classList.contains('is-shared') && document.querySelector('#grid .card-tile')?.dataset.id==='en:sv03.5-176'`);
  await open('sv03.5-176');
  await c.wait(`document.querySelector('#card-info-artist').textContent==='Gemi'`);
  await info(); await c.click('#view-set');
  await c.wait(`!document.body.classList.contains('is-shared') && document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`location.hash`), '');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"151"');
  await back();
  await c.wait(`document.body.classList.contains('is-shared') && !document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:sv03.5-176');
  assert.deepEqual(await ids(), ['en:sv03.5-176','en:base1-58']);
  await info(); await c.click('#view-pokemon');
  await c.wait(`!document.body.classList.contains('is-shared') && document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Poliwhirl ');
  await back();
  await c.wait(`document.body.classList.contains('is-shared') && !document.querySelector('#viewer').hidden`);
  assert.deepEqual(c.errors, []);
  console.log('PASS discovery from a shared list and Back to its unchanged source card');
} finally { await c.close(); }
