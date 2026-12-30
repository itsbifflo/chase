import { createCollection } from './collection.js';
import { createExplorer } from './explorer.js';
import { createNavigation } from './navigation.js';
import { ChasePokemon } from './pokemon.js';
import { createReorder } from './reorder.js';
import { ChaseSharedCache } from './share.js';
import { createSuggestions } from './suggestions.js';
import { createTransfers } from './transfers.js';
import { createViewer } from './viewer.js';

// Application host for controller wiring, feedback, storage queueing, and lifecycle.
const ADD_BUSY_DELAY = 200;
const KEYBOARD_FOCUS_KEYS = new Set([
  'Tab', 'Enter', ' ', 'Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'
]);

// DOM, environment, and motion helpers

const $ = id => document.getElementById(id);
const hasTouchPointer = () => !!(navigator.maxTouchPoints || matchMedia('(pointer: coarse)').matches);
const reducedMotionMedia = matchMedia('(prefers-reduced-motion: reduce)');
const prefersReducedMotion = () => reducedMotionMedia.matches;
const isComposing = event => event.isComposing || event.keyCode === 229;

function createIcon(symbol) {
  const icon = document.createElement('span');
  icon.className = 'icon notranslate';
  icon.setAttribute('translate', 'no');
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = symbol;
  return icon;
}

function createSprite(className, src, failedSprites, { lazy = false } = {}) {
  const sprite = document.createElement('img');
  sprite.className = className;
  sprite.alt = '';
  sprite.crossOrigin = 'anonymous';
  if (lazy) sprite.loading = 'lazy';
  sprite.decoding = 'async';
  sprite.draggable = false;
  sprite.addEventListener('error', () => {
    failedSprites.add(sprite);
    sprite.classList.add('is-unavailable');
  });
  sprite.addEventListener('load', () => {
    failedSprites.delete(sprite);
    sprite.classList.remove('is-unavailable');
  });
  sprite.src = src;
  return sprite;
}

function retrySprites(containers, selector, failedSprites) {
  for (const container of containers) {
    const sprite = container.querySelector(selector);
    if (!sprite || !failedSprites.has(sprite)) continue;
    failedSprites.delete(sprite);
    const src = sprite.src;
    sprite.removeAttribute('src');
    sprite.src = src;
  }
}

function focusElement(element) {
  if (!element?.focus) return;
  const options = document.body.classList.contains('is-pointer-focus')
    ? { preventScroll: true, focusVisible: false }
    : { preventScroll: true };
  element.focus(options);
}

function reconcileKeyedChildren(container, entries, { keyOf, childKey, create, update }) {
  const focused = container.contains(document.activeElement) ? document.activeElement : null;
  const existing = new Map([...container.children].map(child => [childKey(child), child]));
  const nextKeys = new Set(entries.map(keyOf));
  for (const [key, child] of existing) {
    if (nextKeys.has(key)) continue;
    child.remove();
    existing.delete(key);
  }
  let nextChild = container.firstElementChild;
  for (const entry of entries) {
    const key = keyOf(entry);
    let child = existing.get(key);
    if (!child) child = create(entry);
    update(child, entry);
    if (child !== nextChild) container.insertBefore(child, nextChild);
    nextChild = child.nextElementSibling;
  }
  if (focused?.isConnected && !focused.disabled && document.activeElement !== focused) {
    focusElement(focused);
  }
}

function revokeReadyImages(readyImages) {
  if (!readyImages) return;
  for (const url of readyImages.values()) URL.revokeObjectURL(url);
  readyImages.clear();
}

