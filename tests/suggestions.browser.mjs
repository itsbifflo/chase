import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserClient } from './browser-client.mjs';

const appURL = process.argv[2] || 'http://127.0.0.1:5520/';
const c = await browserClient(process.argv[3] || 'http://127.0.0.1:9331/');
const png = (await readFile(new URL('../assets/icon-192.png', import.meta.url))).toString('base64');

const key = async (name, code = name === ' ' ? 'Space' : name.length === 1 ? 'Key' + name.toUpperCase() : name, extra = {}) => {
  const windowsVirtualKeyCode = { Enter: 13, Escape: 27, ' ': 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Backspace: 8, Tab: 9, f: 70, F: 70 }[name];
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode,
    ...(name === 'Enter' ? { text: '\r' } : name.length === 1 ? { text: name } : {}), ...extra });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode });
};

const typeIntoSearch = value => c.evaluate(`(() => {
  const input = document.querySelector('#search');
  input.focus();
  input.value = ${JSON.stringify(value)};
  input.dispatchEvent(new Event('input'));
})()`);

const optionSummary = () => c.evaluate(`Array.from(document.querySelectorAll('#search-suggestions .search-suggestion'), el => ({
  kind: el.dataset.kind,
  name: el.querySelector('.search-suggestion-name').textContent
}))`);

