import { ChaseCards } from './cards.js';
import { ChasePokemon } from './pokemon.js';

// Virtualized set and Pokédex explorers with scroll and focus history.
export function createExplorer(app) {
  const $ = app.$;
  const exploreDialog = $('explore-dialog');
  const exploreBody = $('explore-body');
  const exploreList = $('explore-list');
  const exploreLoading = $('explore-loading');
  const exploreRetry = $('explore-retry');
  const exploreStatus = $('explore-status');
  const emptyExploreSets = $('empty-explore-sets');

  let exploreMode = 'sets';
  let exploreItems = [];
  let exploreActiveIndex = 0;
  let exploreGeneration = 0;
  let exploreFrame = 0;
  let exploreRestore = null;
  let exploreRememberTimer;
  let exploreWidth;
  let explorePaddingTop = 0;
  let exploreGap = 8;
  let rowOffsets = [0];
  const explorerPositions = new Map();
  const exploreRows = new Map();
  const failedExplorerSprites = new WeakSet();

  // Row creation and measurement

  function createSetRowButton(nameText) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sheet-option explore-option';
    const name = document.createElement('span');
    name.className = 'sheet-option-label';
    name.textContent = nameText;
    const year = document.createElement('output');
    year.className = 'explore-year';
    year.setAttribute('aria-live', 'off');
    button.append(name, year);
    return button;
  }

  function updateSetYear(button, item) {
    const year = button.lastElementChild;
    const text = item.releaseYear === null ? '' : String(item.releaseYear);
    if (year.textContent !== text) year.textContent = text;
    const label = `${item.name}, ${item.releaseYear === null ? 'release year unavailable' : `released ${item.releaseYear}`}`;
    if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
  }

  function createExploreButton(item) {
    if (exploreMode === 'sets') {
      const button = createSetRowButton(item.name);
      updateSetYear(button, item);
      return button;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sheet-option explore-option';
    const sprite = app.createSprite('explore-sprite', item.sprite, failedExplorerSprites, { lazy: true });
    const name = document.createElement('span');
    name.className = 'sheet-option-label';
    name.textContent = item.name;
    const number = document.createElement('output');
    number.setAttribute('aria-live', 'off');
    number.textContent = `#${String(item.id).padStart(4, '0')}`;
    button.append(sprite, name, number);
    button.setAttribute('aria-label', `${item.name}, Pokédex number ${item.id}`);
    return button;
  }

  function measureSetRows(minHeight) {
    // Estimate single-line ASCII/Latin fit from font size and label width to skip measuring short names.
    const container = document.createElement('div');
    container.className = 'explore-measure';
    const probe = createSetRowButton('A');
    container.append(probe);
    exploreList.append(container);
    const singleLineHeight = Math.max(minHeight, probe.getBoundingClientRect().height);
    const fontSize = parseFloat(getComputedStyle(probe.firstElementChild).fontSize) || 16;
    const labelWidth = probe.firstElementChild.getBoundingClientRect().width;
    const safeChars = labelWidth > 0 ? Math.floor(labelWidth / (fontSize * 1.15)) : 0;
    const heights = new Array(exploreItems.length).fill(singleLineHeight);
    const toMeasure = [];
    const nodes = [];
    for (let index = 0; index < exploreItems.length; index++) {
      const name = exploreItems[index].name;
      if (safeChars > 0 && name.length <= safeChars && !/[^\u0020-\u024F]/.test(name)) continue;
      toMeasure.push(index);
      nodes.push(createSetRowButton(name));
    }
    if (nodes.length) {
      container.replaceChildren(...nodes);
      for (let i = 0; i < nodes.length; i++) heights[toMeasure[i]] = nodes[i].getBoundingClientRect().height;
    }
    container.remove();
    return heights;
  }

  // Virtualization and layout

  function rowAtOffset(offset) {
    let first = 0;
    let end = rowOffsets.length - 1;
    while (end - first > 1) {
      const middle = Math.floor((first + end) / 2);
      if (rowOffsets[middle] <= offset) first = middle;
      else end = middle;
    }
    return first;
  }

  function layoutExplorer() {
    const width = exploreList.getBoundingClientRect().width;
    if (!width || width === exploreWidth) return;
    exploreWidth = width;
    const dialogStyle = getComputedStyle(exploreDialog);
    exploreGap = parseFloat(dialogStyle.getPropertyValue('--space-2')) || 0;
    explorePaddingTop = parseFloat(getComputedStyle(exploreBody).paddingTop) || 0;
    const scrollTop = exploreBody.scrollTop;
    // Keep the same set at the top when names wrap differently after a resize.
    const anchor = rowAtOffset(scrollTop - explorePaddingTop);
    const oldTop = rowOffsets[anchor];
    const minHeight = parseFloat(dialogStyle.getPropertyValue('--row-height-md'));
    const heights = exploreMode === 'sets' ? measureSetRows(minHeight) : null;
    rowOffsets = [0];
    for (let index = 0; index < exploreItems.length; index++) {
      rowOffsets.push(rowOffsets[index] + (heights?.[index] ?? minHeight) + exploreGap);
    }
    exploreList.style.setProperty('--explore-height', `${Math.max(0, rowOffsets.at(-1) - exploreGap)}px`);
    for (const [index, row] of exploreRows) row.style.setProperty('--explore-row-top', `${rowOffsets[index]}px`);
    if (rowOffsets[anchor] !== oldTop) exploreBody.scrollTop = scrollTop + rowOffsets[anchor] - oldTop;
  }

  function renderExplorer() {
    if (exploreFrame) cancelAnimationFrame(exploreFrame);
    exploreFrame = 0;
    if (!exploreDialog.open || !exploreItems.length) return;
    layoutExplorer();
    if (!exploreWidth) return;
    const top = exploreBody.scrollTop - explorePaddingTop;
    const firstVisible = rowAtOffset(top);
    const first = Math.max(0, firstVisible - 4);
    const last = Math.min(exploreItems.length, rowAtOffset(top + exploreBody.clientHeight) + 5);
    const focusedIndex = Number(document.activeElement?.dataset.exploreIndex);
    const visible = new Set(Array.from({ length: last - first }, (_, offset) => first + offset));
    // Retain the focused row even when scrolled outside the rendered window.
    if (Number.isInteger(focusedIndex) && focusedIndex >= 0 && focusedIndex < exploreItems.length) visible.add(focusedIndex);
    else if (!visible.has(exploreActiveIndex)) exploreActiveIndex = firstVisible;
    for (const [index, row] of exploreRows) if (!visible.has(index)) { row.remove(); exploreRows.delete(index); }
    for (const index of [...visible].sort((a, b) => a - b)) {
      let row = exploreRows.get(index);
      if (!row) {
        row = document.createElement('div');
        row.className = 'explore-row';
        row.style.setProperty('--explore-row-top', `${rowOffsets[index]}px`);
        row.setAttribute('role', 'listitem');
        row.setAttribute('aria-posinset', index + 1);
        row.setAttribute('aria-setsize', exploreItems.length);
        const button = createExploreButton(exploreItems[index]);
        button.dataset.exploreIndex = index;
        row.append(button);
        exploreRows.set(index, row);
        // Keep DOM reading order aligned with catalog order, including after
        // scrolling upward or retaining an offscreen focused button.
        const next = [...exploreList.children].find(child => Number(child.firstElementChild.dataset.exploreIndex) > index);
        exploreList.insertBefore(row, next || null);
      }
      row.firstElementChild.tabIndex = index === exploreActiveIndex ? 0 : -1;
    }
    remember(false);
  }

  function scheduleExplorer() {
    if (!exploreFrame && exploreDialog.open) exploreFrame = requestAnimationFrame(renderExplorer);
  }

  function focusExplorer(index) {
    exploreActiveIndex = Math.max(0, Math.min(exploreItems.length - 1, index));
    const top = rowOffsets[exploreActiveIndex] + explorePaddingTop;
    const bottom = rowOffsets[exploreActiveIndex + 1] + explorePaddingTop - exploreGap;
    if (top < exploreBody.scrollTop) exploreBody.scrollTop = top;
    else if (bottom > exploreBody.scrollTop + exploreBody.clientHeight) exploreBody.scrollTop = bottom - exploreBody.clientHeight;
    renderExplorer();
    exploreRows.get(exploreActiveIndex)?.firstElementChild.focus({ preventScroll: true });
  }

  function retrySprites() {
    if (!exploreDialog.open || exploreMode !== 'pokedex') return;
    app.retrySprites(exploreRows.values(), '.explore-sprite', failedExplorerSprites);
  }

  // History position

  function remember(immediate = true) {
    if (!exploreDialog.open || exploreRestore || app.navigation.activeSheet?.id !== 'explore-dialog') return;
    const sheet = { ...app.navigation.activeSheet, mode: exploreMode, scrollTop: exploreBody.scrollTop, activeIndex: exploreActiveIndex };
    const changed = sheet.scrollTop !== app.navigation.activeSheet.scrollTop ||
      sheet.activeIndex !== app.navigation.activeSheet.activeIndex ||
      sheet.mode !== app.navigation.activeSheet.mode;
    app.navigation.activeSheet = sheet;
    explorerPositions.set(sheet.token, sheet);
    if (explorerPositions.size > 8) explorerPositions.delete(explorerPositions.keys().next().value);
    // Track scrolling in memory and debounce history.replaceState updates.
    // Per-frame replaceState calls trigger Chrome's navigation flood protection,
    // which also blocks Back and Close.
    const persist = () => {
      exploreRememberTimer = null;
      const stored = app.navigation.sheetState();
      if (stored?.token !== sheet.token || (stored.scrollTop === sheet.scrollTop &&
          stored.activeIndex === sheet.activeIndex && stored.mode === sheet.mode)) return;
      try { history.replaceState({ ...history.state, chaseSheet: sheet }, ''); }
      catch { /* The in-memory position still supports Back/Forward. */ }
    };
    if (immediate) { clearTimeout(exploreRememberTimer); persist(); }
    else if (changed) {
      clearTimeout(exploreRememberTimer);
      exploreRememberTimer = setTimeout(persist, 500);
    }
  }

  // Catalog loading and state

  function showExplorerStatus(state, message = '') {
    const loading = state === 'loading';
    const error = state === 'error';
    exploreList.setAttribute('aria-busy', String(loading));
    exploreLoading.hidden = !loading;
    exploreRetry.hidden = !error;
    exploreStatus.classList.toggle('sr-only', loading);
    exploreStatus.classList.toggle('is-error', error);
    exploreStatus.textContent = message;
  }

  function sameCatalog(a, b) {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) {
      const first = a[index], second = b[index];
      if (first.id !== second.id || first.name !== second.name ||
          first.releaseYear !== second.releaseYear || first.query !== second.query ||
          first.sprite !== second.sprite) return false;
    }
    return true;
  }

  function updateExplorer(values) {
    if (values.length) showExplorerStatus('ready');
    if (sameCatalog(values, exploreItems)) return;
    const previous = exploreItems;
    exploreItems = values;
    if (exploreMode === 'sets' && previous.length === values.length &&
        values.every((set, index) => set.id === previous[index].id && set.name === previous[index].name)) {
      for (const [index, row] of exploreRows) updateSetYear(row.firstElementChild, values[index]);
      return;
    }
    const activeId = previous[exploreActiveIndex]?.id;
    const focused = exploreList.contains(document.activeElement);
    exploreActiveIndex = Math.max(0, values.findIndex(item => item.id === activeId));
    exploreRows.clear();
    exploreList.replaceChildren();
    rowOffsets = [0];
    exploreWidth = undefined;
    layoutExplorer();
    if (values.length && exploreRestore) {
      exploreActiveIndex = Math.min(values.length - 1, Math.max(0, Number.isSafeInteger(exploreRestore.activeIndex) ? exploreRestore.activeIndex : 0));
      exploreBody.scrollTop = Number.isFinite(exploreRestore.scrollTop) ? Math.max(0, exploreRestore.scrollTop) : 0;
      exploreRestore = null;
    }
    renderExplorer();
    if (focused) focusExplorer(exploreActiveIndex);
  }

  async function loadExplorer() {
    const generation = ++exploreGeneration;
    const mode = exploreMode;
    if (!exploreItems.length) {
      const cached = mode === 'sets' ? ChaseCards.cachedSets : ChasePokemon.catalog;
      if (cached.length) updateExplorer(cached);
    }
    if (navigator.onLine === false) {
      if (!exploreItems.length) {
        showExplorerStatus('error', `Couldn't load ${mode === 'sets' ? 'sets' : 'the Pokédex'}. Try again when online.`);
      }
      return;
    }
    if (!exploreItems.length) showExplorerStatus('loading', mode === 'sets' ? 'Loading sets…' : 'Loading the Pokédex…');
    try {
      const values = mode === 'sets'
        ? await ChaseCards.sets(catalog => {
          if (generation === exploreGeneration && exploreDialog.open && catalog.length) updateExplorer(catalog);
        })
        : (await ChasePokemon.refresh(), ChasePokemon.catalog);
      if (generation !== exploreGeneration || !exploreDialog.open) return;
      if (!values.length) throw new Error('Catalog unavailable');
      updateExplorer(values);
    } catch {
      if (generation !== exploreGeneration || !exploreDialog.open || exploreItems.length) return;
      showExplorerStatus('error', `Couldn't load ${mode === 'sets' ? 'sets' : 'the Pokédex'}. Try again when online.`);
    }
  }

  function openExplorer(mode, restoreSheet = null) {
    if (app.navigation.isPending('sheet')) { app.navigation.afterSheetNavigation(() => openExplorer(mode, restoreSheet)); return; }
    if (app.transfers.backupBusy || app.navigation.isNavigating()) return;
    exploreMode = mode;
    exploreDialog.dataset.mode = mode;
    exploreRestore = restoreSheet;
    exploreItems = [];
    exploreActiveIndex = 0;
    exploreRows.clear();
    exploreList.replaceChildren();
    exploreList.style.removeProperty('--explore-height');
    $('explore-title').textContent = mode === 'sets' ? 'Explore Sets' : 'Explore Pokédex';
    app.navigation.showSheet(exploreDialog);
    app.transfers.setMenuOpen(false);
    exploreBody.scrollTop = 0;
    updateExplorer(mode === 'sets' ? ChaseCards.cachedSets : ChasePokemon.catalog);
    remember();
    loadExplorer();
  }

  function closeExplorer() {
    app.navigation.closeSheet(exploreDialog);
    if (!exploreDialog.open) showExplorerStatus('ready');
  }

  function restore(sheet) {
    sheet = explorerPositions.get(sheet.token) || sheet;
    openExplorer(sheet.mode === 'pokedex' ? 'pokedex' : 'sets', sheet);
  }

  function refreshCatalog() {
    if (exploreDialog.open && exploreMode === 'pokedex') updateExplorer(ChasePokemon.catalog);
  }

  // Event bindings

  exploreBody.addEventListener('scroll', scheduleExplorer, { passive: true });
  new ResizeObserver(scheduleExplorer).observe(exploreBody);
  document.fonts.addEventListener('loadingdone', () => {
    if (exploreMode !== 'sets') return;
    exploreWidth = undefined;
    scheduleExplorer();
  });
  window.addEventListener('pagehide', () => remember());
  document.addEventListener('visibilitychange', () => { if (document.hidden) remember(); });
  window.addEventListener('online', () => {
    if (exploreDialog.open) { retrySprites(); loadExplorer(); }
  });

  exploreList.addEventListener('focusin', event => {
    const index = Number(event.target.dataset.exploreIndex);
    if (Number.isInteger(index)) { exploreActiveIndex = index; renderExplorer(); }
  });
  exploreList.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || !exploreItems.length) return;
    const index = exploreActiveIndex;
    const top = rowOffsets[index];
    const page = exploreBody.clientHeight;
    const destinations = {
      ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: exploreItems.length - 1,
      PageDown: Math.max(index + 1, rowAtOffset(top + page)),
      PageUp: Math.min(index - 1, rowAtOffset(top - page))
    };
    if (Object.hasOwn(destinations, event.key)) {
      event.preventDefault();
      focusExplorer(destinations[event.key]);
    }
  });
  exploreList.addEventListener('click', event => {
    const button = event.target.closest('button[data-explore-index]');
    const item = button && exploreItems[Number(button.dataset.exploreIndex)];
    if (!item) return;
    remember();
    const query = exploreMode === 'sets' ? `set:${JSON.stringify(item.name)}` : item.query;
    // Keep the explorer entry below its search, including its scroll position.
    exploreDialog.close();
    app.navigation.activeSheet = null;
    app.collection.startDiscovery(query, exploreMode === 'sets' ? { query, id: item.id } : null);
  });

  emptyExploreSets.addEventListener('click', event => {
    event.preventDefault();
    app.focusElement(emptyExploreSets);
    openExplorer('sets');
  });
  $('explore-sets').addEventListener('click', () => openExplorer('sets'));
  $('explore-pokedex').addEventListener('click', () => openExplorer('pokedex'));
  exploreRetry.addEventListener('click', loadExplorer);
  $('explore-close').addEventListener('click', closeExplorer);
  app.navigation.bindSheetDismissal(exploreDialog, closeExplorer);
  exploreDialog.addEventListener('close', () => {
    if (exploreDialog.open) return;
    exploreGeneration++;
    cancelAnimationFrame(exploreFrame);
    exploreFrame = 0;
    exploreRows.clear();
    exploreList.replaceChildren();
    showExplorerStatus('ready');
    app.navigation.restoreSheetFocus($('menu-toggle'), $('menu-controls'));
  });

  return { remember, restore, refreshCatalog, retrySprites };
}
