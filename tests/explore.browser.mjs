import assert from 'node:assert/strict';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const key = async (name, code = name) => {
  const windowsVirtualKeyCode = { Tab: 9, Enter: 13, Escape: 27, Home: 36, End: 35,
    ArrowUp: 38, ArrowDown: 40, PageUp: 33, PageDown: 34 }[name];
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode,
    ...(name === 'Enter' ? { text: '\r' } : {}) });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode });
};
const open = async mode => {
  await c.click('#menu-toggle');
  await c.click('#explore-' + mode);
  await c.wait(`document.querySelector('#explore-dialog').open && document.querySelectorAll('.explore-row').length > 0`);
};
const rowAppearance = selector => c.evaluate(`(() => {
  const row = document.querySelector(${JSON.stringify(selector)});
  const style = getComputedStyle(row);
  return { width: row.offsetWidth, height: row.offsetHeight, surface: style.backgroundColor,
    border: style.border, corners: style.borderRadius, padding: style.padding };
})()`);
const checkLoading = async mode => {
  const loadingState = await c.evaluate(`(() => {
    const body = document.querySelector('#explore-body');
    const loading = document.querySelector('#explore-loading');
    const status = document.querySelector('#explore-status');
    const row = loading.firstElementChild;
    const style = getComputedStyle(row);
    const shimmer = getComputedStyle(row, '::before');
    const bodyRect = body.getBoundingClientRect();
    const loadingRect = loading.getBoundingClientRect();
    const statusRect = status.getBoundingClientRect();
    return { visible: !loading.hidden, height: row.offsetHeight, ariaHidden: loading.getAttribute('aria-hidden'),
      label: loading.textContent.trim(), status: status.textContent,
      statusVisuallyHidden: status.classList.contains('sr-only') && statusRect.width <= 1 && statusRect.height <= 1,
      fillsBody: Math.abs(loadingRect.top - bodyRect.top) < 1 && Math.abs(loadingRect.bottom - bodyRect.bottom) < 1 &&
        loading.lastElementChild.getBoundingClientRect().bottom >= bodyRect.bottom &&
        body.scrollHeight === body.clientHeight,
      focusable: !!loading.querySelector('button, [tabindex]'), busy: document.querySelector('#explore-list').getAttribute('aria-busy'),
      animation: shimmer.animationName, clip: style.overflow, isolation: style.isolation, pointerEvents: style.pointerEvents };
  })()`);
  assert.deepEqual(loadingState, { visible: true, height: 64, ariaHidden: 'true', label: '',
    status: mode === 'sets' ? 'Loading sets…' : 'Loading the Pokédex…', statusVisuallyHidden: true, fillsBody: true,
    focusable: false, busy: 'true', animation: 'shimmer', clip: 'hidden', isolation: 'isolate', pointerEvents: 'none' });
  return rowAppearance('.explore-loading-row');
};
const clearToExplorer = async position => {
  await c.evaluate(`window.originalHistoryBack=history.back.bind(history);
    history.back=()=>setTimeout(originalHistoryBack,200);
    window.explorerReturnFrames=[];
    window.captureExplorerReturn=()=>{
      explorerReturnFrames.push({searching:document.body.classList.contains('is-searching'),
        covered:document.querySelector('#explore-dialog').open,
        scrollTop:document.querySelector('#explore-body').scrollTop,
        rows:document.querySelectorAll('.explore-row').length});
      window.explorerReturnFrame=requestAnimationFrame(captureExplorerReturn);
    };
    captureExplorerReturn();`);
  await c.click('#search-clear');
  await c.wait(`document.querySelector('#explore-dialog').open && !history.state?.chaseSearch`);
  const frames = await c.evaluate(`cancelAnimationFrame(explorerReturnFrame);
    history.back=originalHistoryBack;delete window.originalHistoryBack;explorerReturnFrames`);
  assert.ok(frames.length > 1, 'Capture the explorer return while history navigation is delayed');
  assert.ok(frames.every(frame=>frame.searching || (frame.covered && frame.rows > 0 && frame.scrollTop === position)),
    'Closing an explored search must not flash the collection before its populated explorer returns');
};

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    window.requests = [];
    window.offlineFixture = localStorage.getItem('explore-fixture-offline') === 'true';
    window.holdSets = false;
    window.holdYears = true;
    window.holdNames = false;
    window.holdSearch = false;
    const nativeFetch = window.fetch;
    const sets = [{ id: 'A1', name: 'Pocket' }, { id: 'sv03.5', name: '151' },
      ...Array.from({ length: 300 }, (_, i) => ({ id: 'fixture' + i,
        name: i === 0 ? 'A very long set name '.repeat(8) : i === 2 ? 'An illustrated trading card collection' : 'Set ' + i }))];
    const species = { 1: 'Bulbasaur', 29: 'Nidoran♀', 32: 'Nidoran♂', 1205: 'Futuremon' };
    const nidoranCards = ['Nidoran♀', 'Nidoran ♀', 'Nidoran♂', 'Nidoran ♂']
      .map((name, index) => ({ id: 'fixture0-' + (index + 1), localId: String(index + 1), name }));
    const names = 'pokemon_species_id,local_language_id,name,genus\\n' +
      Array.from({ length: 1205 }, (_, i) => [i + 1, 9, species[i + 1] ?? 'Pokemon ' + (i + 1), 'Fixture'].join(',')).join('\\n');
    window.fetch = async (input, options) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('https://api.tcgdex.net/') || url.startsWith('https://raw.githubusercontent.com/')) {
        requests.push(url);
        if (offlineFixture) throw new Error('Offline fixture');
        if (url.includes('pokemon_species_names.csv')) {
          if (holdNames) await new Promise(resolve => { window.releaseNames = resolve; });
          return new Response(names);
        }
        if (url.endsWith('/dex-ids')) return Response.json([1, 1205]);
        if (url.includes('/sprites/pokemon/')) return nativeFetch('/assets/icon-192.png');
        if (url.endsWith('/graphql')) {
          if (holdYears) await new Promise(resolve => { window.releaseYears = resolve; });
          return Response.json({data:{sets:sets.filter(set => set.id !== 'fixture1')
            .map(({id}) => ({id,releaseDate:id === 'sv03.5' ? '2023-09-22' : '1999-01-09'}))}});
        }
        if (new URL(url).pathname.endsWith('/sets')) {
          if (holdSets) await new Promise(resolve => { window.releaseSets = resolve; });
          return Response.json(sets);
        }
        if (new URL(url).pathname.endsWith('/cards')) {
          if (holdSearch) await new Promise(resolve => { window.releaseSearch = resolve; });
          const name = new URL(url).searchParams.get('name');
          return Response.json(name ? nidoranCards.filter(card => card.name.includes(name)) : []);
        }
        throw new Error('Unexpected request: ' + url);
      }
      return nativeFetch(input, options);
    };
  ` });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`ChasePokemon.catalog.length`), 0);
  await c.evaluate('document.fonts.ready');
  assert.equal(await c.evaluate(`document.querySelector('#empty').innerText`),
    'Search for a card or explore sets\nto build your Pokémon TCG wishlist.\n\nCards you add stay in this browser.\nClearing browser data erases them.\nSave a backup regularly from the menu.');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 700, deviceScaleFactor: 1, mobile: true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const { searchPoint, uniformPadding, sameFontSize } = await c.evaluate(`(() => {
    const searchLink = document.querySelector('#empty-search');
    const prompt = document.querySelector('#empty-list-prompt');
    const search = searchLink.getBoundingClientRect();
    const emptyStyle = getComputedStyle(document.querySelector('#empty'));
    return {
      searchPoint: { x: search.left + search.width / 2, y: search.top + search.height / 2 },
      uniformPadding: emptyStyle.paddingInline === emptyStyle.paddingBlock,
      sameFontSize: getComputedStyle(prompt).fontSize === getComputedStyle(searchLink).fontSize
    };
  })()`);
  assert.equal(uniformPadding, true);
  assert.equal(sameFontSize, true);
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [searchPoint] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search');
  assert.equal(await c.evaluate(`location.hash`), '');
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  const linkStyles = await c.evaluate(`Array.from(document.querySelectorAll('#empty a, .about-copy a'), link => {
    const style = getComputedStyle(link);
    return [style.color, style.textDecorationLine, style.fontWeight];
  })`);
  assert.equal(linkStyles[0][1], 'none');
  assert.equal(linkStyles[0][2], '600');
  assert.ok(linkStyles.every(style => style.join() === linkStyles[0].join()));
  for (const id of ['menu-toggle', 'list-filter', 'starred-filter', 'empty-search', 'empty-explore-sets']) {
    await key('Tab');
    assert.equal(await c.evaluate(`document.activeElement.id`), id);
  }
  await c.evaluate('holdSets = true');
  await key('Enter');
  await c.wait(`typeof releaseSets === 'function'`);
  const loadingAppearance = await checkLoading('sets');
  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('.explore-loading-row'), '::before').animationName`), 'none');
  await c.send('Emulation.setEmulatedMedia', { features: [] });
  await c.evaluate('holdSets = false; releaseSets()');
  await c.wait(`document.querySelector('#explore-dialog').open && document.querySelectorAll('.explore-row').length > 0`);
  assert.deepEqual(await rowAppearance('#explore-list button'), loadingAppearance);
  assert.equal(await c.evaluate(`document.querySelector('#explore-loading').hidden`), true);
  assert.equal(await c.evaluate(`document.querySelector('#explore-status').textContent`), '');
  assert.equal(await c.evaluate(`document.querySelector('#explore-status').classList.contains('sr-only')`), false);
  assert.equal(await c.evaluate(`document.querySelector('#menu-dialog').open`), false);
  await key('Escape');
  await c.wait(`!document.querySelector('#explore-dialog').open && !history.state?.chaseSheet`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'empty-explore-sets');
  await c.evaluate('history.forward()');
  await c.wait(`document.querySelector('#explore-dialog').open && document.querySelectorAll('.explore-row').length > 0`);
  console.log('PASS empty-list links match About, focus Search on tap, and open and restore Explore Sets by keyboard');
  await c.wait(`document.querySelector('#explore-dialog').getAnimations().every(animation => animation.playState === 'finished')`);
  await c.wait(`typeof releaseYears === 'function'`);
  const firstYear = `document.querySelector('#explore-list button output')`;
  assert.equal(await c.evaluate(`${firstYear}.textContent`), '');
  const yearWidth = await c.evaluate(`${firstYear}.getBoundingClientRect().width`);
  assert.ok(yearWidth > 0);
  await c.evaluate(`window.firstSetRow = document.querySelector('#explore-list button'); firstSetRow.focus(); releaseYears(); holdYears = false;`);
  await c.wait(`document.querySelector('#explore-list button output').textContent === '2023'`);
  assert.equal(await c.evaluate(`${firstYear}.getBoundingClientRect().width`), yearWidth);
  assert.ok(await c.evaluate(`${firstYear}.scrollWidth <= ${firstYear}.clientWidth`));
  assert.equal(await c.evaluate(`document.querySelector('#explore-list button') === firstSetRow && document.activeElement === firstSetRow`), true);
  assert.equal(await c.evaluate(`firstSetRow.getAttribute('aria-label')`), '151, released 2023');
  assert.equal(await c.evaluate(`document.querySelector('#explore-list button[data-explore-index="2"]').getAttribute('aria-label')`), 'Set 1, release year unavailable');
  assert.equal(await c.evaluate(`document.querySelector('#explore-list button[data-explore-index="2"] output').textContent`), '');
  assert.equal(await c.evaluate(`document.querySelector('#explore-list [role=listitem]').getAttribute('aria-setsize')`), '301');
  assert.equal(await c.evaluate(`requests.filter(url => new URL(url).pathname.endsWith('/sets')).length`), 1);
  assert.equal(await c.evaluate(`requests.filter(url => url.endsWith('/graphql')).length`), 1);
  await c.evaluate(`document.querySelector('#explore-close').focus()`);

  // Verify short viewports keep the heading fixed, virtualize rows, and retain a keyboard entry point.
  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1280, 720]]) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 900 });
    await c.evaluate(`document.querySelector('#explore-body').scrollTop = 0;
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    await c.wait(`document.querySelector('#explore-list button[data-explore-index="1"]')`);
    const rowLayout = await c.evaluate(`(() => {
      const rows = Array.from(document.querySelectorAll('#explore-list button'));
      return rows.map((button, index) => {
        const label = button.querySelector('.sheet-option-label');
        const name = label.getBoundingClientRect();
        const year = button.querySelector('output').getBoundingClientRect();
        const row = button.getBoundingClientRect();
        return { index: Number(button.dataset.exploreIndex), height: row.height, expected: Math.max(64, name.height + 34),
          clamp: getComputedStyle(label).webkitLineClamp, room: Math.min(name.top - row.top, row.bottom - name.bottom),
          yearGap: year.left - name.right, gap: index ? row.top - rows[index - 1].getBoundingClientRect().bottom : 8 };
      });
    })()`);
    assert.ok(rowLayout.every(row => Math.abs(row.height - row.expected) < 0.1 && row.clamp === '2' &&
      row.room >= 16 && row.yearGap >= 0 && Math.abs(row.gap - 8) < 0.1), JSON.stringify({ width, rowLayout }));
    const mediumHeight = await c.evaluate(`document.querySelector('#explore-list button[data-explore-index="3"]').offsetHeight`);
    if (width === 320) assert.ok(mediumHeight > 64, 'A set name can wrap and grow at a narrow width');
    if (width === 1280) assert.equal(mediumHeight, 64, 'The same row returns to its default height when the name fits');
    const heading = await c.evaluate(`document.querySelector('#explore-title').getBoundingClientRect().top`);
    await c.evaluate(`document.querySelector('#explore-body').scrollTop = 20000`);
    await c.wait(`Number(document.querySelector('#explore-list button').dataset.exploreIndex) > 200`);
    const layout = await c.evaluate(`(() => {
      const dialog = document.querySelector('#explore-dialog'), body = document.querySelector('#explore-body');
      return { heading: document.querySelector('#explore-title').getBoundingClientRect().top,
        rows: document.querySelectorAll('.explore-row').length, horizontalOverflow: body.scrollWidth > body.clientWidth,
        outerScroll: dialog.scrollTop, tabStops: document.querySelectorAll('#explore-list button[tabindex="0"]').length,
        closeTop: document.querySelector('#explore-close').getBoundingClientRect().top,
        top: dialog.getBoundingClientRect().top, bottom: dialog.getBoundingClientRect().bottom,
        headerGap: body.getBoundingClientRect().top - Math.max(document.querySelector('#explore-title').getBoundingClientRect().bottom,
          document.querySelector('#explore-close').getBoundingClientRect().bottom) };
    })()`);
    assert.equal(layout.heading, heading);
    assert.ok(layout.rows < 30);
    assert.equal(layout.horizontalOverflow, false);
    assert.equal(layout.outerScroll, 0);
    assert.equal(layout.tabStops, 1);
    assert.equal(layout.headerGap, 20, 'The fixed header gap matches its top padding');
    assert.ok(layout.closeTop >= layout.top && layout.bottom <= height - 19);
  }
  await c.evaluate(`document.querySelector('#explore-body').scrollTop = 0`);
  await c.wait(`document.querySelector('#explore-list button[data-explore-index="0"]')`);
  await c.click('#explore-list button[data-explore-index="0"]');
  await c.wait(`document.querySelector('#search').value === 'set:"151"' && !document.querySelector('#search-count').hidden`);
  const setRequest = await c.evaluate(`requests.find(url => new URL(url).pathname.endsWith('/cards'))`);
  assert.equal(new URL(setRequest).searchParams.get('set.id'), 'eq:sv03.5');
  await c.evaluate('history.back()');
  await c.wait(`document.querySelector('#search').value === '' && document.querySelector('#explore-dialog').open`);
  await c.evaluate(`document.querySelector('#explore-body').scrollTop = 230 * 72`);
  await c.wait(`document.querySelector('#explore-list button[data-explore-index="230"]')`);
  const setPosition = await c.evaluate(`document.querySelector('#explore-body').scrollTop`);
  await c.click('#explore-list button[data-explore-index="230"]');
  await c.wait(`document.querySelector('#search').value === 'set:"Set 229"' && !document.querySelector('#search-count').hidden`);
  assert.equal(new URL(await c.evaluate(`requests.filter(url => new URL(url).pathname.endsWith('/cards')).at(-1)`)).searchParams.get('set.id'), 'eq:fixture229');
  await clearToExplorer(setPosition);
  assert.equal(await c.evaluate(`document.querySelector('#explore-body').scrollTop`), setPosition);
  await c.evaluate('history.back()');
  await c.wait(`!document.querySelector('#explore-dialog').open && !history.state?.chaseSheet`);
  await c.evaluate('history.forward()');
  await c.wait(`document.querySelector('#explore-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#explore-body').scrollTop`), setPosition);
  await c.evaluate('history.forward()');
  await c.wait(`!document.querySelector('#explore-dialog').open && document.querySelector('#search').value === 'set:"Set 229"'`);
  await c.evaluate('history.back()');
  await c.wait(`document.querySelector('#explore-dialog').open && !history.state?.chaseSearch`);
  await c.click('#explore-close');
  await c.wait(`!history.state?.chaseSheet`);
  console.log('PASS set release years update without replacing focused rows, Pocket is excluded, set search and Back work at phone/landscape/desktop widths');

  await open('pokedex');
  assert.equal((await rowAppearance('#explore-list button')).height, 64);
  assert.equal(await c.evaluate(`document.querySelector('#explore-list button output').textContent`), '#0001');
  assert.ok(await c.evaluate(`document.querySelector('#explore-list img').src.endsWith('/1.png')`));
  assert.equal(await c.evaluate(`document.querySelector('#explore-list [role=listitem]').getAttribute('aria-setsize')`), '1205');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 1, mobile: true });
  await c.evaluate(`document.querySelector('#explore-body').scrollTop = 28 * 72`);
  await c.wait(`document.querySelector('#explore-list button[data-explore-index="31"]')`);
  await c.evaluate('document.fonts.ready');
  await c.send('DOM.enable');
  await c.send('CSS.enable');
  const { root } = await c.send('DOM.getDocument');
  for (const [id, name, cardIds] of [[29, 'Nidoran♀', [1, 2]], [32, 'Nidoran♂', [3, 4]]]) {
    const row = `#explore-list button[data-explore-index="${id - 1}"]`;
    const selector = row + ' .sheet-option-label';
    const { nodeId } = await c.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    const { fonts } = await c.send('CSS.getPlatformFontsForNode', { nodeId });
    assert.ok(fonts.some(font => font.familyName === 'Nidoran Symbols Rounded' && font.isCustomFont && font.glyphCount === 1), name);
    assert.equal(await c.evaluate(`document.querySelector('${row}').getAttribute('aria-label')`), `${name}, Pokédex number ${id}`);
    await c.click(row);
    await c.wait(`document.querySelector('#search').value === '${name} ' && !document.querySelector('#search-count').hidden`);
    const results = await c.evaluate(`[...document.querySelectorAll('#grid .card-tile')].map(tile => tile.dataset.id)`);
    assert.deepEqual(results, cardIds.map(cardId => `en:fixture0-${cardId}`), name);
    await c.evaluate('history.back()');
    await c.wait(`document.querySelector('#explore-dialog').open && document.querySelector('${row}')`);
  }
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  await c.evaluate(`document.querySelector('#explore-body').scrollTop = 0`);
  await c.wait(`document.querySelector('#explore-list button[data-explore-index="0"]')`);
  await c.evaluate(`document.querySelector('#explore-list button').focus()`);
  for (const options of [{ altKey: true, key: 'ArrowDown' }, { metaKey: true, key: 'ArrowDown' }, { ctrlKey: true, key: 'End' }]) {
    const allowed = await c.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...${JSON.stringify(options)} }))`);
    assert.equal(allowed, true, 'Explorer leaves modified navigation keys to the browser');
  }
  assert.equal(await c.evaluate(`document.activeElement.dataset.exploreIndex`), '0');
  assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#explore-list output')).every(output => output.getAttribute('aria-live') === 'off')`), true, 'Explorer row metadata outputs disable live-region chatter');
  await key('End');
  await c.wait(`document.activeElement?.dataset.exploreIndex === '1204'`);
  assert.ok(await c.evaluate(`document.querySelector('#explore-list button[data-explore-index="1204"]').textContent.includes('Futuremon#1205')`));
  await key('ArrowUp');
  assert.equal(await c.evaluate(`document.activeElement.dataset.exploreIndex`), '1203');
  await key('PageUp');
  assert.ok(Number(await c.evaluate(`document.activeElement.dataset.exploreIndex`)) < 1203);
  await key('Home');
  assert.equal(await c.evaluate(`document.activeElement.dataset.exploreIndex`), '0');
  await key('End');
  const focused = await c.evaluate(`({ outline: getComputedStyle(document.activeElement).outlineStyle,
    outlineWidth: getComputedStyle(document.activeElement).outlineWidth,
    outlineOffset: getComputedStyle(document.activeElement).outlineOffset,
    shadow: getComputedStyle(document.activeElement).boxShadow, rows: document.querySelectorAll('.explore-row').length })`);
  assert.equal(focused.outline, 'solid');
  assert.equal(focused.outlineWidth, '2px');
  assert.equal(focused.outlineOffset, '-2px');
  assert.equal(focused.shadow, 'none');
  assert.ok(focused.rows < 30);
  await key('Enter');
  await c.wait(`document.querySelector('#search').value === 'Futuremon ' && !document.querySelector('#search-count').hidden`);
  assert.equal(new URL(await c.evaluate(`requests.filter(url => new URL(url).pathname.endsWith('/cards')).at(-1)`)).searchParams.get('name'), 'Futuremon');
  await c.evaluate('history.back()');
  await c.wait(`document.querySelector('#search').value === '' && document.querySelector('#explore-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#explore-body').scrollTop > 80000`), true, 'Back restores the final Pokédex position');
  const dexPosition = await c.evaluate(`document.querySelector('#explore-body').scrollTop`);
  await c.evaluate('holdSearch = true');
  await c.click('#explore-list button[data-explore-index="1204"]');
  await c.wait(`document.querySelector('#grid').dataset.loading === 'true' && typeof releaseSearch === 'function'`);
  await clearToExplorer(dexPosition);
  assert.equal(await c.evaluate(`document.querySelector('#explore-body').scrollTop`), dexPosition);
  await c.evaluate('releaseSearch(); holdSearch = false');
  assert.equal(await c.evaluate(`document.querySelector('#explore-dialog').open`), true);
  await c.click('#explore-list button[data-explore-index="1204"]');
  await c.wait(`document.querySelector('#search').value === 'Futuremon ' && !document.querySelector('#search-count').hidden`);
  await c.send('Page.reload');
  await c.wait(`document.querySelector('#search').value === 'Futuremon ' && document.querySelector('#grid').dataset.loading === 'false'`);
  await c.evaluate('history.back()');
  await c.wait(`document.querySelector('#explore-dialog').open && !history.state?.chaseSearch`);
  assert.equal(await c.evaluate(`document.querySelector('#explore-body').scrollTop`), dexPosition, 'Explorer history survives a search reload');
  await c.click('#explore-close');
  await c.wait(`!history.state?.chaseSheet`);
  console.log('PASS more than 1,000 Pokémon, sprites and numbers, keyboard traversal to unrendered rows, keyboard focus rings and species search');
  console.log('PASS Back and Clear restore each explorer position; sheet dismissal, Forward, repeated selections, canceled searches and reload preserve navigation');

  await c.evaluate(`(async () => {
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    const card = { id: 'base1-1', language: 'en', name: 'Bulbasaur', localId: '1', image: null,
      setName: 'Base Set', setId: 'base1', tcgplayerPrice: null };
    await ChaseDB.restoreBackup([{ id: 'en:base1-1', card, blob, starred: false, note: '#trade', order: 0, createdAt: 1 }]);
    ChaseCards.detail = async card => card;
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 1`);
  assert.deepEqual(await c.evaluate(`({
    heading: document.querySelector('main > h1.sr-only')?.textContent,
    searchRole: document.querySelector('#search-form')?.getAttribute('role'),
    infoControls: [document.querySelector('#card-info-toggle').getAttribute('aria-haspopup'), document.querySelector('#card-info-toggle').getAttribute('aria-controls'), document.querySelector('#card-info-toggle').getAttribute('aria-expanded')],
    noteControls: [document.querySelector('#card-note-toggle').getAttribute('aria-haspopup'), document.querySelector('#card-note-toggle').getAttribute('aria-controls'), document.querySelector('#card-note-toggle').getAttribute('aria-expanded')],
    dismissHidden: document.querySelector('#viewer-sheet-dismiss').getAttribute('aria-hidden')
  })`), {
    heading: 'Chase',
    searchRole: 'search',
    infoControls: ['dialog', 'card-info-sheet', 'false'],
    noteControls: ['dialog', 'card-note-sheet', 'false'],
    dismissHidden: 'true'
  });
  for (const id of ['menu-dialog', 'lists-dialog', 'share-dialog', 'refresh-dialog', 'about-dialog']) {
    if (id === 'lists-dialog') await c.click('#list-filter');
    else {
      await c.click('#menu-toggle');
      await c.wait(`document.querySelector('#menu-dialog').open`).catch(async error => {
        throw new Error(id + ': ' + JSON.stringify(await c.evaluate(`({ state: history.state,
          open: document.querySelector('#menu-dialog').open,
          buttonDisabled: document.querySelector('#menu-toggle').disabled, toolsHidden: document.querySelector('#menu-controls').hidden,
          active: document.activeElement.id })`)) + '\n' + error.message);
      });
      if (id === 'share-dialog') await c.click('#share-list');
      else if (id === 'refresh-dialog') await c.click('#refresh-saved');
      else if (id === 'about-dialog') await c.click('#about-chase');
    }
    await c.wait(`document.querySelector('#${id}').open`);
    if (id === 'lists-dialog' || id === 'share-dialog') {
      assert.equal(await c.evaluate(`Array.from(document.querySelectorAll('#${id} output')).every(output => output.getAttribute('aria-live') === 'off')`), true, id + ' counters disable live-region chatter');
    }
    await c.evaluate('history.back()');
    await c.wait(`!document.querySelector('#${id}').open && !history.state?.chaseSheet && document.activeElement.id === ${JSON.stringify(id === 'lists-dialog' ? 'list-filter' : 'menu-toggle')}`);
    assert.equal(await c.evaluate(`document.activeElement.id`), id === 'lists-dialog' ? 'list-filter' : 'menu-toggle', id + ' restores focus on Back');
    assert.equal(await c.evaluate(`document.querySelector('#grid').children.length`), 1);
    assert.equal(await c.evaluate(`document.querySelector('#list-label').textContent`), 'All');
  }
  await c.click('#menu-toggle');
  await c.click('#about-chase');
  await c.wait(`document.querySelector('#about-dialog').open`);
  await c.click('#about-close');
  await c.wait(`!document.querySelector('#about-dialog').open && !history.state?.chaseSheet && document.activeElement.id === 'menu-toggle'`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'menu-toggle', 'Closing a Menu sub-sheet with Close restores focus to Menu');
  for (const id of ['about-dialog', 'lists-dialog']) {
    if (id === 'lists-dialog') await c.click('#list-filter');
    else { await c.click('#menu-toggle'); await c.click('#about-chase'); }
    await c.wait(`document.querySelector('#${id}').open`);
    await c.evaluate('history.back()');
    await c.wait(`!document.querySelector('#${id}').open && !history.state?.chaseSheet`);
    await c.evaluate(`document.querySelector('#grid .card-tile').focus()`);
    await c.evaluate('history.forward()');
    await c.wait(`document.querySelector('#${id}').open`);
    await c.evaluate('history.back()');
    await c.wait(`!document.querySelector('#${id}').open && !history.state?.chaseSheet`);
    await c.evaluate(`new Promise(resolve => setTimeout(resolve, 0))`);
    assert.equal(await c.evaluate(`document.activeElement?.dataset.id`), 'en:base1-1', id + ' preserves valid native tile focus on Forward then Back');
  }
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  for (const kind of ['info', 'note']) {
    await c.click('#card-' + kind + '-toggle');
    await c.wait(`!document.querySelector('#viewer-sheet-layer').hidden`);
    assert.equal(await c.evaluate(`document.querySelector('#card-${kind}-toggle').getAttribute('aria-expanded')`), 'true');
    if (kind === 'note') await c.evaluate(`document.querySelector('#card-note').value = 'Unsaved draft';
      document.querySelector('#card-note').dispatchEvent(new Event('input'))`);
    await c.evaluate('history.back()');
    await c.wait(`document.querySelector('#viewer-sheet-layer').hidden && !history.state?.chaseInfo && !history.state?.chaseNote`);
    assert.equal(await c.evaluate(`document.querySelector('#card-${kind}-toggle').getAttribute('aria-expanded')`), 'false');
    assert.equal(await c.evaluate(`document.activeElement.id`), 'card-' + kind + '-toggle', 'Back from Card ' + kind + ' restores focus to its toggle');
    assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), false);
  }
  assert.equal(await c.evaluate(`ChaseDB.list().then(items => items[0].note)`), '#trade');
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden && !history.state?.chaseViewer`);
  console.log('PASS Back closes the menu, Lists, Sharing, Card Info and Card Note while preserving the underlying view and discarding drafts');

  await c.evaluate(`offlineFixture = true; Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })`);
  await open('pokedex');
  await key('Escape');
  await c.wait(`!document.querySelector('#explore-dialog').open && !history.state?.chaseSheet`);
  await open('sets');
  assert.equal(await c.evaluate(`document.querySelector('#explore-list button output').textContent`), '2023');
  await c.click('#explore-close');
  await c.wait(`!document.querySelector('#explore-dialog').open && !history.state?.chaseSheet`);
  await c.evaluate(`offlineFixture = false; Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    holdSets = true; const stored = JSON.parse(localStorage.getItem('chase-set-order:en'));
    stored.updatedAt = 1; localStorage.setItem('chase-set-order:en', JSON.stringify(stored));`);
  await c.send('Page.reload');
  await c.wait(`document.querySelector('#grid').dataset.loading === 'false'`);
  await c.evaluate('holdSets = true');
  await c.click('#menu-toggle');
  await c.click('#explore-sets');
  await c.wait(`typeof releaseSets === 'function'`);
  await c.click('#explore-close');
  await c.wait(`!history.state?.chaseSheet`);
  await open('pokedex');
  await c.evaluate('releaseSets()');
  await c.wait(`JSON.parse(localStorage.getItem('chase-set-order:en')).updatedAt > 1`);
  assert.equal(await c.evaluate(`document.querySelector('#explore-title').textContent`), 'Explore Pokédex');
  assert.ok(await c.evaluate(`document.querySelector('#explore-list img') !== null`));
  await c.click('#explore-close');
  console.log('PASS cached offline exploration and dismissed catalog loads cannot overwrite a different explorer');

  for (const id of ['lists-dialog', 'menu-dialog', 'share-dialog', 'restore-dialog', 'reorder-dialog']) {
    await c.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 380, deviceScaleFactor: 1, mobile: true });
    const before = await c.evaluate(`(() => {
      const dialog = document.querySelector('#${id}'); dialog.hidden = false;
      const filler = document.createElement('div'); filler.className = 'fixture-filler'; filler.style.height = '2000px';
      dialog.querySelector('.sheet-body').append(filler); dialog.showModal();
      dialog.getAnimations().forEach(animation => animation.finish());
      return dialog.querySelector('.sheet-heading').getBoundingClientRect().top;
    })()`);
    const after = await c.evaluate(`(() => {
      const dialog = document.querySelector('#${id}'); dialog.querySelector('.sheet-body').scrollTop = 1000;
      return { heading: dialog.querySelector('.sheet-heading').getBoundingClientRect().top, outer: dialog.scrollTop,
        inner: dialog.querySelector('.sheet-body').scrollTop };
    })()`);
    assert.equal(after.heading, before);
    assert.equal(after.outer, 0);
    assert.equal(after.inner, 1000);
    await key('Escape');
    await c.wait(`!document.querySelector('#${id}').open`);
    await c.evaluate(`document.querySelector('#${id} .fixture-filler').remove()`);
  }
  await open('pokedex');
  const point = await c.evaluate(`(() => { const r = document.querySelector('#explore-title').getBoundingClientRect(); return { x: r.x + 20, y: r.y + 10 }; })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'left', buttons: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 5, y: 5, button: 'left', clickCount: 1 });
  assert.equal(await c.evaluate(`document.querySelector('#explore-dialog').open`), true);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 5, y: 5, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 5, y: 5, button: 'left', clickCount: 1 });
  await c.wait(`!document.querySelector('#explore-dialog').open`);
  await c.wait(`!history.state?.chaseSheet`);
  console.log('PASS all modal headers stay visible with contained scrolling, Escape dismissal and drag-safe backdrop taps');

  await c.evaluate(`localStorage.removeItem('chase-set-order:en'); localStorage.removeItem('chase-pokemon-catalog:en');
    localStorage.setItem('explore-fixture-offline', 'true')`);
  await c.send('Page.reload');
  await c.wait(`document.querySelector('#grid').dataset.loading === 'false'`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  for (const mode of ['sets', 'pokedex']) {
    await c.click('#menu-toggle');
    await c.click('#explore-' + mode);
    await c.wait(`!document.querySelector('#explore-retry').hidden`);
    assert.match(await c.evaluate(`document.querySelector('#explore-status').textContent`), /Couldn't load/);
    assert.equal(await c.evaluate(`document.querySelector('#explore-status').classList.contains('is-error')`), true);
    assert.equal(await c.evaluate(`document.querySelectorAll('.explore-row').length`), 0);
    assert.equal(await c.evaluate(`document.querySelector('#explore-loading').hidden`), true);
    await c.click('#explore-close');
    await c.wait(`!history.state?.chaseSheet`);
    assert.deepEqual(await c.evaluate(`({ loadingHidden: document.querySelector('#explore-loading').hidden,
      retryHidden: document.querySelector('#explore-retry').hidden,
      status: document.querySelector('#explore-status').textContent,
      busy: document.querySelector('#explore-list').getAttribute('aria-busy') })`),
      { loadingHidden: true, retryHidden: true, status: '', busy: 'false' });
    await c.click('#menu-toggle');
    await c.click('#explore-' + mode);
    await c.wait(`!document.querySelector('#explore-retry').hidden`);
    const release = mode === 'sets' ? 'releaseSets' : 'releaseNames';
    const hold = mode === 'sets' ? 'holdSets' : 'holdNames';
    await c.evaluate(`offlineFixture = false; ${hold} = true; delete window.${release}`);
    await c.click('#explore-retry');
    await c.wait(`typeof ${release} === 'function'`);
    const loadingAppearance = await checkLoading(mode);
    await c.evaluate(`${release}(); ${hold} = false`);
    await c.wait(`document.querySelectorAll('.explore-row').length > 0 && document.querySelector('#explore-retry').hidden`);
    assert.deepEqual(await rowAppearance('#explore-list button'), loadingAppearance);
    await c.click('#explore-close');
    await c.wait(`!history.state?.chaseSheet`);
    await c.evaluate('offlineFixture = true');
  }
  console.log('PASS unavailable first-launch catalogs keep Close available and retry successfully without reopening the app');

  await c.evaluate(`(() => {
    localStorage.removeItem('chase-set-order:en');
    localStorage.removeItem('chase-pokemon-catalog:en');
    localStorage.setItem('explore-fixture-offline', 'true');
  })()`);
  await c.send('Page.reload');
  await c.wait(`document.querySelector('#grid').dataset.loading === 'false'`);
  await c.evaluate(`(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.exploreSkeletonFlashes = 0;
    const loading = document.querySelector('#explore-loading');
    window.exploreSkeletonObserver = new MutationObserver(() => { if (!loading.hidden) window.exploreSkeletonFlashes++; });
    window.exploreSkeletonObserver.observe(loading, { attributes: true, attributeFilter: ['hidden'] });
  })()`);
  for (const mode of ['sets', 'pokedex']) {
    const beforeRequests = await c.evaluate('requests.length');
    await c.click('#menu-toggle');
    await c.click('#explore-' + mode);
    await c.wait(`document.querySelector('#explore-dialog').open && !document.querySelector('#explore-retry').hidden`);
    await c.click('#explore-retry');
    assert.equal(await c.evaluate('requests.length'), beforeRequests);
    assert.equal(await c.evaluate('window.exploreSkeletonFlashes'), 0);
    assert.match(await c.evaluate(`document.querySelector('#explore-status').textContent`), /Couldn't load/);
    assert.equal(await c.evaluate(`document.querySelector('#explore-loading').hidden`), true);
    await c.click('#explore-close');
    await c.wait(`!history.state?.chaseSheet`);
  }
  await c.evaluate(`window.exploreSkeletonObserver.disconnect(); Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });`);
  console.log('PASS offline first-launch explorers and retries short-circuit without flashing skeleton rows');

  // An offline Try Again still reveals a catalog that finished caching in the background.
  await c.evaluate(`offlineFixture = false; holdSets = true; delete window.releaseSets;`);
  await c.click('#menu-toggle');
  await c.click('#explore-sets');
  await c.wait(`typeof releaseSets === 'function'`);
  await c.click('#explore-close');
  await c.wait(`!history.state?.chaseSheet`);
  await c.evaluate(`Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });`);
  await c.click('#menu-toggle');
  await c.click('#explore-sets');
  await c.wait(`document.querySelector('#explore-dialog').open && !document.querySelector('#explore-retry').hidden`);
  await c.evaluate(`releaseSets(); holdSets = false;`);
  await c.wait(`ChaseCards.cachedSets.length > 0`);
  await c.click('#explore-retry');
  await c.wait(`document.querySelectorAll('.explore-row').length > 0 && document.querySelector('#explore-retry').hidden`);
  await c.click('#explore-close');
  await c.wait(`!history.state?.chaseSheet`);
  await c.evaluate(`Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });`);
  console.log('PASS offline Explore Try Again reveals a newly cached catalog');
  assert.deepEqual(c.errors, []);
} finally {
  await c.close();
}
