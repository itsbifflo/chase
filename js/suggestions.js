import { CARD_ID_PATTERN, ChaseCards, SEARCH_SHORTCUTS, SEARCH_TOKEN_PATTERN } from './cards.js';
import { ChasePokemon, normalizeSearchText as normalize } from './pokemon.js';

// Local Pokédex, set, and shortcut search suggestions and focus scrim.

// Pure suggestion matcher

const SHORTCUT_PATTERN = Object.keys(SEARCH_SHORTCUTS).join('|');
const LEADING_MODIFIER = new RegExp(
  `^(?:(?:set|artist):(?:"(?:\\\\.|[^"\\\\])*"|[^\\s"]+)|(?:${SHORTCUT_PATTERN})|#?(?:[a-z]{0,5}\\d+)(?:\\/\\d+)?)\\s+`,
  'i'
);
const POST_SPECIES_CARD_SUFFIX = /^(?:ex|gx|v|vmax|vstar|break|star|prime)$/i;
const SET_FILTER_TAIL = /^(.*?\s)?set:("([^"]*)|([^\s"]+))$/i;
const HAS_SET_FILTER = /(?:^|\s)set:(?:"(?:\\.|[^"\\])*"|[^\s"]+)/i;
const SHORTCUT_NAMES = {
  ir: 'Illustration Rare',
  sir: 'Special Illustration Rare',
  tg: 'Trainer Gallery',
  gg: 'Galarian Gallery',
  art: 'All Art Rares',
  promo: 'Promo'
};
const SHORTCUTS = Object.entries(SEARCH_SHORTCUTS).map(([key, groups]) => ({
  code: key.toUpperCase(),
  name: SHORTCUT_NAMES[key] || key.toUpperCase(),
  groups
}));

const pokemonIndexCache = new WeakMap();
const setIndexCache = new WeakMap();

const shortcutEntries = SHORTCUTS.map(item => {
  const norm = normalize(item.name);
  return {
    item,
    codeLower: item.code.toLowerCase(),
    norm,
    compact: norm.replace(/ /g, '')
  };
});

function pokemonIndexFor(catalog) {
  let cached = pokemonIndexCache.get(catalog);
  if (!cached) {
    const byNorm = new Set();
    const entries = catalog.map(item => {
      const norm = normalize(item.name);
      byNorm.add(norm);
      return { item, norm, compact: norm.replace(/ /g, '') };
    });
    cached = { entries, byNorm };
    pokemonIndexCache.set(catalog, cached);
  }
  return cached;
}

function setIndexFor(catalog) {
  let cached = setIndexCache.get(catalog);
  if (!cached) {
    cached = catalog.map(item => {
      const norm = normalize(item.name);
      return {
        item,
        norm,
        compact: norm.replace(/ /g, ''),
        idLower: String(item.id || '').toLowerCase()
      };
    });
    setIndexCache.set(catalog, cached);
  }
  return cached;
}

const emptyTiers = () => [[], [], [], []];

function hasUnquotedIdFilter(text) {
  const tokens = text.match(SEARCH_TOKEN_PATTERN) || [];
  return tokens.some(token => /^id:/i.test(token));
}

function collectUsedShortcutGroups(prefix) {
  const used = new Set();
  const tokens = prefix.match(SEARCH_TOKEN_PATTERN) || [];
  for (const token of tokens) {
    const groups = SEARCH_SHORTCUTS[token.toLowerCase()];
    if (groups) for (const group of groups) used.add(group);
  }
  return used;
}

