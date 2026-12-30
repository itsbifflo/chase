import { ENGAGEMENT_EVENTS, trackEngagementEvent } from './analytics.js';
import { ChaseCards, sameValue } from './cards.js';
import { ChaseDB } from './db.js';
import { createNoteEditor } from './note-editor.js';
import { ChasePokemon } from './pokemon.js';
import { ChaseSharedCache } from './share.js';

// Fullscreen card viewer, pricing, actions, sheets, and pointer or keyboard input.
const CARD_WIDTH = 600;
const CARD_HEIGHT = 825;
const VIEWER_SHEET_BACKGROUND_IDS = [
  'viewer-content',
  'viewer-close',
  'viewer-previous',
  'viewer-next',
  'card-action',
  'star-card',
  'card-note-toggle',
  'card-info-toggle',
  'viewer-prices',
  'feedback'
];

export function createViewer(app) {
  const $ = app.$;

  // DOM references, media queries, and state

  const viewer = $('viewer');
  const viewerContent = $('viewer-content');
  const viewerImage = $('viewer-image');
  const viewerBackdropLayers = [...$('viewer-backdrop').children];
  const viewerInsetMedia = matchMedia('(hover: hover) and (pointer: fine)');
  const viewerTiltMedia = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');

  let currentId = null;
  let viewerSession = 0;
  let viewerNavigation = 0;
  let renderedViewer = null;
  let viewerBackdropId = null;
  let viewerBackdropIndex = 0;
  let viewerTiltFrame = 0;
  let viewerTiltPoint = null;
  let swipe = null;
  let controlTap = null;
  let viewerTransition = 0;
  const outgoingImages = new Set();
  let viewerLoad = null;
  let viewerDetailTimer;
  let viewerSheetTap;
  const failedPokemonSprites = new Set();

  const notes = createNoteEditor(app, {
    get currentId() { return currentId; },
    fitImage: fitViewerImage,
    close: () => closeViewerSheet(),
    setVisible: setViewerSheetVisible,
    pointerMoved: () => !!viewerSheetTap?.pointerMoved()
  });

  // Marketplace prices and external links

  function setExternalLink(link, href) {
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }

  function fitPrices() {
    if (viewer.hidden) return;
    for (const element of $('viewer-prices').children) {
      const text = element.firstElementChild;
      element.style.removeProperty('--price-font-size');
      text.style.removeProperty('--price-text-scale');
      const style = getComputedStyle(element);
      const available = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const width = text.getBoundingClientRect().width;
      if (width > available && available > 0) {
        const size = Math.max(2, Math.floor(parseFloat(style.fontSize) * available / width / 2) * 2);
        element.style.setProperty('--price-font-size', `${size}px`);
        // A browser minimum font size can stop large amounts from shrinking far
        // enough; scale the span to keep the complete value visible.
        const fittedWidth = text.getBoundingClientRect().width;
        if (fittedWidth > available) text.style.setProperty('--price-text-scale', available / fittedWidth);
      }
    }
  }

  function showPrices(card, loading = false) {
    const links = ChaseCards.marketplaceLinks(card);
    const pending = loading && card.tcgplayerPrice == null && card.cardmarketPrice == null;
    for (const [id, price, symbol, label, href] of [
      ['tcgplayer-price', card.tcgplayerPrice, '$', 'TCGplayer market price', links.tcgplayer],
      ['cardmarket-price', card.cardmarketPrice, '€', 'Cardmarket 30-day average price', links.cardmarket]
    ]) {
      const element = $(id);
      const hasAmount = typeof price?.amount === 'number' && Number.isFinite(price.amount) && price.amount >= 0;
      const text = hasAmount
        ? `${symbol}${price.amount < 1 ? price.amount.toFixed(2) : Math.round(price.amount)}`
        : pending ? symbol : 'N/A';
      element.firstElementChild.textContent = text;
      element.setAttribute('aria-label', `${label}: ${hasAmount ? text : pending ? 'loading' : 'unavailable'}`);
      element.setAttribute('aria-busy', String(pending));
      setExternalLink(element, href);
    }
    fitPrices();
  }

  // Card actions and metadata refresh

  function showAction() {
    const saved = app.collection.savedItem(currentId);
    const action = app.cardActions.get(currentId);
    const actionBusy = action?.busy === true;
    const button = $('card-action');
    button.querySelector('.icon').textContent = actionBusy ? 'progress_activity' : saved ? 'delete' : 'add';
    $('card-action-label').hidden = !!saved;
    button.setAttribute('aria-label', saved ? 'Remove card' : 'Add card');
    button.setAttribute('aria-keyshortcuts', saved ? 'R' : 'A');
    button.classList.toggle('is-busy', actionBusy);
    button.disabled = !!action || app.transfers.backupBusy;
    const star = $('star-card');
    star.hidden = !saved;
    star.disabled = button.disabled;
    const starred = saved?.starred === true;
    star.setAttribute('aria-label', starred ? 'Unstar card' : 'Star card');
    star.setAttribute('aria-pressed', String(starred));
    notes.updateControls();
  }

  function setViewerCardLabel(card) {
    const label = card.name ? `${card.name} ${card.localId || ''}`.trim() : card.id;
    viewerImage.alt = label;
    $('viewer-name').textContent = label;
  }

  async function updateViewerCard(item) {
    showAction();
    showPrices(item.card, navigator.onLine !== false);
    if (navigator.onLine === false || app.transfers.hydrating(item.id)) return;
    const generation = app.collection.savedGeneration;
    const original = app.collection.savedItem(item.id);
    try {
      const card = await app.getDetail(item.card, true);
      // Ignore details requested before a collection restore.
      if (generation !== app.collection.savedGeneration) return;
      const saved = app.collection.savedItem(item.id);
      if (original && (!saved || saved.createdAt !== original.createdAt)) return;
      if (currentId === item.id) showPrices(card);
      const needsSave = saved && !sameValue(saved.card, card);
      if (item !== saved) item.card = card;
      app.collection.updateCardMetadata(item.id, card);
      if (currentId === item.id) {
        setViewerCardLabel(card);
        showCardInfo(card);
      }
      if (needsSave) {
        app.run(async () => app.changed(await ChaseDB.updateCard(card, saved.createdAt)));
      }
      if (saved && !saved.hasImage && !app.transfers.hydrating(saved.id)) app.collection.queueArtwork(saved);
    } catch {
      if (generation === app.collection.savedGeneration && currentId === item.id) showPrices(item.card);
    }
  }

  function restoreViewerActionFocus(origin, expectedId, expectedSession) {
    if (!origin || viewer.hidden || !$('viewer-sheet-layer').hidden ||
        viewerSession !== expectedSession || currentId !== expectedId) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement) return;
    const target = !origin.hidden && !origin.disabled && !origin.inert ? origin
      : !$('card-action').hidden && !$('card-action').disabled && !$('card-action').inert ? $('card-action')
      : $('viewer-close');
    if (!target.hidden && !target.disabled && !target.inert) app.focusElement(target);
  }

  // Tilt, zoom, backdrop, and sizing

  function resetViewerTilt() {
    cancelAnimationFrame(viewerTiltFrame);
    viewerTiltFrame = 0;
    viewerTiltPoint = null;
    viewerImage.style.removeProperty('--viewer-pointer-y');
    viewerImage.style.removeProperty('--viewer-pointer-x');
  }

  function viewerZoomed() {
    return (window.visualViewport?.scale || 1) > 1.01;
  }

  function updateViewerZoom() {
    const zoomed = viewerZoomed();
    viewer.classList.toggle('is-zoomed', zoomed);
    if (zoomed) swipe = null;
  }

  function updateViewerBackdrop(image) {
    // Keep the first decoded artwork glow for this card across updates until navigation or dismissal.
    if (currentId && currentId === viewerBackdropId) return;
    viewerBackdropId = image ? currentId : null;
    if (image) {
      const layer = viewerBackdropLayers[viewerBackdropIndex ^= 1];
      const context = layer.getContext('2d');
      // Reuse decoded artwork at tiny resolution with no extra downloads or
      // pixel reads, cropping out the card border from the ambient color.
      context.clearRect(0, 0, layer.width, layer.height);
      context.drawImage(image, image.naturalWidth * 0.1, image.naturalHeight * 0.12,
        image.naturalWidth * 0.8, image.naturalHeight * 0.76, 0, 0, layer.width, layer.height);
      layer.classList.add('is-visible');
    }
    viewerBackdropLayers.forEach((layer, index) => {
      if (!image || index !== viewerBackdropIndex) layer.classList.remove('is-visible');
    });
  }

  function fitViewerImage(image = viewerImage) {
    // Size the container to the artwork aspect ratio so rounding follows letterboxed images.
    const width = image?.naturalWidth || CARD_WIDTH;
    const height = image?.naturalHeight || CARD_HEIGHT;
    const style = getComputedStyle(viewer);
    const availableWidth = Math.max(1, viewer.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    const availableHeight = Math.max(1, viewer.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
    const scale = Math.min(availableWidth / width, availableHeight / height);
    viewerContent.style.setProperty('--viewer-width', `${width * scale}px`);
    viewerContent.style.setProperty('--viewer-height', `${height * scale}px`);
  }

  // Transitions and artwork loading

  function clearViewerMask(layer) {
    layer.classList.remove('viewer-wiping', 'viewer-wipe-next', 'viewer-wipe-previous');
    layer.style.removeProperty('--viewer-mask-position');
    delete layer.dataset.wipeEnd;
  }

  function clearViewerAnimation() {
    viewerContent.getAnimations().filter(animation => !(animation instanceof CSSAnimation)).forEach(animation => animation.cancel());
    clearViewerMask(viewerContent);
    for (const layer of outgoingImages) {
      layer.getAnimations().forEach(animation => animation.cancel());
      layer.remove();
    }
    outgoingImages.clear();
  }

  function cancelViewerTransition(keepImages = false) {
    resetViewerTilt();
    viewerTransition++;
    clearTimeout(viewerDetailTimer);
    viewerLoad?.removeAttribute('src');
    viewerLoad = null;
    viewerContent.classList.remove('is-loading');
    let remaining = 0;
    if (keepImages) {
      // Freeze the current reveal for its outgoing copy while older reveals
      // finish underneath to preserve the visible blend during rapid navigation.
      const animations = viewerContent.getAnimations().filter(animation => !(animation instanceof CSSAnimation));
      const animation = animations[0];
      remaining = Math.max(0, Number(animation?.effect.getTiming().duration || 0) - Number(animation?.currentTime || 0));
      const position = getComputedStyle(viewerContent).maskPosition;
      animations.forEach(item => item.cancel());
      viewerContent.style.setProperty('--viewer-mask-position', position);
    } else clearViewerAnimation();
    return remaining;
  }

  function markViewerImageUnavailable() {
    viewerLoad?.removeAttribute('src');
    viewerLoad = null;
    viewerContent.classList.remove('is-loading');
    viewerContent.dataset.loading = 'false';
    if (viewerImage.classList.contains('is-pending')) $('viewer-status').textContent = 'Image unavailable';
  }

  async function loadViewerImage(item, transition) {
    let source = '';
    const hydrating = !item.hasImage && (app.transfers.hydrating(item.id) || app.transfers.restoring);
    try {
      source = hydrating ? ChaseCards.imageURL(item.card, 'low') : await app.collection.imageURL(item);
    } catch {}
    const load = async url => {
      if (!url || transition !== viewerTransition) return false;
      // Reuse the already-decoded viewer image when the resolved source URL is unchanged.
      const ready = viewerImage.dataset.id === item.id && viewerImage.getAttribute('src') === url &&
        viewerImage.complete && viewerImage.naturalWidth && !viewerImage.classList.contains('is-pending');
      const image = ready ? viewerImage : (viewerLoad = new Image());
      if (!ready) {
        image.decoding = 'async';
        image.fetchPriority = 'high';
        image.src = url;
        try { await app.collection.decodeImage(image); } catch { return false; }
      }
      if (transition !== viewerTransition) return false;
      viewerLoad = null;
      if (viewerImage.getAttribute('src') !== url) viewerImage.src = url;
      viewerImage.classList.remove('is-pending');
      $('viewer-placeholder').hidden = true;
      viewerContent.classList.remove('is-loading');
      viewerContent.dataset.loading = 'false';
      fitViewerImage(image);
      updateViewerBackdrop(image);
      return true;
    };
    if (await load(source) || transition !== viewerTransition) return;
    if (hydrating) { markViewerImageUnavailable(); return; }
    try {
      const card = navigator.onLine === false ? item.card : await app.getDetail(item.card);
      if (transition !== viewerTransition) return;
      const fallback = ChaseCards.fallbackURL(card);
      if (fallback !== source && await load(fallback)) return;
    } catch { /* Keep the usable thumbnail when full artwork cannot be fetched. */ }
    if (transition !== viewerTransition) return;
    markViewerImageUnavailable();
  }

  function spawnOutgoingWipeLayer(wasLoading, wipeTiming, remaining) {
    const revealEnd = viewerContent.dataset.wipeEnd;
    const revealPosition = parseFloat(viewerContent.style.getPropertyValue('--viewer-mask-position'));
    const wasVisible = !revealEnd || (parseFloat(revealEnd) > 0 ? revealPosition > 0.01 : revealPosition < 99.99);
    if (!wasVisible) return;
    const outgoingImage = viewerContent.cloneNode(true);
    outgoingImage.removeAttribute('id');
    outgoingImage.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
    outgoingImage.classList.add('viewer-outgoing');
    outgoingImage.classList.toggle('is-loading', wasLoading);
    outgoingImage.setAttribute('aria-hidden', 'true');
    outgoingImage.inert = true;
    viewer.insertBefore(outgoingImage, viewerContent);
    outgoingImages.add(outgoingImage);
    if (!outgoingImage.dataset.wipeEnd) return;
    const animation = outgoingImage.animate([
      { maskPosition: outgoingImage.style.getPropertyValue('--viewer-mask-position') },
      { maskPosition: outgoingImage.dataset.wipeEnd }
    ], { ...wipeTiming, duration: remaining, fill: 'both' });
    animation.finished.then(() => {
      if (!outgoingImages.has(outgoingImage)) return;
      // Discard older layers once a completed reveal forms an opaque background.
      for (const layer of outgoingImages) {
        if (layer === outgoingImage) break;
        layer.getAnimations().forEach(item => item.cancel());
        layer.remove();
        outgoingImages.delete(layer);
      }
      animation.cancel();
      clearViewerMask(outgoingImage);
    }).catch(() => {});
  }

  function applyInitialViewerImage(item) {
    // Prefer an already-ready viewer image or the grid's decoded thumbnail while full artwork loads.
    const tile = app.collection.tileFor(item.id);
    // Keep the underlying grid scrolled to the viewed card for Close or Back.
    tile?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const thumbnail = tile?.querySelector('img');
    const ready = image => image && !image.hidden && image.complete && image.naturalWidth;
    const initialImage = viewerImage.dataset.id === item.id && ready(viewerImage) && !viewerImage.classList.contains('is-pending')
      ? viewerImage : ready(thumbnail) ? thumbnail : null;
    const initialSource = initialImage?.getAttribute('src');
    viewerImage.dataset.id = item.id;
    setViewerCardLabel(item.card);
    $('viewer-status').textContent = 'Loading image…';
    $('viewer-placeholder').hidden = !!initialImage;
    viewerContent.dataset.loading = 'true';
    viewerContent.classList.toggle('is-loading', !initialImage);
    viewerImage.classList.toggle('is-pending', !initialImage);
    if (initialSource) {
      if (viewerImage.getAttribute('src') !== initialSource) viewerImage.src = initialSource;
    } else viewerImage.removeAttribute('src');
    fitViewerImage(initialImage);
    updateViewerBackdrop(initialImage);
  }

  function startIncomingWipe(direction, wipeTiming, transition) {
    // Wipe across stationary artwork without gating navigation on downloads or
    // prices; the outgoing copy keeps its reveal while the incoming wipe follows direction.
    clearViewerMask(viewerContent);
    const start = direction > 0 ? '0% 0%' : '100% 0%';
    const end = direction > 0 ? '100% 0%' : '0% 0%';
    viewerContent.classList.add('viewer-wiping', direction > 0 ? 'viewer-wipe-next' : 'viewer-wipe-previous');
    viewerContent.style.setProperty('--viewer-mask-position', start);
    viewerContent.dataset.wipeEnd = end;
    const incoming = viewerContent.animate([{ maskPosition: start }, { maskPosition: end }], { ...wipeTiming, fill: 'both' });
    incoming.finished.then(() => {
      if (transition === viewerTransition) clearViewerAnimation();
    }).catch(() => {});
  }

  // Viewer lifecycle and navigation

  function updateViewerNavigation(index, count) {
    const previous = $('viewer-previous');
    const next = $('viewer-next');
    const active = document.activeElement;
    previous.hidden = next.hidden = count < 2;
    previous.disabled = index === 0;
    next.disabled = index === count - 1;
    if ((active === previous || active === next) && (active.hidden || active.disabled)) {
      const sibling = active === next ? previous : next;
      const target = !sibling.hidden && !sibling.disabled ? sibling : $('viewer-close');
      if (!target.hidden && !target.disabled && !target.inert) app.focusElement(target);
    }
  }

  function setViewerBoundary(direction = 0) {
    if (direction) { app.toast(direction < 0 ? 'No previous card.' : 'No next card.', { boundary: true }); return; }
    app.clearBoundaryToast();
  }

  function showCurrent(direction = 0) {
    const index = app.collection.items.findIndex(item => item.id === currentId);
    const item = app.collection.items[index];
    if (!item) return;
    renderedViewer = { id: item.id, createdAt: item.createdAt, card: item.card, hasImage: item.hasImage === true };
    setViewerBoundary();
    const wipeTiming = direction ? app.animationTiming(viewerContent, '--duration-fast') : null;
    const animateWipe = !!direction && wipeTiming.duration > 0;
    const wasLoading = viewerContent.classList.contains('is-loading');
    const remaining = cancelViewerTransition(animateWipe);
    const transition = viewerTransition;
    showAction();
    showPrices(item.card, navigator.onLine !== false);
    showCardInfo(item.card);
    // Delay metadata refreshes so briefly passing a card does not queue requests.
    viewerDetailTimer = setTimeout(() => updateViewerCard(item), 180);
    updateViewerNavigation(index, app.collection.items.length);
    if (animateWipe) spawnOutgoingWipeLayer(wasLoading, wipeTiming, remaining);
    applyInitialViewerImage(item);
    if (history.state?.chaseViewer && history.state.chaseViewer !== currentId) {
      history.replaceState({ ...history.state, chaseViewer: currentId }, '');
    }
    if (animateWipe) startIncomingWipe(direction, wipeTiming, transition);
    loadViewerImage(item, transition);
  }

  function openViewer(id, pushEntry = true) {
    if (app.navigation.isNavigating() || !app.collection.items.some(item => item.id === id)) return;
    app.reorder.cancel();
    app.collection.discardSearchDraft();
    app.transfers.setMenuOpen(false);
    app.collection.setListsOpen(false);
    // Keep one history entry for the viewer regardless of card-to-card navigation.
    if (!currentId) { viewerSession++; viewerNavigation++; }
    if (!currentId && pushEntry) app.navigation.pushViewer(id);
    currentId = id;
    viewer.hidden = false;
    showCurrent();
    document.body.classList.add('is-viewing');
    $('main').inert = true;
    setViewerSheetVisible(viewerSheetOpen());
    if (!viewerSheetOpen()) app.focusElement($('viewer-close'));
  }

  function restoreTileFocus(id, fallbackIndex = -1) {
    const tiles = app.collection.grid.children;
    const tile = app.collection.tileFor(id) ||
      (fallbackIndex >= 0 && tiles.length ? tiles[Math.min(fallbackIndex, tiles.length - 1)] : null);
    app.focusElement(tile);
  }

  function dismissViewer() {
    setViewerBoundary();
    setViewerSheetVisible(false);
    cancelViewerTransition();
    if (currentId) { viewerSession++; viewerNavigation++; }
    currentId = null;
    renderedViewer = null;
    swipe = null;
    if (controlTap && controlTap.control !== $('undo')) controlTap.rejected = true;
    viewer.hidden = true;
    viewerImage.removeAttribute('src');
    updateViewerBackdrop(null);
    document.body.classList.remove('is-viewing');
    $('main').inert = false;
  }

  function closeViewer() {
    if (!currentId || app.navigation.isPending('viewer-sheet')) return;
    const steps = viewerSheetOpen() ? -2 : -1;
    const id = currentId;
    const index = app.collection.items.findIndex(item => item.id === id);
    dismissViewer();
    app.collection.syncFilteredView();
    restoreTileFocus(id, index);
    if (history.state?.chaseViewer && !app.navigation.isNavigating()) {
      app.navigation.go('viewer', steps);
    }
  }

  function navigate(direction) {
    if (!currentId || !$('viewer-sheet-layer').hidden || app.navigation.isPending('viewer-sheet')) return;
    const index = app.collection.items.findIndex(item => item.id === currentId);
    const destination = app.collection.items[index + direction];
    if (index < 0) return;
    if (!destination) { setViewerBoundary(direction); return; }
    currentId = destination.id;
    viewerNavigation++;
    showCurrent(direction);
    app.collection.syncFilteredView();
  }

  function reconcile(oldIndex) {
    if (!currentId) return;
    const items = app.collection.items;
    if (!items.length) { closeViewer(); return; }
    let index = items.findIndex(item => item.id === currentId);
    if (index < 0) {
      index = Math.min(Math.max(0, oldIndex), items.length - 1);
      currentId = items[index].id;
      viewerNavigation++;
    }
    const item = items[index];
    const same = renderedViewer && renderedViewer.id === item.id &&
      renderedViewer.createdAt === item.createdAt &&
      renderedViewer.hasImage === (item.hasImage === true) &&
      sameValue(renderedViewer.card, item.card);
    if (same) {
      closeStaleNote();
      showAction();
      updateViewerNavigation(index, items.length);
      return;
    }
    showCurrent();
  }

  function resize() {
    const resumeHeld = app.resumeViewportHeld;
    const held = notes.viewportHeld || resumeHeld;
    if (!resumeHeld) notes.fit();
    if (currentId && !held) fitViewerImage();
    fitPrices();
  }

  // Card Info and viewer sheets

  function closeStaleNote() {
    const saved = notes.currentItem();
    if (notes.editor && (notes.editor.id !== currentId || !saved || saved.createdAt !== notes.editor.createdAt)) closeViewerSheet(true);
  }

  function showCardInfo(card) {
    closeStaleNote();
    const setId = card.setId || card.id.slice(0, card.id.lastIndexOf('-'));
    const galleryPrefix = /^(TG|GG)/.exec(card.localId || '')?.[1] || '';
    const digits = (card.localId || '').slice(galleryPrefix.length);
    const denominator = card.setOfficialCount && !/\bpromos?\b/i.test(card.setName || '')
      ? galleryPrefix + String(card.setOfficialCount).padStart(/^0\d+$/.test(digits) || galleryPrefix ? digits.length : 1, '0') : '';
    $('card-info-name').textContent = card.name || 'Card unavailable';
    const cardNumber = card.localId ? `${card.localId}${denominator ? '/' + denominator : ''}` : '';
    $('card-info-number').textContent = [cardNumber, card.rarity].filter(Boolean).join('\u00a0\u00a0|\u00a0\u00a0');
    const pokemon = ChasePokemon.species(card);
    const sprite = $('card-info-sprite');
    const showPokemon = !!pokemon && !failedPokemonSprites.has(pokemon.sprite);
    sprite.hidden = !showPokemon;
    $('view-pokemon').hidden = !showPokemon;
    $('view-pokemon').dataset.query = pokemon?.query || '';
    $('view-pokemon').setAttribute('aria-label', pokemon ? `View ${pokemon.name} cards` : 'View Pokémon cards');
    if (showPokemon && !$('viewer-sheet-layer').hidden && !$('card-info-sheet').hidden && sprite.getAttribute('src') !== pokemon.sprite) {
      sprite.classList.add('is-pending');
      sprite.src = pokemon.sprite;
    } else if (!showPokemon) sprite.removeAttribute('src');
    $('card-info-set').textContent = card.setName || setId || 'Unknown';
    $('card-info-artist').textContent = card.artist || '';
    $('view-set').hidden = !setId;
    $('view-set').dataset.query = setId ? `set:${JSON.stringify(card.setName || setId)}` : '';
    $('view-artist').hidden = !card.artist;
    $('view-artist').dataset.query = card.artist ? `artist:${JSON.stringify(card.artist)}` : '';
    setExternalLink($('view-pricecharting'), ChaseCards.marketplaceLinks(card).pricecharting);
    notes.updateControls();
  }

  function viewerSheetOpen(state = history.state) {
    return state?.chaseInfo === true || state?.chaseNote === true;
  }

  function restoreViewerSheetFocus(wasNote = false) {
    if (viewer.hidden || !$('viewer-sheet-layer').hidden) return;
    const noteToggle = $('card-note-toggle');
    const infoToggle = $('card-info-toggle');
    const button = wasNote && !noteToggle.hidden && !noteToggle.disabled
      ? noteToggle
      : !infoToggle.hidden && !infoToggle.disabled ? infoToggle : $('viewer-close');
    if (!button.hidden && !button.disabled && !button.inert) app.focusElement(button);
  }

  function setViewerSheetVisible(open) {
    const isNote = open && history.state?.chaseNote === true;
    if (isNote && !notes.prepare()) {
      setViewerSheetVisible(false);
      restoreViewerSheetFocus(false);
      app.navigation.go('viewer-sheet');
      return;
    }
    if (open) { resetViewerTilt(); setViewerBoundary(); }
    if (!open) notes.reset();
    $('viewer-sheet-layer').hidden = !open;
    $('card-info-sheet').hidden = !open || isNote;
    $('card-note-sheet').hidden = !isNote;
    $('card-info-toggle').setAttribute('aria-expanded', String(open && !isNote));
    $('card-note-toggle').setAttribute('aria-expanded', String(open && isNote));
    if (isNote) notes.holdViewport();
    if (!open) notes.fit();
    for (const id of VIEWER_SHEET_BACKGROUND_IDS) $(id).inert = open;
    swipe = null;
    viewerSheetTap?.reset();
    if (open) {
      const item = app.collection.itemById(currentId);
      if (item) showCardInfo(item.card);
      notes.fit();
      const body = (isNote ? $('card-note-sheet') : $('card-info-sheet')).querySelector('.sheet-body');
      if (body) body.scrollTop = 0;
      if (isNote) $('card-note').focus({ preventScroll: true });
      else app.focusElement($('card-info-close'));
    }
  }

  function closeViewerSheet(force = false) {
    if ($('viewer-sheet-layer').hidden || (!force && notes.editor?.saving) || app.navigation.isPending('viewer-sheet')) return;
    const wasNote = !$('card-note-sheet').hidden;
    setViewerSheetVisible(false);
    restoreViewerSheetFocus(wasNote);
    if (viewerSheetOpen()) {
      app.navigation.go('viewer-sheet');
    }
  }

  function discoverFromCard(query) {
    if (!query || app.navigation.isNavigating()) return;
    if (history.state?.chaseInfo) {
      // Keep Card Info covering the viewer until its history entry is removed
      // so the destination search replaces the viewer in the same frame.
      app.navigation.go('viewer-sheet', -1, { query, id: currentId });
    } else app.collection.startDiscovery(query);
  }

  function refreshPokemonInfo() {
    failedPokemonSprites.clear();
    const item = app.collection.itemById(currentId);
    if (item && !notes.editor && !$('viewer-sheet-layer').hidden) showCardInfo(item.card);
  }

  // Keyboard shortcuts

  const isEditableTarget = target => !!target.closest?.('input, textarea, select') || !!target.isContentEditable;

  function handleKeydown(event) {
    const composing = app.isComposing(event);
    if (!$('viewer-sheet-layer').hidden) {
      if (event.key === 'Escape' && !composing) {
        event.preventDefault();
        if (!event.repeat) closeViewerSheet();
      }
      if (event.key === 'Tab') {
        const controls = (notes.editor
          ? [$('card-note-close'), $('card-note'), ...$('card-note-tags').querySelectorAll('button'), $('card-note-save'), $('card-note-cancel')]
          : ['card-info-close', 'view-pokemon', 'view-set', 'view-artist', 'view-pricecharting'].map($)
        ).filter(control => !control.hidden && !control.disabled && !control.closest('[hidden], [inert]') &&
          (control.tagName !== 'A' || control.hasAttribute('href')));
        app.navigation.trapSheetFocus(event, controls);
      }
      return;
    }
    if (event.key === 'Escape' && !composing) {
      event.preventDefault();
      if (!event.repeat) closeViewer();
      return;
    }
    if (event.defaultPrevented || composing || event.ctrlKey || event.metaKey || event.altKey || isEditableTarget(event.target)) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); navigate(-1); return; }
    if (event.key === 'ArrowRight') { event.preventDefault(); navigate(1); return; }
    if (event.repeat || app.navigation.isNavigating()) return;
    const key = event.key.toLowerCase();
    const saved = !!app.collection.savedItem(currentId);
    const control = key === 's' ? $('star-card') : key === 'n' ? $('card-note-toggle')
      : key === 'i' ? $('card-info-toggle')
      : ((key === 'a' && !saved) || (key === 'r' && saved)) ? $('card-action') : null;
    if (control && !control.hidden && !control.disabled && !control.inert) {
      event.preventDefault();
      control.click();
    }
  }

  // Event bindings

  document.fonts.addEventListener('loadingdone', fitPrices);

  // Track the whole fullscreen area while tilting only the artwork so controls stay fixed.
  viewer.addEventListener('pointermove', event => {
    if (!viewerTiltMedia.matches || event.pointerType !== 'mouse' || event.buttons || viewer.hidden ||
        !$('viewer-sheet-layer').hidden || outgoingImages.size || viewerImage.classList.contains('is-pending')) {
      resetViewerTilt();
      return;
    }
    viewerTiltPoint = { x: event.clientX, y: event.clientY };
    if (viewerTiltFrame) return;
    viewerTiltFrame = requestAnimationFrame(() => {
      viewerTiltFrame = 0;
      const bounds = viewer.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const x = Math.max(-1, Math.min(1, (viewerTiltPoint.x - bounds.left) / bounds.width * 2 - 1));
      const y = Math.max(-1, Math.min(1, (viewerTiltPoint.y - bounds.top) / bounds.height * 2 - 1));
      viewerImage.style.setProperty('--viewer-pointer-y', -y);
      viewerImage.style.setProperty('--viewer-pointer-x', x);
    });
  });
  viewer.addEventListener('pointerleave', resetViewerTilt);
  viewerInsetMedia.addEventListener('change', () => {
    if (currentId) fitViewerImage();
  });
  viewerTiltMedia.addEventListener('change', resetViewerTilt);
  window.addEventListener('blur', resetViewerTilt);
  window.visualViewport?.addEventListener('resize', updateViewerZoom);
  updateViewerZoom();

  $('card-info-sprite').addEventListener('load', () => { $('card-info-sprite').classList.remove('is-pending'); });
  $('card-info-sprite').addEventListener('error', () => {
    const sprite = $('card-info-sprite');
    if (!sprite.hasAttribute('src')) return;
    failedPokemonSprites.add(sprite.getAttribute('src'));
    sprite.removeAttribute('src');
    sprite.hidden = true;
    $('view-pokemon').hidden = true;
  });
  $('card-info-toggle').addEventListener('click', () => {
    if (!currentId || app.navigation.isNavigating()) return;
    if (!$('viewer-sheet-layer').hidden) { closeViewerSheet(); return; }
    app.navigation.pushViewerSheet('info');
    setViewerSheetVisible(true);
  });
  $('card-info-close').addEventListener('click', () => closeViewerSheet());
  $('card-note-close').addEventListener('click', () => closeViewerSheet());
  const viewerSheetBackdrop = event => event.target === $('viewer-sheet-layer') || event.target === $('viewer-sheet-dismiss');
  viewerSheetTap = app.navigation.bindBackdropTap($('viewer-sheet-layer'), viewerSheetBackdrop, () => closeViewerSheet(), () => !notes.editor?.saving);
  for (const id of ['view-pokemon', 'view-set', 'view-artist']) $(id).addEventListener('click', () => discoverFromCard($(id).dataset.query));

  $('viewer-close').addEventListener('click', closeViewer);
  $('viewer-previous').addEventListener('click', () => navigate(-1));
  $('viewer-next').addEventListener('click', () => navigate(1));
  $('card-action').addEventListener('keydown', event => {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  });
  $('card-action').addEventListener('click', () => {
    const item = app.collection.itemById(currentId);
    if (!item || app.cardActions.has(item.id)) return;
    const returnFocus = document.activeElement === $('card-action') ? $('card-action') : null;
    const startedSession = viewerSession;
    let focusCardId = item.id;
    const remove = !!app.collection.savedItem(item.id);
    // Capture the source view before awaiting network details so navigation
    // during an addition cannot switch which artwork cache it uses.
    const shared = app.collection.sharedIds !== null;
    app.cardOperation(item.id, remove ? 'remove' : 'add', async operation => {
      if (remove) {
        const removeSession = viewerSession;
        await app.run(async () => {
          const result = await ChaseDB.remove(item.id);
          if (shared && result.value) ChaseSharedCache.rememberImage(item.card, result.value.item.blob);
          const wasOnCard = currentId === item.id && viewerSession === startedSession;
          app.changed(result);
          if (wasOnCard && viewerSession === startedSession) focusCardId = currentId;
          if (result.value) {
            app.rememberUndo({ ...result.value, viewerSession: currentId && viewerSession === removeSession ? removeSession : 0 });
            app.toast('Card removed.', { undo: true });
          }
        }, "Couldn't remove card.");
      } else {
        const restoreRevision = app.restoreRevision;
        const card = ChaseCards.valid(item.card) ? item.card : await app.getDetail(item.card);
        if (app.restoreRevision !== restoreRevision) return;
        await app.run(async () => {
          if (app.restoreRevision !== restoreRevision) return;
          // Insert ahead of later additions that are already saved so collection order follows tap order.
          const before = app.cardAdds.slice(app.cardAdds.indexOf(operation) + 1).map(action => action.id);
          const result = await ChaseDB.append(card, null, before);
          if (result.value) trackEngagementEvent(ENGAGEMENT_EVENTS.CARD_ADDED);
          app.changed(result);
          const saved = result.items.find(entry => entry.id === item.id);
          if (saved) app.collection.queueArtwork(saved, shared);
          navigator.storage?.persist?.().catch(() => {});
        });
      }
    }, remove ? "Couldn't remove card." : "Couldn't load card details. Check your internet connection.")
      ?.finally(() => restoreViewerActionFocus(returnFocus, focusCardId, startedSession));
  });
  $('star-card').addEventListener('click', () => {
    const id = currentId;
    if (app.cardActions.has(id) || !app.collection.savedItem(id)) return;
    const returnFocus = document.activeElement === $('star-card') ? $('star-card') : null;
    const startedSession = viewerSession;
    app.cardOperation(id, 'star', () => app.run(async () => {
      const result = await ChaseDB.toggleStar(id);
      const wasStarred = result.value?.starred;
      if (wasStarred === false) trackEngagementEvent(ENGAGEMENT_EVENTS.CARD_STARRED);
      app.changed(result);
    }), "Couldn't save changes.")
      ?.finally(() => restoreViewerActionFocus(returnFocus, id, startedSession));
  });
  $('undo').addEventListener('click', () => {
    const saved = app.deletion;
    if (!saved) return;
    const returnFocus = document.activeElement === $('undo') ? $('undo') : null;
    const startedId = currentId;
    const startedSession = viewerSession;
    const startedNavigation = viewerNavigation;
    app.pauseToast();
    $('undo').disabled = true;
    app.run(async () => {
      if (app.deletion !== saved) return;
      let result;
      try {
        result = await ChaseDB.undoRemove(saved);
      } catch {
        // Keep Undo available for retry when restoring fails.
        if (app.deletion === saved) {
          app.toast("Couldn't undo. Try again.", { undo: true, tone: 'error' });
        }
        return;
      }
      const restoredId = saved.item.id;
      const canJump = app.deletion === saved && result.value && startedId &&
        currentId === startedId && viewerSession === startedSession &&
        viewerNavigation === startedNavigation &&
        $('viewer-sheet-layer').hidden && !app.navigation.isPending('viewer-sheet');
      const pinRestored = canJump && saved.viewerSession === startedSession ? restoredId : null;
      app.changed(result, false, undefined, pinRestored);
      if (app.deletion === saved) {
        const restoredIndex = app.collection.items.findIndex(item => item.id === restoredId);
        if (canJump && currentId !== restoredId && restoredIndex >= 0) {
          const currentIndex = app.collection.items.findIndex(item => item.id === currentId);
          currentId = restoredId;
          viewerNavigation++;
          showCurrent(currentIndex >= 0 && restoredIndex < currentIndex ? -1 : 1);
          app.collection.syncFilteredView();
        } else if (result.value && !startedId && !currentId && restoredIndex >= 0) {
          app.collection.tileFor(restoredId)
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        }
        if (result.value) {
          app.rememberUndo(null);
          app.toast('Card restored.');
        } else {
          app.clearUndo();
        }
      }
    }).finally(() => {
      $('undo').disabled = false;
      const active = document.activeElement;
      if (returnFocus && !$('toast').hidden && !$('undo').hidden && !$('feedback').inert &&
          (!active || active === document.body || active === document.documentElement)) {
        app.focusElement($('undo'));
      }
    });
  });

  // Some Android browsers deliver touchend without a synthesized click.
  // Activate completed control taps here and cancel the native click for
  // tracked, cancelable touches so stale or rejected taps do not fall through.
  // Mouse and keyboard activation continue to use the click handlers.
  document.addEventListener('touchstart', event => {
    if (event.touches.length !== 1) {
      if (controlTap) controlTap.rejected = true;
      return;
    }
    controlTap = null;
    const control = event.target.closest(viewer.hidden ? '#undo' : '#viewer button, #viewer a, #viewer-sheet-dismiss, #undo');
    if (!control) return;
    const touch = event.changedTouches[0];
    controlTap = {
      control, id: touch.identifier, x: touch.clientX, y: touch.clientY,
      card: currentId, deletion: app.deletion, at: performance.now(),
      rejected: control.disabled || (control === $('undo') && !app.deletion)
    };
  }, { passive: true });
  for (const surface of [viewer, $('feedback')]) {
    surface.addEventListener('touchmove', event => {
      if (!controlTap) return;
      const touch = [...event.touches].find(item => item.identifier === controlTap.id);
      if (!touch || event.touches.length !== 1 || Math.hypot(touch.clientX - controlTap.x, touch.clientY - controlTap.y) > 12) controlTap.rejected = true;
    }, { passive: true });
    surface.addEventListener('touchend', event => {
      if (!controlTap) return;
      const touch = [...event.changedTouches].find(item => item.identifier === controlTap.id);
      if (!touch) {
        controlTap.rejected = true;
        return;
      }
      const tap = controlTap;
      controlTap = null;
      if (!event.cancelable || event.defaultPrevented) return;
      const isUndo = tap.control === $('undo');
      const stale = isUndo ? !app.deletion || app.deletion !== tap.deletion
        : viewer.hidden || currentId !== tap.card;
      const valid = !tap.rejected && !event.touches.length && !tap.control.disabled &&
        performance.now() - tap.at <= 500 && !stale &&
        Math.hypot(touch.clientX - tap.x, touch.clientY - tap.y) <= 12 &&
        tap.control.contains(document.elementFromPoint(touch.clientX, touch.clientY));
      event.preventDefault();
      if (valid) tap.control.click();
    }, { passive: false });
    surface.addEventListener('touchcancel', event => {
      if (controlTap && [...event.changedTouches].some(item => item.identifier === controlTap.id)) controlTap = null;
    });
    surface.addEventListener('contextmenu', () => { if (controlTap) controlTap.rejected = true; });
  }

  viewer.addEventListener('pointerdown', event => {
    resetViewerTilt();
    if (!event.isPrimary) { swipe = null; return; }
    if (viewerZoomed() || !$('viewer-sheet-layer').hidden || event.target.closest('button, a') || event.button !== 0) return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  viewer.addEventListener('pointerup', event => {
    if (!swipe || swipe.id !== event.pointerId) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    swipe = null;
    if (viewerZoomed()) return;
    if (Math.hypot(dx, dy) > 12) app.reorder.suppressClick(performance.now() + 400);
    if (Math.abs(dx) >= 24 && Math.abs(dx) > Math.abs(dy) * 1.3) navigate(dx < 0 ? 1 : -1);
  });
  viewer.addEventListener('pointercancel', () => {
    swipe = null;
    if (controlTap && controlTap.control !== $('undo')) controlTap = null;
    resetViewerTilt();
  });

  // Suppress only a gesture's trailing click; a fresh press starts a new interaction.
  document.addEventListener('pointerdown', () => { app.reorder.suppressClick(0); }, { capture: true });
  app.collection.grid.addEventListener('click', event => {
    if (event.detail > 0 && performance.now() < app.reorder.ignoreClickUntil) return;
    const tile = event.target.closest('.card-tile');
    if (tile) openViewer(tile.dataset.id);
  });

  return {
    get currentId() { return currentId; },
    resize,
    cancelAnimations: clearViewerAnimation,
    refreshPokemonInfo,
    handleKeydown,
    reconcile,
    showPrices,
    showAction,
    updateViewerCard,
    showCurrent,
    openViewer,
    dismissViewer,
    restoreTileFocus,
    restoreViewerSheetFocus,
    viewerSheetOpen,
    setViewerSheetVisible
  };
}
