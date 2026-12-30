// Browser-history navigation and modal sheet lifecycle.
const MODAL_SHEET_IDS = new Set([
  'menu-dialog',
  'lists-dialog',
  'share-dialog',
  'refresh-dialog',
  'restore-dialog',
  'reorder-dialog',
  'explore-dialog',
  'about-dialog'
]);
const SHEET_FOCUS_SELECTOR = 'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled)';

export function createNavigation(app) {
  const $ = app.$;
  let pending = null;
  let activeSheet = null;
  let navigationRevision = 0;
  const idleCallbacks = [];

  // Transition state

  const isPending = kind => pending?.kind === kind;
  const isNavigating = () => pending !== null;

  function flushIdleCallbacks() {
    while (!isNavigating() && idleCallbacks.length) idleCallbacks.shift()();
  }

  function afterNavigation(callback) {
    if (isNavigating()) idleCallbacks.push(callback);
    else callback();
  }

  function go(kind, steps = -1, discovery) {
    if (isNavigating()) return false;
    pending = { kind, discovery };
    history.go(steps);
    return true;
  }

  function nextCollectionDepth(fallback) {
    return app.collection.starredOnly || app.collection.selectedTag !== null
      ? (history.state?.chaseCollectionDepth || fallback) + 1 : 0;
  }

  // View history entries

  function pushViewer(id) {
    const { chaseInfo, chaseNote, ...previous } = history.state || {};
    history.pushState({
      ...previous,
      chaseViewer: id,
      ...(previous.chaseSearch ? { chaseSearchDepth: (previous.chaseSearchDepth || 1) + 1 } : {}),
      chaseStarred: app.collection.starredOnly,
      chaseTag: app.collection.selectedTag,
      chaseCollectionDepth: nextCollectionDepth(1),
      chaseCollectionSession: app.collection.collectionSession
    }, '');
  }

  function pushViewerSheet(kind) {
    history.pushState({
      ...history.state,
      [kind === 'note' ? 'chaseNote' : 'chaseInfo']: true,
      ...(history.state?.chaseSearch ? { chaseSearchDepth: (history.state.chaseSearchDepth || 2) + 1 } : {}),
      chaseCollectionDepth: nextCollectionDepth(2)
    }, '');
  }

  function setSearch(query, selection = null, exactName = false) {
    const { chaseSetSelection, chaseExactName, chaseSearchDepth, ...previous } = history.state || {};
    const nextSelection = selection?.query === query ? selection
      : chaseSetSelection?.query === query ? chaseSetSelection : null;
    const nextExactName = exactName === true;
    const sameQuery = previous.chaseSearch === query &&
      (chaseSetSelection?.id || '') === (nextSelection?.id || '') &&
      (chaseExactName === true) === nextExactName;
    const token = sameQuery ? previous.chaseSearchToken : undefined;
    const state = {
      ...previous,
      chaseSearch: query,
      chaseSearchToken: token ?? crypto.randomUUID(),
      ...(app.collection.searchQuery && chaseSearchDepth ? { chaseSearchDepth } : {}),
      ...(nextSelection ? { chaseSetSelection: nextSelection } : {}),
      ...(nextExactName ? { chaseExactName: true } : {})
    };
    if (app.collection.searchQuery) history.replaceState(state, '');
    else history.pushState(state, '');
  }

  function returnToCollection() {
    // A viewer whose card left a filter can leave another list entry behind.
    const steps = -(history.state?.chaseCollectionDepth || (app.viewer.viewerSheetOpen() ? 3 : history.state?.chaseViewer ? 2 : 1));
    app.viewer.dismissViewer();
    go('collection', steps);
  }

  function resetCollection() {
    history.replaceState({
      ...history.state,
      chaseStarred: false,
      chaseTag: null,
      chaseCollectionDepth: 0,
      chaseCollectionSession: app.collection.collectionSession
    }, '');
  }

  function setCollection(starred, tag, wasFiltered, picker) {
    const filtered = starred || tag !== null;
    if (picker) {
      if (wasFiltered && !filtered && ownsSheetEntry(picker)) {
        // The picker's depth already includes the filtered view beneath it.
        activeSheet = null;
        picker.close();
        returnToCollection();
      } else {
        closeSheet(picker);
        // The click renders the list immediately. Once the picker entry is gone,
        // commit the latest filter, which may have changed after a storage refresh.
        afterSheetNavigation(() => setCollection(app.collection.starredOnly, app.collection.selectedTag, wasFiltered));
      }
      return;
    }
    const state = {
      ...history.state,
      chaseStarred: starred,
      chaseTag: tag,
      chaseCollectionSession: app.collection.collectionSession
    };
    if (!wasFiltered && filtered) {
      resetCollection();
      history.pushState({ ...state, chaseCollectionDepth: 1 }, '');
    } else if (wasFiltered && !filtered) returnToCollection();
    else history.replaceState(state, '');
  }

  function setSharedRoot(hash, firstView, wasHome) {
    const url = location.href;
    const state = { ...history.state, chaseSharedHome: hash };
    if (firstView || !wasHome) {
      const home = new URL(url);
      home.hash = '';
      history.replaceState({
        chaseStarred: false,
        chaseTag: null,
        chaseCollectionSession: app.collection.collectionSession
      }, '', home.href);
      history.pushState(state, '', url);
    } else history.replaceState(state, '');
  }

  function pushHome() {
    const url = new URL(location.href);
    url.hash = '';
    history.pushState({}, '', url.href);
  }

  function pushDiscovery(query, selection) {
    const { chaseViewer, chaseInfo, chaseNote, chaseSheet, chaseSetSelection, chaseExactName, chaseSearchDepth, ...state } = history.state || {};
    const url = new URL(location.href);
    url.hash = '';
    history.pushState({
      ...state,
      chaseSearch: query,
      chaseSearchToken: crypto.randomUUID(),
      chaseStarred: false,
      chaseTag: null,
      ...(selection ? { chaseSetSelection: selection } : {})
    }, '', url.href);
  }

  // Native modal sheets

  function sheetState(state = history.state) {
    const sheet = state?.chaseSheet;
    return sheet && MODAL_SHEET_IDS.has(sheet.id) && typeof sheet.token === 'string' ? sheet : null;
  }

  function ownsSheetEntry(dialog) {
    return activeSheet?.id === dialog.id && sheetState()?.token === activeSheet.token;
  }

  function afterSheetNavigation(callback) {
    if (isPending('sheet')) pending.callbacks.push(callback);
    else callback();
  }

  function showSheet(dialog) {
    if (isPending('sheet')) { afterSheetNavigation(() => showSheet(dialog)); return; }
    if (dialog.open || isNavigating()) return;
    app.collection?.discardSearchDraft?.();
    app.suggestions?.close();
    const searchInput = $('search');
    if (searchInput && document.activeElement === searchInput) searchInput.blur();
    const current = sheetState();
    if (current?.id === dialog.id && !activeSheet) activeSheet = current;
    else {
      const sheet = { id: dialog.id, token: crypto.randomUUID() };
      const state = { ...history.state, chaseSheet: sheet };
      // The menu and any sheet it opens share one history entry.
      if (current && current.token === activeSheet?.token) history.replaceState(state, '');
      else history.pushState({ ...state, chaseCollectionDepth: nextCollectionDepth(1) }, '');
      activeSheet = sheet;
    }
    if (dialog.id === 'about-dialog') app.updateCopyrightYear?.();
    dialog.showModal();
    const body = dialog.querySelector?.('.sheet-body');
    if (body) body.scrollTop = 0;
  }

  function closeSheet(dialog, value = '', callback) {
    if (!dialog.open) { if (callback) afterSheetNavigation(callback); return; }
    if (isNavigating()) return;
    if (dialog.id === 'explore-dialog') app.explorer.remember();
    if (ownsSheetEntry(dialog)) {
      // When a callback updates the view after history returns, keep the sheet visible until both share one frame.
      pending = { kind: 'sheet', callbacks: callback ? [() => { dialog.close(value); callback(); }] : [] };
      activeSheet = null;
      if (!callback) dialog.close(value);
      history.back();
    } else {
      dialog.close(value);
      if (callback) afterSheetNavigation(callback);
    }
  }

  function restoreSheet(sheet, fromPopstate = false) {
    if (!sheet) return;
    if (sheet.id === 'explore-dialog') {
      app.explorer.restore(sheet);
    } else if (sheet.id === 'menu-dialog') {
      if (app.transfers.backupBusy || $('menu-controls').hidden) {
        if (fromPopstate && !isNavigating()) {
          pending = { kind: 'sheet', callbacks: [] };
          history.back();
        } else {
          const { chaseSheet, ...state } = history.state || {};
          history.replaceState(state, '');
        }
      } else app.transfers.setMenuOpen(true);
    } else if (sheet.id === 'lists-dialog') {
      app.collection.setListsOpen(true);
    } else if (sheet.id === 'share-dialog') {
      app.transfers.updateShareSnapshot();
      showSheet($('share-dialog'));
    } else if (sheet.id === 'reorder-dialog') {
      showSheet($('reorder-dialog'));
    } else if (sheet.id === 'about-dialog') {
      showSheet($('about-dialog'));
    } else if (sheet.id === 'refresh-dialog' && app.collection.savedItems.length && !app.transfers.backupBusy && !app.transfers.refreshing) {
      showSheet($('refresh-dialog'));
    } else {
      // Clear stale sheet entries that can no longer reopen, such as completed restores or unavailable refreshes.
      const { chaseSheet, ...state } = history.state || {};
      history.replaceState(state, '');
    }
  }

  // Backdrop tap and focus restoration

  // Dismiss a sheet only on a complete, stationary backdrop tap or keyboard
  // activation so releasing a drag or text selection outside keeps it open.
  function bindBackdropTap(element, isBackdrop, onDismiss, canDismiss = () => true) {
    let pointer = null;
    let tapped = false;
    const reset = () => { pointer = null; tapped = false; };
    element.addEventListener('pointerdown', event => {
      tapped = false;
      pointer = event.isPrimary && event.button === 0
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, backdrop: isBackdrop(event), moved: false } : null;
    });
    element.addEventListener('pointermove', event => {
      if (pointer?.id === event.pointerId && Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 6) pointer.moved = true;
    });
    element.addEventListener('pointerup', event => {
      if (pointer?.id !== event.pointerId) return;
      if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 6) pointer.moved = true;
      tapped = pointer.backdrop && isBackdrop(event) && !pointer.moved;
    });
    element.addEventListener('pointercancel', reset);
    element.addEventListener('click', event => {
      if (canDismiss() && isBackdrop(event) && (event.detail === 0 || tapped)) onDismiss();
      reset();
    });
    return { pointerMoved: () => !!pointer?.moved, reset };
  }

  function trapSheetFocus(event, controls) {
    if (event.defaultPrevented || event.key !== 'Tab' ||
        event.ctrlKey || event.metaKey || event.altKey || app.isComposing?.(event)) return;
    event.preventDefault();
    if (!controls.length) return;
    const index = controls.indexOf(document.activeElement);
    const nextIndex = index < 0
      ? (event.shiftKey ? controls.length - 1 : 0)
      : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
    controls[nextIndex].focus();
  }

  function bindSheetDismissal(dialog, close, canClose = () => true) {
    const outside = event => {
      if (event.target !== dialog) return false;
      const bounds = dialog.getBoundingClientRect();
      return event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom;
    };
    const tap = bindBackdropTap(dialog, outside, close, canClose);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      if (canClose()) close();
    });
    dialog.addEventListener('close', tap.reset);
  }

  function restoreSheetFocus(button, container = button) {
    if (typeof document === 'undefined') return;
    if (document.querySelector?.('dialog[open]') || !$('viewer')?.hidden ||
        container?.hidden || button?.hidden || button?.disabled) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement &&
        !active.closest?.('dialog:not([open])')) return;
    if (app.focusElement) app.focusElement(button);
    else button?.focus?.({ preventScroll: true });
  }

  // Browser history restoration

  function handleViewerPopstate(state, transition, destinationSheet) {
    // Another tab can remove the card while a sheet is open. Closing the sheet
    // keeps the next visible card in the underlying viewer history entry.
    if (state.chaseViewer !== app.viewer.currentId) history.replaceState({ ...state, chaseViewer: app.viewer.currentId }, '');
    const wasSheet = !$('viewer-sheet-layer').hidden;
    const wasNote = !$('card-note-sheet').hidden;
    const openSheet = app.viewer.viewerSheetOpen(state);
    app.viewer.setViewerSheetVisible(openSheet);
    if (transition?.discovery?.id === app.viewer.currentId && !state?.chaseInfo) app.collection.startDiscovery(transition.discovery.query);
    else if (wasSheet && !openSheet && !destinationSheet) app.viewer.restoreViewerSheetFocus(wasNote);
    restoreSheet(destinationSheet, true);
  }

  async function handleUnderlyingPopstate(state, revision, destinationSheet) {
    const leavingViewer = app.viewer.currentId;
    const leavingIndex = leavingViewer ? app.collection.items.findIndex(item => item.id === leavingViewer) : -1;
    app.collection.rememberSearch();
    app.viewer.dismissViewer();
    app.collection.syncSharedView();
    if (app.collection.sharedIds !== null) {
      const id = state?.chaseViewer;
      if (id && app.collection.items.some(item => item.id === id)) app.viewer.openViewer(id, false);
      else if (leavingViewer && !destinationSheet) app.viewer.restoreTileFocus(leavingViewer, leavingIndex);
      restoreSheet(destinationSheet, true);
      return;
    }
    const restoring = app.collection.restoreHistory(state, !!leavingViewer);
    if (restoring) await restoring;
    if (isNavigating()) {
      if (leavingViewer && !destinationSheet) app.viewer.restoreTileFocus(leavingViewer, leavingIndex);
      return;
    }
    // Abort restoration if a newer Back/Forward navigation arrived while awaiting search.
    if (revision !== navigationRevision || history.state?.chaseSearch !== state?.chaseSearch || history.state?.chaseViewer !== state?.chaseViewer ||
        history.state?.chaseSearchToken !== state?.chaseSearchToken || sheetState()?.token !== destinationSheet?.token) return;
    const id = state?.chaseViewer;
    if (id && app.collection.items.some(item => item.id === id)) app.viewer.openViewer(id, false);
    else {
      app.viewer.dismissViewer();
      if (id || state?.chaseInfo || state?.chaseNote) {
        const { chaseViewer, chaseInfo, chaseNote, ...rest } = state || {};
        if (rest.chaseSearch) {
          rest.chaseSearchDepth = state.chaseSearchDepth || (state.chaseInfo || state.chaseNote ? 3 : 2);
        }
        history.replaceState(rest, '');
      }
      if (leavingViewer && !destinationSheet) app.viewer.restoreTileFocus(leavingViewer, leavingIndex);
    }
    restoreSheet(destinationSheet, true);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener?.('keydown', event => {
      if (event.key !== 'Tab') return;
      const dialog = document.querySelector?.('dialog[open]');
      if (!dialog) return;
      const controls = [...dialog.querySelectorAll(SHEET_FOCUS_SELECTOR)]
        .filter(control => !control.hidden && control.tabIndex >= 0 && !control.closest('[hidden], [inert]'));
      trapSheetFocus(event, controls);
    });
  }

  window.addEventListener('popstate', async event => {
    const revision = ++navigationRevision;
    app.suggestions?.close();
    if (isPending('sheet')) {
      const callbacks = pending.callbacks;
      pending = null;
      for (const callback of callbacks) callback();
      flushIdleCallbacks();
      return;
    }
    const transition = pending;
    pending = null;
    const searchInput = $('search');
    if (transition?.kind !== 'search' && searchInput && document.activeElement === searchInput) searchInput.blur();
    const destinationSheet = sheetState(event.state);
    const leavingSheet = activeSheet;
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    activeSheet = null;
    const sameSearch = (event.state?.chaseSearch || '') === app.collection.searchQuery &&
      event.state?.chaseSearchToken === app.collection.searchToken;
    // A sheet owns its own history entry above an unchanged underlying view.
    if (leavingSheet && transition?.kind !== 'collection' && sameSearch &&
        (event.state?.chaseViewer || null) === app.viewer.currentId && app.collection.sharedHash === location.hash &&
        (event.state?.chaseStarred === true) === app.collection.starredOnly && (event.state?.chaseTag || null) === app.collection.selectedTag) {
      restoreSheet(destinationSheet, true);
      flushIdleCallbacks();
      return;
    }
    const sheetBack = transition?.kind === 'viewer-sheet';
    if (app.viewer.currentId && (event.state?.chaseViewer === app.viewer.currentId || (sheetBack && event.state?.chaseViewer)) &&
        sameSearch && app.collection.sharedHash === location.hash) {
      handleViewerPopstate(event.state, transition, destinationSheet);
      flushIdleCallbacks();
      return;
    }
    await handleUnderlyingPopstate(event.state, revision, destinationSheet);
    flushIdleCallbacks();
  });

  return {
    isPending,
    isNavigating,
    afterNavigation,
    go,
    pushViewer,
    pushViewerSheet,
    setSearch,
    setCollection,
    resetCollection,
    returnToCollection,
    setSharedRoot,
    pushHome,
    pushDiscovery,
    sheetState,
    afterSheetNavigation,
    showSheet,
    closeSheet,
    restoreSheet,
    bindBackdropTap,
    bindSheetDismissal,
    trapSheetFocus,
    restoreSheetFocus,
    get activeSheet() { return activeSheet; },
    set activeSheet(value) { activeSheet = value; }
  };
}