function matchPokemonEntries(entries, { norm, compact, trailingSpace }) {
  const tiers = emptyTiers();
  if (norm.length < 2 || /^\d+$/.test(compact)) return tiers;
  const wantedPrefix = `${norm} `;
  for (const entry of entries) {
    if (trailingSpace) {
      if (entry.norm.startsWith(wantedPrefix)) tiers[0].push(entry.item);
      continue;
    }
    if (entry.norm === norm || entry.compact === compact) tiers[0].push(entry.item);
    else if (entry.norm.startsWith(norm) || (compact.length >= 2 && entry.compact.startsWith(compact))) tiers[1].push(entry.item);
    else if (entry.norm.includes(` ${norm}`)) tiers[2].push(entry.item);
    else if (norm.length >= 3 && (entry.norm.includes(norm) || entry.compact.includes(compact))) tiers[3].push(entry.item);
  }
  return tiers;
}

function matchSetEntries(entries, { rawLower, norm, compact, trailingSpace, explicitSet, quotedSet = false }) {
  const tiers = emptyTiers();
  const minLength = explicitSet ? 1 : 2;
  if (norm.length < minLength && (!explicitSet || !rawLower)) return tiers;
  const wantedPrefix = `${norm} `;
  for (const entry of entries) {
    if (trailingSpace) {
      if (norm && entry.norm.startsWith(wantedPrefix)) tiers[0].push(entry.item);
      continue;
    }
    if ((norm && (entry.norm === norm || entry.compact === compact)) || (!quotedSet && rawLower && entry.idLower === rawLower)) {
      tiers[0].push(entry.item);
    } else if (norm && (entry.norm.startsWith(norm) || (compact.length >= 2 && entry.compact.startsWith(compact)))) {
      tiers[1].push(entry.item);
    } else if (norm.length >= 2 && entry.norm.includes(` ${norm}`)) {
      tiers[2].push(entry.item);
    } else if ((norm.length >= 3 && (entry.norm.includes(norm) || entry.compact.includes(compact))) ||
        (explicitSet && !quotedSet && rawLower.length >= 2 && entry.idLower.startsWith(rawLower))) {
      tiers[3].push(entry.item);
    }
  }
  return tiers;
}

function matchShortcutEntries({ norm, compact, trailingSpace }, usedGroups) {
  const tiers = emptyTiers();
  if (norm.length < 2 || /^\d+$/.test(compact)) return tiers;
  const wantedPrefix = `${norm} `;
  for (const entry of shortcutEntries) {
    if (!entry.item.groups.some(group => !usedGroups.has(group))) continue;
    if (trailingSpace) {
      if (entry.norm.startsWith(wantedPrefix)) tiers[0].push(entry.item);
      continue;
    }
    if (entry.codeLower === norm || entry.norm === norm || entry.compact === compact) {
      tiers[0].push(entry.item);
    } else if (entry.codeLower.startsWith(norm) || entry.norm.startsWith(norm) || (compact.length >= 2 && entry.compact.startsWith(compact))) {
      tiers[1].push(entry.item);
    } else if (entry.norm.includes(` ${norm}`)) {
      tiers[2].push(entry.item);
    } else if (norm.length >= 3 && (entry.norm.includes(norm) || entry.compact.includes(compact))) {
      tiers[3].push(entry.item);
    }
  }
  return tiers;
}

