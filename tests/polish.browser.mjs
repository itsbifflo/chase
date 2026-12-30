import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5522/';
const artwork = (await readFile(new URL('../assets/icon-512.png', import.meta.url))).toString('base64');
const held = new Map();
c.on('Fetch.requestPaused', ({ requestId, request }) => held.set(new URL(request.url).pathname, requestId));
const release = async path => {
  assert.ok(held.has(path), `Expected artwork request ${path}`);
  await c.send('Fetch.fulfillRequest', { requestId: held.get(path), responseCode: 200, body: artwork,
    responseHeaders: [{ name: 'Content-Type', value: 'image/png' }] });
  held.delete(path);
};
const close = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
const screenshot = async name => {
  const { data } = await c.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(`/private/tmp/chase-${name}.png`, Buffer.from(data, 'base64'));
};
const mouse = (type, point, buttons = 1) => c.send('Input.dispatchMouseEvent', {
  type, ...point, button: 'left', buttons, clickCount: 1
});
const typography = selector => c.evaluate(`(() => {
  const { color, fontSize } = getComputedStyle(document.querySelector(${JSON.stringify(selector)}));
  return { color, fontSize };
})()`);

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    window.mockViewportHeight = null;
    const height = Object.getOwnPropertyDescriptor(VisualViewport.prototype, 'height').get;
    Object.defineProperty(visualViewport, 'height', {get: () => mockViewportHeight ?? height.call(visualViewport)});
    window.resizeKeyboard = height => { mockViewportHeight = height; visualViewport.dispatchEvent(new Event('resize')); };
  ` });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await c.send('Network.setBlockedURLs', { urls: ['https://api.tcgdex.net/*', 'https://assets.tcgdex.net/*'] });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*/polish-fixture/*' }] });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`document.querySelector('#grid').dataset.loading === 'false'`);
  const emptyTypography = await typography('#empty-list-prompt');
  assert.deepEqual(emptyTypography, { color: 'rgb(154, 162, 181)', fontSize: '14px' });
  await c.click('#starred-filter');
  await c.wait(`document.querySelector('#empty').textContent === 'No starred cards.'`);
  assert.deepEqual(await typography('#empty'), emptyTypography);
  await c.click('#list-filter');
  await c.wait(`!history.state?.chaseStarred && document.querySelector('#empty-list-prompt')`);
  const focus = await c.evaluate(`(() => {
    const input = document.querySelector('#search'); input.focus();
    resizeKeyboard(innerHeight - 60); const addressBar = document.activeElement === input;
    resizeKeyboard(innerHeight); const beforeKeyboard = document.activeElement === input;
    resizeKeyboard(innerHeight - 300); const opened = document.activeElement === input;
    resizeKeyboard(innerHeight); const dismissed = document.activeElement !== input;
    mockViewportHeight = null;
    return {addressBar, beforeKeyboard, opened, dismissed};
  })()`);
  assert.deepEqual(focus, { addressBar: true, beforeKeyboard: true, opened: true, dismissed: true });
  console.log('PASS keyboard dismissal blurs search; address-bar resizing keeps focus');

  await c.evaluate(`(async () => {
    window.fixtureCard = id => ({id:'polish-'+id,language:'en',name:id==='missing' ? 'Card without available artwork' : 'Card '+id,
      localId:'25',image:null,setName:'',tcgplayerPrice:null});
    const blob = await (await fetch('/assets/icon-512.png')).blob();
    await ChaseDB.restoreBackup(['A','B','C','missing'].map((id,order) => ({id:'en:polish-'+id,card:fixtureCard(id),blob,starred:false,note:'',order,createdAt:1})));
    window.originalImage = ChaseDB.image;
    window.releaseSaved = {};
    ChaseDB.image = id => id.endsWith('missing') ? Promise.resolve(null) : new Promise(resolve => {
      releaseSaved[id] = () => originalImage(id).then(resolve);
    });
    ChaseCards.detail = async card => card;
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`Object.keys(releaseSaved).length===3 && !document.querySelector('#grid .card-tile:last-child .card-label').hidden`);
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile')).slice(0,3).every(tile =>
    tile.classList.contains('is-loading') && tile.querySelector('.card-label').hidden && getComputedStyle(tile,'::before').animationName==='shimmer')`), true);
  await screenshot('loading-mobile');
  await c.evaluate(`Promise.all(Object.values(releaseSaved).map(release => release()))`);
  await c.wait(`Array.from(document.querySelectorAll('#grid .card-tile')).slice(0,3).every(tile =>
    !tile.classList.contains('is-loading') && tile.querySelector('img').naturalWidth===512 && tile.querySelector('.card-label').hidden)`);
  const labelCenter = await c.evaluate(`(() => {
    const tile=document.querySelector('#grid .card-tile:last-child'), rect=tile.getBoundingClientRect();
    const label=tile.querySelector('.card-label');
    const range=document.createRange(); range.selectNodeContents(label);
    const text=range.getBoundingClientRect();
    const nameLength=fixtureCard('missing').name.length;
    range.setEnd(label.firstChild, nameLength);
    const nameLines=Array.from(range.getClientRects());
    range.setEnd(label.firstChild, label.firstChild.length);
    range.setStart(label.firstChild, nameLength+1);
    const number=range.getBoundingClientRect();
    return {x:Math.abs(text.left+text.width/2-rect.left-rect.width/2), y:Math.abs(text.top+text.height/2-rect.top-rect.height/2),
      nameWraps:nameLines.length>1, numberBelowName:number.width>0 && number.top>nameLines.at(-1).top};
  })()`);
  assert.ok(labelCenter.x < 1 && labelCenter.y < 2, JSON.stringify(labelCenter));
  assert.ok(labelCenter.nameWraps && labelCenter.numberBelowName, JSON.stringify(labelCenter));
  assert.deepEqual(await typography('#grid .card-tile:last-child .card-label'), emptyTypography);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#grid .card-tile:last-child .card-label')).overflow`), 'hidden');
  assert.deepEqual(await c.evaluate(`(() => {
    const border = getComputedStyle(document.querySelector('#grid .card-tile:last-child'), '::after');
    return { visible: border.content !== 'none', width: border.borderTopWidth, style: border.borderTopStyle };
  })()`), { visible: true, width: '1px', style: 'solid' });
  console.log('PASS saved artwork shimmers without text flashes; fallback labels center the number below the wrapped name');

  await c.click('#grid .card-tile:last-child');
  for (const width of [320, 390, 1280]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width < 640 });
    await c.wait(`document.querySelector('#viewer-status').textContent==='Image unavailable' && document.querySelector('#viewer-content').dataset.loading==='false'`);
    const layout = await c.evaluate(`(() => {
      const box=document.querySelector('#viewer-placeholder').getBoundingClientRect();
      const name=document.querySelector('#viewer-name').getBoundingClientRect();
      const status=document.querySelector('#viewer-status').getBoundingClientRect();
      return {x:Math.abs(name.left+name.width/2-box.left-box.width/2),
        y:Math.abs((name.top+status.bottom)/2-box.top-box.height/2),
        background:getComputedStyle(document.querySelector('#viewer')).backgroundColor===getComputedStyle(document.documentElement).backgroundColor,
        overflow:document.documentElement.scrollWidth>innerWidth};
    })()`);
    assert.ok(layout.x < 1 && layout.y < 1, JSON.stringify(layout));
    assert.equal(layout.background, true);
    assert.equal(layout.overflow, false);
    assert.deepEqual(await typography('#viewer-name'), emptyTypography);
    assert.deepEqual(await typography('#viewer-status'), emptyTypography);
    if (width === 390) await screenshot('unavailable-mobile');
  }
  await close();
  console.log('PASS empty list and missing artwork text share color and size; fullscreen fallback stays centered');

  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.evaluate(`
    ChaseDB.image = originalImage;
    ChaseCards.search = async () => ['A','pending'].map(id => ({id:'en:polish-'+id,card:fixtureCard(id)}));
    ChaseCards.imageURL = (card,quality='high') => card.id.endsWith('pending') ? '/polish-fixture/pending-'+quality+'.png' : '';
    document.querySelector('#search').value='fixture'; document.querySelector('#search').dispatchEvent(new Event('input'));
    document.querySelector('#search-form').requestSubmit();
  `);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2 && document.querySelector('#grid .card-tile:last-child').classList.contains('is-loading')`);
  assert.deepEqual(await c.evaluate(`(() => {
    const tile=document.querySelector('#grid .card-tile:last-child'), label=tile.querySelector('.card-label'), badge=tile.querySelector('.card-badge');
    const shimmer=getComputedStyle(tile,'::before'), shimmerZ=Number(shimmer.zIndex), border=getComputedStyle(tile,'::after');
    return {visible:!label.hidden,text:label.textContent,aboveShimmer:Number(getComputedStyle(label).zIndex)>shimmerZ,badgeAboveShimmer:Number(getComputedStyle(badge).zIndex)>shimmerZ,
      borderWidth:border.borderTopWidth,borderColor:border.borderTopColor,borderAboveShimmer:Number(border.zIndex)>shimmerZ,borderMask:border.maskComposite};
  })()`), {visible:true,text:'Card pending\n25',aboveShimmer:true,badgeAboveShimmer:true,borderWidth:'1px',borderColor:'rgba(0, 0, 0, 0)',borderAboveShimmer:true,borderMask:'exclude, exclude'});
  await screenshot('search-loading-mobile');
  assert.equal(await c.evaluate(`!document.querySelector('#grid .card-tile:first-child .saved-badge').hidden &&
    document.querySelector('#grid .card-tile:first-child .saved-badge .icon').textContent==='collections_bookmark'`), true);
  await c.click('#grid .card-tile:last-child');
  await c.wait(`document.querySelector('#viewer-content').classList.contains('is-loading')`);
  assert.deepEqual(await c.evaluate(`(() => {
    const placeholder = document.querySelector('#viewer-placeholder');
    const style = getComputedStyle(placeholder);
    return { visible: getComputedStyle(document.querySelector('#viewer-name')).visibility,
      borderWidth: style.borderTopWidth, overflow: style.overflow, isolation: style.isolation,
      shimmer: getComputedStyle(placeholder, '::before').animationName };
  })()`), { visible: 'visible', borderWidth: '1px', overflow: 'hidden', isolation: 'isolate', shimmer: 'shimmer' });
  await screenshot('viewer-loading-mobile');
  await release('/polish-fixture/pending-high.png');
  await c.wait(`document.querySelector('#viewer-placeholder').hidden && !document.querySelector('#viewer-content').classList.contains('is-loading')`);
  await release('/polish-fixture/pending-low.png');
  await c.wait(`!document.querySelector('#grid .card-tile:last-child').classList.contains('is-loading')`);
  assert.equal(await c.evaluate(`document.querySelector('#grid .card-tile:last-child .card-label').hidden`), true);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#grid .card-tile:last-child'), '::after').content`), 'none');
  await close();
  const clearPoint = await c.evaluate(`(() => { const r = document.querySelector('#search-clear').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await mouse('mousePressed', clearPoint);
  await mouse('mouseMoved', { x: 1, y: 1 });
  await mouse('mouseReleased', { x: 1, y: 1 }, 0);
  assert.deepEqual(await c.evaluate(`(() => {
    const clear = document.querySelector('#search-clear');
    return { focused: document.activeElement === clear, visible: clear.matches(':focus-visible'), outline: getComputedStyle(clear).outlineStyle };
  })()`), { focused: true, visible: false, outline: 'none' });
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await c.evaluate(`document.querySelector('#search-clear').focus()`);
  assert.deepEqual(await c.evaluate(`(() => {
    const s = getComputedStyle(document.querySelector('#search-clear'));
    return [s.outlineStyle, s.outlineWidth, s.outlineOffset];
  })()`), ['solid', '2px', '-2px']);
  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  assert.deepEqual(await c.evaluate(`(() => {
    const buttons = [document.querySelector('#menu-toggle'), document.querySelector('#card-action'), document.querySelector('#search-retry')];
    buttons.forEach(button => button.classList.add('is-busy'));
    const normal = buttons.map(button => {
      const style = getComputedStyle(button.querySelector('.icon'));
      return [style.animationName, style.animationIterationCount];
    });
    return normal;
  })()`), [['spin', 'infinite'], ['spin', 'infinite'], ['spin', 'infinite']]);
  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.deepEqual(await c.evaluate(`(() => {
    const buttons = [document.querySelector('#menu-toggle'), document.querySelector('#card-action'), document.querySelector('#search-retry')];
    const reduced = buttons.map(button => getComputedStyle(button.querySelector('.icon')).animationName);
    buttons.forEach(button => button.classList.remove('is-busy'));
    return reduced;
  })()`), ['none', 'none', 'none']);
  await c.send('Emulation.setEmulatedMedia', { features: [] });
  console.log('PASS fullscreen loading shimmers, saved badges use Material Symbols, reduced motion stops spinners, and focus rings follow :focus-visible');

  await c.click('#search-clear');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===4 && document.querySelector('#grid img').naturalWidth===512`);
  for (const direction of [1, -1]) {
    const points = await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile')).slice(0,2).map(tile => {
      const r=tile.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};
    })`);
    const start = direction > 0 ? points[0] : points[1];
    const end = direction > 0 ? {...points[1],x:points[1].x+20} : {...points[0],x:points[0].x-20};
    await mouse('mousePressed', start);
    await mouse('mouseMoved', end);
    await c.wait(`document.querySelector('#grid .card-tile.is-reordering')`);
    const edge = await c.evaluate(`(() => {
      const tile=document.querySelector('#grid .card-tile.is-reordering');
      for(const animation of tile.getAnimations()) {animation.pause();animation.currentTime=75;}
      const r=tile.getBoundingClientRect();
      return {expected:tile.dataset.id,actual:document.elementFromPoint(r.right-4,r.top+r.height/2)?.closest('.card-tile')?.dataset.id};
    })()`);
    assert.equal(edge.actual, edge.expected);
    if (direction > 0) await screenshot('reorder-mobile');
    await c.evaluate(`document.querySelector('#grid .card-tile.is-reordering').getAnimations().forEach(animation=>animation.play())`);
    await mouse('mouseReleased', end, 0);
    await c.wait(`!document.body.classList.contains('is-dragging') && !document.querySelector('.is-reordering')`);
  }
  console.log('PASS moving cards keep their full right edge visible in both reorder directions');

  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    let db;
    Object.defineProperty(window,'ChaseDB',{get:()=>db,set:value=>{
      db=value; const original=value.image; window.releaseReload={};
      value.image=id=>new Promise(resolve=>{releaseReload[id]=()=>original(id).then(resolve);});
    }});
  ` });
  await c.send('Page.reload', {});
  await c.wait(`typeof releaseReload !== 'undefined' && Object.keys(releaseReload).length===4 && document.querySelectorAll('#grid .card-tile').length===4`);
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile')).every(tile=>
    tile.classList.contains('is-loading') && tile.querySelector('.card-label').hidden &&
    getComputedStyle(tile.querySelector('img')).visibility==='hidden' &&
    getComputedStyle(tile,'::after').borderTopWidth==='1px')`), true);
  await c.evaluate(`Promise.all(Object.values(releaseReload).map(release=>release()))`);
  await c.wait(`Array.from(document.querySelectorAll('#grid .card-tile')).every(tile=>
    !tile.classList.contains('is-loading') && tile.querySelector('.card-label').hidden &&
    tile.querySelector('img').naturalWidth===512 && getComputedStyle(tile,'::after').content==='none')`);
  assert.deepEqual(c.errors, []);
  console.log('PASS refreshing never displays text labels while local artwork is pending or ready');
} finally {
  await c.close();
}