function parseCssDuration(value) {
  const match = /^(\d*\.?\d+)(ms|s)$/i.exec(value);
  if (!match) return 0;
  const ms = parseFloat(match[1]) * (match[2].toLowerCase() === 'ms' ? 1 : 1000);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function animationTiming(element, durationProperty) {
  if (prefersReducedMotion()) return { duration: 0, easing: 'linear' };
  const style = getComputedStyle(element);
  return {
    duration: parseCssDuration(style.getPropertyValue(durationProperty).trim()),
    easing: style.getPropertyValue('--easing-standard').trim() || 'ease-out'
  };
}

function updateCopyrightYear() {
  $('copyright-year').textContent = String(new Date().getFullYear());
}

// Application state

const channel = 'BroadcastChannel' in window ? new BroadcastChannel('chase-changes') : null;
const cardActions = new Map();
const cardAdds = [];
const cardPreparations = [];
let preparingCards = 0;
let restoreRevision = 0;
let deletion = null;
let toastTimer;
let deferredToast = null;
let announcedJob = '';
let queue = Promise.resolve();
let resumeViewport = null;
let broadcastTimer = 0;
let broadcastPending = false;

// Feedback and job status

function hideToast() {
  clearTimeout(toastTimer);
  const bar = $('toast');
  bar.getAnimations().forEach(animation => animation.cancel());
  bar.hidden = true;
  bar.dataset.tone = 'neutral';
  bar.dataset.boundary = 'false';
  $('toast-message').textContent = '';
  $('undo').hidden = true;
}

function flushDeferredToast() {
  if (deletion || !deferredToast) return;
  const next = deferredToast;
  deferredToast = null;
  toast(next.message, next.options);
}

function toast(message, { undo = false, tone = 'neutral', boundary = false } = {}) {
  // Drop boundary toasts during Undo and defer other feedback without letting a neutral toast replace a deferred error.
  if (deletion && !undo) {
    if (!boundary && !(deferredToast?.options.tone === 'error' && tone !== 'error')) {
      deferredToast = { message, options: { tone } };
    }
    return;
  }
  const bar = $('toast');
  if (boundary && !bar.hidden && bar.dataset.tone === 'error') return;
  const visible = !bar.hidden;
  const sameBoundary = visible && boundary && bar.dataset.boundary === 'true' && $('toast-message').textContent === message;
  clearTimeout(toastTimer);
  $('toast-message').textContent = message;
  $('undo').hidden = !undo;
  bar.dataset.tone = tone;
  bar.dataset.boundary = String(boundary);
  bar.hidden = false;
  if (visible && !sameBoundary) {
    bar.getAnimations().forEach(animation => animation.cancel());
    const timing = animationTiming(bar, '--duration-fast');
    if (timing.duration > 0) bar.animate([{ opacity: 0 }, { opacity: 1 }], timing);
  }
  toastTimer = setTimeout(() => {
    hideToast();
    deletion = null;
    flushDeferredToast();
  }, undo ? 7000 : 3000);
}

function clearBoundaryToast() {
  if ($('toast').dataset.boundary !== 'true') return;
  hideToast();
  flushDeferredToast();
}

function showJob(message) {
  const bar = $('job-status');
  $('job-message').textContent = message;
  bar.hidden = false;
  const phase = message.replace(/\s+\d+\/\d+$/, '');
  if (phase !== announcedJob) {
    announcedJob = phase;
    $('job-announcement').textContent = phase;
  }
}

function clearJob() {
  const bar = $('job-status');
  bar.hidden = true;
  $('job-message').textContent = '';
  announcedJob = '';
  $('job-announcement').textContent = '';
}

function rememberUndo(value) {
  deletion = value;
}

function pauseToast() {
  clearTimeout(toastTimer);
}

function clearUndo() {
  deletion = null;
  hideToast();
  flushDeferredToast();
}

function clearUndoForRestore() {
  transfers.cancelActiveJobs();
  deletion = null;
  deferredToast = null;
  hideToast();
}

// Serialized storage queue and card operations

function run(work, failure = "Couldn't save changes.") {
  queue = queue.then(work).catch(() => toast(failure, { tone: 'error' }));
  return queue;
}

// Keep network preparation in a separate bounded queue so slow downloads do not block local writes.
function prepareCard(work) {
  return new Promise((resolve, reject) => {
    cardPreparations.push({ work, resolve, reject });
    pumpCardPreparations();
  });
}

function pumpCardPreparations() {
  while (preparingCards < 4 && cardPreparations.length) {
    const job = cardPreparations.shift();
    preparingCards++;
    Promise.resolve().then(job.work).then(job.resolve, job.reject).finally(() => {
      preparingCards--;
      pumpCardPreparations();
    });
  }
}

function cardOperation(id, type, work, failure) {
  if (transfers.backupBusy || cardActions.has(id)) return;
  const operation = { id, type, busy: false };
  cardActions.set(id, operation);
  if (type === 'add') cardAdds.push(operation);
  viewer.showAction();
  // Show a spinner only for slow additions; removals and fast local saves finish without one.
  const busyTimer = type === 'add' ? setTimeout(() => {
    if (cardActions.get(id) !== operation) return;
    operation.busy = true;
    if (viewer.currentId === id) viewer.showAction();
  }, ADD_BUSY_DELAY) : 0;
  operation.promise = Promise.resolve().then(() => work(operation)).catch(() => toast(failure, { tone: 'error' })).finally(() => {
    clearTimeout(busyTimer);
    cardActions.delete(id);
    if (![...cardActions.values()].some(action => action.type === 'add')) cardAdds.length = 0;
    viewer.showAction();
  });
  return operation.promise;
}

async function finishCardActions() {
  await Promise.all([...cardActions.values()].map(action => action.promise));
  await queue;
}

function getDetail(card, strict = collection.sharedIds === null) {
  // Reuse fresh cached checks in both views; non-strict views also fall back to stale or caller metadata on failure.
  return ChaseSharedCache.detail(card, { strict });
}

// Cross-tab synchronization

function flushChannel() {
  if (!channel || !broadcastPending) return;
  clearTimeout(broadcastTimer);
  broadcastTimer = 0;
  broadcastPending = false;
  channel.postMessage('changed');
}

function notifyChannel(restored = false) {
  if (!channel) return;
  if (restored) {
    clearTimeout(broadcastTimer);
    broadcastTimer = 0;
    broadcastPending = false;
    channel.postMessage('restored');
    return;
  }
  if (!broadcastTimer) {
    channel.postMessage('changed');
    broadcastTimer = setTimeout(() => {
      broadcastTimer = 0;
      if (broadcastPending) {
        broadcastPending = false;
        channel.postMessage('changed');
      }
    }, 100);
  } else {
    broadcastPending = true;
  }
}

function changed(result, restored = false, readyImages, pinId = null) {
  if (restored) {
    restoreRevision++;
    clearUndoForRestore();
  }
  if (result.items) collection.acceptSavedItems(result.items, restored, readyImages, pinId);
  else if (result.item) collection.patchSavedItem(result.item, readyImages);
  else {
    revokeReadyImages(readyImages);
    collection.refresh();
    return;
  }
  notifyChannel(restored);
}

// Sprite prefetch and Pokémon catalog sync

function postSpriteMessage(message) {
  navigator.serviceWorker?.ready.then(({ active }) => active?.postMessage(message)).catch(() => {});
}

function pauseSprites() {
  postSpriteMessage({ type: 'pause-sprites' });
}

function canPrefetchPokemon() {
  return !document.hidden && navigator.onLine !== false &&
    navigator.connection?.saveData !== true && collection.collectionLoaded &&
    collection.savedItems.length > 0 && collection.sharedIds === null &&
    !transfers.hydratingAny && !transfers.refreshing && !transfers.backupBusy;
}

function cacheSprites() {
  if (!canPrefetchPokemon()) return;
  const ids = ChasePokemon.ids;
  if (ids.length) postSpriteMessage({ type: 'cache-sprites', ids });
}

function syncPokemonCatalog() {
  if (!canPrefetchPokemon()) return;
  cacheSprites();
  ChasePokemon.refresh().then(updated => {
    if (!updated) return;
    viewer.refreshPokemonInfo();
    explorer.refreshCatalog();
    suggestions.refreshCatalog();
    cacheSprites();
  }).catch(() => {});
}

// Resume viewport lock

function releaseResumeViewport(refit = true) {
  if (!resumeViewport) return;
  clearTimeout(resumeViewport.timer);
  resumeViewport = null;
  document.body.classList.remove('resume-viewport-locked');
  document.body.style.removeProperty('--resume-viewport-height');
  if (refit) viewer.resize();
}

function holdResumeViewport() {
  if (document.body.classList.contains('note-viewport-locked')) return;
  if (resumeViewport) {
    clearTimeout(resumeViewport.timer);
    resumeViewport.timer = 0;
    return;
  }
  const height = ($('viewer').hidden ? $('main') : $('viewer')).getBoundingClientRect().height || innerHeight;
  if (!height) return;
  resumeViewport = { width: innerWidth, height, dipped: false, timer: 0 };
  document.body.classList.add('resume-viewport-locked');
  document.body.style.setProperty('--resume-viewport-height', `${height}px`);
}

function scheduleResumeViewportRelease() {
  if (!resumeViewport || document.hidden) return;
  if (innerWidth !== resumeViewport.width || innerHeight > resumeViewport.height + 1) {
    releaseResumeViewport();
    return;
  }
  clearTimeout(resumeViewport.timer);
  resumeViewport.timer = setTimeout(() => releaseResumeViewport(), 400);
}

function handleResumeResize() {
  if (!resumeViewport) return;
  if (innerWidth !== resumeViewport.width) {
    releaseResumeViewport(false);
    return;
  }
  if (document.hidden) return;
  if (innerHeight < resumeViewport.height - 1) resumeViewport.dipped = true;
  else if (resumeViewport.dipped || innerHeight > resumeViewport.height + 1) releaseResumeViewport(false);
}

// Controller wiring

const app = {
  $,
  createIcon,
  createSprite,
  retrySprites,
  focusElement,
  reconcileKeyedChildren,
  revokeReadyImages,
  hasTouchPointer,
  prefersReducedMotion,
  isComposing,
  updateCopyrightYear,
  ready() { window.ChaseStartup?.complete(); },
  get collection() { return collection; },
  get navigation() { return navigation; },
  get explorer() { return explorer; },
  get reorder() { return reorder; },
  get viewer() { return viewer; },
  get transfers() { return transfers; },
  get suggestions() { return suggestions; },
  toast,
  clearBoundaryToast,
  showJob,
  clearJob,
  run,
  prepareCard,
  clearUndo,
  clearUndoForRestore,
  changed,
  getDetail,
  animationTiming,
  get cardActions() { return cardActions; },
  get cardAdds() { return cardAdds; },
  get restoreRevision() { return restoreRevision; },
  get deletion() { return deletion; },
  rememberUndo,
  pauseToast,
  cardOperation,
  finishCardActions,
  get resumeViewportHeld() { return !!resumeViewport; },
  releaseResumeViewport,
  pauseSprites,
  syncPokemonCatalog
};

const navigation = createNavigation(app);
const collection = createCollection(app);
const explorer = createExplorer(app);
const reorder = createReorder(app);
const viewer = createViewer(app);
const transfers = createTransfers(app);
const suggestions = createSuggestions(app);

// Global events, service worker, and startup

function markPointerFocus() {
  document.body.classList.add('is-pointer-focus');
}

function syncKeyboardFocus(event) {
  if (event.ctrlKey || event.metaKey || isComposing(event)) return;
  if (event.key === 'Tab') {
    document.body.classList.remove('is-pointer-focus');
    return;
  }
  if (event.altKey) return;
  const editable = !!event.target?.closest?.('input, textarea, select') || !!event.target?.isContentEditable;
  if (!editable && (KEYBOARD_FOCUS_KEYS.has(event.key) || event.key.toLowerCase() === 'i')) {
    document.body.classList.remove('is-pointer-focus');
  }
}

function handleKeydown(event) {
  // Modal dialogs own Escape and keyboard focus through their native events.
  if (document.querySelector('dialog[open]')) return;
  if (event.key === 'Escape' && reorder.dragging) { reorder.cancel(); return; }
  if (viewer.currentId) { viewer.handleKeydown(event); return; }
  if (isComposing(event)) return;
  if (event.key === 'Escape' && suggestions.isOpen) {
    event.preventDefault();
    if (!event.repeat) suggestions.close(true);
    return;
  }
  if (event.key === 'Escape' && !event.repeat &&
      (collection.searchQuery || (event.target === $('search') && $('search').value))) {
    event.preventDefault();
    $('search').value = '';
    collection.changeSearch();
    return;
  }
  if (event.key === 'Escape' && !event.repeat && event.target === $('search')) {
    event.preventDefault();
    $('search').blur();
    return;
  }
  if (event.key.toLowerCase() === 'f' && !event.defaultPrevented && !event.repeat &&
      !event.ctrlKey && !event.metaKey && !event.altKey &&
      !reorder.dragging && !transfers.backupBusy && !navigation.isNavigating() &&
      !$('search-header').hidden &&
      !document.documentElement.classList.contains('startup-shared') &&
      !document.documentElement.classList.contains('startup-failed') &&
      !event.target.closest?.('input, textarea, select') && !event.target.isContentEditable) {
    event.preventDefault();
    $('search').focus({ preventScroll: true });
  }
}

function handleResize() {
  handleResumeResize();
  reorder.cancel();
  viewer.resize();
}

function handleVisibilityChange() {
  if (document.hidden) {
    reorder.cancel();
    holdResumeViewport();
  } else {
    scheduleResumeViewportRelease();
    collection.refresh();
    syncPokemonCatalog();
  }
}

function handleWindowFocus() {
  collection.refresh();
  const item = collection.itemById(viewer.currentId);
  if (item) viewer.updateViewerCard(item);
}

function handleOnline() {
  collection.refresh();
  viewer.refreshPokemonInfo();
  suggestions.onOnline();
  if (collection.sharedIds !== null) collection.loadSharedCards();
  if (viewer.currentId) viewer.showCurrent();
  transfers.hydrateIncompleteCards();
  syncPokemonCatalog();
}

function handleOffline() {
  const item = collection.itemById(viewer.currentId);
  if (item) viewer.showPrices(item.card);
  pauseSprites();
}

function handlePageShow(event) {
  scheduleResumeViewportRelease();
  if (event.persisted) {
    collection.refresh();
    syncPokemonCatalog();
  }
}

// Mark JavaScript enabled here as a safeguard if startup.js did not run first.
document.documentElement.classList.add('js');
$('app-version').textContent = `v${globalThis.CHASE_VERSION}`;
updateCopyrightYear();

reducedMotionMedia.addEventListener('change', () => {
  if (!reducedMotionMedia.matches) return;
  $('toast').getAnimations().forEach(animation => animation.cancel());
  viewer.cancelAnimations();
  reorder.cancelAnimations();
});
document.addEventListener('pointerdown', markPointerFocus, { capture: true, passive: true });
document.addEventListener('touchstart', markPointerFocus, { capture: true, passive: true });
document.addEventListener('keydown', syncKeyboardFocus, true);
document.addEventListener('keydown', handleKeydown);
if (channel) {
  channel.onmessage = ({ data }) => {
    if (data === 'restored') {
      restoreRevision++;
      clearUndoForRestore();
    }
    if (data === 'changed' || data === 'restored') collection.refresh(data === 'restored');
  };
}
window.addEventListener('resize', handleResize);
document.addEventListener('visibilitychange', handleVisibilityChange);
window.addEventListener('focus', handleWindowFocus);
window.addEventListener('online', handleOnline);
window.addEventListener('offline', handleOffline);
window.addEventListener('pageshow', handlePageShow);
window.addEventListener('pagehide', flushChannel);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', ({ data }) => {
    if (data?.type !== 'sprites-cached' || !data.complete) return;
    viewer.refreshPokemonInfo();
    explorer.retrySprites();
    suggestions.retrySprites();
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then(registration => registration.update())
    .catch(() => {
      if (!navigator.serviceWorker.controller) toast('Offline access unavailable.', { tone: 'error' });
    });
}

collection.loadCollection();
