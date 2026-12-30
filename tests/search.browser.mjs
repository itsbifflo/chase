import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5522/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const ids = () => c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`);
const skeletonsVisible = () => c.evaluate(`!document.querySelector('#search-loading').hidden`);
const savedIds = ['en:saved-starred', 'en:saved-other'];
const queries = () => c.evaluate(`searchCalls.map(call => call.query)`);
const input = value => c.evaluate(`document.querySelector('#search').value=${JSON.stringify(value)}; document.querySelector('#search').dispatchEvent(new Event('input'));`);
const resolve = (index, id) => c.evaluate(`searchCalls[${index}].resolve(${id ? `[{id:'en:'+${JSON.stringify(id)},card:fixtureCard(${JSON.stringify(id)})}]` : '[]'})`);
const action = async (id, disabled = false) => {
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#search-form button'))
    .filter(button => !button.hidden).map(button => ({id:button.id,disabled:button.disabled,label:button.getAttribute('aria-label')}))`),
  [{id,disabled,label:id==='search-clear' ? 'Clear search' : 'Search'}]);
};
const enter = async (selector = '#search') => {
  await c.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  await c.send('Input.dispatchKeyEvent', {type:'rawKeyDown', key:'Enter', code:'Enter', windowsVirtualKeyCode:13});
  await c.send('Input.dispatchKeyEvent', {type:'char', text:'\r', unmodifiedText:'\r', key:'Enter', code:'Enter', windowsVirtualKeyCode:13});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp', key:'Enter', code:'Enter', windowsVirtualKeyCode:13});
};
const escape = async () => {
  await c.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
};
const searchSelection = () => c.evaluate(`(() => {
  const input=document.querySelector('#search');
  return {focused:document.activeElement===input,start:input.selectionStart,end:input.selectionEnd};
})()`);
const pointInSearch = () => c.evaluate(`(() => {
  const rect=document.querySelector('#search').getBoundingClientRect();
  return {x:rect.left+1,y:rect.top+rect.height/2};
})()`);
const clickSearchStart = async touch => {
  const point = await pointInSearch();
  if (touch) {
    await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[point]});
    await c.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  } else {
    await c.send('Input.dispatchMouseEvent', {type:'mousePressed',button:'left',clickCount:1,...point});
    await c.send('Input.dispatchMouseEvent', {type:'mouseReleased',button:'left',clickCount:1,...point});
  }
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', {source:`delete Navigator.prototype.serviceWorker;`});
  await c.send('Network.setBlockedURLs', {urls:['https://api.tcgdex.net/*', 'https://assets.tcgdex.net/*']});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280, height:900, deviceScaleFactor:1, mobile:false});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`typeof ChaseDB !== 'undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  await c.evaluate(`(async () => {
    window.fixtureCard = id => ({id,language:'en',name:id,localId:'1',image:null,setName:'',tcgplayerPrice:null});
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    await ChaseDB.restoreBackup(['saved-starred','saved-other'].map((id,order) => ({id:'en:'+id,card:fixtureCard(id),blob,starred:order===0,note:'',order,createdAt:1})));
    ChaseCards.detail = async card => card;
    ChaseCards.imageURL = () => '/assets/icon-192.png';
    window.searchCalls = [];
    // Deliberately ignore abort signals so the UI must discard obsolete completions.
    ChaseCards.search = (query,signal) => new Promise((resolve,reject) => searchCalls.push({query,signal,resolve,reject}));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), ['en:saved-starred']);
  await c.selectList();
  assert.deepEqual(await ids(), savedIds);
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  await action('search-submit', true);

  await input('snor');
  await pause(400);
  await input('  snorlax  ');
  await pause(400);
  assert.deepEqual(await queries(), []);
  assert.deepEqual(await ids(), savedIds);
  await action('search-submit');
  console.log('PASS typing through pauses sends no searches and preserves the saved list');

  await enter('#search-submit');
  assert.deepEqual(await queries(), ['snorlax  ']);
  assert.equal(await c.evaluate(`document.querySelector('#grid').dataset.loading`), 'true');
  assert.equal(await skeletonsVisible(), true);
  assert.deepEqual(await c.evaluate(`[
    document.querySelector('#search-loading').getAttribute('aria-hidden'),
    document.querySelector('#grid').getAttribute('aria-busy'),
    document.querySelector('#search-status[role="status"].sr-only').textContent,
    document.querySelector('#empty').hidden
  ]`), ['true', 'true', 'Searching…', true]);
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  await action('search-clear');
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search-clear');
  await c.click('#search-submit');
  await c.evaluate(`document.querySelector('#search-form').requestSubmit()`);
  await enter();
  assert.deepEqual(await queries(), ['snorlax  ']);
  console.log('PASS Search preserves the trailing word boundary once and blocks duplicate pending requests');

  const loadingLayout = `(() => {
    const content = document.querySelector('#content');
    const grid = document.querySelector('#search-loading');
    const tiles = Array.from(grid.children, tile => tile.getBoundingClientRect());
    const first = tiles[0];
    const last = tiles.at(-1);
    const columns = tiles.filter(tile => tile.top===first.top).length;
    const rows = tiles.length / columns;
    const bottom = grid.getBoundingClientRect().bottom;
    const style = getComputedStyle(grid);
    const gap = parseFloat(style.rowGap);
    const columnGap = parseFloat(style.columnGap);
    const rowGaps = rows > 1 && Array.from({length: rows - 1}, (_, row) =>
      Math.abs(tiles[(row + 1) * columns].top - tiles[row * columns].bottom - gap) < 1
    ).every(Boolean);
    const columnGaps = columns > 1 && Array.from({length: columns - 1}, (_, column) =>
      Math.abs(tiles[column + 1].left - tiles[column].right - columnGap) < 1
    ).every(Boolean);
    return {columns, cardProportions:Math.abs(first.height-first.width*825/600)<1,
      rowGaps, columnGaps,
      fillsViewport:Math.abs(bottom-content.getBoundingClientRect().bottom)<1 &&
        tiles.length%columns===0 && last.top<bottom && last.bottom+gap>=bottom,
      scrollable:content.scrollHeight>content.clientHeight};
  })()`;
  for (const [width, height, columns] of [[390, 700, 2], [390, 900, 2], [1920, 1080, 8], [1920, 640, 8], [1280, 900, 5]]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width,height,deviceScaleFactor:1,mobile:width===390});
    await c.wait(`${loadingLayout}.fillsViewport`);
    assert.deepEqual(await c.evaluate(loadingLayout), {columns,cardProportions:true,rowGaps:true,columnGaps:true,fillsViewport:true,scrollable:false});
  }
  assert.deepEqual(await c.evaluate(`(() => {
    const style = getComputedStyle(document.querySelector('.search-loading-card'));
    return { borderWidth: style.borderTopWidth, borderStyle: style.borderTopStyle };
  })()`), { borderWidth: '1px', borderStyle: 'solid' });
  await c.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('.search-loading-card'), '::before').animationName`), 'none');
  await c.send('Emulation.setEmulatedMedia', {features:[]});
  console.log('PASS search placeholders match the responsive card grid without scrolling or forced motion');

  await input('poliwhirl');
  await pause(400);
  assert.deepEqual(await queries(), ['snorlax  ']);
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), false);
  await action('search-submit');
  await c.click('#search-submit');
  assert.deepEqual(await queries(), ['snorlax  ','poliwhirl']);
  assert.equal(await c.evaluate(`searchCalls[0].signal.aborted`), true);
  await resolve(0, 'obsolete');
  assert.deepEqual(await ids(), []);
  assert.equal(await c.evaluate(`document.querySelector('#grid').dataset.loading`), 'true');
  assert.equal(await skeletonsVisible(), true);
  await resolve(1, 'poliwhirl-result');
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  assert.deepEqual(await ids(), ['en:poliwhirl-result']);
  assert.equal(await skeletonsVisible(), false);
  assert.equal(await c.evaluate(`document.querySelector('#search-status').textContent`), '');
  await action('search-clear');
  console.log('PASS another submitted query cancels the previous search and ignores late responses');

  for (const touch of [false,true]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width:touch?390:1280,height:900,deviceScaleFactor:1,mobile:touch});
    await c.send('Emulation.setTouchEmulationEnabled', {enabled:touch,maxTouchPoints:1});
    await c.evaluate(`{const input=document.querySelector('#search');input.blur();input.setSelectionRange(0,0);}`);
    await clickSearchStart(touch);
    assert.deepEqual(await searchSelection(), {focused:true,start:9,end:9});
    // Space single taps apart so native double-tap word selection does not trigger.
    if (touch) await pause(600);
    await clickSearchStart(touch);
    assert.deepEqual(await searchSelection(), {focused:true,start:0,end:0});
    await c.send('Input.dispatchKeyEvent', {type:'rawKeyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
    await c.send('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39});
    assert.deepEqual(await searchSelection(), {focused:true,start:1,end:1});
    await c.send('Input.dispatchKeyEvent', {type:'rawKeyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39,modifiers:8});
    await c.send('Input.dispatchKeyEvent', {type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39,modifiers:8});
    assert.deepEqual(await searchSelection(), {focused:true,start:1,end:2});
  }
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:false});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await c.evaluate(`document.querySelector('#search-clear').focus();document.querySelector('#search').setSelectionRange(0,0)`);
  await c.send('Input.dispatchKeyEvent', {type:'rawKeyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers:8});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers:8});
  assert.deepEqual(await searchSelection(), {focused:true,start:9,end:9});
  assert.equal((await queries()).length, 2);
  console.log('PASS returning mouse/touch/keyboard focus puts the caret at the end; subsequent positioning and selection remain native');

  const longQuery = 'set:"Scarlet & Violet Surging Sparks" artist:"Mitsuhiro Arita" pikachu Illustration Rare Special Illustration Rare promo 176/191';
  const endVisible = async () => {
    const scroll = await c.evaluate(`(() => {
      const input=document.querySelector('#search');
      return {left:input.scrollLeft,width:input.scrollWidth,visible:input.clientWidth};
    })()`);
    assert.ok(scroll.width>scroll.visible, 'The long query overflows the input');
    assert.ok(scroll.left>=scroll.width-scroll.visible-1, 'The end of the query is visible');
  };
  for (const touch of [false,true]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width:touch?390:1280,height:900,deviceScaleFactor:1,mobile:touch});
    await c.send('Emulation.setTouchEmulationEnabled', {enabled:touch,maxTouchPoints:1});
    await input(longQuery);
    await c.evaluate(`{const input=document.querySelector('#search');input.blur();input.setSelectionRange(0,0);input.scrollLeft=0;}`);
    await clickSearchStart(touch);
    assert.deepEqual(await searchSelection(), {focused:true,start:longQuery.length,end:longQuery.length});
    await endVisible();
    await c.send('Input.insertText', {text:' 176'});
    assert.equal(await c.evaluate(`document.querySelector('#search').value`), longQuery+' 176');
    await endVisible();
    if (touch) await pause(600);
    await clickSearchStart(touch);
    const selection = await searchSelection();
    assert.equal(selection.focused, true);
    assert.equal(selection.start, selection.end);
    assert.ok(selection.end<longQuery.length, 'An already-focused click/tap can edit earlier visible text');
  }
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:false});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await input('poliwhirl');
  assert.equal((await queries()).length, 2);
  console.log('PASS returning to long queries reveals the caret and appended text on desktop/mobile without blocking later cursor positioning');

  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  await c.click('#search-submit');
  await c.evaluate(`document.querySelector('#search-form').requestSubmit()`);
  await enter();
  assert.equal((await queries()).length, 2);
  assert.deepEqual(await ids(), ['en:poliwhirl-result']);
  await input('poliwhirl draft');
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), false);
  await action('search-submit');
  await input('  poliwhirl');
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  await action('search-clear');
  await input('poliwhirl ');
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), false);
  await action('search-submit');
  await input('poliwhirl');
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  assert.equal((await queries()).length, 2);
  console.log('PASS completed searches block duplicate submissions until the query changes, preserving trailing word boundaries');

  await input('poliwhirl 176');
  await pause(400);
  assert.deepEqual(await ids(), ['en:poliwhirl-result']);
  assert.equal((await queries()).length, 2);
  await enter();
  assert.deepEqual(await queries(), ['snorlax  ','poliwhirl','poliwhirl 176']);
  await resolve(2);
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await skeletonsVisible(), false);
  assert.equal(await c.evaluate(`document.querySelector('#empty').textContent`), 'No matching cards.');
  assert.equal(await c.evaluate(`document.querySelector('#empty').getAttribute('role')`), null);
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  await action('search-clear');
  await c.evaluate(`document.querySelector('#search-form').requestSubmit()`);
  await enter();
  await c.evaluate(`window.dispatchEvent(new Event('online'))`);
  assert.equal((await queries()).length, 3);
  console.log('PASS Enter submits; empty results and reconnects never trigger automatic searches');

  await input('pikachu');
  await c.click('#search-submit');
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);
  assert.equal(await skeletonsVisible(), false);
  await action('search-submit', true);
  assert.equal(await c.evaluate(`searchCalls[3].signal.aborted`), true);
  assert.deepEqual(await ids(), savedIds);
  assert.equal(await c.evaluate(`document.querySelector('#starred-filter').getAttribute('aria-pressed')`), 'false');
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search');
  await resolve(3, 'late-after-clear');
  assert.deepEqual(await ids(), savedIds);
  console.log('PASS clearing cancels loading, rejects late results and restores the selected saved view');

  await input('failed');
  await c.click('#search-submit');
  await c.evaluate(`document.querySelector('#search-clear').focus()`);
  await c.evaluate(`searchCalls[4].reject(new Error('Fixture search failure'))`);
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await skeletonsVisible(), false);
  assert.equal(await c.evaluate(`document.querySelector('#empty').textContent`), "Couldn't search.");
  assert.equal(await c.evaluate(`document.querySelector('#empty').getAttribute('role')`), 'alert');
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  await action('search-clear');
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search-clear');
  assert.deepEqual(await c.evaluate(`(() => {
    const empty = document.querySelector('#empty').getBoundingClientRect();
    const retry = document.querySelector('#search-retry');
    const box = retry.getBoundingClientRect();
    return {
      hidden: retry.hidden,
      label: retry.querySelector('.sheet-option-label')?.textContent,
      belowTextGap: Math.round(box.top - empty.bottom)
    };
  })()`), { hidden: false, label: 'Try Again', belowTextGap: 20 });
  await c.evaluate(`window.dispatchEvent(new Event('online'))`);
  assert.equal((await queries()).length, 5);
  await c.evaluate(`(() => {
    window.skeletonFlashes = 0;
    const loading = document.querySelector('#search-loading');
    window.skeletonObserver = new MutationObserver(() => { if (!loading.hidden) window.skeletonFlashes++; });
    window.skeletonObserver.observe(loading, { attributes: true, attributeFilter: ['hidden'] });
  })()`);
  await c.evaluate(`document.querySelector('#search-retry').focus()`);
  await c.click('#search-retry');
  assert.equal((await queries()).length, 6);
  assert.deepEqual(await c.evaluate(`(() => {
    const retry = document.querySelector('#search-retry');
    const grid = document.querySelector('#grid');
    return {
      retryHidden: retry.hidden,
      retryDisabled: retry.disabled,
      retryBusy: retry.classList.contains('is-busy'),
      retryOpacity: getComputedStyle(retry).opacity,
      emptyHidden: document.querySelector('#empty').hidden,
      emptyText: document.querySelector('#empty').textContent,
      skeletonsHidden: document.querySelector('#search-loading').hidden,
      loading: grid.dataset.loading,
      busy: grid.getAttribute('aria-busy'),
      status: document.querySelector('#search-status').textContent
    };
  })()`), {
    retryHidden: false, retryDisabled: true, retryBusy: false, retryOpacity: '1',
    emptyHidden: false, emptyText: "Couldn't search.", skeletonsHidden: true,
    loading: 'true', busy: 'true', status: 'Searching…'
  });
  await c.click('#search-retry');
  await enter();
  assert.equal((await queries()).length, 6, 'Duplicate clicks and Enter are ignored while retry is in flight');
  await c.wait(`document.querySelector('#search-retry').classList.contains('is-busy')`);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#search-retry .icon')).animationName`), 'spin');
  await c.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#search-retry .icon')).animationName`), 'none');
  await c.send('Emulation.setEmulatedMedia', {features:[]});
  await c.evaluate(`Object.defineProperty(navigator, 'onLine', { configurable: true, value: false }); searchCalls[5].reject(new Error('Fixture offline'));`);
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`document.querySelector('#empty').textContent`), 'Search needs an internet connection.');
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').hidden`), false);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').disabled`), false);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').classList.contains('is-busy')`), false);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search-retry', 'Failed retry restores focus to Try Again');
  await c.click('#search-retry');
  assert.equal((await queries()).length, 6, 'Offline Try Again short-circuits without calling search');
  assert.equal(await c.evaluate(`window.skeletonFlashes`), 0, 'Retrying never flashes the search skeleton grid');
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').disabled`), false);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search-retry');
  await action('search-clear');
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').hidden`), true);
  assert.deepEqual(await ids(), savedIds);
  await c.evaluate(`history.forward()`);
  await c.wait(`history.state?.chaseSearch==='failed' && !document.querySelector('#search-retry').hidden`);
  await c.evaluate(`Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });`);
  await c.evaluate(`document.querySelector('#search-retry').focus()`);
  await c.click('#search-retry');
  assert.equal((await queries()).length, 7);
  assert.equal(await c.evaluate(`window.skeletonFlashes`), 0);
  await resolve(6, 'retry-result');
  assert.deepEqual(await ids(), ['en:retry-result']);
  assert.equal(await c.evaluate(`document.activeElement.dataset.id`), 'en:retry-result', 'Successful retry moves focus from hidden Try Again onto the first result');
  assert.equal(await c.evaluate(`document.querySelector('#empty').getAttribute('role')`), null);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').hidden`), true);
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  await action('search-clear');
  console.log('PASS failures keep Clear in Search and retry in place with delayed spinner and offline short-circuit');

  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer`);
  await c.click('#card-info-toggle');
  await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden && history.state?.chaseInfo`);
  await escape();
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseInfo`);
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), false);
  assert.equal(await c.evaluate(`history.state.chaseSearch`), 'failed');
  await escape();
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  assert.deepEqual(await ids(), ['en:retry-result']);
  await c.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27,autoRepeat:true});
  await c.send('Input.dispatchKeyEvent', {type:'keyUp', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
  assert.deepEqual(await ids(), ['en:retry-result']);
  await input('edited draft');
  await c.evaluate(`document.activeElement.blur()`);
  await escape();
  await c.wait(`!history.state?.chaseSearch`);
  assert.deepEqual(await ids(), savedIds);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '');
  await action('search-submit', true);
  await c.evaluate(`history.forward()`);
  await c.wait(`history.state?.chaseSearch==='failed' && document.querySelector('#grid .card-tile')?.dataset.id==='en:retry-result'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'failed');
  assert.equal((await queries()).length, 7);
  console.log('PASS Escape closes info, then the viewer, then search results with an unfocused draft; held Escape preserves results and Forward restores them');

  await input('   ');
  await c.wait(`!history.state?.chaseSearch`);
  await c.evaluate(`document.querySelector('#search-form').requestSubmit()`);
  await enter();
  assert.equal((await queries()).length, 7);
  assert.deepEqual(await ids(), savedIds);
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  await input('escape draft');
  await c.evaluate(`document.querySelector('#search').focus()`);
  await escape();
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '');
  assert.deepEqual(await ids(), savedIds);
  console.log('PASS whitespace and Escape return to saved cards without a request');

  await input('touch search');
  const buttonPositions = new Map();
  for (const width of [320,390,768,1280]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width, height:900, deviceScaleFactor:1, mobile:width<640});
    const layout = await c.evaluate(`(() => {
      const form=document.querySelector('#search-form').getBoundingClientRect();
      const controls=Array.from(document.querySelectorAll('#search,#search-count,#search-form button'))
        .filter(element => !element.hidden).map(element => element.getBoundingClientRect());
      return {width:form.width,center:form.left+form.width/2,viewport:innerWidth,
        overflow:document.documentElement.scrollWidth>innerWidth,
        fit:controls.every(rect => rect.left>=form.left && rect.right<=form.right && rect.width>0)};
    })()`);
    assert.equal(layout.overflow, false);
    assert.equal(layout.fit, true);
    assert.ok(Math.abs(layout.center-width/2)<1);
    assert.equal(layout.width, Math.min(640,width-(width>=848?32:24)));
    buttonPositions.set(width, await c.evaluate(`document.querySelector('#search-submit').getBoundingClientRect().toJSON()`));
  }
  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:900,deviceScaleFactor:1,mobile:true});
  await c.send('Emulation.setTouchEmulationEnabled', {enabled:true,maxTouchPoints:1});
  const point = await c.evaluate(`(() => {const r=document.querySelector('#search-submit').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[point]});
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await c.wait(`searchCalls.length===8`);
  await pause(100);
  assert.deepEqual((await queries()).slice(-1), ['touch search']);
  await resolve(7, 'touch-result');
  assert.deepEqual(await ids(), ['en:touch-result']);
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);
  await action('search-clear');
  for (const width of [320,390,768,1280]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width,height:900,deviceScaleFactor:1,mobile:width<640});
    assert.deepEqual(await c.evaluate(`document.querySelector('#search-clear').getBoundingClientRect().toJSON()`), buttonPositions.get(width));
    assert.equal(await c.evaluate(`document.documentElement.scrollWidth>innerWidth`), false);
  }
  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:900,deviceScaleFactor:1,mobile:true});
  await c.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[point]});
  await c.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await c.wait(`!history.state?.chaseSearch`);
  await action('search-submit', true);
  assert.deepEqual(await ids(), savedIds);
  assert.equal((await queries()).length, 8);
  console.log('PASS phone/tablet/desktop actions keep the same position; touch submits once, then clears');

  await input('escape loading');
  await enter();
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search');
  await escape();
  await c.wait(`!history.state?.chaseSearch`);
  assert.equal(await c.evaluate(`searchCalls[8].signal.aborted`), true);
  assert.deepEqual(await ids(), savedIds);
  await resolve(8, 'late-after-escape');
  assert.deepEqual(await ids(), savedIds);
  await action('search-submit', true);
  console.log('PASS Escape after submitting cancels loading and ignores a late response without requiring search focus');

  await input('enter retry');
  await c.click('#search-submit');
  await c.evaluate(`searchCalls[9].reject(new Error('Fixture enter retry failure'))`);
  await c.wait(`!document.querySelector('#search-retry').hidden`);
  await c.evaluate(`window.skeletonFlashes = 0`);
  await enter();
  assert.equal((await queries()).length, 11);
  assert.equal(await c.evaluate(`window.skeletonFlashes`), 0);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').hidden`), false);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').disabled`), true);
  assert.equal(await c.evaluate(`document.querySelector('#search-status').textContent`), 'Searching…');
  await c.evaluate(`searchCalls[10].reject(new Error('Fixture identical retry failure'))`);
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search-status').textContent`), "Couldn't search.", 'An identical retry failure still announces completion');
  await enter();
  assert.equal((await queries()).length, 12);
  assert.equal(await c.evaluate(`document.querySelector('#search-status').textContent`), 'Searching…');
  await resolve(11, 'enter-retry-result');
  assert.deepEqual(await ids(), ['en:enter-retry-result']);
  assert.equal(await c.evaluate(`document.querySelector('#search-status').textContent`), '');
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').hidden`), true);
  console.log('PASS pressing Enter on an unchanged failed search retries in place and announces identical failures');

  await input('cancel retry');
  await c.click('#search-submit');
  await c.evaluate(`searchCalls[12].reject(new Error('Fixture cancel retry failure'))`);
  await c.wait(`!document.querySelector('#search-retry').hidden`);
  await c.evaluate(`document.querySelector('#search-retry').focus()`);
  await c.click('#search-retry');
  await c.wait(`document.querySelector('#search-retry').classList.contains('is-busy')`);
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);
  assert.equal(await c.evaluate(`searchCalls[13].signal.aborted`), true);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').disabled`), false);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').classList.contains('is-busy')`), false);
  assert.deepEqual(await ids(), savedIds);
  await resolve(13, 'late-after-retry-clear');
  assert.deepEqual(await ids(), savedIds);
  await c.evaluate(`history.forward()`);
  await c.wait(`history.state?.chaseSearch==='cancel retry' && !document.querySelector('#search-retry').hidden`);
  await c.evaluate(`document.querySelector('#search-retry').focus()`);
  await c.click('#search-retry');
  await resolve(14);
  await c.wait(`document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`document.querySelector('#empty').textContent`), 'No matching cards.');
  assert.equal(await c.evaluate(`document.querySelector('#empty').getAttribute('role')`), null);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').hidden`), true);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search-clear', 'Zero-result retry moves focus to Clear search');
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);

  // Going Forward into a card viewer entry while an in-place retry is pending awaits the retry instead of erasing the viewer entry.
  await input('viewer retry');
  await c.click('#search-submit');
  await resolve(15, 'viewer-retry-card');
  await c.wait(`document.querySelector('#grid .card-tile')?.dataset.id==='en:viewer-retry-card'`);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:viewer-retry-card'`);
  await c.evaluate(`history.back()`);
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer && history.state?.chaseSearch==='viewer retry'`);
  await c.send('Page.reload');
  await c.wait(`typeof ChaseCards !== 'undefined' && document.querySelector('#grid').dataset.loading==='false' && !history.state?.chaseSearch`);
  await c.evaluate(`(() => {
    window.fixtureCard = id => ({id,language:'en',name:id,localId:'1',image:null,setName:'',tcgplayerPrice:null});
    ChaseCards.detail = async card => card;
    ChaseCards.imageURL = () => '/assets/icon-192.png';
    window.reloadSearchCalls = [];
    ChaseCards.search = (query, signal) => new Promise((resolve, reject) => reloadSearchCalls.push({ query, signal, resolve, reject }));
  })()`);
  await c.evaluate(`history.forward()`);
  await c.wait(`history.state?.chaseSearch==='viewer retry' && !document.querySelector('#search-retry').hidden`);
  await c.evaluate(`document.querySelector('#search-retry').focus()`);
  await c.click('#search-retry');
  await c.wait(`window.reloadSearchCalls.length===1 && document.querySelector('#search-retry').disabled`);
  await c.evaluate(`history.forward()`);
  await c.wait(`history.state?.chaseViewer==='en:viewer-retry-card'`);
  await c.evaluate(`window.reloadSearchCalls[0].resolve([{id:'en:viewer-retry-card',card:fixtureCard('viewer-retry-card')}])`);
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:viewer-retry-card'`);
  assert.equal(await c.evaluate(`document.querySelector('#grid .card-tile')?.dataset.id`), 'en:viewer-retry-card');
  assert.equal(await c.evaluate(`document.querySelector('#viewer').contains(document.activeElement)`), true, 'Viewer owns focus instead of search retry restoring focus to the grid');
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);

  // Clearing while Forward viewer restoration is awaiting a retry returns cleanly to saved cards without leaving stale search state.
  await c.evaluate(`history.forward()`);
  await c.wait(`history.state?.chaseSearch==='viewer retry'`);
  await c.evaluate(`window.reloadSearchCalls.length = 0`);
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);
  await input('clear forward');
  await c.click('#search-submit');
  await c.evaluate(`window.reloadSearchCalls[0].resolve([{id:'en:clear-forward-card',card:fixtureCard('clear-forward-card')}])`);
  await c.wait(`document.querySelector('#grid .card-tile')?.dataset.id==='en:clear-forward-card'`);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden && history.state?.chaseViewer==='en:clear-forward-card'`);
  await c.evaluate(`history.back()`);
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer && history.state?.chaseSearch==='clear forward'`);
  await c.send('Page.reload');
  await c.wait(`typeof ChaseCards !== 'undefined' && document.querySelector('#grid').dataset.loading==='false' && !history.state?.chaseSearch`);
  await c.evaluate(`(() => {
    window.fixtureCard = id => ({id,language:'en',name:id,localId:'1',image:null,setName:'',tcgplayerPrice:null});
    ChaseCards.detail = async card => card;
    ChaseCards.imageURL = () => '/assets/icon-192.png';
    window.reloadSearchCalls = [];
    ChaseCards.search = (query, signal) => new Promise((resolve, reject) => reloadSearchCalls.push({ query, signal, resolve, reject }));
  })()`);
  await c.evaluate(`history.forward()`);
  await c.wait(`history.state?.chaseSearch==='clear forward' && !document.querySelector('#search-retry').hidden`);
  await c.click('#search-retry');
  await c.wait(`window.reloadSearchCalls.length===1 && document.querySelector('#search-retry').disabled`);
  await c.evaluate(`history.forward()`);
  await c.wait(`history.state?.chaseViewer==='en:clear-forward-card'`);
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch && !history.state?.chaseViewer`);
  assert.equal(await c.evaluate(`window.reloadSearchCalls[0].signal.aborted`), true);
  assert.deepEqual(await ids(), savedIds);

  await c.evaluate(`(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.skeletonFlashes = 0;
    const loading = document.querySelector('#search-loading');
    window.skeletonObserver = new MutationObserver(() => { if (!loading.hidden) window.skeletonFlashes++; });
    window.skeletonObserver.observe(loading, { attributes: true, attributeFilter: ['hidden'] });
  })()`);
  const beforeOfflineCalls = await c.evaluate(`window.reloadSearchCalls.length`);
  await input('offline fresh');
  await c.click('#search-submit');
  assert.equal(await c.evaluate(`window.reloadSearchCalls.length`), beforeOfflineCalls, 'Offline fresh search short-circuits without calling search');
  assert.equal(await c.evaluate(`window.skeletonFlashes`), 0, 'Offline fresh search never flashes skeletons');
  assert.equal(await c.evaluate(`document.querySelector('#empty').textContent`), 'Search needs an internet connection.');
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').hidden`), false);
  assert.equal(await c.evaluate(`document.querySelector('#grid').dataset.loading`), 'false');
  await action('search-clear');
  await c.evaluate(`window.skeletonObserver.disconnect(); Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });`);
  console.log('PASS clearing cancels in-flight retries, Forward preserves viewer entries during retry, zero-result retries clear errors, and offline searches never flash skeletons');
  assert.deepEqual(c.errors, []);
} finally {
  await c.close();
}
