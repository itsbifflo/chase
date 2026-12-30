import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5526/';
const evaluate = c.evaluate;
const records = () => evaluate(`ChaseDB.list().then(items=>items.map(({id,starred,hasImage})=>({id,starred,hasImage})))`);
const enabled = () => evaluate(`!document.querySelector('#card-action').disabled`);

try {
  await c.installServiceWorker(appURL);
  await c.send('Network.setBlockedURLs', {urls:['https://api.tcgdex.net/*','https://assets.tcgdex.net/*']});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`document.querySelector('#grid').dataset.loading==='false' && navigator.serviceWorker.controller`);
  await evaluate(`(async()=>{
    window.fixtureCard=id=>({id,language:'en',name:'Card '+id,localId:'1',image:null,setName:'',tcgplayerPrice:null});
    window.artwork=await (await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup(['Z','Y'].map((id,order)=>({id:'en:'+id,card:fixtureCard(id),blob:artwork,starred:false,note:'',order,createdAt:1})));
    ChaseCards.detail=async card=>fixtureCard(card.id);
    ChaseCards.imageURL=card=>card.id==='C'?'':'/assets/icon-192.png';
    ChaseCards.search=async()=>['A','B','C','D','E','F','Z','Y'].map(id=>({id:'en:'+id,card:fixtureCard(id)}));
    window.downloads=[];
    ChaseCards.download=card=>new Promise((resolve,reject)=>downloads.push({card,resolve,reject}));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  await evaluate(`document.querySelector('#search').value='fixture';document.querySelector('#search').dispatchEvent(new Event('input'))`);
  await c.click('#search-submit');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===8`);
  await c.click('#grid .card-tile');
  await evaluate(`document.querySelector('#card-action').click();document.querySelector('#card-action').click();`);
  await c.wait(`downloads.length===1 && !document.querySelector('#card-action').disabled`);
  assert.deepEqual((await records()).find(item=>item.id==='en:A'), {id:'en:A',starred:false,hasImage:false});
  await c.click('#star-card');
  await c.wait(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:A').starred)`);
  await c.click('#viewer-next');
  assert.equal(await enabled(), true);
  await evaluate(`for(let i=0;i<5;i++){document.querySelector('#card-action').click();document.querySelector('#viewer-next').click();}`);
  await c.wait(`downloads.length===4 && ChaseDB.list().then(items=>items.length===8)`);
  assert.deepEqual((await records()).map(item=>item.id), ['en:Z','en:Y','en:A','en:B','en:C','en:D','en:E','en:F']);
  await c.click('#star-card');
  await c.wait(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:Z').starred)`);
  await c.click('#viewer-next');
  await c.click('#card-action');
  await c.wait(`ChaseDB.list().then(items=>!items.some(item=>item.id==='en:Y'))`);
  await c.click('#undo');
  await c.wait(`ChaseDB.list().then(items=>items.some(item=>item.id==='en:Y'))`);
  await evaluate(`(async()=>{await ChaseDB.toggleStar('en:Y');window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`(document.querySelector('#star-card').getAttribute('aria-pressed')==='true')`);
  console.log('PASS cards save before images; same-card stars and rapid additions stay usable with four artwork downloads');

  await evaluate(`downloads.find(item=>item.card.id==='D').resolve(artwork)`);
  await c.wait(`downloads.length===5`);
  await evaluate(`downloads.find(item=>item.card.id==='E').resolve(artwork)`);
  await c.wait(`downloads.length===6`);
  await evaluate(`for(const job of downloads){if(job.card.id==='C')job.reject(new Error('No artwork'));else job.resolve(artwork);}`);
  await c.wait(`ChaseDB.list().then(items=>items.filter(item=>item.hasImage).length===7)`);
  assert.deepEqual((await records()).map(item=>item.id), ['en:Z','en:Y','en:A','en:B','en:C','en:D','en:E','en:F']);
  assert.equal((await records()).find(item=>item.id==='en:A').starred, true, 'image writes preserve stars');
  for (let i = 0; i < 5; i++) await c.click('#viewer-previous');
  await c.wait(`history.state.chaseViewer==='en:C' && !document.querySelector('#card-action').disabled`);
  await c.click('#star-card');
  await c.wait(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:C').starred)`);
  assert.equal(await evaluate(`(async()=>JSON.parse(await (await ChaseBackup.create(await ChaseDB.list())).text()).cards.find(item=>item.id==='C').starred)()`), true);
  console.log('PASS unavailable artwork keeps saved cards, stars, ordering and backup identities');

  // Advance past the 60s retry cooldown and reopen to start an in-flight artwork download that the next restore must invalidate.
  await evaluate(`window.realNow=Date.now;Date.now=()=>realNow()+60001`);
  await c.click('#viewer-close'); await c.wait(`!history.state?.chaseViewer`);
  await c.click('#grid .card-tile:nth-child(3)');
  await c.wait(`downloads.length===7`);
  await c.click('#viewer-close'); await c.wait(`!history.state?.chaseViewer`);
  await c.click('#search-clear'); await c.wait(`!history.state?.chaseSearch`);
  await evaluate(`(async()=>{
    const file=new File([await ChaseBackup.create([])],'empty.txt',{type:'text/plain'});
    Object.defineProperty(document.querySelector('#backup-file'),'files',{configurable:true,value:[file]});
    document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`ChaseDB.list().then(items=>items.length===0) && !document.querySelector('#menu-toggle').disabled`);
  await evaluate(`downloads[6].resolve(artwork);Date.now=realNow`);
  await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`);
  assert.deepEqual(await records(), []);
  assert.equal(await evaluate(`ChaseDB.image('en:C')`), null);
  console.log('PASS restore finishes without waiting for old artwork; late images cannot resurrect deleted cards');

  await evaluate(`document.querySelector('#search').value='fixture';document.querySelector('#search').dispatchEvent(new Event('input'))`);
  await c.click('#search-submit');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===8`);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:A' && !document.querySelector('#card-action').disabled`);
  await evaluate(`(() => {
    const button = document.querySelector('#card-action');
    window.busyFlashes = 0;
    const check = () => {
      if (button.classList.contains('is-busy') || button.querySelector('.icon').textContent === 'progress_activity') window.busyFlashes++;
    };
    window.busyObserver = new MutationObserver(check);
    busyObserver.observe(button, { attributes: true, attributeFilter: ['class'], subtree: true, characterData: true, childList: true });
  })()`);
  await c.click('#card-action');
  await c.wait(`ChaseDB.list().then(items=>items.some(item=>item.id==='en:A')) && !document.querySelector('#card-action').disabled`);
  await evaluate(`new Promise(resolve => setTimeout(resolve, 260))`);
  assert.equal(await evaluate(`busyFlashes`), 0, 'Fast additions must not flash a spinner or leave a late timer running');

  await c.click('#viewer-next');
  await c.wait(`history.state?.chaseViewer==='en:B' && !document.querySelector('#card-action').disabled`);
  await evaluate(`(() => {
    busyObserver.disconnect();
    const append = ChaseDB.append;
    window.fixtureAppends = 0;
    ChaseDB.append = (...args) => {
      fixtureAppends++;
      return new Promise(resolve => { window.finishAdd = () => { ChaseDB.append = append; resolve(append(...args)); }; });
    };
    const button = document.querySelector('#card-action');
    const realTimeout = window.setTimeout;
    window.addSpinnerDelays = [];
    window.busyObservedAt = null;
    window.busyObserver = new MutationObserver(() => {
      if (busyObservedAt === null && button.classList.contains('is-busy')) busyObservedAt = performance.now();
    });
    busyObserver.observe(button, { attributes: true, attributeFilter: ['class'] });
    window.setTimeout = (fn, delay, ...args) => {
      addSpinnerDelays.push(delay);
      return realTimeout(fn, delay, ...args);
    };
    window.addStartedAt = performance.now();
    try { button.click(); } finally { window.setTimeout = realTimeout; }
  })()`);
  await c.wait(`fixtureAppends===1 && document.querySelector('#card-action').disabled`);
  assert.deepEqual(await evaluate(`addSpinnerDelays`), [200], 'Add schedules the spinner after exactly 200ms');
  assert.deepEqual(await evaluate(`(() => {
    const button = document.querySelector('#card-action');
    return { icon: button.querySelector('.icon').textContent, busy: button.classList.contains('is-busy'), disabled: button.disabled };
  })()`), { icon: 'add', busy: false, disabled: true }, 'Add stays free of a spinner before 200ms');
  await c.wait(`busyObservedAt !== null`);
  const spinnerElapsed = await evaluate(`busyObservedAt - addStartedAt`);
  await evaluate(`busyObserver.disconnect()`);
  assert.ok(spinnerElapsed >= 180 && spinnerElapsed < 450,
    `Expected delayed add spinner (~200ms), appeared after ${Math.round(spinnerElapsed)}ms`);
  assert.equal(await evaluate(`document.querySelector('#card-action .icon').textContent`), 'progress_activity');
  await c.click('#viewer-next');
  await c.wait(`history.state?.chaseViewer==='en:C'`);
  assert.deepEqual(await evaluate(`(() => {
    const button = document.querySelector('#card-action');
    return { icon: button.querySelector('.icon').textContent, busy: button.classList.contains('is-busy'), disabled: button.disabled };
  })()`), { icon: 'add', busy: false, disabled: false }, 'Adjacent cards stay unaffected while another add is busy');
  await c.click('#viewer-previous');
  await c.wait(`history.state?.chaseViewer==='en:B'`);
  assert.deepEqual(await evaluate(`(() => {
    const button = document.querySelector('#card-action');
    return { icon: button.querySelector('.icon').textContent, busy: button.classList.contains('is-busy'), disabled: button.disabled };
  })()`), { icon: 'progress_activity', busy: true, disabled: true }, 'Returning to a slow add keeps its spinner active');
  await evaluate(`finishAdd()`);
  await c.wait(`ChaseDB.list().then(items=>items.some(item=>item.id==='en:B')) && !document.querySelector('#card-action').disabled`);
  assert.deepEqual(await evaluate(`(() => {
    const button = document.querySelector('#card-action');
    return { icon: button.querySelector('.icon').textContent, busy: button.classList.contains('is-busy') };
  })()`), { icon: 'delete', busy: false });

  await evaluate(`(() => {
    const button = document.querySelector('#card-action');
    window.busyFlashes = 0;
    const check = () => {
      if (button.classList.contains('is-busy') || button.querySelector('.icon').textContent === 'progress_activity') window.busyFlashes++;
    };
    window.busyObserver = new MutationObserver(check);
    busyObserver.observe(button, { attributes: true, attributeFilter: ['class'], subtree: true, characterData: true, childList: true });
    const remove = ChaseDB.remove;
    window.fixtureRemoves = 0;
    ChaseDB.remove = (...args) => {
      fixtureRemoves++;
      return new Promise(resolve => { window.finishRemove = () => { ChaseDB.remove = remove; resolve(remove(...args)); }; });
    };
  })()`);
  await c.click('#card-action');
  await c.wait(`fixtureRemoves===1 && document.querySelector('#card-action').disabled`);
  assert.deepEqual(await evaluate(`(() => {
    const button = document.querySelector('#card-action');
    return { icon: button.querySelector('.icon').textContent, busy: button.classList.contains('is-busy'), disabled: button.disabled, starDisabled: document.querySelector('#star-card').disabled };
  })()`), { icon: 'delete', busy: false, disabled: true, starDisabled: true });
  await evaluate(`new Promise(resolve => setTimeout(resolve, 260))`);
  assert.deepEqual(await evaluate(`(() => {
    const button = document.querySelector('#card-action');
    return { icon: button.querySelector('.icon').textContent, busy: button.classList.contains('is-busy'), disabled: button.disabled };
  })()`), { icon: 'delete', busy: false, disabled: true }, 'Slow removals still never switch to a spinner');
  await evaluate(`finishRemove()`);
  await c.wait(`ChaseDB.list().then(items=>!items.some(item=>item.id==='en:B')) && !document.querySelector('#card-action').disabled`);
  assert.equal(await evaluate(`busyFlashes`), 0, 'Removals must never show a spinner');
  assert.equal(await evaluate(`document.querySelector('#card-action .icon').textContent`), 'add');
  await evaluate(`busyObserver.disconnect()`);
  await c.click('#viewer-close'); await c.wait(`!history.state?.chaseViewer`);
  await c.click('#search-clear'); await c.wait(`!history.state?.chaseSearch`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1`);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:A' && !document.querySelector('#card-action').disabled`);
  await evaluate(`(() => {
    const button = document.querySelector('#card-action');
    window.busyFlashes = 0;
    window.busyObserver = new MutationObserver(() => {
      if (button.classList.contains('is-busy') || button.querySelector('.icon').textContent === 'progress_activity') window.busyFlashes++;
    });
    busyObserver.observe(button, { attributes: true, attributeFilter: ['class'], subtree: true, characterData: true, childList: true });
  })()`);
  await c.click('#card-action');
  await c.wait(`document.querySelector('#viewer').hidden && ChaseDB.list().then(items=>items.length===0)`);
  assert.equal(await evaluate(`busyFlashes`), 0, 'Saved-collection removal must never flash a spinner');
  await evaluate(`busyObserver.disconnect()`);
  console.log('PASS remove never shows a spinner; add delays its spinner by 200ms');

  await evaluate(`(async()=>{
    ChaseCards.download=async()=>{throw new Error('No artwork')};
    const backup=await ChaseBackup.create([{card:fixtureCard('C'),starred:true}]);
    const file=new File([backup],'imageless.txt',{type:'text/plain'});
    Object.defineProperty(document.querySelector('#backup-file'),'files',{configurable:true,value:[file]});
    document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#job-status').hidden && ChaseDB.list().then(items=>items.length===1 && items[0].card.name==='Card C')`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===1 && !document.querySelector('#grid .card-tile').classList.contains('is-loading')`);
  await c.send('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await c.send('Page.reload', {});
  await c.wait(`typeof ChaseDB!=='undefined' && document.querySelectorAll('#grid .card-tile').length===1 && !document.querySelector('#grid .card-label').hidden`);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#star-card').hidden && !document.querySelector('#star-card').disabled`);
  await c.click('#star-card');
  await c.wait(`ChaseDB.list().then(items=>items[0].starred===false)`);
  await c.click('#card-action');
  await c.wait(`ChaseDB.list().then(items=>items.length===0)`);
  await c.click('#undo');
  await c.wait(`ChaseDB.list().then(items=>items.length===1)`);
  await c.send('Page.reload', {});
  await c.wait(`typeof ChaseDB!=='undefined' && document.querySelectorAll('#grid .card-tile').length===1`);
  assert.deepEqual(await records(), [{id:'en:C',starred:false,hasImage:false}]);
  assert.equal(await evaluate(`ChaseDB.image('en:C')`), null);
  console.log('PASS imageless backup restoration, offline reload, star, removal and Undo persist without artwork');

  // An in-flight Add waiting on network metadata must not append into a collection replaced by another tab.
  await c.send('Network.emulateNetworkConditions', {offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await evaluate(`(() => {
    const makeCard = id => ({ id, language: 'en', name: 'Card ' + id, localId: '99', image: null, setName: 'Fixture', tcgplayerPrice: null });
    ChaseCards.search = async () => [{ id: 'en:late-add', card: { id: 'late-add', language: 'en', name: 'Late Add', localId: '99', image: null } }];
    ChaseCards.detail = card => new Promise(resolve => { window.releaseLateDetail = () => resolve(makeCard(card.id)); });
    const input = document.querySelector('#search');
    input.value = 'Late Add';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#search-form').requestSubmit();
  })()`);
  await c.wait(`document.querySelector('#grid .card-tile')?.dataset.id === 'en:late-add'`);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden && !document.querySelector('#card-action').disabled`);
  await c.click('#card-action');
  await c.wait(`typeof window.releaseLateDetail === 'function'`);
  await evaluate(`(async () => {
    await ChaseDB.restoreBackup([{ id: 'en:replaced', card: { id: 'replaced', language: 'en', name: 'Replaced', localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: null }, starred: true, note: '' }]);
    const ch = new BroadcastChannel('chase-changes');
    ch.postMessage('restored');
    ch.close();
  })()`);
  await c.wait(`ChaseDB.list().then(items => items.length === 1 && items[0].id === 'en:replaced')`);
  await evaluate(`window.releaseLateDetail()`);
  await c.wait(`!document.querySelector('#card-action').disabled`);
  assert.deepEqual(await records(), [{ id: 'en:replaced', starred: true, hasImage: false }],
    'An in-flight Add aborted by another tab restore must not inject its card into the replacement collection');
  console.log('PASS an in-flight Add waiting on metadata does not modify a collection replaced by another tab');
  assert.deepEqual(c.errors, []);
} finally { await c.close(); }
