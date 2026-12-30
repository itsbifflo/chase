import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5524/';
const debugURL = process.argv[3] || 'http://127.0.0.1:9331/';
const font = (await readFile(new URL('../assets/material-symbols-rounded.woff2', import.meta.url))).toString('base64');
const fontURL = new URL('./assets/material-symbols-rounded.woff2', appURL).href;
const checks = `Array.from(document.querySelectorAll('.icon'),icon=>({
  translated:icon.classList.contains('notranslate') && icon.getAttribute('translate')==='no',
  visible:getComputedStyle(icon).visibility,
  weight:getComputedStyle(icon).fontWeight
}))`;

for (const fail of [false, true]) {
  const c = await browserClient(debugURL);
  let held;
  try {
    await c.send('Page.addScriptToEvaluateOnNewDocument', {source:'delete Navigator.prototype.serviceWorker;'});
    c.on('Fetch.requestPaused', event => { held = event.requestId; });
    await c.send('Fetch.enable', {patterns:[{urlPattern:fontURL}]});
    await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
    await c.send('Page.navigate', {url:appURL});
    await c.wait(`typeof ChaseDB!=='undefined' && document.querySelector('#grid').dataset.loading==='false'`);
    assert.ok(held, 'The cold-load font request is held');
    const before = await c.evaluate(`document.querySelector('#collection-switcher').getBoundingClientRect().toJSON()`);
    // Outlast font-display's usual block period: explicit visibility must still
    // prevent fallback ligature text from appearing while the request is held.
    await new Promise(resolve => setTimeout(resolve, 3500));
    assert.equal(await c.evaluate(`document.documentElement.classList.contains('icons-ready')`), false);
    for (const icon of await c.evaluate(checks)) {
      assert.deepEqual(icon, {translated:true,visible:'hidden',weight:'500'});
    }
    assert.equal(await c.evaluate(`document.querySelectorAll('svg,use,symbol').length`), 0);
    if (fail) {
      await c.send('Fetch.failRequest', {requestId:held,errorReason:'Failed'});
      await c.wait(`Array.from(document.fonts).some(font=>font.status==='error')`);
      assert.equal(await c.evaluate(`document.documentElement.classList.contains('icons-ready')`), false);
      assert.ok((await c.evaluate(checks)).every(icon=>icon.visible==='hidden'));
      await c.click('#menu-toggle');
      assert.equal(await c.evaluate(`document.querySelector('#menu-dialog').open`), true, 'Controls remain usable if the font fails');
      console.log('PASS failed font loads keep all ligature names hidden and preserve usable controls');
    } else {
      await c.send('Fetch.fulfillRequest', {requestId:held,responseCode:200,
        responseHeaders:[{name:'Content-Type',value:'font/woff2'}],body:font});
      await c.wait(`document.documentElement.classList.contains('icons-ready')`);
      const expectedIcons = [
        'add', 'auto_stories', 'check', 'chevron_left', 'chevron_right', 'close',
        'collections_bookmark', 'delete', 'expand_more', 'file_download', 'frame_bug',
        'home', 'info', 'menu', 'palette', 'progress_activity', 'refresh', 'search',
        'settings_backup_restore', 'share', 'star', 'star_shine', 'sticky_note_2', 'tag', 'toll'
      ];
      const glyphs = await c.evaluate(`(()=>{
        const context=document.createElement('canvas').getContext('2d');context.font='500 24px "Material Symbols Rounded"';
        const names=[...new Set([...Array.from(document.querySelectorAll('.icon'),icon=>icon.textContent), ...${JSON.stringify(expectedIcons)}])].filter(Boolean);
        return names.map(name=>({name,width:context.measureText(name).width}));
      })()`);
      for (const glyph of glyphs) assert.ok(glyph.width>0 && glyph.width<=25, `A single font glyph renders ${glyph.name}`);
      assert.deepEqual(await c.evaluate(`document.querySelector('#collection-switcher').getBoundingClientRect().toJSON()`), before);
      assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#share-starred .icon')).fontVariationSettings`), '"FILL" 0');
      assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#starred-filter .icon')).fontVariationSettings`), '"FILL" 0');
      // Unloaded ligature names render as wide fallback text on canvas, proving unused glyphs stay excluded from the subset.
      assert.equal(await c.evaluate(`(()=>{const context=document.createElement('canvas').getContext('2d');context.font='500 24px "Material Symbols Rounded"';return context.measureText('favorite').width>25;})()`), true);
      await c.send('Fetch.disable');
      await c.send('Page.reload');
      await c.wait(`document.documentElement.classList.contains('icons-ready') && document.querySelector('#grid').dataset.loading==='false'`);
      assert.equal(c.errors.length, 0, JSON.stringify(c.errors));
      console.log('PASS cold and delayed loads hide icons until ready; all glyphs render at weight 500 without moving controls');
      console.log('PASS outlined stars, Collections Bookmark, subsetted icon glyphs and cached reloads use the bundled font');
    }
  } finally { await c.close(); }
}

const offline = await browserClient(debugURL);
try {
  await offline.send('Page.navigate', {url:appURL});
  await offline.wait(`document.documentElement.classList.contains('icons-ready')`);
  await offline.evaluate('navigator.serviceWorker.ready.then(() => true)');
  await offline.wait(`caches.open('chase-shell-' + CHASE_VERSION).then(cache=>cache.match(${JSON.stringify(fontURL)})).then(Boolean)`);
  const textFontURL = new URL('./assets/onest-variable.woff2', appURL).href;
  assert.equal(await offline.evaluate(`caches.open('chase-shell-' + CHASE_VERSION)
    .then(cache=>cache.match(${JSON.stringify(textFontURL)})).then(Boolean)`), true);
  await offline.send('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await offline.send('Network.setCacheDisabled', {cacheDisabled:true});
  await offline.send('Page.reload');
  await offline.wait(`document.querySelector('#grid').dataset.loading==='false' && document.documentElement.classList.contains('icons-ready')`);
  await offline.evaluate(`Promise.all([400,500,600].map(weight=>document.fonts.load(weight+' 16px "Onest"','Pokémon Česky ế')))`);
  for (const weight of [400,500,600]) {
    assert.equal(await offline.evaluate(`document.fonts.check('${weight} 16px "Onest"','Pokémon Česky ế')`), true);
  }
  assert.deepEqual(await offline.evaluate(`Array.from(document.fonts).filter(font=>font.family==='Onest')
    .map(font=>font.weight)`), ['100 900']);
  assert.match(await offline.evaluate(`getComputedStyle(document.body).fontFamily`), /^"?Onest"?(?:,|$)/);
  assert.equal(await offline.evaluate(`document.documentElement.translate || document.body.translate`), false);
  assert.equal(await offline.evaluate(`document.querySelector('meta[name="google"]').content`), 'notranslate');
  assert.equal(await offline.evaluate(`(()=>{
    const probe=document.createElement('span');probe.textContent='A newly added card';document.body.append(probe);
    const translated=probe.translate;probe.remove();return translated;
  })()`), false);
  assert.equal(await offline.evaluate(`document.fonts.check('500 24px "Material Symbols Rounded"')`), true);
  assert.equal(offline.errors.length, 0, JSON.stringify(offline.errors));
  console.log('PASS the real service worker renders Material Symbols and the single variable Onest font offline');
  console.log('PASS the whole app and dynamically added content opt out of translation');
} finally { await offline.close(); }
