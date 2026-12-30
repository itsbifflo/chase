import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const ids = () => c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'), tile => tile.dataset.id)`);
const rows = () => c.evaluate(`Array.from(document.querySelectorAll('#lists-options button'), button => ({tag:button.dataset.tag, count:Number(button.querySelector('output').textContent), current:button.getAttribute('aria-current')}))`);
const openPicker = async () => {
  await c.click('#list-filter');
  await c.wait(`document.querySelector('#lists-dialog').open`);
};
const closeViewer = async () => {
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
};
const editNote = async text => {
  await c.click('#card-note-toggle');
  await c.wait(`!document.querySelector('#card-note-form').hidden && history.state?.chaseNote`);
  await c.evaluate(`document.querySelector('#card-note').value=${JSON.stringify(text)};document.querySelector('#card-note').dispatchEvent(new Event('input',{bubbles:true}));`);
  await c.click('#card-note-save');
  await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseNote`);
};

try {
  await c.send('Network.setBlockedURLs', {urls:['https://api.tcgdex.net/*','https://assets.tcgdex.net/*']});
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await c.send('Page.navigate', {url:appURL});
  await c.wait(`typeof ChaseDB!=='undefined' && document.querySelector('#grid').dataset.loading==='false'`);
  assert.equal(await c.evaluate(`document.querySelector('#list-filter .list-chevron').hidden`), true);
  await c.click('#list-filter');
  assert.equal(await c.evaluate(`document.querySelector('#lists-dialog').open`), false);
  await c.evaluate(`(async()=>{
    window.fixtureBlob=await (await fetch('/assets/icon-192.png')).blob();
    window.fixtureCard=id=>({id,language:'en',name:id,localId:'1',image:null,setName:'',tcgplayerPrice:null});
    window.longTag='illustration-'+ 'a'.repeat(160);
    ChaseCards.detail=async card=>fixtureCard(card.id);
    ChaseCards.imageURL=()=>'/assets/icon-192.png';
    ChaseCards.download=async()=>fixtureBlob;
    ChaseCards.fallbackURL=()=>'';
    await ChaseDB.restoreBackup([
      ['A',true,'Looking for a clean copy #trade #komiya'],
      ['hidden-1',false,'No tags here #untagged'],
      ['B',false,'#TRADE #trade #sale'],
      ['hidden-2',false,'Plain prose; https://example.com/#fragment word#embedded ##double https://example.com/#❌ word#❌ ##❌ 🔥#❌'],
      ['C',true,'(#komiya), #sale!'],
      ['D',false,'#trade'],
      ['E',false,'#'+longTag],
      ['F',false,'#École #e\\u0301cole #123 #two_words #with-dashes #🔥 #🔥 #TRADE🔥 #trade🔥 #👍🏽 #🇨🇿 #👨‍👩‍👧‍👦 #❤️ #1️⃣ #🏴\\u{E0067}\\u{E0062}\\u{E0065}\\u{E006E}\\u{E0067}\\u{E007F}']
    ].map(([id,starred,note],order)=>({id:'en:'+id,card:fixtureCard(id),starred,note,blob:fixtureBlob,order,createdAt:1})));
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===8`);
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#list-filter.is-active[aria-haspopup="dialog"]')).cursor`), 'pointer');
  await openPicker();
  let options = await rows();
  assert.deepEqual(options.slice(0,4).map(({tag,count})=>({tag,count})), [
    {tag:'',count:8},{tag:'trade',count:3},{tag:'komiya',count:2},{tag:'sale',count:2}
  ]);
  assert.deepEqual(options.at(-1), {tag:'untagged',count:2,current:'false'});
  assert.equal(options.find(item=>item.tag==='école').count, 1);
  assert.equal(options.find(item=>item.tag==='123').count, 1);
  assert.ok(options.some(item=>item.tag==='two_words'));
  assert.ok(options.some(item=>item.tag==='with-dashes'));
  for (const tag of ['🔥','trade🔥','👍🏽','🇨🇿','👨‍👩‍👧‍👦','❤️','1️⃣','🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}']) {
    assert.equal(options.find(item=>item.tag===tag)?.count, 1, 'Complete, deduplicated emoji tag: '+tag);
  }
  assert.ok(!options.some(item=>['fragment','embedded','double','❌'].includes(item.tag)));
  assert.equal(options[0].current, 'true');
  const { current, other } = await c.evaluate(`(() => {
    const style = selected => {
      const row = getComputedStyle(document.querySelector('#lists-options button[aria-current="' + selected + '"]'));
      return { border: row.border, background: row.backgroundColor };
    };
    return { current: style(true), other: style(false) };
  })()`);
  assert.equal(current.border, other.border);
  assert.notEqual(current.background, other.background);
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#lists-options .sheet-option-label')).some(text=>text.textContent.startsWith('#'))`), false);
  await c.click('#lists-close');
  console.log('PASS full counts, descending count/alphabetical ordering, duplicate/case/Unicode tags and automatic Untagged last');
  await c.selectList('👨‍👩‍👧‍👦');
  assert.deepEqual(await ids(), ['en:F']);
  await c.selectList('trade🔥');
  assert.deepEqual(await ids(), ['en:F']);
  await c.selectList();
  console.log('PASS emoji-only and mixed text/emoji tags filter cards by their complete names');

  // Hold history.back() and history.go() pending to verify the destination list renders before history settles.
  await c.evaluate(`
    window.originalHistoryBack = history.back;
    window.originalHistoryGo = history.go;
    history.back = () => { window.finishListNavigation = () => originalHistoryBack.call(history); };
    history.go = steps => { window.finishListNavigation = () => originalHistoryGo.call(history, steps); };
  `);
  const finishListNavigation = () => c.evaluate('finishListNavigation(); delete window.finishListNavigation;');
  for (const [tag, expectedIds] of [
    ['trade', ['en:A','en:B','en:D']],
    ['sale', ['en:B','en:C']],
    ['', ['en:A','en:hidden-1','en:B','en:hidden-2','en:C','en:D','en:E','en:F']]
  ]) {
    await openPicker();
    await c.click(`#lists-options button[data-tag=${JSON.stringify(tag)}]`);
    const visible = await c.evaluate(`({
      covered: document.querySelector('#lists-dialog').open,
      label: document.querySelector('#list-label').textContent,
      searchHidden: document.querySelector('#search-header').hidden
    })`);
    assert.deepEqual(visible, { covered: false, label: tag || 'All', searchHidden: !!tag });
    assert.deepEqual(await ids(), expectedIds);
    await finishListNavigation();
    await c.wait(`!history.state?.chaseSheet && (history.state?.chaseTag || '')===${JSON.stringify(tag)}`);
    assert.deepEqual(await ids(), expectedIds);
  }
  console.log('PASS All/tag/tag/All switches show the destination immediately while browser history is pending');

  await c.send('Emulation.setDeviceMetricsOverride', {width:390,height:740,deviceScaleFactor:1,mobile:true});
  const scrollTop = await c.evaluate(`(() => {
    const content = document.querySelector('#content');
    content.scrollTop = 100;
    return content.scrollTop;
  })()`);
  assert.ok(scrollTop > 0);
  await openPicker();
  await c.click('#lists-options button[data-tag=""]');
  assert.equal(await c.evaluate(`document.querySelector('#lists-dialog').open`), false);
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`), scrollTop);
  await c.click('#list-filter');
  assert.equal(await c.evaluate(`document.querySelector('#lists-dialog').open`), false);
  await finishListNavigation();
  await c.wait(`document.querySelector('#lists-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#list-filter').getAttribute('aria-expanded')`), 'true');
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`), scrollTop);
  await c.click('#lists-close');
  await finishListNavigation();
  await c.wait(`!history.state?.chaseSheet`);
  await c.evaluate(`
    history.back = originalHistoryBack;
    history.go = originalHistoryGo;
    delete window.originalHistoryBack;
    delete window.originalHistoryGo;
  `);
  await c.send('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false});
  console.log('PASS reselecting All preserves scroll and a queued reopen sets aria-expanded');

  const homeState = await c.evaluate('JSON.stringify(history.state)');
  const documentId = await c.evaluate('window.tagDocument=crypto.randomUUID()');

  await c.selectList('trade');
  assert.deepEqual(await ids(), ['en:A','en:B','en:D']);
  assert.equal(await c.evaluate(`document.querySelector('#list-label').textContent`), 'trade');
  assert.equal(await c.evaluate(`document.querySelector('#list-filter .icon').textContent`), 'tag');
  assert.equal(await c.evaluate(`document.querySelector('#search-header').hidden`), true);
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), ['en:A']);
  assert.equal(await c.evaluate(`document.querySelector('#list-filter').hasAttribute('aria-haspopup')`), false);
  assert.equal(await c.evaluate(`document.querySelector('#list-filter').getAttribute('aria-label')`), 'trade');
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), ['en:A']);
  assert.equal(await c.evaluate(`document.querySelector('#starred-filter').getAttribute('aria-pressed')`), 'true');
  await c.click('#list-filter');
  assert.equal(await c.evaluate(`document.querySelector('#lists-dialog').open`), false);
  assert.equal(await c.evaluate(`document.querySelector('#list-filter').getAttribute('aria-haspopup')`), 'dialog');
  assert.equal(await c.evaluate(`document.querySelector('#list-filter').getAttribute('aria-label')`), 'Choose a list, current list: trade');
  assert.deepEqual(await ids(), ['en:A','en:B','en:D']);
  await openPicker();
  assert.equal((await rows()).find(item=>item.tag==='trade').count, 3);
  await c.click('#lists-close');
  console.log('PASS Starred intersects the chosen tag, repeated Starred is inert, and the left control returns before opening the picker');

  await c.click('#grid .card-tile');
  assert.equal(await c.evaluate(`document.querySelector('#collection-actions').getClientRects().length`), 0);
  await c.click('#viewer-next');
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:B');
  await c.click('#viewer-next');
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:D');
  await c.click('#viewer-next');
  assert.equal(await c.evaluate(`history.state.chaseViewer`), 'en:D', 'Viewer navigation stops at the last card in the tag list');
  await closeViewer();
  assert.deepEqual(await ids(), ['en:A','en:B','en:D']);
  // Closing the viewer leaves its history entry ahead for Forward.
  await c.evaluate('history.forward()');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#list-label').textContent`), 'trade');
  await closeViewer();
  console.log('PASS tag-scoped viewer navigation and Back/Forward preserve the selected list');

  await c.evaluate('history.back()');
  await c.wait(`document.querySelector('#list-label').textContent==='All' && !history.state?.chaseTag`);
  assert.deepEqual(await ids(), ['en:A','en:hidden-1','en:B','en:hidden-2','en:C','en:D','en:E','en:F']);
  assert.equal(await c.evaluate('JSON.stringify(history.state)'), homeState);
  assert.equal(await c.evaluate('tagDocument'), documentId, 'Back stays in the same app document');
  assert.equal(await c.evaluate(`document.querySelector('#search-header').hidden`), false);
  await c.evaluate('history.forward()');
  await c.wait(`document.querySelector('#list-label').textContent==='trade'`);
  await c.selectList('sale');
  await c.click('#starred-filter');
  await c.evaluate('history.back()');
  await c.wait(`document.querySelector('#list-label').textContent==='All' && !history.state?.chaseTag`);
  assert.equal(await c.evaluate(`document.querySelector('#starred-filter').getAttribute('aria-pressed')`), 'false');
  assert.equal(await c.evaluate('JSON.stringify(history.state)'), homeState, 'Switching tags keeps one entry above All');
  await c.evaluate('history.forward()');
  await c.wait(`document.querySelector('#list-label').textContent==='sale' && history.state?.chaseStarred`);
  assert.deepEqual(await ids(), ['en:C']);
  await c.selectList();
  assert.equal(await c.evaluate('JSON.stringify(history.state)'), homeState, 'Choosing All returns to the existing home entry');
  console.log('PASS Back from tag lists returns to All, tag changes share one entry, and Forward restores tag/Starred filters');

  await c.selectList('untagged');
  assert.deepEqual(await ids(), ['en:hidden-1','en:hidden-2']);
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), []);
  assert.match(await c.evaluate(`document.querySelector('#empty').textContent`), /No starred untagged cards/);
  await c.click('#list-filter');
  await c.click('#grid .card-tile');
  await editNote('Now belongs to #trade');
  await c.wait(`history.state?.chaseViewer==='en:hidden-1' && document.querySelector('#card-note-form').hidden`);
  assert.equal(await c.evaluate(`!document.querySelector('#viewer').hidden`), true, 'Tagging an untagged card keeps it open in the viewer');
  await c.click('#viewer-next');
  await c.wait(`history.state?.chaseViewer==='en:hidden-2' && document.querySelectorAll('#grid .card-tile').length===1`);
  assert.equal(await c.evaluate(`['viewer-previous','viewer-next'].every(id=>document.getElementById(id).hidden && document.getElementById(id).disabled)`), true);
  await closeViewer();
  assert.deepEqual(await ids(), ['en:hidden-2']);
  await openPicker();
  assert.equal((await rows()).find(item=>item.tag==='trade').count, 4);
  assert.equal((await rows()).at(-1).count, 1);
  await c.click('#lists-close');
  console.log('PASS automatic Untagged keeps the edited card open until navigating away and updates counts');

  await c.wait(`!history.state?.chaseSheet`);
  const untaggedNote = await c.evaluate(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:hidden-2').note)`);
  await c.click('#grid .card-tile');
  await editNote('#trade');
  await c.wait(`history.state?.chaseViewer==='en:hidden-2' && document.querySelector('#card-note-form').hidden`);
  assert.equal(await c.evaluate(`!document.querySelector('#viewer').hidden`), true, 'Tagging the final untagged card keeps the viewer open until dismissed');
  await closeViewer();
  await c.wait(`document.querySelector('#viewer').hidden && document.querySelector('#list-label').textContent==='All' && !history.state?.chaseTag`);
  assert.equal((await ids()).length, 8);
  await c.evaluate(`new Promise(resolve=>{window.addEventListener('popstate',()=>setTimeout(resolve,0),{once:true});history.forward();})`);
  assert.equal(await c.evaluate(`document.querySelector('#list-label').textContent`), 'All', 'Forward cannot revive an empty untagged list');
  await openPicker();
  assert.ok(!(await rows()).some(item=>item.tag==='untagged'));
  await c.evaluate(`(async()=>{
    await ChaseDB.setNote('en:hidden-2',${JSON.stringify(untaggedNote)},1);
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelector('#lists-options button[data-tag="untagged"] output')?.textContent==='1'`);
  assert.deepEqual((await rows()).at(-1), {tag:'untagged',count:1,current:'false'});
  await c.click('#lists-close');
  console.log('PASS closing after tagging the final untagged card returns to All and hides the list until an untagged card returns');

  const longTag = await c.evaluate('longTag');
  await c.selectList(longTag);
  const deletedTagDepth = await c.evaluate('history.state.chaseCollectionDepth');
  await c.click('#grid .card-tile');
  await editNote('Removed my last tag');
  await c.wait(`history.state?.chaseViewer==='en:E' && document.querySelector('#card-note-form').hidden`);
  assert.equal(await c.evaluate(`!document.querySelector('#viewer').hidden`), true, 'Removing the final use of a tag keeps the viewer open until dismissed');
  await c.evaluate('history.back()');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer && !history.state?.chaseTag && history.state?.chaseCollectionDepth===0`);
  assert.equal(await c.evaluate('JSON.stringify(history.state)'), homeState, 'Browser Back from the last card of a removed tag returns cleanly to All');
  assert.equal((await ids()).length, 8);
  assert.equal(await c.evaluate(`document.querySelector('#list-label').textContent`), 'All');
  assert.equal(await c.evaluate(`document.querySelector('#list-filter .icon').textContent`), 'collections_bookmark');
  assert.equal(await c.evaluate(`document.querySelector('#empty').hidden`), true);
  await openPicker();
  assert.ok(!(await rows()).some(item=>item.tag===longTag));
  assert.ok((await rows()).some(item=>item.tag==='trade'), 'Other tags remain available');
  await c.click('#lists-close');
  await c.evaluate(`new Promise(resolve=>{window.addEventListener('popstate',()=>setTimeout(resolve,0),{once:true});history.go(${deletedTagDepth});})`);
  await c.wait(`history.state?.chaseTag===null && document.querySelector('#list-label').textContent==='All'`);
  assert.equal((await ids()).length, 8, 'Forward cannot revive a deleted tag');
  console.log('PASS removing the last use of an active tag keeps the viewer open, then Back returns cleanly to All without reviving the tag');

  await c.evaluate(`(async()=>{
    await ChaseDB.setNote('en:E','#'+longTag,1);
    window.otherChannel=new BroadcastChannel('chase-changes');
    otherChannel.postMessage('changed');
  })()`);
  await c.wait(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:E').note==='#'+longTag)`);
  await openPicker();
  await c.wait(`Array.from(document.querySelectorAll('#lists-options button')).some(button=>button.dataset.tag===longTag)`);
  await c.click('#lists-close');
  await c.selectList(longTag);
  await c.click('#grid .card-tile');
  await c.click('#card-action');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseTag && document.querySelectorAll('#grid .card-tile').length===7`);
  await openPicker();
  assert.ok(!(await rows()).some(item=>item.tag===longTag));
  await c.click('#lists-close');
  await c.click('#undo');
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===8`);
  await c.selectList(longTag);
  assert.deepEqual(await ids(), ['en:E']);
  console.log('PASS deleting the last card in a tag returns to All, and Undo restores the card and tag');
  for (const width of [1280,640,560,540,448,430,390,375,359,320]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width,height:740,deviceScaleFactor:1,mobile:width<640});
    await c.evaluate('document.fonts.ready');
    assert.equal(await c.evaluate(`(()=>{
      const pill=document.querySelector('#collection-switcher').getBoundingClientRect();
      const star=document.querySelector('#starred-filter').getBoundingClientRect();
      const starLabel=document.querySelector('#starred-label');
      const label=document.querySelector('#list-label');
      const compactStar = innerWidth < 360;
      const fullInset = innerWidth <= 560;
      return document.querySelector('#menu-controls').hidden &&
        (fullInset ? pill.left===20 : Math.round(pill.width)===520) &&
        pill.right===innerWidth-20 && Math.round(pill.height)===56 &&
        (compactStar
          ? getComputedStyle(starLabel).display==='none' && Math.round(star.width)===48 && Math.round(star.height)===48
          : getComputedStyle(starLabel).display!=='none' && star.width>=100) &&
        document.querySelector('#starred-filter').getAttribute('aria-label')==='Starred' &&
        star.right<pill.right &&
        label.scrollWidth>label.clientWidth && document.documentElement.scrollWidth<=innerWidth;
    })()`), true, `The long tag uses the expected switcher width and Starred format at ${width}px`);
    if ([430,390,375,320].includes(width)) {
      await openPicker();
      assert.equal(await c.evaluate(`(()=>{const sheet=document.querySelector('#lists-dialog');return sheet.scrollWidth<=sheet.clientWidth && Array.from(document.querySelectorAll('#lists-options .sheet-option-label')).some(text=>text.textContent===longTag);})()`), true);
      await c.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
      await c.wait(`!document.querySelector('#lists-dialog').open`);
      assert.equal(await c.evaluate(`document.querySelector('#list-filter').getAttribute('aria-expanded')`), 'false');
    }
  }
  await c.click('#starred-filter');
  await c.wait(`!document.querySelector('#empty').hidden && document.querySelector('#empty').textContent==='No starred cards tagged #'+longTag+'.'`);
  for (const width of [390, 320, 1280]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width, height: 740, deviceScaleFactor: 1, mobile: width < 640});
    await c.evaluate('document.fonts.ready');
    const emptyLayout = await c.evaluate(`(() => {
      const content = document.querySelector('#content');
      const message = document.querySelector('#empty .empty-message');
      const box = message.getBoundingClientRect();
      return {
        pageFits: document.documentElement.scrollWidth <= innerWidth,
        contentFits: content.scrollWidth <= content.clientWidth,
        inBounds: box.left >= 20 && box.right <= innerWidth - 20,
        centered: Math.abs((box.left + box.right) / 2 - innerWidth / 2) <= 2,
        maxWidthRespected: box.width <= 520.5,
        clamped: box.height <= 66
      };
    })()`);
    assert.deepEqual(emptyLayout, {
      pageFits: true, contentFits: true, inBounds: true,
      centered: true, maxWidthRespected: true, clamped: true
    }, `Long-tag empty state stays centered, wrapped, and clamped at ${width}px`);
  }
  await c.click('#list-filter');
  await c.wait(`document.querySelector('#empty').hidden && !history.state?.chaseStarred`);
  console.log('PASS long tags use the full inset width before truncating at 320-430px, full names wrap in the sheet, Escape dismisses it, and empty state wraps/clamps cleanly');

  await c.selectList();
  for (const width of [360,359,355,344,320,280]) {
    await c.send('Emulation.setDeviceMetricsOverride', {width,height:740,deviceScaleFactor:1,mobile:true});
    const layout = await c.evaluate(`(()=>{
      const label=document.querySelector('#list-label');
      const starLabel=document.querySelector('#starred-label');
      const star=document.querySelector('#starred-filter').getBoundingClientRect();
      const pill=document.querySelector('#collection-switcher').getBoundingClientRect();
      const menu=document.querySelector('#menu-toggle').getBoundingClientRect();
      const switcherStyle=getComputedStyle(document.querySelector('#collection-switcher'));
      return {
        labelFits: label.textContent==='All' && label.scrollWidth<=label.clientWidth,
        menuBeside: menu.height>0 && menu.bottom===pill.bottom && menu.right+12<=pill.left,
        symmetricPadding: switcherStyle.paddingTop===switcherStyle.paddingLeft && switcherStyle.paddingTop===switcherStyle.paddingRight,
        starCompact: innerWidth < 360
          ? getComputedStyle(starLabel).display==='none' && Math.round(star.width)===48 && Math.round(star.height)===48
          : getComputedStyle(starLabel).display!=='none' && star.width>=100
      };
    })()`);
    assert.deepEqual(layout, { labelFits: true, menuBeside: true, symmetricPadding: true, starCompact: true },
      `Menu stays beside the switcher and Starred collapses cleanly at ${width}px`);
  }
  assert.deepEqual(await c.evaluate(`(() => {
    const main = document.querySelector('#main');
    const toggle = document.querySelector('#menu-toggle');
    const switcher = document.querySelector('#collection-switcher');
    return {
      insideMain: main.contains(toggle),
      menuBeforeSwitcher: Boolean(toggle.compareDocumentPosition(switcher) & Node.DOCUMENT_POSITION_FOLLOWING),
      haspopup: toggle.getAttribute('aria-haspopup'),
      controls: toggle.getAttribute('aria-controls'),
      expanded: toggle.getAttribute('aria-expanded')
    };
  })()`), { insideMain: true, menuBeforeSwitcher: true, haspopup: 'dialog', controls: 'menu-dialog', expanded: 'false' });
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#menu-toggle').getAttribute('aria-expanded')`), 'true');
  await c.click('#menu-close');
  await c.wait(`!document.querySelector('#menu-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#menu-toggle').getAttribute('aria-expanded')`), 'false');
  console.log('PASS All and Menu stay on the bottom row down to 280px, Starred collapses below 360px, and Menu ARIA tracks dialog state');
  await c.evaluate(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedLink=text;}}});`);
  await c.click('#menu-toggle');
  await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#share-dialog > .sheet-body > .sheet-options:not(#share-tag-options) button'),button=>button.id)`), ['share-all','share-starred']);
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#share-tag-options button'),button=>({tag:button.dataset.tag,count:Number(button.querySelector('output').textContent)})).slice(0,3)`), [
    {tag:'trade',count:4},{tag:'komiya',count:2},{tag:'sale',count:2}
  ]);
  assert.deepEqual(await c.evaluate(`(() => {
    const button = document.querySelector('#share-tag-options').lastElementChild;
    return {tag:button.dataset.tag,label:button.querySelector('.sheet-option-label').textContent,count:Number(button.querySelector('output').textContent)};
  })()`), {tag:'untagged',label:'untagged',count:1});
  assert.equal(await c.evaluate(`document.querySelector('#share-dialog').scrollWidth<=document.querySelector('#share-dialog').clientWidth`), true);
  await c.click('#share-tag-options button[data-tag="🔥"]');
  await c.wait(`!document.querySelector('#share-dialog').open && !!window.copiedLink`);
  assert.deepEqual(await c.evaluate('ChaseShare.read(copiedLink)'), ['F']);
  await c.click('#menu-toggle');
  await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  await c.click('#share-tag-options button[data-tag="trade"]');
  await c.wait(`!document.querySelector('#share-dialog').open && !!window.copiedLink`);
  assert.deepEqual(await c.evaluate('ChaseShare.read(copiedLink)'), ['A','hidden-1','B','D']);
  assert.equal(await c.evaluate(`copiedLink.includes('trade') || copiedLink.includes('Now belongs')`), false);
  await c.click('#menu-toggle');
  await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  await c.click('#share-tag-options button[data-tag="untagged"]');
  await c.wait(`!document.querySelector('#share-dialog').open`);
  assert.deepEqual(await c.evaluate('ChaseShare.read(copiedLink)'), ['hidden-2']);
  console.log('PASS custom tags and untagged copy full ordered lists without notes');

  await c.selectList('trade');
  await c.click('#starred-filter');
  await c.wait(`navigator.serviceWorker.ready.then(() => caches.has('chase-shell-' + CHASE_VERSION))`);
  await c.send('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await c.send('Page.reload', {});
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===8`);
  assert.equal(await c.evaluate(`document.querySelector('#list-label').textContent`), 'All');
  assert.equal(await c.evaluate(`document.querySelector('#starred-filter').getAttribute('aria-pressed')`), 'false');
  await c.selectList('🔥');
  assert.deepEqual(await ids(), ['en:F']);
  await c.selectList('trade');
  assert.deepEqual(await ids(), ['en:A','en:hidden-1','en:B','en:D']);
  await c.click('#starred-filter');
  assert.deepEqual(await ids(), ['en:A']);
  await c.send('Page.reload', {});
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===8`);
  assert.equal(await c.evaluate(`history.state.chaseTag===null && history.state.chaseStarred===false`), true);
  console.log('PASS tags work offline and every reload starts on All with Starred cleared');
  await c.selectList('untagged');
  assert.deepEqual(await ids(), ['en:hidden-2']);
  await c.evaluate(`(async()=>{await ChaseDB.setNote('en:hidden-1','Plain note',1);window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length===2`);
  await c.click('#grid .card-tile');
  await c.wait(`history.state?.chaseViewer==='en:hidden-1' && !document.querySelector('#viewer').hidden`);
  await c.evaluate(`(async()=>{for(const item of await ChaseDB.list()) await ChaseDB.setNote(item.id,'Plain note',item.createdAt);window.dispatchEvent(new Event('focus'));})()`);
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseTag && document.querySelector('#list-filter .list-chevron').hidden && document.querySelectorAll('#grid .card-tile').length===8`);
  assert.equal(await c.evaluate(`document.querySelector('#list-label').textContent`), 'All');
  assert.equal(await c.evaluate(`document.querySelector('#list-filter').hasAttribute('aria-haspopup')`), false);
  await c.click('#list-filter');
  assert.equal(await c.evaluate(`document.querySelector('#lists-dialog').open`), false);
  console.log('PASS removing the final custom tag from another tab immediately exits an open untagged viewer to All');

  await c.send('Network.emulateNetworkConditions', {offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await c.evaluate(`(async()=>{
    window.fixtureBlob=await (await fetch('/assets/icon-192.png')).blob();
    window.fixtureCard=id=>({id,language:'en',name:id,localId:'1',image:null,setName:'',tcgplayerPrice:null});
    ChaseCards.detail=async card=>fixtureCard(card.id);
    ChaseCards.imageURL=()=>'/assets/icon-192.png';
    ChaseCards.fallbackURL=()=>'';
    ChaseCards.download=async card=>{
      if(card.id==='stage-B')await new Promise(resolve=>{window.releaseRestore=resolve;});
      return fixtureBlob;
    };
    const backup=await ChaseBackup.create([
      {card:fixtureCard('stage-A'),starred:true,note:'#trade'},
      {card:fixtureCard('stage-B'),starred:false,note:'#trade'},
      {card:fixtureCard('stage-C'),starred:false,note:'#school'}
    ]);
    const transfer=new DataTransfer();transfer.items.add(new File([backup],'tags.txt',{type:'text/plain'}));
    document.querySelector('#backup-file').files=transfer.files;
    document.querySelector('#backup-file').dispatchEvent(new Event('change'));
  })()`);
  await c.wait(`document.querySelector('#restore-dialog').open`);
  await c.click('#restore-confirm');
  await c.wait(`typeof releaseRestore==='function' && document.querySelectorAll('#grid .card-tile').length===3`);
  await c.selectList('trade');
  assert.deepEqual(await c.evaluate(`Array.from(document.querySelectorAll('#grid .card-tile'),tile=>tile.dataset.id)`), ['en:stage-A','en:stage-B']);
  await c.click('#starred-filter');
  assert.equal(await c.evaluate(`document.querySelectorAll('#grid .card-tile').length`), 1);
  await c.click('#grid .card-tile');
  await editNote('#school');
  await c.wait(`history.state?.chaseViewer==='en:stage-A' && document.querySelector('#card-note-form').hidden`);
  await closeViewer();
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer && document.querySelectorAll('#grid .card-tile').length===0`);
  assert.equal(await c.evaluate(`document.querySelector('#empty').textContent`), 'No starred cards tagged #trade.');
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items.length)`), 3, 'Restore replaces the saved chase immediately');
  await c.selectList('school');
  assert.equal(await c.evaluate(`document.querySelectorAll('#grid .card-tile').length`), 2);
  await openPicker();
  assert.deepEqual((await rows()).map(({tag,count})=>({tag,count})), [{tag:'',count:3},{tag:'school',count:2},{tag:'trade',count:1}]);
  await c.click('#lists-close');
  await c.evaluate('releaseRestore()');
  await c.wait(`document.querySelector('#job-status').hidden && ChaseDB.list().then(items=>items.every(item=>item.hasImage))`);
  assert.deepEqual(await ids(), ['en:stage-A','en:stage-C']);
  assert.equal(await c.evaluate(`ChaseDB.list().then(items=>items.find(item=>item.id==='en:stage-A').note)`), '#school');
  await c.selectList();
  await c.click('#menu-toggle');
  await c.click('#share-list');
  await c.wait(`document.querySelector('#share-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#share-tag-options button[data-tag="untagged"]')`), null);
  console.log('PASS tag/Starred filters and note edits work throughout live restoration, with total counts and custom-tag sharing');

  await c.evaluate(`(async () => {
    await ChaseDB.restoreBackup([]);
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelector('#share-all-count').textContent === '0'`);
  assert.equal(await c.evaluate(`document.querySelector('#share-dialog').open`), true);
  assert.equal(await c.evaluate(`document.querySelector('#share-tag-options').hidden`), true);
  for (const scope of ['all', 'starred']) {
    assert.equal(await c.evaluate(`document.querySelector('#share-${scope}').disabled`), true);
    assert.equal(await c.evaluate(`document.querySelector('#share-${scope}-count').textContent`), '0');
    assert.equal(await c.evaluate(`document.querySelector('#share-${scope}-message').hidden`), true);
  }
  await c.click('#share-close');
  console.log('PASS when the saved list empties during sharing, both fixed options are disabled and show zero without a message');

  const largeList = Array.from({length: 24}, (_, index) => `bulk-${String(index).padStart(2, '0')}-${'x'.repeat(189)}`);
  await c.evaluate(`(async () => {
    await ChaseDB.restoreBackup(${JSON.stringify(largeList)}.map((id, order) => ({
      id: 'en:' + id, card: fixtureCard(id), blob: fixtureBlob, starred: order % 5 !== 0,
      note: order % 2 === 0 ? '#bulk' : '', order, createdAt: 1
    })));
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {
      writeText: async text => { window.copiedLink = text; }
    }});
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === ${largeList.length}`);
  for (const [selector, selection] of [
    ['#share-all', largeList],
    ['#share-starred', largeList.filter((_, index) => index % 5 !== 0)],
    ['#share-tag-options button[data-tag="bulk"]', largeList.filter((_, index) => index % 2 === 0)],
    ['#share-tag-options button[data-tag="untagged"]', largeList.filter((_, index) => index % 2 === 1)]
  ]) {
    const row = JSON.stringify(selector);
    await c.evaluate('window.copiedLink = null');
    await c.click('#menu-toggle');
    await c.click('#share-list');
    await c.wait(`document.querySelector('#share-dialog').open`);
    const { disabled, total, message } = await c.evaluate(`(() => {
      const button = document.querySelector(${row});
      return {disabled: button.disabled, total: Number(button.querySelector('output').textContent),
        message: button.querySelector('.sheet-option-message').textContent};
    })()`);
    assert.equal(disabled, false);
    assert.equal(total, selection.length);
    await c.click(selector);
    await c.wait(`!document.querySelector('#share-dialog').open && !!window.copiedLink`);
    assert.equal(await c.evaluate('new URL(copiedLink).origin === location.origin'), true);
    const shared = await c.evaluate('ChaseShare.read(copiedLink)');
    assert.deepEqual(shared, selection.slice(0, 9));
    assert.equal(message, 'Too many cards. Only the first 9 will be shared.');
  }
  console.log('PASS oversized All, Starred, custom tag and untagged options show how many cards fit and copy that ordered prefix');
  await c.evaluate(`location.hash = '#share=v1&cards=';`);
  await c.wait(`document.body.classList.contains('is-shared') && !document.querySelector('#empty').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#empty').textContent`), 'This share link is broken.');
  assert.equal(await c.evaluate(`document.querySelector('#empty').classList.contains('is-error')`), true);
  assert.equal(await c.evaluate(`document.querySelector('#shared-retry')`), null);
  assert.deepEqual(c.errors, []);
} finally {
  await c.close();
}