function mergeTiers(pokemonTiers, setTiers, shortcutTiers, { prefix, limit }) {
  const results = [];
  const formatPokemon = item => ({
    kind: 'pokemon',
    key: `pokemon:${item.id}`,
    id: item.id,
    name: item.name,
    sprite: item.sprite,
    value: prefix + item.name
  });
  const formatSet = item => ({
    kind: 'set',
    key: `set:${item.id}`,
    id: item.id,
    name: item.name,
    value: `${prefix}set:${JSON.stringify(item.name)}`
  });
  const formatShortcut = item => ({
    kind: 'shortcut',
    key: `shortcut:${item.code}`,
    id: item.code,
    code: item.code,
    name: item.name,
    value: `${prefix}${item.code}`
  });

  for (let tier = 0; tier < 4 && results.length < limit; tier++) {
    const remaining = limit - results.length;
    const pokemonItems = pokemonTiers[tier];
    const setItems = setTiers[tier];
    const shortcutItems = shortcutTiers[tier];
    if (!pokemonItems.length && !setItems.length && !shortcutItems.length) continue;
    if (pokemonItems.length + setItems.length + shortcutItems.length <= remaining) {
      for (const item of pokemonItems) results.push(formatPokemon(item));
      for (const item of setItems) results.push(formatSet(item));
      for (const item of shortcutItems) results.push(formatShortcut(item));
      continue;
    }
    const shortcutCount = Math.min(shortcutItems.length, Math.max(remaining - pokemonItems.length - setItems.length,
      remaining >= 4 ? Math.min(2, Math.floor(remaining / 4)) : 0));
    const afterShortcuts = remaining - shortcutCount;
    const setCount = Math.min(setItems.length, Math.max(afterShortcuts - pokemonItems.length,
      Math.min(3, Math.floor(afterShortcuts / 2))));
    const pokemonCount = Math.min(pokemonItems.length, afterShortcuts - setCount);
    for (let i = 0; i < pokemonCount; i++) results.push(formatPokemon(pokemonItems[i]));
    for (let i = 0; i < setCount; i++) results.push(formatSet(setItems[i]));
    for (let i = 0; i < shortcutCount; i++) results.push(formatShortcut(shortcutItems[i]));
  }
  return results;
}

function splitSpeciesPrefix(rest, byNorm) {
  const breaks = [];
  for (const match of rest.matchAll(/\s+/g)) {
    breaks.push({ head: rest.slice(0, match.index), after: match.index + match[0].length });
    if (breaks.length >= 3) break;
  }
  for (let i = breaks.length - 1; i >= 0; i--) {
    const { head, after } = breaks[i];
    if (byNorm.has(normalize(head))) return { headPrefix: rest.slice(0, after), tail: rest.slice(after) };
  }
  return null;
}