try {
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    delete Navigator.prototype.serviceWorker;
    window.catalogRequests = [];
    window.setRequests = [];
    window.graphqlRequests = [];
    window.searchCalls = [];
    window.holdSets = false;
    window.holdYears = true;
    const nativeFetch = window.fetch.bind(window);
    const species = [
      [4, 'Charmander'], [5, 'Charmeleon'], [6, 'Charizard'],
      [25, 'Pikachu'], [26, 'Raichu'], [29, 'Nidoran♀'], [32, 'Nidoran♂'],
      [46, 'Paras'], [47, 'Parasect'], [83, 'Farfetch’d'], [122, 'Mr. Mime'],
      [150, 'Mewtwo'], [151, 'Mew'], [172, 'Pichu'], [250, 'Ho-Oh'],
      [417, 'Pachirisu'], [439, 'Mime Jr.'], [484, 'Palkia'], [504, 'Patrat'],
      [669, 'Flabébé'], [674, 'Pancham'], [731, 'Pikipek'], [785, 'Tapu Koko'],
      [786, 'Tapu Lele'], [866, 'Mr. Rime'], [987, 'Flutter Mane'], [1006, 'Iron Valiant']
    ];
    const sets = [
      { id: 'sv08', name: 'Surging Sparks' },
      { id: 'sv04.5', name: 'Paldean Fates' },
      { id: 'sv04', name: 'Paradox Rift' },
      { id: 'sv03.5', name: '151' },
      { id: 'sv02', name: 'Paldea Evolved' },
      { id: 'ex8', name: 'EX Deoxys' },
      { id: 'base-dup', name: 'Base Set' },
      { id: 'base1', name: 'Base Set' }
    ];
    const setYears = {
      sv08: '2024-11-08', 'sv04.5': '2024-01-26', sv04: '2023-11-03',
      'sv03.5': '2023-09-22', sv02: '2023-06-09', ex8: '2005-02-14', 'base-dup': '2024-01-01', base1: '1999-01-09'
    };
    const csv = 'pokemon_species_id,local_language_id,name,genus\\n' +
      species.map(([id, name]) => id + ',9,' + name + ',Fixture').join('\\n');
    window.fetch = async (input, options) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.endsWith('/dex-ids')) {
        catalogRequests.push(url);
        return Response.json(species.map(([id]) => id));
      }
      if (url.endsWith('/pokemon_species_names.csv')) {
        catalogRequests.push(url);
        return new Response(csv);
      }
      if (url.startsWith('https://api.tcgdex.net/v2/en/sets')) {
        setRequests.push(url);
        if (holdSets) await new Promise(resolve => { window.releaseSets = resolve; });
        return Response.json(sets);
      }
      if (url === 'https://api.tcgdex.net/v2/graphql') {
        graphqlRequests.push(url);
        if (holdYears) await new Promise(resolve => { window.releaseYears = resolve; });
        return Response.json({ data: { sets: sets.map(set => ({ id: set.id, releaseDate: setYears[set.id] })) } });
      }
      return nativeFetch(input, options);
    };
  ` });
  await c.send('Fetch.enable', { patterns: [{ urlPattern: 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/*.png' }] });
  let failHoOh = true;
  c.on('Fetch.requestPaused', event => {
    const failed = failHoOh && event.request.url.endsWith('/250.png');
    c.send('Fetch.fulfillRequest', {
      requestId: event.requestId,
      responseCode: failed ? 404 : 200,
      responseHeaders: [
        { name: 'Content-Type', value: failed ? 'text/plain' : 'image/png' },
        { name: 'Access-Control-Allow-Origin', value: '*' }
      ],
      body: failed ? '' : png
    }).catch(() => {});
  });

  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send('Page.navigate', { url: appURL });
  await c.wait(`typeof ChaseCards !== 'undefined' && document.querySelector('#grid').dataset.loading === 'false'`);
  await c.evaluate(`ChaseCards.search = async (query, signal, selection) => {
    searchCalls.push({ query, setId: selection?.setId || '', exactName: selection?.exactName === true });
    return [{ id: 'en:fixture-1', card: { id: 'fixture-1', language: 'en', name: query.trim(), localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: null } }];
  };`);

  assert.equal(await c.evaluate(`catalogRequests.length`), 0, 'Empty launch makes no species requests before focusing search');
  assert.equal(await c.evaluate(`setRequests.length`), 0, 'Empty launch makes no set requests');
  assert.equal(await c.evaluate(`document.querySelector('#search').getAttribute('aria-keyshortcuts')`), 'F');
  const headerBefore = await c.evaluate(`document.querySelector('#search-header').getBoundingClientRect().toJSON()`);

  // F shortcut and Search focus

  // CDP modifier 2 is Ctrl.
  await key('f', 'KeyF', { modifiers: 2 });
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search');
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await key('f');
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search');
  await c.click('#menu-close');
  await c.wait(`!document.querySelector('#menu-dialog').open`);
  await c.click('#starred-filter');
  await c.wait(`document.querySelector('#search-header').hidden`);
  await key('f');
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search');
  await c.click('#list-filter');
  await c.wait(`!document.querySelector('#search-header').hidden`);
  await key('f');
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '');
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#search-scrim')).visibility`), 'visible', 'Focusing Search shows the backdrop scrim');
  await key('Escape');
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search', 'Escape on an empty focused Search blurs it and closes the scrim');
  // CDP modifier 8 is Shift.
  await key('F', 'KeyF', { modifiers: 8 });
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await c.evaluate(`setRequests.length`), 0, 'Focusing empty search does not fetch sets');

  // Progressive catalog warming and active preservation

  await c.evaluate(`holdSets = true`);
  await typeIntoSearch('pa');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion[data-kind="pokemon"]').length === 6`);
  assert.equal(await c.evaluate(`graphqlRequests.length`), 0, 'Autocomplete warming skips GraphQL release years');
  for (let i = 0; i < 6; i++) await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#' + document.querySelector('#search').getAttribute('aria-activedescendant')).dataset.key`), 'pokemon:674');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Pancham', 'Arrowing onto Pancham previews it cleanly without trailing space');
  assert.equal(await c.evaluate(`searchCalls.length`), 0, 'Arrow preview does not submit search');
  await c.evaluate(`holdSets = false; releaseSets()`);
  await c.wait(`document.querySelectorAll('.search-suggestion[data-kind="set"]').length >= 2`);
  assert.equal(await c.evaluate(`document.querySelector('#' + document.querySelector('#search').getAttribute('aria-activedescendant')).dataset.key`), 'pokemon:674', 'Late set catalog keeps highlighted Pancham selectable');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Pancham', 'Late set catalog keeps previewed text intact');
  assert.equal(await c.evaluate(`graphqlRequests.length`), 0, 'Autocomplete never requests GraphQL years');
  await key('Enter');
  await c.wait(`searchCalls.length === 1 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Pancham', 'Enter selects preserved Pancham instead of submitting pa');
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'Pancham', setId: '', exactName: true });
  assert.equal(await c.evaluate(`history.state.chaseExactName`), true);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search');

  // Pointer hover suppression and active-state handoff

  const row0Probe = await c.evaluate(`(() => {
    const r = document.querySelector('#search-form').getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.bottom + 40) };
  })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...row0Probe });
  await typeIntoSearch('pa');
  await c.wait(`document.querySelectorAll('.search-suggestion').length === 8`);
  assert.deepEqual(await c.evaluate(`(() => {
    const panel = document.querySelector('#search-suggestions');
    const row0 = document.querySelector('#search-suggestion-0');
    return { paused: panel.classList.contains('is-hover-paused'), bg: getComputedStyle(row0).backgroundColor };
  })()`), { paused: true, bg: 'rgba(0, 0, 0, 0)' }, 'Stationary cursor under opened dropdown must not hover row 0');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...row0Probe });
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').classList.contains('is-hover-paused')`), true, 'Zero-distance mouseMoved keeps hover paused');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: row0Probe.x + 8, y: row0Probe.y });
  assert.deepEqual(await c.evaluate(`(() => {
    const panel = document.querySelector('#search-suggestions');
    const row0 = document.querySelector('#search-suggestion-0');
    return { paused: panel.classList.contains('is-hover-paused'), hovered: getComputedStyle(row0).backgroundColor !== 'rgba(0, 0, 0, 0)' };
  })()`), { paused: false, hovered: true }, 'Moving the mouse re-enables hover styling');
  await key('ArrowDown');
  await key('ArrowDown');
  assert.deepEqual(await c.evaluate(`(() => {
    const panel = document.querySelector('#search-suggestions');
    const row0 = document.querySelector('#search-suggestion-0');
    const row1 = document.querySelector('#search-suggestion-1');
    return {
      paused: panel.classList.contains('is-hover-paused'),
      row0Bg: getComputedStyle(row0).backgroundColor,
      row1Active: row1.classList.contains('is-active'),
      value: document.querySelector('#search').value
    };
  })()`), { paused: true, row0Bg: 'rgba(0, 0, 0, 0)', row1Active: true, value: 'Parasect' }, 'Arrow navigation pauses stale hover under stationary mouse and previews row 1');
  await key('ArrowUp');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Paras');
  await key('ArrowUp');
  assert.deepEqual(await c.evaluate(`({
    value: document.querySelector('#search').value,
    active: document.querySelector('#search').getAttribute('aria-activedescendant')
  })`), { value: 'pa', active: null }, 'Arrowing back past the first item restores the original typed query');

  await key('ArrowDown');
  await key('ArrowDown');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: row0Probe.x + 12, y: row0Probe.y });
  assert.deepEqual(await c.evaluate(`(() => {
    const row0 = document.querySelector('#search-suggestion-0');
    const row1 = document.querySelector('#search-suggestion-1');
    return {
      paused: document.querySelector('#search-suggestions').classList.contains('is-hover-paused'),
      row0Hovered: getComputedStyle(row0).backgroundColor !== 'rgba(0, 0, 0, 0)',
      row1Active: row1.classList.contains('is-active'),
      row1Bg: getComputedStyle(row1).backgroundColor,
      activeDescendant: document.querySelector('#search').getAttribute('aria-activedescendant'),
      value: document.querySelector('#search').value
    };
  })()`), {
    paused: false,
    row0Hovered: true,
    row1Active: false,
    row1Bg: 'rgba(0, 0, 0, 0)',
    activeDescendant: null,
    value: 'Parasect'
  }, 'Hovering a suggestion clears keyboard selection so two rows never highlight together');
  await key('Escape');
  assert.deepEqual(await c.evaluate(`({
    hidden: document.querySelector('#search-suggestions').hidden,
    value: document.querySelector('#search').value
  })`), { hidden: true, value: 'pa' }, 'Escape after hovering a previewed suggestion still restores the typed draft');
  await key('ArrowDown');
  await key('ArrowDown');
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x: row0Probe.x + 12, y: row0Probe.y });
  assert.deepEqual(await c.evaluate(`(() => {
    const row0 = document.querySelector('#search-suggestion-0');
    const row1 = document.querySelector('#search-suggestion-1');
    return {
      row0Pressed: getComputedStyle(row0).backgroundColor !== 'rgba(0, 0, 0, 0)',
      row1Active: row1.classList.contains('is-active'),
      row1Bg: getComputedStyle(row1).backgroundColor
    };
  })()`), { row0Pressed: true, row1Active: false, row1Bg: 'rgba(0, 0, 0, 0)' }, 'Pressing a suggestion clears keyboard selection without highlighting two rows');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: 5, y: 5 });
  await typeIntoSearch('pa');
  await c.wait(`document.querySelectorAll('.search-suggestion').length === 8`);

  // Scrollable dropdown geometry and scroll reset

  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('.search-suggestion')).touchAction`), 'pan-y pinch-zoom');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 440, deviceScaleFactor: 1, mobile: false });
  await c.evaluate(`window.dispatchEvent(new Event('resize'))`);
  await c.wait(`(() => {
    const list = document.querySelector('#search-suggestions-list');
    return list.scrollHeight > list.clientHeight;
  })()`);
  await key('ArrowUp');
  const bottomEdge = await c.evaluate(`(() => {
    const panel = document.querySelector('#search-suggestions').getBoundingClientRect();
    const list = document.querySelector('#search-suggestions-list').getBoundingClientRect();
    const listStyle = getComputedStyle(document.querySelector('#search-suggestions-list'));
    const last = document.querySelector('#search-suggestion-7').getBoundingClientRect();
    return {
      listInsetTop: Math.round(list.top - panel.top),
      listInsetBottom: Math.round(panel.bottom - list.bottom),
      scrollPaddingTop: listStyle.scrollPaddingTop,
      scrollPaddingBottom: listStyle.scrollPaddingBottom,
      scrolled: document.querySelector('#search-suggestions-list').scrollTop > 0,
      bottomGap: Math.round(panel.bottom - last.bottom)
    };
  })()`);
  assert.deepEqual(bottomEdge, { listInsetTop: 1, listInsetBottom: 1, scrollPaddingTop: '8px', scrollPaddingBottom: '8px', scrolled: true, bottomGap: 9 });
  await key('ArrowDown');
  const topEdge = await c.evaluate(`(() => {
    const panel = document.querySelector('#search-suggestions').getBoundingClientRect();
    const first = document.querySelector('#search-suggestion-0').getBoundingClientRect();
    return { topGap: Math.round(first.top - panel.top), scrollTop: document.querySelector('#search-suggestions-list').scrollTop };
  })()`);
  assert.deepEqual(topEdge, { topGap: 9, scrollTop: 0 });
  await c.evaluate(`document.querySelector('#search-suggestions-list').scrollTop = 120`);
  assert.ok(await c.evaluate(`document.querySelector('#search-suggestions-list').scrollTop > 0`), 'Overflowing list accepts scrollTop before query reset check');
  await typeIntoSearch('p');
  await typeIntoSearch('pa');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 8`);
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions-list').scrollTop`), 0, 'Changing query resets dropdown scrollTop even when the new list overflows');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.evaluate(`window.dispatchEvent(new Event('resize'))`);
  await typeIntoSearch('pi');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 3`);
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions-list').scrollTop`), 0, 'Changing query resets dropdown scrollTop');
  assert.deepEqual((await optionSummary()).map(item => item.name), ['Pikachu', 'Pichu', 'Pikipek']);
  assert.equal(await c.evaluate(`searchCalls.length`), 1, 'Typing shows suggestions without making card-search requests');
  assert.deepEqual(await c.evaluate(`document.querySelector('#search-header').getBoundingClientRect().toJSON()`), headerBefore, 'Dropdown overlays without shifting search header height');

  // Keyboard preview, composition, and immediate search

  await typeIntoSearch('char');
  await c.wait(`document.querySelectorAll('.search-suggestion').length === 3`);
  await key('ArrowDown');
  await key('ArrowDown');
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Charizard');
  assert.equal(await c.evaluate(`searchCalls.length`), 1, 'Previewing Charizard sends no search request');
  await key(' ');
  await key('s');
  await key('i');
  await key('r');
  await c.wait(`document.querySelector('#search').value === 'Charizard sir' && document.querySelector('.search-suggestion[data-key="shortcut:SIR"]')`);
  assert.deepEqual(await optionSummary(), [{ kind: 'shortcut', name: 'Special Illustration Rare' }]);
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Charizard SIR');
  await key('ArrowRight');
  assert.deepEqual(await c.evaluate(`({
    value: document.querySelector('#search').value,
    hidden: document.querySelector('#search-suggestions').hidden,
    active: document.querySelector('#search').getAttribute('aria-activedescendant')
  })`), { value: 'Charizard SIR', hidden: true, active: null }, 'ArrowRight commits the previewed text and closes suggestions');
  await typeIntoSearch('pika');
  await c.wait(`document.querySelectorAll('.search-suggestion').length === 1`);
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Pikachu');
  await key('Backspace');
  assert.deepEqual(await c.evaluate(`({
    value: document.querySelector('#search').value,
    hidden: document.querySelector('#search-suggestions').hidden,
    active: document.querySelector('#search').getAttribute('aria-activedescendant'),
    activeRows: document.querySelectorAll('.search-suggestion.is-active').length
  })`), { value: 'Pikach', hidden: false, active: null, activeRows: 0 }, 'Backspacing a previewed suggestion clears active highlight even when results stay identical');

  await typeIntoSearch('pi');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 3`);
  await c.evaluate(`window.pikachuOption = document.querySelector('.search-suggestion[data-key="pokemon:25"]');
    window.pikachuSprite = pikachuOption.querySelector('.search-suggestion-sprite');`);
  await c.wait(`pikachuSprite.naturalWidth > 0`);
  await typeIntoSearch('pika');
  await c.wait(`document.querySelectorAll('.search-suggestion').length === 1`);
  assert.equal(await c.evaluate(`document.querySelector('.search-suggestion[data-key="pokemon:25"]') === pikachuOption && document.querySelector('.search-suggestion[data-key="pokemon:25"] .search-suggestion-sprite') === pikachuSprite`), true, 'Narrowing reuses existing suggestion row and decoded sprite');
  assert.deepEqual(await c.evaluate(`(() => {
    const input = document.querySelector('#search');
    const option = document.querySelector('.search-suggestion');
    return {
      expanded: input.getAttribute('aria-expanded'),
      label: option.getAttribute('aria-label'),
      children: option.children.length,
      formButtons: document.querySelectorAll('#search-form button').length,
      outline: getComputedStyle(option).outlineStyle
    };
  })()`), { expanded: 'true', label: null, children: 2, formButtons: 2, outline: 'none' });

  const optionPoint = await c.evaluate(`(() => {
    const r = document.querySelector('.search-suggestion').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...optionPoint });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...optionPoint });
  await c.wait(`searchCalls.length === 2 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.deepEqual(await c.evaluate(`(() => {
    const input = document.querySelector('#search');
    return {
      value: input.value,
      focused: document.activeElement === input,
      hidden: document.querySelector('#search-suggestions').hidden,
      expanded: input.getAttribute('aria-expanded'),
      clearHidden: document.querySelector('#search-clear').hidden
    };
  })()`), { value: 'Pikachu', focused: false, hidden: true, expanded: 'false', clearHidden: false });
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'Pikachu', setId: '', exactName: true });

  await key('f');
  assert.deepEqual(await c.evaluate(`(() => {
    const input = document.querySelector('#search');
    return { focused: document.activeElement === input, value: input.value, caret: input.selectionStart, hidden: document.querySelector('#search-suggestions').hidden };
  })()`), { focused: true, value: 'Pikachu', caret: 7, hidden: true });
  await key(' ');
  await key('s');
  assert.deepEqual(await c.evaluate(`({
    clearHidden: document.querySelector('#search-clear').hidden,
    submitDisabled: document.querySelector('#search-submit').disabled
  })`), { clearHidden: true, submitDisabled: false });
  await key('Backspace');
  await key('Backspace');
  assert.deepEqual(await c.evaluate(`({
    value: document.querySelector('#search').value,
    clearHidden: document.querySelector('#search-clear').hidden,
    submitHidden: document.querySelector('#search-submit').hidden
  })`), { value: 'Pikachu', clearHidden: false, submitHidden: true }, 'Reverting an edited exact-species query restores Clear');
  await typeIntoSearch('Pikachu ex');
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true, 'Card suffix ex does not pop up EX sets');
  await typeIntoSearch('Pikachu surg');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 1`);
  assert.deepEqual(await optionSummary(), [{ kind: 'set', name: 'Surging Sparks' }]);
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search').getAttribute('aria-activedescendant')`), 'search-suggestion-0');
  assert.deepEqual(await c.evaluate(`(() => {
    const row = document.querySelector('.search-suggestion[data-key="set:sv08"]');
    return {
      icon: row.querySelector('.search-suggestion-icon .icon').textContent,
      label: row.getAttribute('aria-label'),
      children: row.children.length
    };
  })()`), { icon: 'auto_stories', label: 'Surging Sparks, set', children: 2 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', autoRepeat: true });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await c.wait(`searchCalls.length === 3 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Pikachu set:"Surging Sparks"');
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true);
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'Pikachu set:"Surging Sparks"', setId: 'sv08', exactName: false });
  assert.deepEqual(await c.evaluate(`history.state.chaseSetSelection`), { query: 'Pikachu set:"Surging Sparks"', id: 'sv08' });

  await typeIntoSearch('Pikachu set:"Surging Sparks" ill');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 2`);
  assert.deepEqual(await optionSummary(), [
    { kind: 'shortcut', name: 'Illustration Rare' },
    { kind: 'shortcut', name: 'Special Illustration Rare' }
  ]);
  assert.deepEqual(await c.evaluate(`(() => {
    const row = document.querySelector('.search-suggestion[data-key="shortcut:IR"]');
    return {
      icon: row.querySelector('.search-suggestion-icon .icon').textContent,
      label: row.getAttribute('aria-label'),
      children: row.children.length
    };
  })()`), { icon: 'star_shine', label: 'Illustration Rare, IR', children: 2 });
  await c.click('.search-suggestion[data-key="shortcut:IR"]');
  await c.wait(`searchCalls.length === 4 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Pikachu set:"Surging Sparks" IR');
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'Pikachu set:"Surging Sparks" IR', setId: 'sv08', exactName: false });
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true);
  await typeIntoSearch('Pikachu set:"Surging Sparks" IR ir');
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true, 'Already-used shortcut is not suggested again');
  console.log('PASS F shortcut, progressive warming, active preservation, and immediate Pokémon + Set + Shortcut search work cleanly');

  // Duplicate set names, exact matches, and set-first composition

  await typeIntoSearch('set:base1');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="set:base1"]')`);
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Base Set"');
  await key('Escape');
  assert.deepEqual(await c.evaluate(`({
    value: document.querySelector('#search').value,
    hidden: document.querySelector('#search-suggestions').hidden
  })`), { value: 'set:base1', hidden: true }, 'Escape restores typed set query after arrow preview');
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Base Set"');
  await key(' ');
  await key('p');
  await key('i');
  await key('k');
  await key('a');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="pokemon:25"]')`);
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Base Set" Pikachu');
  await key('Enter');
  await c.wait(`searchCalls.length === 5 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Base Set" Pikachu');
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'set:"Base Set" Pikachu', setId: 'base1', exactName: true }, 'Typing onto an arrow-previewed set preserves both its exact set ID and exact species match');
  assert.deepEqual(await c.evaluate(`history.state.chaseSetSelection`), { query: 'set:"Base Set" Pikachu', id: 'base1' });
  assert.equal(await c.evaluate(`history.state.chaseExactName`), true);
  await typeIntoSearch('set:base1');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="set:base1"]')`);
  await c.click('.search-suggestion[data-key="set:base1"]');
  await c.wait(`searchCalls.length === 6 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Base Set"');
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'set:"Base Set"', setId: 'base1', exactName: false });
  assert.deepEqual(await c.evaluate(`history.state.chaseSetSelection`), { query: 'set:"Base Set"', id: 'base1' });
  await typeIntoSearch('set:"Base Set" pika');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="pokemon:25"]')`);
  await c.click('.search-suggestion[data-key="pokemon:25"]');
  await c.wait(`searchCalls.length === 7 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Base Set" Pikachu');
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'set:"Base Set" Pikachu', setId: 'base1', exactName: true });
  assert.deepEqual(await c.evaluate(`history.state.chaseSetSelection`), { query: 'set:"Base Set" Pikachu', id: 'base1' });

  await typeIntoSearch('Mew');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 2`);
  await key('Enter');
  await c.wait(`searchCalls.length === 8 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'Mew', setId: '', exactName: false });
  assert.equal(await c.evaluate(`history.state.chaseExactName`), undefined);
  await c.evaluate(`document.querySelector('#search').focus()`);
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="pokemon:151"]')`);
  await c.click('.search-suggestion[data-key="pokemon:151"]');
  await c.wait(`searchCalls.length === 9 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Mew');
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'Mew', setId: '', exactName: true });
  assert.equal(await c.evaluate(`history.state.chaseExactName`), true);

  await typeIntoSearch('pa');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 8`);
  assert.deepEqual(await c.evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll('#search-suggestions .search-suggestion'));
    const lefts = rows.map(row => Math.round(row.querySelector('.search-suggestion-name').getBoundingClientRect().left));
    return {
      pokemon: rows.filter(row => row.dataset.kind === 'pokemon').length,
      sets: rows.filter(row => row.dataset.kind === 'set').length,
      aligned: lefts.every(left => left === lefts[0])
    };
  })()`), { pokemon: 5, sets: 3, aligned: true });

  await c.click('.search-suggestion[data-key="set:sv04.5"]');
  await c.wait(`searchCalls.length === 10 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Paldean Fates"');
  await typeIntoSearch('set:"Paldean Fates" mew');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 2`);
  assert.deepEqual((await optionSummary()).map(item => [item.kind, item.name]), [['pokemon', 'Mew'], ['pokemon', 'Mewtwo']]);
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Paldean Fates" Mew');
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search').getAttribute('aria-activedescendant')`), 'search-suggestion-1');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Paldean Fates" Mewtwo');
  await key('ArrowUp');
  assert.equal(await c.evaluate(`document.querySelector('#search').getAttribute('aria-activedescendant')`), 'search-suggestion-0');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Paldean Fates" Mew');
  await key('Enter');
  await c.wait(`searchCalls.length === 11 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'set:"Paldean Fates" Mew');
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'set:"Paldean Fates" Mew', setId: 'sv04.5', exactName: true });

  await typeIntoSearch('151');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 1`);
  assert.deepEqual(await optionSummary(), [{ kind: 'set', name: '151' }]);
  await key('Enter');
  await c.wait(`searchCalls.length === 12 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: '151', setId: '', exactName: false });
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true);

  // Refocusing suggestions and two-stage Escape

  await c.evaluate(`document.querySelector('#search').focus()`);
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="set:sv03.5"]')`);
  await key('Enter');
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true);

  await typeIntoSearch('charizar');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="pokemon:6"]')`);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: 10, y: 400 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: 10, y: 400 });
  await c.wait(`document.querySelector('#search-suggestions').hidden && document.activeElement.id !== 'search'`);
  const searchPoint = await c.evaluate(`(() => {
    const r = document.querySelector('#search').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...searchPoint });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...searchPoint });
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="pokemon:6"]')`);
  await key('Enter');
  await c.wait(`searchCalls.length === 13 && document.querySelector('#search-suggestions').hidden && document.querySelector('#grid').dataset.loading === 'false'`);
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...searchPoint });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...searchPoint });
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="pokemon:6"]')`);

  await typeIntoSearch('nidoran ');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 2`);
  assert.deepEqual((await optionSummary()).map(item => item.name), ['Nidoran♀', 'Nidoran♂']);
  const imePrevented = await c.evaluate(`(() => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true });
    document.querySelector('#search').dispatchEvent(event);
    return event.defaultPrevented;
  })()`);
  assert.equal(imePrevented, false, 'IME composition Escape must not be prevented');
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), false);
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, autoRepeat: true });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'nidoran ', 'Held Escape must not clear the draft via native search-input Escape');
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search');
  await key('ArrowDown');
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), false);
  assert.equal(await c.evaluate(`document.querySelector('#search').getAttribute('aria-activedescendant')`), 'search-suggestion-0');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Nidoran♀', 'ArrowDown previews Nidoran♀ into Search');
  await key('Escape');
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'nidoran ', 'Escape restores original draft when closing preview');
  await key('Escape');
  await c.wait(`document.querySelector('#search').value === ''`);
  console.log('PASS mixed alignment, set-first composition, duplicate set IDs, raw Enter, keyboard nav, and held/two-stage Escape work cleanly');

  await typeIntoSearch('hooh');
  await c.wait(`!document.querySelector('#search-suggestions').hidden`);
  await c.wait(`document.querySelector('.search-suggestion[data-key="pokemon:250"] .search-suggestion-sprite').classList.contains('is-unavailable')`);
  await c.evaluate(`window.hoOhOption = document.querySelector('.search-suggestion[data-key="pokemon:250"]');
    window.hoOhSprite = hoOhOption.querySelector('.search-suggestion-sprite');`);
  assert.equal(await c.evaluate(`getComputedStyle(hoOhSprite).visibility`), 'hidden');
  failHoOh = false;
  await c.evaluate(`window.dispatchEvent(new Event('online'))`);
  await c.wait(`hoOhSprite.naturalWidth > 0 && !hoOhSprite.classList.contains('is-unavailable')`);
  assert.equal(await c.evaluate(`document.querySelector('.search-suggestion[data-key="pokemon:250"]') === hoOhOption`), true);
  console.log('PASS unavailable sprites hide cleanly and recover online without rebuilding rows');

  // Search focus scrim and draft cleanup

  await c.evaluate(`(async () => {
    const blob = await (await fetch('/assets/icon-192.png')).blob();
    const saved = Array.from({ length: 20 }, (_, i) => ({
      id: 'en:behind-' + (i + 1),
      card: { id: 'behind-' + (i + 1), language: 'en', name: 'Behind Card ' + (i + 1),
        localId: String(i + 1), image: null, setName: 'Fixture', tcgplayerPrice: null },
      blob, starred: i === 0, note: i === 0 ? '#trade' : '', order: i, createdAt: i + 1
    }));
    await ChaseDB.restoreBackup(saved);
    window.dispatchEvent(new Event('focus'));
  })()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 20`);
  await c.evaluate(`document.querySelector('#search').blur()`);
  const contentWidthBefore = await c.evaluate(`(() => {
    const content = document.querySelector('#content');
    return { width: Math.round(content.clientWidth), scrollable: content.scrollHeight > content.clientHeight };
  })()`);
  assert.equal(contentWidthBefore.scrollable, true);
  const outsideCardPoint = await c.evaluate(`(() => {
    const r = document.querySelector('#grid .card-tile[data-id="en:behind-1"]').getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);

  await typeIntoSearch('pa');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelectorAll('.search-suggestion').length === 8`);
  assert.equal(await c.evaluate(`Math.round(document.querySelector('#content').clientWidth)`), contentWidthBefore.width, 'Search focus scrim must not shift wishlist width');
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#search-scrim')).touchAction`), 'pinch-zoom');
  assert.equal(await c.evaluate(`document.elementFromPoint(${outsideCardPoint.x}, ${outsideCardPoint.y})?.id`), 'search-scrim', 'Scrim covers background cards during Search focus');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...outsideCardPoint });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(await c.evaluate(`getComputedStyle(document.querySelector('#grid .card-tile[data-id="en:behind-1"]')).rotate`), 'none', 'Background cards must not hover through the Search scrim');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 80, y: 650, deltaX: 0, deltaY: 240 });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`), 0, 'Wheel over scrim must not scroll wishlist');
  const inputWheelPrevented = await c.evaluate(`(() => {
    const event = new WheelEvent('wheel', { deltaX: 40, bubbles: true, cancelable: true });
    document.querySelector('#search').dispatchEvent(event);
    return event.defaultPrevented;
  })()`);
  assert.equal(inputWheelPrevented, false, 'Wheel events over Search input stay native for long queries');
  assert.equal(await c.evaluate(`(() => {
    const list = document.querySelector('#search-suggestions-list');
    const row = document.querySelector('.search-suggestion');
    return row.offsetHeight === 64 && list.scrollHeight <= list.clientHeight;
  })()`), true, 'All 8 64px suggestions fit without scrolling on a standard desktop viewport');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 440, deviceScaleFactor: 1, mobile: false });
  await c.evaluate(`window.dispatchEvent(new Event('resize'))`);
  await c.wait(`(() => {
    const list = document.querySelector('#search-suggestions-list');
    return list.scrollHeight > list.clientHeight;
  })()`);
  const listPoint = await c.evaluate(`(() => {
    const r = document.querySelector('#search-suggestions-list').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...listPoint, deltaX: 0, deltaY: 160 });
  await c.wait(`document.querySelector('#search-suggestions-list').scrollTop > 0`);
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`), 0, 'Scrolling suggestions does not scroll wishlist underneath');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.evaluate(`window.dispatchEvent(new Event('resize'))`);

  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...outsideCardPoint });
  assert.ok(await c.evaluate(`Number(getComputedStyle(document.querySelector('#search-header')).zIndex) > Number(getComputedStyle(document.querySelector('#search-scrim')).zIndex)`),
    'Search header stays above the fading scrim while dismissing so blur never flashes over the input');
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...outsideCardPoint });
  await c.wait(`document.querySelector('#search-suggestions').hidden && document.activeElement.id !== 'search'`);
  assert.ok(await c.evaluate(`Number(getComputedStyle(document.querySelector('#search-header')).zIndex) > Number(getComputedStyle(document.querySelector('#search-scrim')).zIndex)`),
    'Search header keeps higher z-index during the scrim fade-out');
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), true, 'First click over a card while Search is focused only dismisses Search');
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'pa', 'Dismissing Search keeps the draft until leaving the view');

  await typeIntoSearch('pa');
  await c.wait(`!document.querySelector('#search-suggestions').hidden`);
  const menuPoint = await c.evaluate(`(() => {
    const r = document.querySelector('#menu-toggle').getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  assert.equal(await c.evaluate(`document.elementFromPoint(${menuPoint.x}, ${menuPoint.y})?.id`), 'search-scrim', 'Scrim covers bottom controls during Search focus');
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...menuPoint });
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...menuPoint });
  await c.wait(`document.querySelector('#search-suggestions').hidden && !document.querySelector('#search-scrim').classList.contains('is-dismissing')`);
  assert.equal(await c.evaluate(`document.querySelector('#menu-dialog').open`), false, 'Pressing Shift while clicking Menu through scrim must not open Menu');

  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...outsideCardPoint });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...outsideCardPoint });
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '', 'Opening a card clears an unsubmitted search draft');
  assert.equal(await c.evaluate(`document.querySelector('#search-submit').disabled`), true);

  await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await typeIntoSearch('pa');
  await c.wait(`!document.querySelector('#search-suggestions').hidden`);
  assert.deepEqual(await c.evaluate(`(() => {
    const header = getComputedStyle(document.querySelector('#search-header'));
    const scrim = getComputedStyle(document.querySelector('#search-scrim'));
    const panel = getComputedStyle(document.querySelector('#search-suggestions'));
    return {
      headerTransition: header.transitionProperty,
      scrimTransition: scrim.transitionProperty,
      panelAnimation: panel.animationName,
      panelIterations: panel.animationIterationCount,
    };
  })()`), { headerTransition: 'none', scrimTransition: 'none', panelAnimation: 'fade-in', panelIterations: '1' });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...outsideCardPoint });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...outsideCardPoint });
  await c.wait(`document.querySelector('#search-suggestions').hidden && document.activeElement.id !== 'search'`);
  assert.deepEqual(await c.evaluate(`({
    headerTransition: getComputedStyle(document.querySelector('#search-header')).transitionProperty,
    scrimTransition: getComputedStyle(document.querySelector('#search-scrim')).transitionProperty,
    viewerHidden: document.querySelector('#viewer').hidden,
  })`), { headerTransition: 'none', scrimTransition: 'none', viewerHidden: true });
  await c.send('Emulation.setEmulatedMedia', { features: [] });

  await typeIntoSearch('chariz');
  await c.evaluate(`document.querySelector('#search').blur()`);
  await c.click('#menu-toggle');
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.click('#menu-close');
  await c.wait(`!document.querySelector('#menu-dialog').open`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '', 'Opening Menu clears an unsubmitted search draft');

  await key('f');
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search');
  await c.evaluate(`history.forward()`);
  await c.wait(`document.querySelector('#menu-dialog').open`);
  await c.click('#menu-close');
  await c.wait(`!document.querySelector('#menu-dialog').open`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search', 'Closing a history-restored menu must not return focus to Search');

  await typeIntoSearch('chariz');
  await c.evaluate(`document.querySelector('#search').blur()`);
  await c.click('#starred-filter');
  await c.wait(`document.querySelector('#search-header').hidden`);
  await c.evaluate(`history.back()`);
  await c.wait(`!document.querySelector('#search-header').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '', 'Switching to Starred clears an unsubmitted search draft');
  await typeIntoSearch('forward draft');
  await c.evaluate(`document.querySelector('#search').blur()`);
  await c.evaluate(`history.forward()`);
  await c.wait(`document.querySelector('#search-header').hidden`);
  await c.click('#list-filter');
  await c.wait(`!document.querySelector('#search-header').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '', 'Browser Forward into Starred also clears an unsubmitted search draft');

  await typeIntoSearch('chariz');
  await c.evaluate(`document.querySelector('#search').blur()`);
  await c.click('#list-filter');
  await c.wait(`document.querySelector('#lists-dialog').open`);
  await c.click('#lists-options button[data-tag="trade"]');
  await c.wait(`!document.querySelector('#lists-dialog').open && document.querySelector('#search-header').hidden`);
  await c.click('#list-filter');
  await c.wait(`document.querySelector('#lists-dialog').open`);
  await c.click('#lists-options button[data-tag=""]');
  await c.wait(`!document.querySelector('#lists-dialog').open && !document.querySelector('#search-header').hidden`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), '', 'Switching lists clears an unsubmitted search draft');

  await typeIntoSearch('pika');
  await c.wait(`!document.querySelector('#search-suggestions').hidden`);
  await c.click('.search-suggestion[data-key="pokemon:25"]');
  await c.wait(`searchCalls.length === 14 && document.querySelector('#grid').dataset.loading === 'false'`);
  await typeIntoSearch('chariz');
  await c.evaluate(`document.querySelector('#search').blur()`);
  await c.click('#grid .card-tile');
  await c.wait(`!document.querySelector('#viewer').hidden`);
  await c.click('#viewer-close');
  await c.wait(`document.querySelector('#viewer').hidden`);
  assert.deepEqual(await c.evaluate(`({
    value: document.querySelector('#search').value,
    clearHidden: document.querySelector('#search-clear').hidden
  })`), { value: 'Pikachu', clearHidden: false }, 'Opening a card from search results discards unsubmitted edits and restores active query');
  await key('f');
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search');
  await c.evaluate(`history.back()`);
  await c.wait(`document.querySelectorAll('#grid .card-tile').length === 20`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search', 'Browser Back from search blurs focused Search and clears the scrim');
  console.log('PASS Search scrim blocks hover/clicks/scroll without layout shift and view/history changes clear unsubmitted drafts');

  // Mobile viewport, touch drag, and scrim tap

  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 320, deviceScaleFactor: 1, mobile: true });
  await c.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await typeIntoSearch('me');
  await c.wait(`!document.querySelector('#search-suggestions').hidden`);
  const mobileLayout = await c.evaluate(`(() => {
    const form = document.querySelector('#search-form').getBoundingClientRect();
    const list = document.querySelector('#search-suggestions').getBoundingClientRect();
    return {
      alignedWidth: Math.abs(list.width - form.width) < 1 && Math.abs(list.left - form.left) < 1,
      belowForm: Math.abs(list.top - (form.bottom + 8)) < 1,
      fitsViewport: list.bottom <= innerHeight - 11,
      noOverflow: document.documentElement.scrollWidth <= innerWidth,
      zIndexAboveActions: Number(getComputedStyle(document.querySelector('#search-header')).zIndex) >
        Number(getComputedStyle(document.querySelector('#collection-actions')).zIndex)
    };
  })()`);
  assert.deepEqual(mobileLayout, { alignedWidth: true, belowForm: true, fitsViewport: true, noOverflow: true, zIndexAboveActions: true });

  const firstPoint = await c.evaluate(`(() => {
    const r = document.querySelector('.search-suggestion').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [firstPoint] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: firstPoint.x, y: firstPoint.y - 30 }] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'me');
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), false);

  const mobileScrimPoint = await c.evaluate(`(() => {
    const p = document.querySelector('#search-suggestions').getBoundingClientRect();
    const x = 60;
    const y = Math.round(p.bottom + 24);
    return { x, y, targetId: document.elementFromPoint(x, y)?.id || '' };
  })()`);
  assert.equal(mobileScrimPoint.targetId, 'search-scrim', 'Mobile scrim covers cards beneath dropdown');
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mobileScrimPoint.x, y: mobileScrimPoint.y }] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: mobileScrimPoint.x, y: mobileScrimPoint.y - 120 }] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await c.evaluate(`document.activeElement.id === 'search' && !document.querySelector('#search-suggestions').hidden`), true,
    'Outside touch drag over scrim must not dismiss Search');
  assert.equal(await c.evaluate(`document.querySelector('#content').scrollTop`), 0, 'Outside touch drag over scrim must not scroll wishlist');
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), true, 'Outside touch drag over scrim must not open a card');

  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: mobileScrimPoint.x, y: mobileScrimPoint.y }] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await c.wait(`document.querySelector('#search-suggestions').hidden && document.activeElement.id !== 'search'`);
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), true, 'Outside mobile tap only dismisses Search without opening the card');

  await typeIntoSearch('me');
  await c.wait(`!document.querySelector('#search-suggestions').hidden`);
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [firstPoint] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await c.wait(`searchCalls.length === 15 && document.querySelector('#grid').dataset.loading === 'false'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Mewtwo');
  assert.deepEqual(await c.evaluate(`searchCalls.at(-1)`), { query: 'Mewtwo', setId: '', exactName: true });
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search');
  assert.equal(await c.evaluate(`document.querySelector('#viewer').hidden`), true);
  console.log('PASS mobile dropdown stays within short/keyboard viewport, ignores touch scroll drags, and searches on tap without bleed-through');

  await typeIntoSearch('me');
  await c.wait(`!document.querySelector('#search-suggestions').hidden`);
  for (const options of [{ metaKey: true, key: 'ArrowDown' }, { altKey: true, key: 'ArrowDown' }, { ctrlKey: true, key: 'ArrowUp' }, { shiftKey: true, key: 'ArrowUp' }, { keyCode: 229, key: 'Escape' }]) {
    const allowed = await c.evaluate(`document.querySelector('#search').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...${JSON.stringify(options)} }))`);
    assert.equal(allowed, true, 'Modified arrow and IME Escape keys stay native in Search');
  }
  assert.equal(await c.evaluate(`!document.querySelector('#search-suggestions').hidden && document.querySelector('#search').getAttribute('aria-activedescendant') === null`), true);
  await c.evaluate(`document.querySelector('#search').blur()`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 0;
    Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => window.fixtureVvHeight || innerHeight });
    document.querySelector('#search').focus();
    window.fixtureVvHeight = 480;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
  await c.evaluate(`(() => {
    window.dispatchEvent(new Event('resize'));
    window.fixtureVvHeight = 170;
    visualViewport.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('orientationchange'));
  })()`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search', 'Rotating to landscape with keyboard open keeps Search focused');
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 390;
    visualViewport.dispatchEvent(new Event('resize'));
    delete visualViewport.height;
    delete window.fixtureVvHeight;
  })()`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search', 'Dismissing the landscape keyboard after rotation blurs Search');

  // Rotating landscape -> portrait without a software keyboard keeps Search focused even if multiple stale events arrive before visualViewport catches up.
  await c.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true });
  await c.evaluate(`(() => {
    window.fixtureVvWidth = 844;
    window.fixtureVvHeight = 390;
    Object.defineProperty(visualViewport, 'width', { configurable: true, get: () => window.fixtureVvWidth });
    Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => window.fixtureVvHeight });
    document.querySelector('#search').focus();
  })()`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await c.evaluate(`(() => {
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('orientationchange'));
    window.fixtureVvWidth = 390;
    window.fixtureVvHeight = 844;
    visualViewport.dispatchEvent(new Event('resize'));
    delete visualViewport.width;
    delete visualViewport.height;
    delete window.fixtureVvWidth;
    delete window.fixtureVvHeight;
  })()`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search', 'Rotating without a software keyboard keeps Search focused across stale viewport events');
  await c.evaluate(`document.querySelector('#search').blur()`);

  // Fractional-DPR phones report float visualViewport dimensions slightly above integer innerHeight/innerWidth and non-exact scale.
  await c.send('Emulation.setDeviceMetricsOverride', { width: 411, height: 914, deviceScaleFactor: 2.625, mobile: true });
  await c.evaluate(`(() => {
    window.fixtureVvWidth = 411.4286;
    window.fixtureVvHeight = 914.2857;
    window.fixtureVvScale = 1.0001;
    Object.defineProperty(visualViewport, 'width', { configurable: true, get: () => window.fixtureVvWidth });
    Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => window.fixtureVvHeight });
    Object.defineProperty(visualViewport, 'scale', { configurable: true, get: () => window.fixtureVvScale });
    document.querySelector('#search').focus();
    window.fixtureVvHeight = 550.2857;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search', 'Opening the keyboard on a fractional-DPR phone keeps Search focused');
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 914.2857;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search', 'Dismissing the keyboard on a fractional-DPR phone blurs Search');

  // Pinch-zoomed search still blurs when the software keyboard is dismissed.
  await c.evaluate(`(() => {
    window.fixtureVvScale = 2;
    window.fixtureVvWidth = 411 / 2;
    window.fixtureVvHeight = 914 / 2;
    document.querySelector('#search').focus();
    window.fixtureVvHeight = 550 / 2;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search', 'Opening the keyboard while pinch-zoomed keeps Search focused');
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 914 / 2;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search', 'Dismissing the keyboard while pinch-zoomed blurs Search');

  // Dynamic browser toolbars shrinking innerHeight while the keyboard is open still blur Search when the keyboard closes.
  await c.evaluate(`(() => {
    window.fixtureVvScale = 1;
    window.fixtureVvWidth = 411.4286;
    window.fixtureVvHeight = 914.2857;
    document.querySelector('#search').focus();
  })()`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 411, height: 780, deviceScaleFactor: 2.625, mobile: true });
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 460.2857;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search', 'Browser toolbars appearing with the keyboard keep Search focused');
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 780.2857;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search', 'Dismissing the keyboard with toolbars visible blurs Search');

  // Two-step resizes-content open and subsequent keyboard height shrink keep Search focused until full dismissal.
  await c.send('Emulation.setDeviceMetricsOverride', { width: 411, height: 914, deviceScaleFactor: 2.625, mobile: true });
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 914.2857;
    document.querySelector('#search').focus();
    window.fixtureVvHeight = 460.2857;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  await c.send('Emulation.setDeviceMetricsOverride', { width: 411, height: 460, deviceScaleFactor: 2.625, mobile: true });
  await c.evaluate(`window.dispatchEvent(new Event('resize'))`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search', 'Layout viewport catching up to an open keyboard keeps Search focused');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 411, height: 610, deviceScaleFactor: 2.625, mobile: true });
  await c.evaluate(`window.dispatchEvent(new Event('resize'))`);
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 610.2857;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search', 'Switching to a shorter resizes-content keyboard keeps Search focused even when innerHeight updates first');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 411, height: 914, deviceScaleFactor: 2.625, mobile: true });
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 914.2857;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search', 'Dismissing a resizes-content keyboard blurs Search');

  // Refocusing Search while an earlier keyboard dismissal is still animating keeps focus across intermediate and final resizes.
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 914.2857;
    document.querySelector('#search').focus();
    window.fixtureVvHeight = 550.2857;
    visualViewport.dispatchEvent(new Event('resize'));
    document.querySelector('#search').blur();
    document.querySelector('#search').focus();
    window.fixtureVvHeight = 650.2857;
    visualViewport.dispatchEvent(new Event('resize'));
    window.fixtureVvHeight = 914.2857;
    visualViewport.dispatchEvent(new Event('resize'));
  })()`);
  assert.equal(await c.evaluate(`document.activeElement.id`), 'search', 'Trailing resize from an earlier keyboard dismissal does not blur newly refocused Search');
  await c.evaluate(`(() => {
    window.fixtureVvHeight = 550.2857;
    visualViewport.dispatchEvent(new Event('resize'));
    window.fixtureVvHeight = 914.2857;
    visualViewport.dispatchEvent(new Event('resize'));
    delete visualViewport.width;
    delete visualViewport.height;
    delete visualViewport.scale;
    delete window.fixtureVvWidth;
    delete window.fixtureVvHeight;
    delete window.fixtureVvScale;
  })()`);
  assert.notEqual(await c.evaluate(`document.activeElement.id`), 'search', 'Dismissing the reopened keyboard still blurs Search');
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  console.log('PASS modified arrows stay native and Search rotation updates keyboard baseline');

  await c.evaluate(`(async () => {
    await ChaseDB.restoreBackup([]);
    localStorage.removeItem('chase-pokemon-catalog:en');
    localStorage.removeItem('chase-set-order:en');
  })()`);
  await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.onlineFixture = false;
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => window.onlineFixture });
  ` });
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 700, deviceScaleFactor: 1, mobile: true });
  await c.send('Page.reload');
  await c.wait(`document.querySelector('#grid').dataset.loading === 'false'`);
  await c.evaluate(`holdSets = true`);
  await typeIntoSearch('pa');
  assert.equal(await c.evaluate(`document.querySelector('#search-suggestions').hidden`), true);
  await c.evaluate(`window.onlineFixture = true; window.dispatchEvent(new Event('online'));`);
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="pokemon:674"]')`);
  const panchamPoint = await c.evaluate(`(() => {
    const r = document.querySelector('.search-suggestion[data-key="pokemon:674"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [panchamPoint] });
  await c.evaluate(`holdSets = false; releaseSets();`);
  await c.wait(`ChaseCards.cachedSets.length > 0`);
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await c.wait(`document.querySelector('#search').value === 'Pancham'`);
  assert.equal(await c.evaluate(`document.querySelector('#search').value`), 'Pancham', 'Mid-tap set arrival must not hijack Pancham to Paldean Fates');

  // Reselecting the same suggestion after a failed search retries in place without flashing skeletons.
  await c.evaluate(`(() => {
    window.retrySuggestionCalls = 0;
    window.suggestionSkeletonFlashes = 0;
    const loading = document.querySelector('#search-loading');
    window.suggestionSkeletonObserver = new MutationObserver(() => { if (!loading.hidden) window.suggestionSkeletonFlashes++; });
    window.suggestionSkeletonObserver.observe(loading, { attributes: true, attributeFilter: ['hidden'] });
    ChaseCards.search = query => {
      window.retrySuggestionCalls++;
      if (window.retrySuggestionCalls === 1) return Promise.reject(new Error('Fixture outage'));
      return new Promise(resolve => {
        window.releaseSuggestionRetry = () => resolve([
          { id: 'en:retry-pancham', card: { id: 'retry-pancham', language: 'en', name: query, localId: '1', image: null, setName: 'Fixture', tcgplayerPrice: null } }
        ]);
      });
    };
  })()`);
  await c.click('#search-clear');
  await c.wait(`!history.state?.chaseSearch`);
  await typeIntoSearch('panch');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="pokemon:674"]')`);
  await c.click('.search-suggestion[data-key="pokemon:674"]');
  await c.wait(`!document.querySelector('#search-retry').hidden`);
  assert.equal(await c.evaluate(`window.retrySuggestionCalls`), 1);
  await c.evaluate(`window.suggestionSkeletonFlashes = 0`);
  await typeIntoSearch('panch');
  await c.wait(`!document.querySelector('#search-suggestions').hidden && document.querySelector('.search-suggestion[data-key="pokemon:674"]')`);
  await c.click('.search-suggestion[data-key="pokemon:674"]');
  await c.wait(`typeof window.releaseSuggestionRetry === 'function'`);
  assert.equal(await c.evaluate(`window.suggestionSkeletonFlashes`), 0, 'Reselecting the same suggestion after failure must not flash skeletons');
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').hidden`), false);
  assert.equal(await c.evaluate(`document.querySelector('#search-retry').disabled`), true);
  await c.evaluate(`window.releaseSuggestionRetry(); window.suggestionSkeletonObserver.disconnect();`);
  await c.wait(`document.querySelector('#search-retry').hidden && document.querySelector('#grid .card-tile')?.dataset.id === 'en:retry-pancham'`);
  assert.equal(await c.evaluate(`window.retrySuggestionCalls`), 2, 'Reselecting the same suggestion after a failed search retries in place');
  console.log('PASS offline empty-collection draft warms on reconnect, mid-tap catalog updates keep the tapped suggestion, and reselecting after failure retries');

  assert.deepEqual(c.errors, []);
} finally {
  await c.close();
}
