import { ChaseDB } from './db.js';

// Pointer card reordering, grid slot lookup, and drag animations.
const REORDER_NOTICE_KEY = 'chase-filtered-reorder-confirmed';

// Grid slot lookup

// Precompute row buckets once per drag so targetSlot runs in O(rows + cols) per frame.
export function groupSlotRows(slots) {
  const rows = [];
  for (let index = 0; index < slots.length; index++) {
    const slot = slots[index];
    const row = rows.at(-1);
    if (row && Math.abs(slot.top - row.top) < Math.min(slot.height, row.height) / 2) {
      row.top = Math.min(row.top, slot.top);
      row.bottom = Math.max(row.bottom, slot.top + slot.height);
      row.slots.push(index);
    } else {
      rows.push({ top: slot.top, bottom: slot.top + slot.height, height: slot.height, slots: [index] });
    }
  }
  return rows;
}

// Row-first lookup is idempotent across repeated calls and maps trailing space
// in a partial row to the final slot.
export function targetSlot(slots, x, y, rows = groupSlotRows(slots)) {
  if (!rows.length) return -1;
  let bestRow = rows[0];
  let bestY = Infinity;
  for (const row of rows) {
    const dy = Math.max(row.top - y, 0, y - row.bottom);
    if (dy < bestY) { bestRow = row; bestY = dy; }
  }
  let best = bestRow.slots[0];
  let bestX = Infinity;
  for (const index of bestRow.slots) {
    const slot = slots[index];
    const dx = Math.max(slot.left - x, 0, x - (slot.left + slot.width));
    if (dx < bestX) { best = index; bestX = dx; }
  }
  return best;
}

// Reorder controller

