import { ENGAGEMENT_EVENTS, trackEngagementEvent } from './analytics.js';
import { ChaseCards, sameValue } from './cards.js';
import { ChaseDB } from './db.js';
import { ChaseShare } from './share.js';
import { collectionLists, hasCustomTags, matchesTag } from './tags.js';
import { createThumbnails } from './thumbnails.js';

// Saved, search, and shared card lists, filters, and grid reconciliation.
const SEARCH_TEXT = {
  loading: 'Searching…',
  empty: 'No matching cards.',
  offline: 'Search needs an internet connection.',
  failed: "Couldn't search."
};
const RETRY_BUSY_DELAY = 200;

export function createCollection(app) {
  const $ = app.$;

  // DOM references and state

  const grid = $('grid');
  const content = $('content');
  const empty = $('empty');
  const emptyListPrompt = $('empty-list-prompt');
  const emptyMessageText = document.createElement('span');
  emptyMessageText.className = 'empty-message';
  const searchLoading = $('search-loading');
  const searchAnnouncement = $('search-status');
  const searchRetry = $('search-retry');
  const keyboardViewport = window.visualViewport;

  let items = [];
  let itemsById = new Map();
  let savedItems = [];
  let savedById = new Map();
  const tileById = new Map();
  let collectionLoaded = false;
  let collectionFailed = false;
  let collectionLoading = false;
  let savedGeneration = 0;
  let refreshPending = false;
  let refreshRestored = false;
  let collectionScrollTop = 0;
  let starredOnly = false;
  let selectedTag = null;
  const collectionSession = crypto.randomUUID();

  let searchResults = [];
  let searchQuery = '';
  let searchToken;
  let searchSelectionId = '';
  let searchExactName = false;
  let pendingSetSelection = null;
  let pendingExactName = '';
  let searchController = null;
  let searchPromise = null;
  let searchStatus = 'idle';
  let searchError = '';
  let searchRetrying = false;
  let searchRetryTimer = 0;
  let searchRetryAnnouncement = '';
  const searchHistory = new Map();
  let keyboardWidth = 0;
  let keyboardBaseline = 0;
  let keyboardOpened = false;
  let keyboardVisual = false;
  let keyboardMinHeight = Infinity;
  let keyboardLastHeight = 0;
  let searchPointerFocus = false;

  let sharedIds = null;
  let sharedItems = [];
  let sharedError = '';
  let sharedHash;
  let sharedGeneration = 0;
  let sharedRenderFrame = 0;
  const openedSharedLists = new Set();

  const thumbnails = createThumbnails(app, {
    grid,
    content,
    getItem: id => itemsById.get(id),
    getSavedItem: id => savedById.get(id),
    getSavedGeneration: () => savedGeneration,
    getSharedIds: () => sharedIds,
    getSharedGeneration: () => sharedGeneration,
    getTile: id => tileById.get(id)
  });

  // Card tiles and grid rendering

  function cardBadge(kind, symbol, label) {
    const badge = document.createElement('span');
    badge.className = `card-badge ${kind}-badge`;
    badge.hidden = true;
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', label);
    badge.append(app.createIcon(symbol));
    return badge;
  }

  function createCardTile(item) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'card-tile is-loading';
    tile.dataset.id = item.id;
    const img = thumbnails.createThumbnail(tile);
    const label = document.createElement('span');
    label.className = 'card-label';
    label.hidden = item.hasImage === true;
    tile.append(img, label, cardBadge('saved', 'collections_bookmark', 'Saved card'),
      cardBadge('star', 'star', 'Starred card'));
    return tile;
  }

  function updateStarBadge(starBadge, item) {
    const hidden = item.starred !== true || starredOnly || !!searchQuery || sharedIds !== null;
    if (starBadge.hidden !== hidden) starBadge.hidden = hidden;
  }

  function updateTileLabel(tile, item, saved, img, savedBadge, starBadge) {
    const labels = [img.alt];
    if (saved) labels.push(savedBadge.getAttribute('aria-label'));
    if ((saved || item).starred === true) labels.push(starBadge.getAttribute('aria-label'));
    const label = labels.join(', ');
    if (tile.getAttribute('aria-label') !== label) tile.setAttribute('aria-label', label);
  }

  function updateTile(tile, item) {
    const [img, label, savedBadge, starBadge] = tile.children;
    // Reset thumbnail recovery when a tile switches between remote and local artwork, such as after saving.
    const localImage = String(item.hasImage === true);
    if (tile.dataset.localImage !== localImage) {
      tile.dataset.localImage = localImage;
      thumbnails.resetTileRecovery(tile);
      if (tile.classList.contains('is-loading')) thumbnails.thumbnailLoading(tile);
    }
    const hasDetails = !!item.card.name;
    const hydrating = !hasDetails && sharedIds === null && app.transfers.hydrating(item.id);
    const source = thumbnails.resolvedSource(tile, item);
    const alt = hasDetails ? `${item.card.name} ${item.card.localId || ''}`.trim() : (sharedIds !== null ? 'Loading card' : item.card.id);
    if (img.alt !== alt) img.alt = alt;
    updateTileLabel(tile, item, savedById.get(item.id), img, savedBadge, starBadge);
    const text = hasDetails ? `${item.card.name}${item.card.localId ? '\n' + item.card.localId : ''}`
      : (hydrating || sharedIds !== null) ? 'Loading card…' : item.card.id;
    if (label.textContent !== text) label.textContent = text;
    if (!hasDetails && sharedIds === null) {
      if (hydrating) thumbnails.thumbnailLoading(tile);
      else thumbnails.thumbnailUnavailable(tile);
    }
    if (source && img.getAttribute('src') !== source) thumbnails.setThumbnailSource(tile, source);
    const saved = (!!searchQuery || sharedIds !== null) && savedById.has(item.id);
    if (savedBadge.hidden !== !saved) savedBadge.hidden = !saved;
    updateStarBadge(starBadge, item);
    if ((hasDetails || sharedIds !== null) && (item.hasImage || !source || savedById.has(item.id))) {
      thumbnails.observeTile(tile);
    }
  }

  function resolveVisibleItems(resetImages, oldIndex, extraPin) {
    // Keep the currently viewed saved card in filtered views until the user
    // navigates away or closes the viewer; removals still leave immediately.
    const pinnedId = !resetImages && oldIndex >= 0 && sharedIds === null && !searchQuery &&
      (starredOnly || selectedTag !== null) && savedById.has(app.viewer.currentId)
      ? app.viewer.currentId : null;
    const extraPinnedId = !resetImages && extraPin && sharedIds === null && !searchQuery &&
      (starredOnly || selectedTag !== null) && savedById.has(extraPin)
      ? extraPin : null;
    const pinnedItem = pinnedId ? savedById.get(pinnedId) : null;
    if (!defersFilterReset(pinnedItem)) resetUnavailableCollection(savedItems);
    items = sharedIds !== null ? sharedItems.map(item => {
      const saved = savedById.get(item.id);
      return { ...item, hasImage: saved?.hasImage === true, createdAt: saved?.createdAt };
    })
      : searchQuery ? searchResults.map(item => savedById.get(item.id) || item)
      : filterCollection(savedItems, pinnedId, extraPinnedId);
    itemsById = new Map(items.map(item => [item.id, item]));
  }

  function reconcileGridTiles(resetImages) {
    const focusedTile = grid.contains(document.activeElement) ? document.activeElement : null;
    const dragging = app.reorder.reconcile(items.map(item => item.id), resetImages);
    for (const [id, tile] of tileById) {
      if (itemsById.has(id)) continue;
      thumbnails.unobserveTile(tile);
      tile.remove();
      tileById.delete(id);
    }
    let nextTile = grid.firstElementChild;
    for (const item of items) {
      const tile = tileById.get(item.id) || thumbnails.getSavedTile(item.id) || createCardTile(item);
      tileById.set(item.id, tile);
      // Moving an attached tile drops focus and restarts its CSS animations, even
      // at the same position. Leave correctly ordered surviving tiles in place.
      if (!dragging && tile !== nextTile) grid.insertBefore(tile, nextTile);
      nextTile = tile.nextElementSibling;
      updateTile(tile, item);
    }
    if (focusedTile?.isConnected && document.activeElement !== focusedTile) app.focusElement(focusedTile);
  }

  function syncViewChrome(storageFailed) {
    const loading = searchStatus === 'loading';
    const busy = loading || searchRetrying;
    const emptyMessage = sharedIds !== null ? (sharedError || 'This shared list is empty.')
      : searchQuery ? (SEARCH_TEXT[searchError] || SEARCH_TEXT.empty)
      : storageFailed ? "Couldn't open saved cards." : collectionEmptyMessage();
    const emptyError = (sharedIds !== null && !!sharedError) || (!!searchQuery && searchStatus === 'error') || storageFailed;
    renderEmptyMessage(emptyMessage, loading || items.length > 0, emptyError);
    searchLoading.hidden = !loading;
    grid.dataset.loading = String(busy);
    grid.setAttribute('aria-busy', String(busy));
    const announcement = busy ? SEARCH_TEXT.loading : searchRetryAnnouncement;
    if (searchAnnouncement.textContent !== announcement) searchAnnouncement.textContent = announcement;
    updateSearchControls();
    $('search-header').hidden = sharedIds !== null || ((starredOnly || selectedTag !== null) && !searchQuery);
    if ($('search-header').hidden) app.suggestions.close();
    const hideCollectionActions = sharedIds !== null || !!searchQuery;
    $('collection-actions').hidden = hideCollectionActions;
    $('collection-switcher').hidden = hideCollectionActions;
    $('menu-controls').hidden = hideCollectionActions || starredOnly || selectedTag !== null;
    $('shared-actions').hidden = sharedIds === null;
    if ($('menu-controls').hidden) app.transfers.setMenuOpen(false);
    if ($('collection-switcher').hidden) setListsOpen(false);
    updateCollectionControls();
    document.body.classList.toggle('is-searching', !!searchQuery);
    document.body.classList.toggle('is-shared', sharedIds !== null);
    if ($('share-dialog').open) app.transfers.updateShareSnapshot();
  }

  function render(nextItems, resetImages = false, readyImages, extraPin = null) {
    const storageFailed = !collectionLoaded && collectionFailed && sharedIds === null && !searchQuery;
    const searchFailed = sharedIds === null && !!searchQuery && searchStatus === 'error';
    $('storage-retry').hidden = !storageFailed;
    searchRetry.hidden = !searchFailed;
    searchRetry.disabled = searchRetrying;
    if (resetImages) {
      app.reorder.cancel();
      savedGeneration++;
      thumbnails.resetSaved();
      tileById.clear();
      grid.replaceChildren();
    }
    const oldIndex = items.findIndex(item => item.id === app.viewer.currentId);
    const wasEmpty = savedItems.length === 0;
    savedItems = nextItems;
    savedById = new Map(savedItems.map(item => [item.id, item]));
    thumbnails.pruneDeleted(savedById);
    if (readyImages) thumbnails.acceptReadyImages(readyImages);
    $('share-list').disabled = !savedItems.length;
    $('save-backup').disabled = app.transfers.backupBusy || !savedItems.length;
    app.transfers.updateRefreshControls();
    resolveVisibleItems(resetImages, oldIndex, extraPin);
    reconcileGridTiles(resetImages);
    syncViewChrome(storageFailed);
    app.viewer.reconcile(oldIndex);
    if (wasEmpty && savedItems.length > 0) app.syncPokemonCatalog();
  }

  // Collection refresh and error state

  function refresh(restored = false) {
    if (!collectionLoaded) return loadCollection();
    if (restored === true) refreshRestored = true;
    if (refreshPending) return;
    refreshPending = true;
    app.run(async () => {
      const isRestored = refreshRestored;
      refreshPending = false;
      refreshRestored = false;
      const saved = await ChaseDB.list();
      if (isRestored) {
        app.clearUndoForRestore();
        render(saved, true);
        return;
      }
      // Skip rerendering when storage is unchanged so window focus does not disrupt active interactions.
      const savedChanged = saved.length !== savedItems.length || saved.some((item, index) => (
        item.id !== savedItems[index].id ||
        item.createdAt !== savedItems[index].createdAt ||
        item.starred !== savedItems[index].starred ||
        item.hasImage !== savedItems[index].hasImage ||
        (item.note || '') !== (savedItems[index].note || '') ||
        !sameValue(item.card, savedItems[index].card)
      ));
      if (savedChanged) render(saved);
      thumbnails.retryThumbnails();
    }, "Couldn't open saved cards.");
  }

  function collectionUnavailable() {
    if (collectionLoaded) { app.toast("Couldn't open saved cards.", { tone: 'error' }); return; }
    collectionFailed = true;
    const openedShared = sharedIds === null && !!location.hash;
    if (openedShared) syncSharedView();
    if (sharedIds !== null || searchQuery) {
      app.toast("Couldn't open saved cards.", { tone: 'error' });
      app.ready();
      if (openedShared && sharedIds !== null && !app.viewer.currentId) {
        const viewerId = history.state?.chaseViewer;
        if (viewerId && itemsById.has(viewerId)) app.viewer.openViewer(viewerId, false);
      }
      return;
    }
    renderEmptyMessage("Couldn't open saved cards.", false, true);
    grid.dataset.loading = 'false';
    $('storage-retry').hidden = false;
    app.ready();
  }

  // Search state, execution, and keyboard

  function rememberSetSelection(query, id) {
    if (!query || !id) { pendingSetSelection = null; return; }
    try {
      const set = ChaseCards.parse(query).set;
      pendingSetSelection = set ? { name: set, id } : null;
    } catch { pendingSetSelection = null; }
  }

  function activeSetSelection(query) {
    if (!pendingSetSelection || !query) return null;
    try {
      if (ChaseCards.parse(query).set === pendingSetSelection.name) {
        return { query, id: pendingSetSelection.id };
      }
    } catch {}
    return null;
  }

  function rememberExactName(query, exact) {
    if (!query || !exact) { pendingExactName = ''; return; }
    try {
      pendingExactName = ChaseCards.parse(query).name || '';
    } catch { pendingExactName = ''; }
  }

  function activeExactName(query) {
    if (!pendingExactName || !query) return false;
    try {
      return ChaseCards.parse(query).name === pendingExactName;
    } catch { return false; }
  }

  function syncPendingSelections(trimmed) {
    if (pendingSetSelection && !activeSetSelection(trimmed)) pendingSetSelection = null;
    if (pendingExactName && !activeExactName(trimmed)) pendingExactName = '';
  }

  function clearSearchRetry() {
    clearTimeout(searchRetryTimer);
    searchRetryTimer = 0;
    searchRetrying = false;
    searchRetryAnnouncement = '';
    searchRetry.disabled = false;
    searchRetry.classList.remove('is-busy');
  }

  function cancelSearchRequest() {
    searchController?.abort();
    searchController = null;
    searchPromise = null;
    clearSearchRetry();
  }

  function clearSearchState() {
    app.suggestions.close();
    pendingSetSelection = null;
    pendingExactName = '';
    cancelSearchRequest();
    $('search').value = '';
    searchQuery = '';
    searchToken = undefined;
    searchSelectionId = '';
    searchExactName = false;
    searchResults = [];
    searchStatus = 'idle';
    searchError = '';
  }

  function placeSearchCaretAtEnd() {
    const input = $('search');
    input.setSelectionRange(input.value.length, input.value.length);
    input.scrollLeft = input.scrollWidth;
  }

  function viewportMetrics() {
    const scale = keyboardViewport?.scale || 1;
    const width = keyboardViewport ? keyboardViewport.width * scale : innerWidth;
    const height = keyboardViewport ? keyboardViewport.height * scale : innerHeight;
    return { width, height };
  }

  function checkKeyboard() {
    if (document.activeElement !== $('search') || !app.hasTouchPointer()) return;
    const { width, height } = viewportMetrics();
    if (innerWidth !== keyboardWidth) {
      keyboardWidth = innerWidth;
      keyboardBaseline = innerHeight;
      keyboardOpened = false;
      keyboardVisual = false;
      keyboardMinHeight = Infinity;
      keyboardLastHeight = innerHeight;
    }
    // Ignore stale pre-rotation visualViewport metrics while allowing fractional-DPR and toolbar deltas.
    if (Math.abs(width - innerWidth) > 2 || (!keyboardOpened && height > innerHeight + 2)) return;
    const shrinking = height < keyboardLastHeight - 2;
    keyboardLastHeight = height;
    if (height > keyboardBaseline) keyboardBaseline = height;
    const visualInset = innerHeight - height;
    const baselineInset = keyboardBaseline - height;
    if (keyboardOpened && (baselineInset < 80 ||
        (keyboardVisual && visualInset < 80 && height - keyboardMinHeight > 120))) {
      $('search').blur();
    } else if (baselineInset > 120 && (keyboardOpened || shrinking)) {
      if (!keyboardOpened) keyboardVisual = visualInset > 120;
      else if (visualInset < 80) keyboardVisual = false;
      keyboardOpened = true;
      if (height < keyboardMinHeight) keyboardMinHeight = height;
    }
  }

  function updateSearchControls() {
    const query = $('search').value.trimStart();
    const count = $('search-count');
    count.hidden = !searchQuery || searchStatus !== 'ready';
    const total = count.hidden ? '' : String(searchResults.length);
    const label = count.hidden ? '' : `${total} ${searchResults.length === 1 ? 'result' : 'results'}`;
    if (count.textContent !== total) count.textContent = total;
    if (count.getAttribute('aria-label') !== label) count.setAttribute('aria-label', label);
    const clear = $('search-clear');
    const submit = $('search-submit');
    const focused = document.activeElement === clear || document.activeElement === submit;
    const pendingSelectionId = activeSetSelection(query)?.id || '';
    const pendingExact = activeExactName(query);
    const sameSelection = (!pendingSetSelection || pendingSelectionId === searchSelectionId) &&
      (!pendingExact || searchExactName);
    const canClear = !!query && query === searchQuery && sameSelection;
    clear.hidden = !canClear;
    submit.hidden = canClear;
    submit.disabled = !query || canClear;
    const action = canClear ? clear : submit;
    if (focused && !action.disabled) app.focusElement(action);
  }

  function searchNow(query = $('search').value.trimStart(), updateHistory = true, { retry = false } = {}) {
    const state = history.state;
    const pendingSelection = updateHistory ? activeSetSelection(query) : null;
    const selection = pendingSelection || state?.chaseSetSelection;
    const token = state?.chaseSearchToken;
    const selectionId = selection?.query === query ? selection.id : '';
    const exactName = updateHistory ? activeExactName(query) : state?.chaseExactName === true;
    const sameSearch = query === searchQuery && token === searchToken &&
      selectionId === searchSelectionId && exactName === searchExactName;
    if (sharedIds !== null || app.navigation.isNavigating() || app.transfers.backupBusy || !query ||
        (sameSearch && (searchStatus === 'loading' || searchRetrying))) return Promise.resolve(false);
    const inPlaceRetry = retry && sameSearch && searchStatus === 'error';
    const previousError = inPlaceRetry ? searchError : '';
    app.reorder.cancel();
    app.suggestions.close();
    if (!sameSearch) rememberSearch();
    if (!searchQuery) collectionScrollTop = content.scrollTop;
    if (updateHistory) app.navigation.setSearch(query, pendingSelection, exactName);
    rememberSetSelection(query, selectionId);
    rememberExactName(query, exactName);
    cancelSearchRequest();
    $('search').value = query;
    searchQuery = query;
    searchToken = history.state?.chaseSearchToken;
    searchSelectionId = selectionId;
    searchExactName = exactName;
    searchResults = [];
    if (navigator.onLine === false) {
      searchStatus = 'error';
      searchError = 'offline';
      if (inPlaceRetry && previousError === 'offline') searchRetryAnnouncement = SEARCH_TEXT.offline;
      render(savedItems);
      if (!inPlaceRetry) content.scrollTop = 0;
      return Promise.resolve(true);
    }
    const controller = searchController = new AbortController();
    if (inPlaceRetry) {
      searchRetrying = true;
      searchRetryTimer = setTimeout(() => {
        if (controller !== searchController || controller.signal.aborted || !searchRetrying) return;
        searchRetryTimer = 0;
        searchRetry.classList.add('is-busy');
      }, RETRY_BUSY_DELAY);
    } else {
      searchStatus = 'loading';
      searchError = '';
    }
    render(savedItems);
    if (!inPlaceRetry) content.scrollTop = 0;
    const promise = (async () => {
      try {
        const searchSelection = selectionId || exactName
          ? { ...(selectionId ? { setId: selectionId } : {}), ...(exactName ? { exactName: true } : {}) }
          : undefined;
        const result = await ChaseCards.search(query, controller.signal, searchSelection);
        if (controller !== searchController || controller.signal.aborted) return false;
        clearSearchRetry();
        searchResults = result;
        searchStatus = 'ready';
        searchError = '';
      } catch {
        if (controller !== searchController || controller.signal.aborted) return false;
        clearSearchRetry();
        searchStatus = 'error';
        searchError = navigator.onLine === false ? 'offline' : 'failed';
        if (inPlaceRetry && searchError === previousError) searchRetryAnnouncement = SEARCH_TEXT[searchError];
      }
      render(savedItems);
      if (inPlaceRetry && searchStatus === 'ready') content.scrollTop = 0;
      return true;
    })().finally(() => {
      if (searchPromise === promise) searchPromise = null;
    });
    searchPromise = promise;
    return promise;
  }

  function retrySearch(restoreFocus = false) {
    if (searchStatus !== 'error' || !searchQuery || searchRetrying) return;
    const query = searchQuery;
    const token = searchToken;
    searchNow(query, false, { retry: true }).then(completed => {
      if (!completed || !restoreFocus || searchQuery !== query || searchToken !== token || history.state?.chaseViewer) return;
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) return;
      const target = searchStatus === 'error' && !searchRetry.hidden ? searchRetry
        : searchStatus === 'ready' ? (grid.firstElementChild || (!$('search-clear').hidden ? $('search-clear') : null))
        : null;
      if (target) app.focusElement(target);
    });
  }

  function changeSearch() {
    syncPendingSelections($('search').value.trimStart());
    updateSearchControls();
    app.suggestions.update(true);
    if ($('search').value.trim()) return;
    if (history.state?.chaseSearch && (!history.state?.chaseViewer || !app.viewer.currentId)) {
      if (app.navigation.isPending('search')) return;
      // The previous entry may restore an explorer. Keep the results visible
      // until that entry resets the search and opens its sheet in the same frame.
      cancelSearchRequest();
      app.navigation.go('search', -(history.state.chaseSearchDepth || (app.viewer.viewerSheetOpen() ? 3 : history.state.chaseViewer ? 2 : 1)));
    } else resetSearch();
  }

  function previewSuggestion(value, selection, baseSelection = null) {
    const input = $('search');
    input.value = value;
    if (baseSelection !== null) {
      pendingSetSelection = selection?.set ?? baseSelection.set ?? null;
      pendingExactName = selection?.exactName ?? baseSelection.exactName ?? '';
    } else {
      if (selection?.set) pendingSetSelection = selection.set;
      if (selection?.exactName) pendingExactName = selection.exactName;
    }
    syncPendingSelections(value.trimStart());
    updateSearchControls();
    if (document.activeElement === input) placeSearchCaretAtEnd();
  }

  function applySuggestion(value, selection) {
    const input = $('search');
    input.value = value;
    if (selection?.set) pendingSetSelection = selection.set;
    if (selection?.exactName) pendingExactName = selection.exactName;
    syncPendingSelections(value.trimStart());
    updateSearchControls();
    if (!$('search-submit').disabled) searchNow(value);
    else if (searchStatus === 'error') retrySearch();
    input.blur();
  }

  function discardSearchDraft() {
    app.suggestions.close();
    const input = $('search');
    if (input.value === searchQuery &&
        (activeSetSelection(searchQuery)?.id || '') === searchSelectionId &&
        activeExactName(searchQuery) === searchExactName) return;
    input.value = searchQuery;
    rememberSetSelection(searchQuery, searchSelectionId);
    rememberExactName(searchQuery, searchExactName);
    updateSearchControls();
  }

  function resetSearch() {
    const wasSearching = !!searchQuery;
    rememberSearch();
    clearSearchState();
    render(savedItems);
    if (wasSearching) content.scrollTop = collectionScrollTop;
  }

  function rememberSearch() {
    if (!searchQuery || searchStatus === 'loading') return;
    const key = searchToken ?? searchQuery;
    searchHistory.delete(key);
    searchHistory.set(key, {
      results: searchResults,
      status: searchStatus,
      error: searchError,
      scrollTop: content.scrollTop,
      setId: searchSelectionId,
      exactName: searchExactName
    });
    if (searchHistory.size > 8) searchHistory.delete(searchHistory.keys().next().value);
  }

  // Collection filters and Lists dialog

  function matchesFilter(item) {
    if (starredOnly && item.starred !== true) return false;
    if (selectedTag === null) return true;
    return matchesTag(item, selectedTag);
  }

  function filterCollection(records, pinnedId = null, extraPinnedId = null) {
    return records.filter(item => item.id === pinnedId || item.id === extraPinnedId || matchesFilter(item));
  }

  function defersFilterReset(item) {
    return !!item && selectedTag !== null && !matchesTag(item, selectedTag) &&
      (selectedTag !== 'untagged' || hasCustomTags(savedItems));
  }

  function unavailableCollection(records = savedItems) {
    return selectedTag !== null && (!records.some(item => matchesTag(item, selectedTag)) ||
      (selectedTag === 'untagged' && !hasCustomTags(records)));
  }

  function hasPinnedDropout() {
    if (sharedIds !== null || searchQuery || (!starredOnly && selectedTag === null)) return false;
    const current = app.viewer.currentId;
    const currentItem = current ? savedById.get(current) : null;
    return (!defersFilterReset(currentItem) && unavailableCollection()) || items.some(item => item.id !== current && !matchesFilter(item));
  }

  function syncFilteredView() {
    if (hasPinnedDropout()) render(savedItems);
  }

  function resetUnavailableCollection(records, navigateBack = true) {
    if (unavailableCollection(records)) {
      selectedTag = null;
      starredOnly = false;
      if (navigateBack && history.state?.chaseCollectionSession === collectionSession && history.state?.chaseTag && !history.state?.chaseSearch) {
        app.navigation.returnToCollection();
      } else history.replaceState({ ...history.state, chaseTag: null, chaseStarred: false }, '');
    }
  }

  function collectionEmptyMessage() {
    if (selectedTag === 'untagged') return starredOnly ? 'No starred untagged cards.' : null;
    if (selectedTag !== null) return `No ${starredOnly ? 'starred ' : ''}cards tagged #${selectedTag}.`;
    return starredOnly ? 'No starred cards.' : null;
  }

  function renderEmptyMessage(message, hidden = false, error = false) {
    empty.hidden = hidden;
    const isError = !hidden && error;
    empty.classList.toggle('is-error', isError);
    if (isError) empty.setAttribute('role', 'alert');
    else empty.removeAttribute('role');
    if (message !== null) {
      if (emptyMessageText.textContent !== message) emptyMessageText.textContent = message;
      if (emptyMessageText.parentNode !== empty) empty.replaceChildren(emptyMessageText);
    } else if (emptyListPrompt.parentNode !== empty) empty.replaceChildren(emptyListPrompt);
  }

  function updateCollectionControls() {
    const hasTags = hasCustomTags(savedItems);
    const canOpenPicker = hasTags && !starredOnly;
    const label = selectedTag === null ? 'All' : selectedTag;
    $('list-label').textContent = label;
    $('list-filter').querySelector('.icon').textContent = selectedTag === null ? 'collections_bookmark' : 'tag';
    $('list-filter').querySelector('.list-chevron').hidden = !hasTags;
    $('list-filter').setAttribute('aria-label', canOpenPicker ? `Choose a list, current list: ${label}`
      : selectedTag === null ? 'All cards' : label);
    if (canOpenPicker) {
      $('list-filter').setAttribute('aria-haspopup', 'dialog');
      $('list-filter').setAttribute('aria-controls', 'lists-dialog');
      $('list-filter').setAttribute('aria-expanded', String($('lists-dialog').open));
    } else {
      if (!hasTags) setListsOpen(false);
      for (const attr of ['aria-haspopup', 'aria-controls', 'aria-expanded']) $('list-filter').removeAttribute(attr);
    }
    $('list-filter').classList.toggle('is-active', !starredOnly);
    $('starred-filter').classList.toggle('is-active', starredOnly);
    $('starred-filter').setAttribute('aria-pressed', String(starredOnly));
    if ($('lists-dialog').open) updateListsDialog();
  }

  function updateListsDialog() {
    const lists = collectionLists(savedItems);
    app.reconcileKeyedChildren($('lists-options'), lists, {
      keyOf: ([tag]) => tag,
      childKey: button => button.dataset.tag,
      create: ([tag]) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sheet-option';
        button.dataset.tag = tag;
        const text = document.createElement('span');
        text.className = 'sheet-option-label';
        text.textContent = tag || 'All Cards';
        const countOutput = document.createElement('output');
        countOutput.setAttribute('aria-live', 'off');
        button.append(app.createIcon(tag ? 'tag' : 'collections_bookmark'), text, countOutput);
        return button;
      },
      update: (button, [tag, count]) => {
        const countOutput = button.querySelector('output');
        const formatted = String(count);
        if (countOutput.textContent !== formatted) countOutput.textContent = formatted;
        const active = (selectedTag || '') === tag;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-current', String(active));
      }
    });
  }

  function setListsOpen(open) {
    const dialog = $('lists-dialog');
    if (open) {
      if (app.navigation.isPending('sheet')) {
        app.navigation.afterSheetNavigation(() => setListsOpen(true));
        return;
      }
      if (sharedIds !== null || searchQuery || app.transfers.backupBusy || !hasCustomTags(savedItems)) return;
      updateListsDialog();
      if (!dialog.open) app.navigation.showSheet(dialog);
    } else if (dialog.open) {
      // Returning to All already traverses the picker's history entry.
      if (app.navigation.isPending('collection')) dialog.close();
      else app.navigation.closeSheet(dialog);
    }
    if ($('list-filter').hasAttribute('aria-haspopup')) $('list-filter').setAttribute('aria-expanded', String(dialog.open));
  }

  function switchCollection(starred, tag = selectedTag, picker) {
    if (sharedIds !== null || app.navigation.isNavigating() || app.transfers.backupBusy) return;
    if (starredOnly === starred && selectedTag === tag) {
      if (picker) app.navigation.closeSheet(picker);
      return;
    }
    discardSearchDraft();
    const wasFiltered = starredOnly || selectedTag !== null;
    starredOnly = starred;
    selectedTag = tag;
    if (content.scrollTop) content.scrollTop = 0;
    app.navigation.setCollection(starred, tag, wasFiltered, picker);
    render(savedItems);
  }

  // Shared lists and discovery

  function scheduleSharedRender() {
    if (sharedRenderFrame) return;
    const generation = sharedGeneration;
    sharedRenderFrame = requestAnimationFrame(() => {
      sharedRenderFrame = 0;
      if (generation === sharedGeneration && sharedIds !== null) render(savedItems);
    });
  }

  async function loadSharedCards() {
    const generation = sharedGeneration;
    const pending = sharedItems;
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
      while (index < pending.length && generation === sharedGeneration) {
        const item = pending[index++];
        try {
          const saved = savedById.get(item.id);
          const card = await app.getDetail(saved?.card || item.card);
          if (generation !== sharedGeneration) return;
          item.card = card;
        } catch {
          if (generation !== sharedGeneration) return;
          item.card = { ...item.card, name: 'Card unavailable', localId: item.card.id };
        }
        scheduleSharedRender();
      }
    }));
  }

  function syncSharedView() {
    if (sharedHash === location.hash) return;
    app.reorder.cancel();
    const firstView = sharedHash === undefined;
    const wasHome = sharedIds === null && !searchQuery && !app.viewer.currentId && selectedTag === null && !starredOnly;
    sharedHash = location.hash;
    sharedGeneration++;
    cancelAnimationFrame(sharedRenderFrame);
    sharedRenderFrame = 0;
    thumbnails.resetShared();
    tileById.clear();
    grid.replaceChildren();
    sharedError = '';
    try { sharedIds = ChaseShare.read(location.href); }
    catch (error) {
      sharedIds = [];
      sharedError = error instanceof ChaseShare.Error ? error.message : 'This share link is broken.';
    }
    if (sharedIds !== null && history.state?.chaseSharedHome !== sharedHash) {
      app.navigation.setSharedRoot(sharedHash, firstView, wasHome);
    }
    sharedItems = (sharedIds || []).map(id => {
      const card = { id, language: ChaseCards.LANGUAGE };
      return { id: ChaseCards.key(card), card };
    });
    clearSearchState();
    starredOnly = false;
    selectedTag = null;
    app.viewer.dismissViewer();
    app.navigation.closeSheet($('share-dialog'));
    render(savedItems);
    content.scrollTop = 0;
    if (sharedIds?.length) {
      if (!openedSharedLists.has(sharedHash)) {
        openedSharedLists.add(sharedHash);
        trackEngagementEvent(ENGAGEMENT_EVENTS.SHARED_LIST_OPENED);
      }
      loadSharedCards();
    } else if (!firstView) {
      app.transfers.hydrateIncompleteCards();
      app.syncPokemonCatalog();
    }
  }

  function startDiscovery(query, setSelection = null) {
    rememberSearch();
    app.suggestions.close();
    rememberSetSelection(query, setSelection?.id || '');
    pendingExactName = '';
    app.viewer.dismissViewer();
    starredOnly = false;
    selectedTag = null;
    app.navigation.pushDiscovery(query, setSelection);
    syncSharedView();
    searchNow(query, false);
    $('search').blur();
  }

  // Startup, history restoration, and patches

  // Loading a remembered search can use the network; keep startup out of the
  // storage queue so a slow relaunch cannot block subsequent local actions.
  async function loadCollection() {
    if (collectionLoading) return;
    collectionLoading = true;
    try {
      // Collection filters are temporary. A new launch must not restore them
      // from this entry or from older Back/Forward entries after a reload.
      app.navigation.resetCollection();
      savedItems = await ChaseDB.list();
      collectionLoaded = true;
      collectionFailed = false;
      syncSharedView();
      render(savedItems);
      app.ready();
      if (sharedIds !== null) {
        const viewerId = history.state?.chaseViewer;
        if (viewerId && itemsById.has(viewerId)) app.viewer.openViewer(viewerId, false);
        return;
      }
      const query = history.state?.chaseSearch;
      if (query && navigator.onLine !== false) await searchNow(query, false);
      if (query && history.state?.chaseSearch === query &&
          (navigator.onLine === false || searchStatus === 'error')) {
        // Keep saved cards available when a relaunch cannot restore its search.
        resetSearch();
        app.navigation.go('search', -(history.state.chaseSearchDepth || (app.viewer.viewerSheetOpen() ? 3 : history.state.chaseViewer ? 2 : 1)));
        return;
      }
      const viewerId = history.state?.chaseViewer;
      if (viewerId && itemsById.has(viewerId)) app.viewer.openViewer(viewerId, false);
      else if (viewerId || history.state?.chaseInfo || history.state?.chaseNote) {
        const { chaseViewer, chaseInfo, chaseNote, ...state } = history.state || {};
        if (state.chaseSearch) {
          state.chaseSearchDepth = history.state.chaseSearchDepth || (history.state.chaseInfo || history.state.chaseNote ? 3 : 2);
        }
        history.replaceState(state, '');
      }
      app.navigation.restoreSheet(app.navigation.sheetState());
    } catch { collectionUnavailable(); }
    finally { collectionLoading = false; app.transfers.hydrateIncompleteCards(); app.syncPokemonCatalog(); }
  }

  function restoreHistory(state, leavingViewer = false) {
    app.suggestions.close();
    const query = state?.chaseSearch || '';
    const token = state?.chaseSearchToken;
    const selection = state?.chaseSetSelection;
    const selectionId = selection?.query === query ? selection.id : '';
    const exactName = state?.chaseExactName === true;
    rememberSetSelection(query, selectionId);
    rememberExactName(query, exactName);
    const previousSearch = searchHistory.get(token ?? query);
    const wasStarredOnly = starredOnly;
    const previousTag = selectedTag;
    const sameSession = state?.chaseCollectionSession === collectionSession;
    starredOnly = !query && sameSession && state?.chaseStarred === true;
    selectedTag = !query && sameSession && typeof state?.chaseTag === 'string' ? state.chaseTag : null;
    // Old entries may refer to a tag removed since they were created.
    resetUnavailableCollection(savedItems, leavingViewer);
    if (query !== searchQuery || token !== searchToken || selectionId !== searchSelectionId ||
        exactName !== searchExactName) {
      if (!query) resetSearch();
      else if (previousSearch && previousSearch.setId === selectionId && previousSearch.exactName === exactName) {
        cancelSearchRequest();
        if (!searchQuery) collectionScrollTop = content.scrollTop;
        $('search').value = searchQuery = query;
        searchToken = token;
        searchSelectionId = selectionId;
        searchExactName = exactName;
        searchResults = previousSearch.results;
        searchStatus = previousSearch.status;
        searchError = previousSearch.error;
        render(savedItems);
        content.scrollTop = previousSearch.scrollTop;
      } else return searchNow(query, false);
    } else {
      // A history return can reuse results after the input has been cleared,
      // and Back/Forward into another collection view clears any unsubmitted draft.
      if (wasStarredOnly !== starredOnly || previousTag !== selectedTag) discardSearchDraft();
      else if (query && !$('search').value.trim()) {
        $('search').value = query;
        updateSearchControls();
      }
      if (state?.chaseViewer && searchPromise) return searchPromise;
      if (wasStarredOnly !== starredOnly || previousTag !== selectedTag || (!query && hasPinnedDropout())) render(savedItems);
    }
  }

  function patchSavedItem(updated, readyImages) {
    const index = savedItems.findIndex(item => item.id === updated.id);
    const prev = index >= 0 ? savedItems[index] : null;
    if (!collectionLoaded || !prev || prev.order !== updated.order || prev.createdAt !== updated.createdAt ||
        prev.starred !== updated.starred || (prev.note || '') !== (updated.note || '')) {
      app.revokeReadyImages(readyImages);
      refresh();
      return;
    }
    if (readyImages) thumbnails.acceptReadyImages(readyImages);
    const nextItems = savedItems.slice();
    nextItems[index] = updated;
    savedItems = nextItems;
    savedById.set(updated.id, updated);
    const itemIndex = items.findIndex(item => item.id === updated.id);
    if (itemIndex >= 0) {
      items[itemIndex] = sharedIds !== null ? {
        ...items[itemIndex],
        card: updated.card.name ? updated.card : items[itemIndex].card,
        hasImage: updated.hasImage === true,
        createdAt: updated.createdAt
      } : updated;
      itemsById.set(updated.id, items[itemIndex]);
      const tile = tileById.get(updated.id);
      if (tile) updateTile(tile, items[itemIndex]);
    }
    if (itemIndex >= 0 && app.viewer.currentId === updated.id) app.viewer.reconcile(itemIndex);
  }

  function acceptSavedItems(records, resetImages, readyImages, pinId = null) {
    collectionLoaded = true;
    collectionFailed = false;
    render(records, resetImages, readyImages, pinId);
  }

  function updateCardMetadata(id, card) {
    for (const item of [...searchResults, ...sharedItems]) if (item.id === id) item.card = card;
  }

  // Event bindings

  new ResizeObserver(([entry]) => {
    const { height } = entry.contentRect;
    if (!height) return;
    const { gridTemplateColumns, rowGap } = getComputedStyle(searchLoading);
    const columns = gridTemplateColumns.trim().split(/\s+/).length;
    const firstCard = searchLoading.firstElementChild;
    const cardHeight = firstCard?.getBoundingClientRect().height;
    if (!cardHeight) return;
    const rowHeight = cardHeight + (parseFloat(rowGap) || 0);
    const count = columns * Math.ceil(height / rowHeight);
    while (searchLoading.childElementCount < count) searchLoading.append(firstCard.cloneNode());
    while (searchLoading.childElementCount > count) searchLoading.lastElementChild.remove();
  }).observe(searchLoading);

  $('storage-retry').addEventListener('click', () => {
    $('storage-retry').disabled = true;
    loadCollection().finally(() => { $('storage-retry').disabled = false; });
  });
  searchRetry.addEventListener('click', () => retrySearch(document.activeElement === searchRetry));
  $('empty-search').addEventListener('click', event => {
    event.preventDefault();
    $('search').focus({ preventScroll: true });
  });

  $('search').addEventListener('input', changeSearch);
  $('search-form').addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.key !== 'Enter' || app.isComposing(event)) return;
    if (event.target === $('search') && searchStatus === 'error' && $('search-submit').disabled &&
        $('search').value.trimStart() === searchQuery) {
      event.preventDefault();
      retrySearch();
      $('search').blur();
    }
  });
  $('search-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!$('search-submit').disabled) searchNow();
    else if (searchStatus === 'error' && $('search').value.trimStart() === searchQuery) retrySearch();
    $('search').blur();
  });
  $('search-clear').addEventListener('pointerdown', event => {
    // Keep an already-open keyboard without bringing up a dismissed keyboard.
    if (document.activeElement === $('search') && (keyboardOpened || !app.hasTouchPointer())) event.preventDefault();
  });
  $('search-clear').addEventListener('click', () => { $('search').value = ''; changeSearch(); });
  content.addEventListener('scroll', () => {
    $('search-header').classList.toggle('is-scrolled', content.scrollTop > 0);
  }, { passive: true });
  $('search').addEventListener('pointerdown', event => {
    searchPointerFocus = event.isPrimary && event.button === 0 && document.activeElement !== $('search');
  });
  $('search').addEventListener('click', () => {
    // Native pointer selection follows focus; override only the returning click.
    if (searchPointerFocus) placeSearchCaretAtEnd();
    searchPointerFocus = false;
  });
  $('search').addEventListener('focus', () => {
    const { width, height } = viewportMetrics();
    const valid = Math.abs(width - innerWidth) <= 2;
    keyboardWidth = innerWidth;
    keyboardBaseline = valid ? Math.max(innerHeight, height) : innerHeight;
    keyboardOpened = false;
    keyboardVisual = false;
    keyboardMinHeight = Infinity;
    keyboardLastHeight = valid ? height : innerHeight;
    placeSearchCaretAtEnd();
  });
  $('search').addEventListener('blur', () => {
    keyboardWidth = 0;
    keyboardOpened = false;
    keyboardVisual = false;
    keyboardMinHeight = Infinity;
    keyboardLastHeight = 0;
    searchPointerFocus = false;
  });
  keyboardViewport?.addEventListener('resize', checkKeyboard);
  window.addEventListener('resize', checkKeyboard);
  window.addEventListener('orientationchange', checkKeyboard);

  $('list-filter').addEventListener('click', () => {
    if (starredOnly) switchCollection(false);
    else {
      app.focusElement($('list-filter'));
      setListsOpen(true);
    }
  });
  $('starred-filter').addEventListener('click', () => switchCollection(true));
  $('lists-options').addEventListener('click', event => {
    const button = event.target.closest('button[data-tag]');
    if (!button) return;
    switchCollection(false, button.dataset.tag || null, $('lists-dialog'));
  });
  $('lists-close').addEventListener('click', () => setListsOpen(false));
  app.navigation.bindSheetDismissal($('lists-dialog'), () => setListsOpen(false));
  $('lists-dialog').addEventListener('close', () => {
    if ($('lists-dialog').open) return;
    if ($('list-filter').hasAttribute('aria-haspopup')) $('list-filter').setAttribute('aria-expanded', 'false');
    app.navigation.restoreSheetFocus($('list-filter'), $('collection-switcher'));
  });

  return {
    get items() { return items; },
    get savedItems() { return savedItems; },
    get collectionLoaded() { return collectionLoaded; },
    get searchQuery() { return searchQuery; },
    get searchToken() { return searchToken; },
    get pendingSelection() { return { set: pendingSetSelection, exactName: pendingExactName }; },
    get starredOnly() { return starredOnly; },
    get selectedTag() { return selectedTag; },
    get collectionSession() { return collectionSession; },
    get sharedIds() { return sharedIds; },
    get sharedHash() { return sharedHash; },
    get grid() { return grid; },
    get savedGeneration() { return savedGeneration; },
    savedItem: id => savedById.get(id),
    itemById: id => itemsById.get(id),
    tileFor: id => tileById.get(id),
    render,
    refresh,
    patchSavedItem,
    acceptSavedItems,
    updateCardMetadata,
    changeSearch,
    discardSearchDraft,
    previewSuggestion,
    applySuggestion,
    rememberSearch,
    setListsOpen,
    loadSharedCards,
    syncSharedView,
    syncFilteredView,
    startDiscovery,
    loadCollection,
    restoreHistory,
    queueArtwork: thumbnails.queueArtwork,
    retryArtwork: thumbnails.retryArtwork,
    wantsReadyImage: thumbnails.wantsReadyImage,
    imageURL: thumbnails.imageURL,
    decodeImage: thumbnails.decodeImage
  };
}