function parseFragment(text, explicitSet = false, quotedSet = false) {
  if (!text) return null;
  if (!explicitSet && (/["/#]/.test(text) || /(?:^|\s)(?:set|artist|id):/i.test(text) || CARD_ID_PATTERN.test(text.trim()))) return null;
  const trailingSpace = /\s$/.test(text);
  const norm = normalize(text);
  const compact = norm.replace(/ /g, '');
  const rawLower = text.trim().toLowerCase();
  return { rawLower, norm, compact, trailingSpace, explicitSet, quotedSet };
}

export function buildSuggestions(rawQuery, { pokemon = [], sets = [], limit = 8 } = {}) {
  const max = Number.isSafeInteger(limit) && limit > 0 ? limit : 8;
  if (typeof rawQuery !== 'string') return [];
  const trimmed = rawQuery.trimStart();
  if (!trimmed || hasUnquotedIdFilter(trimmed)) return [];

  const setEntries = setIndexFor(sets);
  const setTail = SET_FILTER_TAIL.exec(trimmed);
  if (setTail) {
    const prefix = setTail[1] || '';
    if (HAS_SET_FILTER.test(prefix)) return [];
    const quotedSet = setTail[3] !== undefined;
    const fragment = parseFragment(setTail[3] ?? setTail[4] ?? '', true, quotedSet);
    if (!fragment) return [];
    return mergeTiers(emptyTiers(), matchSetEntries(setEntries, fragment), emptyTiers(), { prefix, limit: max });
  }

  let rest = trimmed;
  let prefix = '';
  for (let match; (match = LEADING_MODIFIER.exec(rest));) {
    prefix += match[0];
    rest = rest.slice(match[0].length);
  }
  if (!rest) return [];

  const hasSetFilter = HAS_SET_FILTER.test(prefix);
  const usedGroups = collectUsedShortcutGroups(prefix);
  const { entries: pokemonEntries, byNorm } = pokemonIndexFor(pokemon);
  const fragment = parseFragment(rest, false);
  if (fragment) {
    const pokemonTiers = matchPokemonEntries(pokemonEntries, fragment);
    const setTiers = hasSetFilter ? emptyTiers() : matchSetEntries(setEntries, fragment);
    const shortcutTiers = matchShortcutEntries(fragment, usedGroups);
    const combined = mergeTiers(pokemonTiers, setTiers, shortcutTiers, { prefix, limit: max });
    if (combined.length) return combined;
  }

  // Fall back to suggesting sets and shortcuts after a complete Pokémon name and any trailing modifiers.
  const speciesSplit = splitSpeciesPrefix(rest, byNorm);
  if (!speciesSplit) return [];
  let tailPrefix = prefix + speciesSplit.headPrefix;
  let tail = speciesSplit.tail;
  let tailHasSet = hasSetFilter;
  for (let match; (match = LEADING_MODIFIER.exec(tail));) {
    if (HAS_SET_FILTER.test(match[0])) tailHasSet = true;
    tailPrefix += match[0];
    tail = tail.slice(match[0].length);
  }
  if (!tail || POST_SPECIES_CARD_SUFFIX.test(tail.trim())) return [];
  const tailFragment = parseFragment(tail, false);
  if (!tailFragment) return [];
  const tailUsedGroups = collectUsedShortcutGroups(tailPrefix);
  const tailSetTiers = tailHasSet ? emptyTiers() : matchSetEntries(setEntries, tailFragment);
  const tailShortcutTiers = matchShortcutEntries(tailFragment, tailUsedGroups);
  return mergeTiers(emptyTiers(), tailSetTiers, tailShortcutTiers, { prefix: tailPrefix, limit: max });
}

// Suggestions UI controller

export function createSuggestions(app) {
  const $ = app.$;
  const input = $('search');
  const header = $('search-header');
  const scrim = $('search-scrim');
  const panel = $('search-suggestions');
  const list = $('search-suggestions-list');

  let items = [];
  let activeIndex = -1;
  let typedValue = '';
  let previewSelection = null;
  let hasPreviewSnapshot = false;
  let selectedValue = null;
  let selectedToken;
  let dismissedWhileFocused = false;
  let suppressEnterRepeat = false;
  let suppressEscapeRepeat = false;

  let pendingCatalogRefresh = false;
  let warmingPokemon = false;
  let warmingSets = false;
  const rowByKey = new Map();
  const failedSprites = new WeakSet();

  let lastMouseX = null;
  let lastMouseY = null;
  let touchTap = null;
  let scrimPointerId = null;
  let scrimDismissTimer = 0;
  let scrimTouch = null;

  const isOpen = () => !panel.hidden && items.length > 0;
  const exceededTapThreshold = (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1) > 6;
  const selectionFor = item => item.kind === 'set'
    ? { set: { name: item.name, id: item.id } }
    : item.kind === 'pokemon' ? { exactName: item.name } : null;

  // Layout, active selection, and preview

  function pauseHover() {
    panel.classList.add('is-hover-paused');
  }

  function layout() {
    if (panel.hidden) return;
    const viewport = window.visualViewport;
    const visibleHeight = viewport ? viewport.height + viewport.offsetTop : innerHeight;
    const top = panel.getBoundingClientRect().top;
    const available = Math.max(0, Math.floor(visibleHeight - top));
    panel.style.setProperty('--search-suggestions-available-height', `${available}px`);
  }

  function syncActive() {
    let activeId = '';
    for (let index = 0; index < list.children.length; index++) {
      const option = list.children[index];
      const active = index === activeIndex;
      option.classList.toggle('is-active', active);
      option.setAttribute('aria-selected', String(active));
      if (active) activeId = option.id;
    }
    if (activeId) input.setAttribute('aria-activedescendant', activeId);
    else input.removeAttribute('aria-activedescendant');
  }

  function clearActive() {
    if (activeIndex < 0) return;
    activeIndex = -1;
    syncActive();
  }

  function restorePreview() {
    if (!hasPreviewSnapshot) return;
    const saved = previewSelection;
    hasPreviewSnapshot = false;
    previewSelection = null;
    app.collection.previewSuggestion(typedValue, null, saved);
  }

  function setActive(index) {
    if (!items.length) return;
    pauseHover();
    if (activeIndex < 0 && index >= 0 && !hasPreviewSnapshot) {
      typedValue = input.value;
      previewSelection = app.collection.pendingSelection;
      hasPreviewSnapshot = true;
    }
    activeIndex = index;
    syncActive();
    if (activeIndex >= 0) {
      const item = items[activeIndex];
      app.collection.previewSuggestion(item.value, selectionFor(item), previewSelection);
      list.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
    } else {
      restorePreview();
    }
  }

  function close(dismissFocused = false) {
    if (dismissFocused) dismissedWhileFocused = true;
    pendingCatalogRefresh = false;
    hasPreviewSnapshot = false;
    previewSelection = null;
    if (panel.hidden && !items.length && !rowByKey.size) return;
    items = [];
    activeIndex = -1;
    touchTap = null;
    panel.hidden = true;
    panel.classList.remove('is-hover-paused');
    list.replaceChildren();
    panel.style.removeProperty('--search-suggestions-available-height');
    rowByKey.clear();
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function finishScrimDismiss() {
    scrimPointerId = null;
    if (scrimDismissTimer) { clearTimeout(scrimDismissTimer); scrimDismissTimer = 0; }
    scrim.classList.remove('is-dismissing');
  }

  // Option rendering

  function optionLabel(item) {
    if (item.kind === 'set') return `${item.name}, set`;
    if (item.kind === 'shortcut') return `${item.name}, ${item.code}`;
    return '';
  }

  function createOption(item) {
    const option = document.createElement('div');
    option.className = 'search-suggestion';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');
    option.dataset.kind = item.kind;
    option.dataset.key = item.key;
    if (item.kind === 'pokemon') {
      option.append(app.createSprite('search-suggestion-sprite', item.sprite, failedSprites));
    } else {
      const leading = document.createElement('span');
      leading.className = 'search-suggestion-icon';
      leading.setAttribute('aria-hidden', 'true');
      leading.append(app.createIcon(item.kind === 'shortcut' ? 'star_shine' : 'auto_stories'));
      option.append(leading);
    }
    const name = document.createElement('span');
    name.className = 'search-suggestion-name';
    name.textContent = item.name;
    const label = optionLabel(item);
    if (label) option.setAttribute('aria-label', label);
    option.append(name);
    return option;
  }

  function sameSuggestions(a, b) {
    return a.length === b.length && a.every((item, index) => item.key === b[index].key &&
      item.name === b[index].name && item.value === b[index].value && item.sprite === b[index].sprite);
  }

  function render(nextItems, preserveActive = false) {
    const wasHidden = panel.hidden;
    const activeItem = preserveActive && !wasHidden && activeIndex >= 0 ? items[activeIndex] : null;
    let renderedItems = nextItems;
    if (activeItem && renderedItems.length && !renderedItems.some(item => item.key === activeItem.key)) {
      const insertAt = Math.min(activeIndex, renderedItems.length - 1);
      renderedItems = [...renderedItems.slice(0, insertAt), activeItem, ...renderedItems.slice(insertAt, renderedItems.length - 1)];
    }
    if (!renderedItems.length) { close(); return; }
    if (!preserveActive && activeIndex >= 0) {
      activeIndex = -1;
      syncActive();
    }
    if (!panel.hidden && sameSuggestions(items, renderedItems)) { layout(); return; }
    const sameOrder = !wasHidden && items.length === renderedItems.length &&
      items.every((item, index) => item.key === renderedItems[index].key);
    items = renderedItems;
    if (activeItem) activeIndex = items.findIndex(item => item.key === activeItem.key);
    else if (!sameOrder) activeIndex = -1;
    if (activeItem && activeIndex >= 0 && hasPreviewSnapshot && items[activeIndex].value !== input.value) {
      app.collection.previewSuggestion(items[activeIndex].value, selectionFor(items[activeIndex]), previewSelection);
    }
    const nextKeys = new Set(items.map(item => item.key));
    for (const [key, option] of rowByKey) {
      if (nextKeys.has(key)) continue;
      option.remove();
      rowByKey.delete(key);
    }
    let nextOption = list.firstElementChild;
    items.forEach((item, index) => {
      let option = rowByKey.get(item.key);
      if (!option) {
        option = createOption(item);
        rowByKey.set(item.key, option);
      } else {
        const name = option.querySelector('.search-suggestion-name');
        if (name.textContent !== item.name) name.textContent = item.name;
        const label = optionLabel(item);
        if (label) {
          if (option.getAttribute('aria-label') !== label) option.setAttribute('aria-label', label);
        } else option.removeAttribute('aria-label');
      }
      option.id = `search-suggestion-${index}`;
      option.dataset.index = String(index);
      if (option !== nextOption) list.insertBefore(option, nextOption);
      nextOption = option.nextElementSibling;
    });
    if (wasHidden || !sameOrder) pauseHover();
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    syncActive();
    if (wasHidden || (!sameOrder && activeIndex < 0)) list.scrollTop = 0;
    layout();
    if (activeIndex >= 0) list.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }

  // Catalog warming and updates

  function warmPokemon() {
    if (warmingPokemon || ChasePokemon.catalog.length || navigator.onLine === false) return;
    warmingPokemon = true;
    ChasePokemon.refresh().then(changed => {
      if (changed) refreshCatalog();
    }).catch(() => {}).finally(() => { warmingPokemon = false; });
  }

  function warmSets() {
    if (warmingSets || ChaseCards.cachedSets.length || navigator.onLine === false) return;
    warmingSets = true;
    ChaseCards.sets(undefined, { includeYears: false }).then(() => {
      refreshCatalog();
    }).catch(() => {}).finally(() => { warmingSets = false; });
  }

  function update(fromInput = true, preserveActive = false) {
    if (fromInput) {
      typedValue = input.value;
      hasPreviewSnapshot = false;
      previewSelection = null;
      selectedValue = null;
      selectedToken = undefined;
      dismissedWhileFocused = false;
      suppressEnterRepeat = false;
      suppressEscapeRepeat = false;
      pendingCatalogRefresh = false;
      pauseHover();
    }
    if (header.hidden || document.activeElement !== input || app.collection.sharedIds !== null ||
        app.transfers.backupBusy || document.querySelector('dialog[open]') || app.viewer.currentId) {
      close();
      return;
    }
    const raw = preserveActive && hasPreviewSnapshot ? typedValue : input.value;
    if (!preserveActive) typedValue = raw;
    if (dismissedWhileFocused || (selectedValue !== null && raw === selectedValue && selectedToken === app.collection.searchToken)) { close(); return; }
    if (!ChasePokemon.catalog.length) warmPokemon();
    if (raw.trim() && !ChaseCards.cachedSets.length) warmSets();
    render(buildSuggestions(raw, { pokemon: ChasePokemon.catalog, sets: ChaseCards.cachedSets }), preserveActive);
  }

  function select(item) {
    if (!item) return;
    close();
    app.collection.applySuggestion(item.value, selectionFor(item));
    selectedValue = item.value;
    selectedToken = app.collection.searchToken;
  }

  function refreshCatalog() {
    if (touchTap) { pendingCatalogRefresh = true; return; }
    pendingCatalogRefresh = false;
    if (document.activeElement === input) update(false, true);
  }

  function retrySprites() {
    if (panel.hidden) return;
    app.retrySprites(rowByKey.values(), '.search-suggestion-sprite', failedSprites);
  }

  function onOnline() {
    retrySprites();
    refreshCatalog();
  }

  // Event bindings

  input.addEventListener('focus', () => {
    dismissedWhileFocused = false;
    warmPokemon();
    update(false);
  });
  input.addEventListener('blur', () => {
    dismissedWhileFocused = false;
    suppressEnterRepeat = false;
    suppressEscapeRepeat = false;
    if (!touchTap) close();
  });
  input.addEventListener('keyup', event => {
    if (event.key === 'Enter') suppressEnterRepeat = false;
    else if (event.key === 'Escape') suppressEscapeRepeat = false;
  });
  input.addEventListener('keydown', event => {
    if (app.isComposing(event)) return;
    if (event.key === 'ArrowDown' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (!isOpen() && (dismissedWhileFocused || (selectedValue !== null && selectedToken === app.collection.searchToken))) {
        dismissedWhileFocused = false;
        selectedValue = null;
        selectedToken = undefined;
        update(true);
      }
      if (!isOpen()) return;
      event.preventDefault();
      setActive(activeIndex < items.length - 1 ? activeIndex + 1 : 0);
    } else if (event.key === 'ArrowUp' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (!isOpen()) return;
      event.preventDefault();
      setActive(activeIndex > 0 ? activeIndex - 1 : activeIndex === 0 ? -1 : items.length - 1);
    } else if (event.key === 'Enter') {
      if (event.repeat && suppressEnterRepeat) {
        event.preventDefault();
        return;
      }
      if (isOpen() && activeIndex >= 0 && items[activeIndex]) {
        event.preventDefault();
        suppressEnterRepeat = true;
        select(items[activeIndex]);
      } else if (isOpen()) {
        close(true);
      }
    } else if (event.key === 'Escape') {
      if (event.repeat && suppressEscapeRepeat) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (isOpen()) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          suppressEscapeRepeat = true;
          if (hasPreviewSnapshot) restorePreview();
          close(true);
        }
      }
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') &&
        isOpen() && (activeIndex >= 0 || hasPreviewSnapshot)) {
      typedValue = input.value;
      close(true);
    }
  });

  // Enable pointer hover only after the mouse moves so opening the panel
  // under an idle or hidden cursor does not highlight a row.
  document.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') return;
    if (!panel.hidden && lastMouseX !== null && (event.clientX !== lastMouseX || event.clientY !== lastMouseY)) {
      panel.classList.remove('is-hover-paused');
      const hovered = event.target instanceof Element ? event.target.closest('.search-suggestion') : null;
      if (hovered && panel.contains(hovered)) clearActive();
    }
    lastMouseX = event.clientX;
    lastMouseY = event.clientY;
  }, { passive: true });

  // Prevent mousedown from blurring search before the row click runs, while keeping touch scrolling native.
  panel.addEventListener('mousedown', event => event.preventDefault());
  list.addEventListener('pointerdown', event => {
    const option = event.target instanceof Element ? event.target.closest('.search-suggestion') : null;
    if (option) clearActive();
  });
  list.addEventListener('touchstart', event => {
    if (event.touches.length !== 1) { touchTap = null; return; }
    const touch = event.touches[0];
    const option = event.target.closest('.search-suggestion');
    const item = option && items[Number(option.dataset.index)] || null;
    touchTap = { id: touch.identifier, x: touch.clientX, y: touch.clientY, moved: false, item };
  }, { passive: true });
  list.addEventListener('touchmove', event => {
    if (!touchTap) return;
    const touch = [...event.touches].find(item => item.identifier === touchTap.id);
    if (!touch || exceededTapThreshold(touchTap.x, touchTap.y, touch.clientX, touch.clientY)) touchTap.moved = true;
  }, { passive: true });
  list.addEventListener('touchend', event => {
    if (!touchTap) return;
    const touch = [...event.changedTouches].find(item => item.identifier === touchTap.id);
    if (!touch) return;
    const moved = touchTap.moved || exceededTapThreshold(touchTap.x, touchTap.y, touch.clientX, touch.clientY);
    const item = touchTap.item;
    touchTap = null;
    if (moved) {
      if (document.activeElement !== input) close();
      else if (pendingCatalogRefresh) refreshCatalog();
      return;
    }
    if (item) {
      // Cancel synthetic mouse events so closing the listbox cannot click a
      // card tile underneath or fire a duplicate selection.
      if (event.cancelable) event.preventDefault();
      select(item);
    } else if (document.activeElement !== input) close();
    else if (pendingCatalogRefresh) refreshCatalog();
  });
  list.addEventListener('touchcancel', () => {
    touchTap = null;
    if (document.activeElement !== input) close();
    else if (pendingCatalogRefresh) refreshCatalog();
  });
  list.addEventListener('click', event => {
    const option = event.target.closest('.search-suggestion');
    const item = option && items[Number(option.dataset.index)];
    if (item) select(item);
  });

  scrim.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' || !event.isPrimary || event.button !== 0) return;
    if (document.activeElement !== input && !isOpen()) { finishScrimDismiss(); return; }
    event.preventDefault();
    if (scrimDismissTimer) { clearTimeout(scrimDismissTimer); scrimDismissTimer = 0; }
    scrimPointerId = event.pointerId;
    scrim.classList.add('is-dismissing');
    try { scrim.setPointerCapture(event.pointerId); } catch { /* Ignore synthetic events without an active pointer ID. */ }
    close();
    input.blur();
  });
  const releaseScrimPointer = event => {
    if (scrimPointerId === null || (event.pointerId !== undefined && event.pointerId !== scrimPointerId)) return;
    scrimPointerId = null;
    if (scrimDismissTimer) clearTimeout(scrimDismissTimer);
    scrimDismissTimer = setTimeout(finishScrimDismiss, 0);
  };
  scrim.addEventListener('pointerup', releaseScrimPointer);
  scrim.addEventListener('pointercancel', releaseScrimPointer);
  scrim.addEventListener('lostpointercapture', releaseScrimPointer);
  scrim.addEventListener('click', event => {
    if (!scrim.classList.contains('is-dismissing')) return;
    event.preventDefault();
    event.stopPropagation();
    finishScrimDismiss();
  });
  scrim.addEventListener('touchstart', event => {
    if (event.touches.length !== 1) { scrimTouch = null; return; }
    const touch = event.touches[0];
    scrimTouch = { id: touch.identifier, x: touch.clientX, y: touch.clientY, moved: false };
  }, { passive: true });
  scrim.addEventListener('touchmove', event => {
    if (event.touches.length === 1 && event.cancelable) event.preventDefault();
    if (!scrimTouch) return;
    const touch = [...event.touches].find(item => item.identifier === scrimTouch.id);
    if (!touch || event.touches.length !== 1 || exceededTapThreshold(scrimTouch.x, scrimTouch.y, touch.clientX, touch.clientY)) {
      scrimTouch.moved = true;
    }
  }, { passive: false });
  scrim.addEventListener('touchend', event => {
    if (!scrimTouch) return;
    const touch = [...event.changedTouches].find(item => item.identifier === scrimTouch.id);
    if (!touch) return;
    const moved = scrimTouch.moved || exceededTapThreshold(scrimTouch.x, scrimTouch.y, touch.clientX, touch.clientY);
    scrimTouch = null;
    if (event.cancelable) event.preventDefault();
    if (moved) return;
    close();
    input.blur();
  });
  scrim.addEventListener('touchcancel', () => { scrimTouch = null; });
  scrim.addEventListener('wheel', event => {
    if (!event.ctrlKey) event.preventDefault();
  }, { passive: false });
  window.addEventListener('blur', finishScrimDismiss);

  window.visualViewport?.addEventListener('resize', layout);
  window.visualViewport?.addEventListener('scroll', layout);
  window.addEventListener('resize', layout);

  return {
    get isOpen() { return isOpen(); },
    update,
    close,
    refreshCatalog,
    retrySprites,
    onOnline
  };
}