export function createReorder(app) {
  const $ = app.$;
  const grid = $('grid');
  const content = $('content');
  const reorderAnimations = new WeakMap();
  let reorderNoticeConfirmed = false;
  let gesture = null;
  let dragFrame;
  let releaseFrame;
  let hoverAfterDrop = null;
  let dropAnimation = null;
  let dropTile = null;
  let ignoreClickUntil = 0;

  // Filtered reorder notice

  function filteredReorderConfirmed() {
    if (reorderNoticeConfirmed) return true;
    try { reorderNoticeConfirmed = localStorage.getItem(REORDER_NOTICE_KEY) === 'true'; }
    catch {}
    return reorderNoticeConfirmed;
  }

  function canReorderCurrentView() {
    return !app.viewer.currentId && !app.collection.searchQuery && app.collection.sharedIds === null;
  }

  // Drag lifecycle and animations

  function clearDropAnimation() {
    dropAnimation?.cancel();
    dropTile?.classList.remove('is-settling');
    dropAnimation = null;
    dropTile = null;
  }

  function settleDrop(tile) {
    clearDropAnimation();
    if (app.prefersReducedMotion()) return;
    dropTile = tile;
    tile.classList.add('is-settling');
    const animation = dropAnimation = tile.getAnimations().find(item =>
      item instanceof CSSAnimation && item.animationName === 'card-settle');
    if (!animation) { clearDropAnimation(); return; }
    const cleanup = () => {
      // Ignore completion of a canceled drop when a newer settle animation replaced it.
      if (dropAnimation !== animation || dropTile !== tile) return;
      tile.classList.remove('is-settling');
      dropAnimation = null;
      dropTile = null;
    };
    animation.finished.then(cleanup, cleanup);
  }

  function measureDragBounds() {
    // Content coordinates remain valid as the card area scrolls. Layout offsets
    // ignore the transforms used to animate neighboring cards.
    return [...grid.children].map(element => ({
      element, left: element.offsetLeft, top: element.offsetTop,
      width: element.offsetWidth, height: element.offsetHeight
    }));
  }

  function positionGhost() {
    gesture.ghost.style.setProperty('--drag-x', `${gesture.x - gesture.offsetX}px`);
    gesture.ghost.style.setProperty('--drag-y', `${gesture.y - gesture.offsetY}px`);
  }

  function startDrag() {
    if (!gesture || gesture.active) return;
    if (app.navigation.isNavigating() || !canReorderCurrentView() || !gesture.tile.isConnected) {
      cancel();
      return;
    }
    if ((app.collection.starredOnly || app.collection.selectedTag !== null) && !filteredReorderConfirmed()) {
      cancel();
      ignoreClickUntil = performance.now() + 400;
      app.navigation.showSheet($('reorder-dialog'));
      return;
    }
    clearDropAnimation();
    // Reset hover motion before measuring the tile and creating its drag ghost.
    document.body.classList.add('is-dragging');
    const rect = gesture.tile.getBoundingClientRect();
    gesture.active = true;
    gesture.offsetX = gesture.startX - rect.left;
    gesture.offsetY = gesture.startY - rect.top;
    gesture.width = rect.width;
    gesture.height = rect.height;
    gesture.bounds = measureDragBounds();
    gesture.slots = gesture.bounds.map(({ left, top, width, height }) => ({ left, top, width, height }));
    gesture.rows = groupSlotRows(gesture.slots);
    gesture.scrollY = content.scrollTop;
    const contentRect = content.getBoundingClientRect();
    gesture.contentLeft = contentRect.left;
    gesture.contentTop = contentRect.top;
    gesture.contentBottom = contentRect.bottom;
    gesture.moved = true;
    gesture.ghost = document.createElement('div');
    gesture.ghost.className = 'drag-ghost';
    gesture.ghost.setAttribute('aria-hidden', 'true');
    gesture.ghost.inert = true;
    gesture.ghost.append(...[...gesture.tile.childNodes].map(child => child.cloneNode(true)));
    gesture.ghost.style.setProperty('--drag-width', `${rect.width}px`);
    document.body.append(gesture.ghost);
    gesture.tile.classList.add('is-dragging');
    try { grid.setPointerCapture(gesture.id); }
    catch { cancel(); return; }
    positionGhost();
    dragFrame = requestAnimationFrame(updateDrag);
  }

  function movePlaceholder() {
    if (!gesture?.active) return;
    const { tile, bounds, slots, rows } = gesture;
    const x = gesture.x - gesture.offsetX + gesture.width / 2 - gesture.contentLeft;
    const y = gesture.y - gesture.offsetY + gesture.height / 2 - gesture.contentTop + content.scrollTop;
    const position = targetSlot(slots, x, y, rows);
    if (position < 0 || [...grid.children].indexOf(tile) === position) return;
    const remaining = [...grid.children].filter(element => element !== tile);
    const transforms = new Map(bounds.filter(bound => reorderAnimations.has(bound.element)).map(bound =>
      [bound.element, new DOMMatrixReadOnly(getComputedStyle(bound.element).transform)]));
    const focusedTile = grid.contains(document.activeElement) ? document.activeElement : null;
    grid.insertBefore(tile, remaining[position] || null);
    if (focusedTile?.isConnected && document.activeElement !== focusedTile) {
      if (app.focusElement) app.focusElement(focusedTile);
      else focusedTile.focus({ preventScroll: true });
    }
    // Measure the new slots once before writing any animations.
    gesture.bounds = measureDragBounds();
    const next = new Map(gesture.bounds.map(bound => [bound.element, bound]));
    const timing = app.animationTiming(grid, '--duration-reorder');
    for (const bound of bounds) {
      if (bound.element === tile) continue;
      const previous = reorderAnimations.get(bound.element);
      if (!(timing.duration > 0)) {
        if (previous) {
          previous.cancel();
          reorderAnimations.delete(bound.element);
          bound.element.classList.remove('is-reordering');
        }
        continue;
      }
      const dx = bound.left + (transforms.get(bound.element)?.m41 || 0) - next.get(bound.element).left;
      const dy = bound.top + (transforms.get(bound.element)?.m42 || 0) - next.get(bound.element).top;
      previous?.cancel();
      if (dx || dy) {
        // Paint sliding tiles above later siblings throughout the animation.
        bound.element.classList.add('is-reordering');
        const animation = bound.element.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], timing);
        reorderAnimations.set(bound.element, animation);
        animation.finished.catch(() => {}).then(() => {
          if (reorderAnimations.get(bound.element) !== animation) return;
          reorderAnimations.delete(bound.element);
          bound.element.classList.remove('is-reordering');
        });
      }
    }
  }

  function updateDrag() {
    if (!gesture?.active) return;
    const top = gesture.contentTop + 64;
    const bottom = gesture.contentBottom - 64;
    const speed = gesture.y < top ? -Math.min(14, (top - gesture.y) / 5) : gesture.y > bottom ? Math.min(14, (gesture.y - bottom) / 5) : 0;
    if (speed) content.scrollBy(0, speed);
    if (gesture.moved || gesture.scrollY !== content.scrollTop) {
      movePlaceholder();
      positionGhost();
      gesture.moved = false;
      gesture.scrollY = content.scrollTop;
    }
    dragFrame = requestAnimationFrame(updateDrag);
  }

  function cancel(restore = true) {
    if (!gesture) return;
    const previous = gesture;
    gesture = null;
    clearTimeout(previous.timer);
    cancelAnimationFrame(dragFrame);
    cancelAnimationFrame(releaseFrame);
    if (previous.active || Math.hypot(previous.x - previous.startX, previous.y - previous.startY) > 9) {
      ignoreClickUntil = performance.now() + 400;
    }
    if (previous.active) {
      previous.ghost.remove();
      previous.tile.classList.remove('is-dragging');
      document.body.classList.remove('is-dragging');
      if (grid.hasPointerCapture(previous.id)) grid.releasePointerCapture(previous.id);
      if (restore) {
        const focusedTile = grid.contains(document.activeElement) ? document.activeElement : null;
        const originalIndex = previous.original.indexOf(previous.tile);
        const reference = originalIndex >= 0
          ? previous.original.slice(originalIndex + 1).find(tile => tile.isConnected) || null : null;
        if (previous.tile.isConnected && previous.tile.nextElementSibling !== reference) {
          grid.insertBefore(previous.tile, reference);
        }
        if (focusedTile?.isConnected && document.activeElement !== focusedTile) {
          if (app.focusElement) app.focusElement(focusedTile);
          else focusedTile.focus({ preventScroll: true });
        }
      }
    }
  }

  function finishDrag(x, y) {
    if (!gesture) return;
    x ??= gesture.x;
    y ??= gesture.y;
    const active = gesture.active;
    const droppedTile = gesture.tile;
    const originalIndex = gesture.original.indexOf(droppedTile);
    if (active) {
      // Pointerup can arrive before the queued frame processes the final move.
      gesture.x = x;
      gesture.y = y;
      movePlaceholder();
    }
    const ids = [...grid.children].map(tile => tile.dataset.id);
    const index = ids.indexOf(droppedTile.dataset.id);
    const after = index > originalIndex;
    // Anchor forward moves after the preceding neighbor and backward moves
    // before the following neighbor so hidden cards keep their relative order.
    const destination = ids[index + (after ? -1 : 1)];
    if (active && !gesture.touch) {
      hoverAfterDrop = { x, y };
      document.body.classList.add('is-hover-paused');
    }
    cancel(false);
    if (active) {
      settleDrop(droppedTile);
      if (index === originalIndex) return;
      app.run(async () => {
        try { app.changed(await ChaseDB.reorder(droppedTile.dataset.id, destination, after)); }
        catch (error) { app.collection.render(await ChaseDB.list()); throw error; }
      });
    }
  }

  // Reconciliation

  function reconcile(nextIds, reset = false) {
    if (!gesture) return false;
    const original = gesture.original;
    if (reset || nextIds.length !== original.length || nextIds.some((id, index) => id !== original[index].dataset.id)) cancel();
    return !!gesture?.active;
  }

  function cancelAnimations() {
    clearDropAnimation();
    for (const tile of grid.children) {
      const animation = reorderAnimations.get(tile);
      if (!animation) continue;
      animation.cancel();
      reorderAnimations.delete(tile);
      tile.classList.remove('is-reordering');
    }
  }

  // Event bindings

  // Pointer events drive reordering. A non-passive touchmove guard blocks
  // native scrolling only after the hold, because changing touch-action mid-gesture is too late.
  grid.addEventListener('touchmove', event => {
    if (gesture?.active && event.cancelable) event.preventDefault();
  }, { passive: false });
  grid.addEventListener('touchstart', event => {
    if (event.touches.length > 1) cancel();
  }, { passive: true });
  grid.addEventListener('contextmenu', event => event.preventDefault());
  document.addEventListener('dragstart', event => {
    if (event.target.tagName === 'IMG') event.preventDefault();
  });

  grid.addEventListener('pointerdown', event => {
    if (!event.isPrimary) { cancel(); return; }
    const tile = event.target.closest('.card-tile');
    if (!tile || event.button !== 0 || !canReorderCurrentView()) return;
    cancel();
    gesture = {
      tile, id: event.pointerId, touch: event.pointerType !== 'mouse',
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
      original: [...grid.children], active: false
    };
    if (gesture.touch) gesture.timer = setTimeout(startDrag, 350);
  });

  document.addEventListener('pointermove', event => {
    if (hoverAfterDrop && event.pointerType === 'mouse' && !event.buttons &&
        Math.hypot(event.clientX - hoverAfterDrop.x, event.clientY - hoverAfterDrop.y) >= 4) {
      hoverAfterDrop = null;
      document.body.classList.remove('is-hover-paused');
    }
    if (!gesture || event.pointerId !== gesture.id) return;
    if (!gesture.touch && !(event.buttons & 1)) {
      if (gesture.active) finishDrag(event.clientX, event.clientY);
      else cancel();
      return;
    }
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    gesture.moved = true;
    if (!gesture.active) {
      const distance = Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY);
      if (distance <= 9) return;
      // Cancel touch holds on movement so ordinary swipes keep scrolling.
      if (gesture.touch) { cancel(); return; }
      startDrag();
    }
    if (event.cancelable) event.preventDefault();
  });

  document.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    finishDrag(event.clientX, event.clientY);
  });
  document.addEventListener('pointercancel', event => {
    if (gesture?.id === event.pointerId) cancel();
  });
  grid.addEventListener('lostpointercapture', event => {
    // Touch transfers implicit capture from the tile to the grid when dragging starts.
    if (event.target !== grid || !gesture?.active || gesture.id !== event.pointerId) return;
    if (gesture.touch) { cancel(); return; }
    // Desktop Chrome can fire lostpointercapture on button release before
    // pointermove or pointerup. Defer fallback commit one frame for final coordinates.
    if (!(event.buttons & 1)) {
      cancelAnimationFrame(dragFrame);
      cancelAnimationFrame(releaseFrame);
      releaseFrame = requestAnimationFrame(() => finishDrag());
    }
  });
  window.addEventListener('blur', () => cancel());

  $('reorder-confirm').addEventListener('click', () => {
    try { localStorage.setItem(REORDER_NOTICE_KEY, 'true'); }
    catch {}
    reorderNoticeConfirmed = true;
    app.navigation.closeSheet($('reorder-dialog'));
  });
  for (const id of ['reorder-cancel', 'reorder-close']) {
    $(id).addEventListener('click', () => app.navigation.closeSheet($('reorder-dialog')));
  }
  app.navigation.bindSheetDismissal($('reorder-dialog'), () => app.navigation.closeSheet($('reorder-dialog')));

  return {
    cancel,
    cancelAnimations,
    reconcile,
    suppressClick(until) { ignoreClickUntil = until; },
    // Dragging is true throughout any tracked press, touch hold, or active drag.
    get dragging() { return !!gesture; },
    get ignoreClickUntil() { return ignoreClickUntil; }
  };
}
