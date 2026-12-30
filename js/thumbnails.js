import { ChaseCards } from './cards.js';
import { ChaseDB } from './db.js';
import { ChaseSharedCache } from './share.js';

// Card artwork URLs, bounded thumbnail caches, and viewport-prioritized decoding.
const MAX_BLOB_URLS = 150;
const MAX_SAVED_TILES = MAX_BLOB_URLS;

export function createThumbnails(app, host) {
  const { grid, content } = host;
  const urls = new Map();
  const urlCreatedAt = new Map();
  const imageLoads = new Map();
  const savedTiles = new Map();
  const thumbnailUpgrades = new WeakMap();
  const decodeCancels = new WeakMap();
  const sharedURLs = new Map();
  const sharedImageLoads = new Map();
  const artworkTasks = new Map();
  const artworkAttempts = new Map();
  const recoveringTiles = new WeakSet();
  const inflightTiles = new WeakSet();
  const observedTiles = new WeakSet();
  const queuedTiles = new Set();
  const intersectingTiles = new Set();
  let imageRequests = 0;

  // Viewport tracking

  function tileNeedsLoad(tile, img) {
    const id = tile.dataset.id;
    const src = img.getAttribute('src');
    if (tile.dataset.localImage === 'true') {
      return !urls.has(id) || src !== urls.get(id);
    }
    if (host.getSharedIds() !== null) {
      const sharedUrl = sharedURLs.get(`${id}:low`);
      return !sharedUrl || src !== sharedUrl;
    }
    return !!host.getSavedItem(id) || !!src?.startsWith('blob:');
  }

  function touchExistingURL(id) {
    if (!urls.has(id)) return;
    const url = urls.get(id);
    urls.delete(id);
    urls.set(id, url);
  }

  function isTileNearViewport(tile) {
    if (!tile || !tile.isConnected) return false;
    if (intersectingTiles.has(tile)) return true;
    const height = tile.offsetHeight;
    if (!height) return false;
    const top = tile.offsetTop;
    const viewTop = content.scrollTop - 1200;
    const viewBottom = content.scrollTop + content.clientHeight + 1200;
    return top + height >= viewTop && top <= viewBottom;
  }

  // Use #content as the observer root so the scroll container does not clip viewport-root preloading.
  const imageObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const tile = entry.target;
      if (!tile.isConnected || !observedTiles.has(tile)) {
        intersectingTiles.delete(tile);
        continue;
      }
      if (entry.isIntersecting) {
        intersectingTiles.add(tile);
        touchExistingURL(tile.dataset.id);
        const img = tile.querySelector('img');
        if (!recoveringTiles.has(tile) && !inflightTiles.has(tile) && !queuedTiles.has(tile) &&
            (tileNeedsLoad(tile, img) || !thumbnailVisible(img))) {
          recoverThumbnail(tile);
        }
      } else {
        intersectingTiles.delete(tile);
        if (queuedTiles.has(tile)) {
          queuedTiles.delete(tile);
          recoveringTiles.delete(tile);
        }
      }
    }
  }, { root: content, rootMargin: '1200px 0px' });

  function observeTile(tile, force = false) {
    if (force && observedTiles.has(tile)) {
      imageObserver.unobserve(tile);
      observedTiles.delete(tile);
    }
    if (!observedTiles.has(tile)) {
      observedTiles.add(tile);
      imageObserver.observe(tile);
    }
  }

  function unobserveTile(tile) {
    if (observedTiles.has(tile)) {
      imageObserver.unobserve(tile);
      observedTiles.delete(tile);
    }
    intersectingTiles.delete(tile);
    if (queuedTiles.delete(tile)) recoveringTiles.delete(tile);
  }

  function resetTileRecovery(tile) {
    recoveringTiles.delete(tile);
    queuedTiles.delete(tile);
    unobserveTile(tile);
  }

  // Bounded caches and blob URLs

  function touchSavedTile(id, tile) {
    savedTiles.delete(id);
    savedTiles.set(id, tile);
    if (savedTiles.size <= MAX_SAVED_TILES) return;
    for (const [evictId, evictTile] of savedTiles) {
      if (savedTiles.size <= MAX_SAVED_TILES) break;
      if (!evictTile.isConnected && evictId !== app.viewer.currentId) savedTiles.delete(evictId);
    }
  }

  function getSavedTile(id) {
    const tile = savedTiles.get(id);
    if (tile) {
      touchSavedTile(id, tile);
      touchExistingURL(id);
    }
    return tile;
  }

  function touchBlobURL(id, url, createdAt = host.getSavedItem(id)?.createdAt) {
    const previous = urls.get(id);
    if (previous && previous !== url) URL.revokeObjectURL(previous);
    urls.delete(id);
    urls.set(id, url);
    if (createdAt !== undefined) urlCreatedAt.set(id, createdAt);
    evictOffscreenURLs();
  }

  function evictOffscreenURLs() {
    if (urls.size <= MAX_BLOB_URLS || app.reorder.dragging) return;
    for (const [evictId, evictUrl] of urls) {
      if (urls.size <= MAX_BLOB_URLS) break;
      if (evictId === app.viewer.currentId) continue;
      const tile = host.getTile(evictId);
      if (tile && (isTileNearViewport(tile) || thumbnailUpgrades.has(tile) || inflightTiles.has(tile) || queuedTiles.has(tile))) continue;
      URL.revokeObjectURL(evictUrl);
      urls.delete(evictId);
      urlCreatedAt.delete(evictId);
      savedTiles.delete(evictId);
      if (tile?.isConnected) {
        const img = tile.querySelector('img');
        if (img && img.getAttribute('src') === evictUrl) {
          cancelDecode(img);
          img.removeAttribute('src');
          thumbnailLoading(tile);
        }
        recoveringTiles.delete(tile);
        observeTile(tile, true);
      }
    }
  }

  function acceptReadyImages(readyImages) {
    for (const [id, url] of readyImages) touchBlobURL(id, url);
    readyImages.clear();
  }

  function wantsReadyImage(id) {
    return app.viewer.currentId === id || isTileNearViewport(host.getTile(id));
  }

  // Background artwork saving and URL resolution

  function queueArtwork(item, shared = false) {
    if (item.hasImage || navigator.onLine === false || app.transfers.hydrating(item.id) || app.transfers.restoring || !ChaseCards.valid(item.card)) return;
    const generation = host.getSavedGeneration();
    const previous = artworkTasks.get(item.id);
    if (previous?.generation === generation && previous.createdAt === item.createdAt) return;
    const attempt = artworkAttempts.get(item.id);
    if (attempt?.generation === generation && attempt.createdAt === item.createdAt && Date.now() - attempt.at < 60000) return;
    const task = { generation, createdAt: item.createdAt };
    const current = () => {
      const saved = host.getSavedItem(item.id);
      return generation === host.getSavedGeneration() && artworkTasks.get(item.id) === task &&
        !!saved && saved.createdAt === item.createdAt && !saved.hasImage;
    };
    artworkTasks.set(item.id, task);
    artworkAttempts.set(item.id, { ...task, at: Date.now() });
    app.prepareCard(async () => {
      if (!current()) return null;
      let card = item.card;
      try { card = await app.getDetail(card); } catch { /* Fall back to the metadata already saved. */ }
      if (!current()) return null;
      return shared ? ChaseSharedCache.image(card) : ChaseCards.download(card);
    }).then(blob => {
      if (!blob || !current()) return;
      return app.run(async () => {
        if (!current()) return;
        try {
          const result = await ChaseDB.saveImage(item.id, blob, item.createdAt);
          if (result.value) app.changed(result);
        } catch { /* Background artwork is optional; keep the saved card without surfacing an error. */ }
      });
    }).catch(() => {}).finally(() => {
      if (artworkTasks.get(item.id) === task) artworkTasks.delete(item.id);
    });
  }

  function retryArtwork(item) {
    artworkAttempts.delete(item.id);
    queueArtwork(item);
  }

  async function sharedImageURL(item, quality) {
    const saved = host.getSavedItem(item.id);
    if (saved?.hasImage) return imageURL(saved, quality, true);
    const key = `${item.id}:${quality}`;
    if (sharedURLs.has(key)) return sharedURLs.get(key);
    if (!sharedImageLoads.has(key)) {
      const generation = host.getSharedGeneration();
      const pending = (async () => {
        const card = ChaseCards.valid(item.card) ? item.card : await app.getDetail(item.card);
        const blob = await ChaseSharedCache.image(card, quality);
        if (generation !== host.getSharedGeneration() || host.getSharedIds() === null) return '';
        const url = URL.createObjectURL(blob);
        sharedURLs.set(key, url);
        return url;
      })().finally(() => {
        if (sharedImageLoads.get(key) === pending) sharedImageLoads.delete(key);
      });
      sharedImageLoads.set(key, pending);
    }
    return sharedImageLoads.get(key);
  }

  async function imageURL(item, quality = 'high', localOnly = false) {
    if (host.getSharedIds() !== null && !localOnly) return sharedImageURL(item, quality);
    if (!item.hasImage) return ChaseCards.imageURL(item.card, quality);
    if (urls.has(item.id)) {
      touchExistingURL(item.id);
      return urls.get(item.id);
    }
    const existing = imageLoads.get(item.id);
    if (!existing || existing.createdAt !== item.createdAt) {
      const createdAt = item.createdAt;
      const entry = { createdAt, promise: null };
      entry.promise = ChaseDB.image(item.id).then(blob => {
        // A removal, replacement, or restore can invalidate an in-flight read of the old image.
        const saved = host.getSavedItem(item.id);
        if (!blob || imageLoads.get(item.id) !== entry || !saved || saved.createdAt !== createdAt) return '';
        const url = URL.createObjectURL(blob);
        touchBlobURL(item.id, url, createdAt);
        return url;
      }).finally(() => {
        if (imageLoads.get(item.id) === entry) imageLoads.delete(item.id);
      });
      imageLoads.set(item.id, entry);
    }
    return imageLoads.get(item.id).promise;
  }

  function resolvedSource(tile, item) {
    if (host.getSharedIds() !== null) {
      return item.hasImage ? urls.get(item.id) : sharedURLs.get(`${item.id}:low`);
    }
    return item.hasImage ? urls.get(item.id) : tile.dataset.fallbackSource || ChaseCards.imageURL(item.card, 'low');
  }

  // Thumbnail states and decoded upgrades

  function cancelDecode(image) {
    const cancels = decodeCancels.get(image);
    if (!cancels) return;
    decodeCancels.delete(image);
    for (const cancel of cancels) cancel();
  }

  function decodeImage(image) {
    // Image decoding has no timeout; bound the wait so four stalled decodes cannot occupy every thumbnail slot.
    let timer;
    let cancel;
    let cancels = decodeCancels.get(image);
    if (!cancels) {
      cancels = new Set();
      decodeCancels.set(image, cancels);
    }
    const promise = Promise.race([image.decode(), new Promise((_, reject) => {
      cancel = reject;
      timer = setTimeout(() => reject(new Error('Image timed out')), 15000);
    })]);
    cancels.add(cancel);
    return promise.finally(() => {
      clearTimeout(timer);
      cancels.delete(cancel);
      if (!cancels.size && decodeCancels.get(image) === cancels) decodeCancels.delete(image);
    });
  }

  function thumbnailVisible(img) {
    return !img.hidden && img.complete && img.naturalWidth && !img.classList.contains('is-pending');
  }

  function thumbnailLoading(tile) {
    tile.classList.add('is-loading');
    tile.querySelector('.card-label').hidden = tile.dataset.localImage === 'true';
    tile.querySelector('img').classList.add('is-pending');
  }

  function thumbnailReady(tile) {
    tile.classList.remove('is-loading');
    const img = tile.querySelector('img');
    img.hidden = false;
    img.classList.remove('is-pending');
    tile.querySelector('.card-label').hidden = true;
    // Retain decoded local tiles across filter changes while preventing removed
    // or pre-restore artwork from re-entering the cache.
    if (tile.isConnected && tile.dataset.localImage === 'true' &&
        urls.get(tile.dataset.id) === img.getAttribute('src')) touchSavedTile(tile.dataset.id, tile);
  }

  function thumbnailUnavailable(tile) {
    tile.classList.remove('is-loading');
    tile.querySelector('img').hidden = true;
    tile.querySelector('.card-label').hidden = false;
  }

  function createThumbnail(tile) {
    const img = new Image();
    img.draggable = false;
    img.decoding = 'async';
    img.loading = 'lazy';
    img.classList.add('is-pending');
    img.addEventListener('load', async () => {
      // Detached upgrade images are decoded by setThumbnailSource instead.
      if (tile.querySelector('img') !== img) return;
      const source = img.getAttribute('src');
      try {
        await decodeImage(img);
        if (tile.querySelector('img') === img && img.getAttribute('src') === source && img.naturalWidth) thumbnailReady(tile);
      } catch { /* A newer source can supersede this decode. */ }
    });
    img.addEventListener('error', () => {
      if (tile.querySelector('img') !== img) return;
      img.hidden = true;
      if (recoveringTiles.has(tile)) thumbnailUnavailable(tile);
      else recoverThumbnail(tile);
    });
    return img;
  }

  function setThumbnailSource(tile, source) {
    const img = tile.querySelector('img');
    const previous = thumbnailUpgrades.get(tile);
    if (previous?.source === source) return previous.promise;
    if (previous) {
      thumbnailUpgrades.delete(tile);
      previous.image.removeAttribute('src');
    }
    if (img.getAttribute('src') === source) return;
    if (!thumbnailVisible(img)) {
      img.hidden = false;
      thumbnailLoading(tile);
      img.src = source;
      return;
    }
    // Keep decoded pixels visible until the replacement finishes decoding.
    // The upgrade belongs to the tile so a restore can commit while it runs.
    const image = createThumbnail(tile);
    image.alt = img.alt;
    image.loading = 'eager';
    const upgrade = { source, image };
    thumbnailUpgrades.set(tile, upgrade);
    image.src = source;
    upgrade.promise = decodeImage(image).then(() => {
      if (thumbnailUpgrades.get(tile) !== upgrade || tile.querySelector('img') !== img) return;
      image.alt = img.alt;
      img.replaceWith(image);
      thumbnailReady(tile);
    }).catch(() => {}).finally(() => {
      if (thumbnailUpgrades.get(tile) === upgrade) thumbnailUpgrades.delete(tile);
    });
    return upgrade.promise;
  }

  // Recovery queue

  function recoverThumbnail(tile) {
    if (recoveringTiles.has(tile) || inflightTiles.has(tile) || queuedTiles.has(tile)) return;
    recoveringTiles.add(tile);
    if (!thumbnailVisible(tile.querySelector('img'))) thumbnailLoading(tile);
    queuedTiles.add(tile);
    pumpImages();
  }

  function retryThumbnails() {
    // Re-observe attached tiles that still need loading or recovery, leaving ready images and active jobs untouched.
    for (const tile of grid.children) {
      if (inflightTiles.has(tile) || queuedTiles.has(tile)) continue;
      const img = tile.querySelector('img');
      if (!tileNeedsLoad(tile, img) && thumbnailVisible(img)) continue;
      recoveringTiles.delete(tile);
      observeTile(tile, true);
    }
  }

  function pickNextQueuedTile() {
    if (queuedTiles.size <= 1) {
      const next = queuedTiles.values().next().value;
      if (next) queuedTiles.delete(next);
      return next;
    }
    const viewportCenter = content.scrollTop + content.clientHeight / 2;
    let best = null;
    let bestDistance = Infinity;
    for (const tile of queuedTiles) {
      if (!tile.isConnected) { best = tile; break; }
      const height = tile.offsetHeight;
      const distance = height ? Math.abs(tile.offsetTop + height / 2 - viewportCenter) : Infinity;
      if (distance < bestDistance) {
        best = tile;
        bestDistance = distance;
      }
    }
    best ||= queuedTiles.values().next().value;
    if (best) queuedTiles.delete(best);
    return best;
  }

  function pumpImages() {
    while (imageRequests < 4 && queuedTiles.size) {
      const tile = pickNextQueuedTile();
      const item = tile && host.getItem(tile.dataset.id);
      if (!tile?.isConnected || !item) {
        if (tile) recoveringTiles.delete(tile);
        continue;
      }
      inflightTiles.add(tile);
      imageRequests++;
      (async () => {
        let source;
        const localImage = String(item.hasImage === true);
        const expectedCreatedAt = item.createdAt;
        const recordChanged = () => tile.dataset.localImage !== localImage ||
          (item.hasImage && host.getSavedItem(item.id)?.createdAt !== expectedCreatedAt);
        try {
          if (item.hasImage || host.getSharedIds() !== null) source = await imageURL(item, 'low');
          else {
            const saved = host.getSavedItem(item.id);
            if (saved && !ChaseCards.valid(item.card)) {
              if (!app.transfers.hydrating(item.id)) thumbnailUnavailable(tile);
              return;
            }
            if (saved) queueArtwork(item);
            const img = tile.querySelector('img');
            const currentSrc = img.getAttribute('src');
            if (thumbnailVisible(img) && !currentSrc?.startsWith('blob:')) return;
            let card = item.card;
            if (navigator.onLine !== false) card = await app.getDetail(item.card);
            if (!saved && item.card !== card) app.collection.updateCardMetadata(item.id, card);
            source = img.complete && img.naturalWidth && !img.hidden && !currentSrc?.startsWith('blob:') ? currentSrc
              : img.hidden ? ChaseCards.fallbackURL(card, 'low') : ChaseCards.imageURL(card, 'low');
          }
          if (!tile.isConnected || recordChanged()) return;
          if (!source) { thumbnailUnavailable(tile); return; }
          const img = tile.querySelector('img');
          if (!item.hasImage) tile.dataset.fallbackSource = source;
          img.loading = 'eager';
          const upgrade = img.getAttribute('src') !== source && setThumbnailSource(tile, source);
          await (upgrade || decodeImage(img));
          if (tile.isConnected && !recordChanged() && tile.querySelector('img').getAttribute('src') === source) {
            thumbnailReady(tile);
          }
        } catch {
          const img = tile.querySelector('img');
          if (tile.isConnected && !recordChanged() && !thumbnailVisible(img) &&
              (!source || img.getAttribute('src') === source)) {
            thumbnailUnavailable(tile);
          }
        } finally {
          inflightTiles.delete(tile);
          imageRequests--;
          // Re-observe when a tile's local-image state or saved record changes mid-decode so it loads the updated source once nearby.
          if (tile.isConnected && recordChanged()) {
            recoveringTiles.delete(tile);
            observeTile(tile, true);
          }
          pumpImages();
        }
      })();
    }
  }

  // Lifecycle cleanup

  function clearObservedTiles() {
    for (const tile of grid.children) unobserveTile(tile);
    queuedTiles.clear();
    intersectingTiles.clear();
  }

  function resetSaved() {
    artworkAttempts.clear();
    artworkTasks.clear();
    // A restored ID may carry different bytes; rebuild its cached image.
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();
    urlCreatedAt.clear();
    imageLoads.clear();
    savedTiles.clear();
    clearObservedTiles();
  }

  function resetShared() {
    sharedImageLoads.clear();
    for (const url of sharedURLs.values()) URL.revokeObjectURL(url);
    sharedURLs.clear();
    clearObservedTiles();
  }

  function pruneDeleted(savedById) {
    const stale = id => {
      const saved = savedById.get(id);
      return !saved || (urlCreatedAt.has(id) && saved.createdAt !== urlCreatedAt.get(id));
    };
    for (const [id, url] of urls) {
      const saved = savedById.get(id);
      if (!saved || !saved.hasImage || (urlCreatedAt.has(id) && saved.createdAt !== urlCreatedAt.get(id))) {
        URL.revokeObjectURL(url);
        urls.delete(id);
        urlCreatedAt.delete(id);
        savedTiles.delete(id);
        imageLoads.delete(id);
        const tile = saved ? host.getTile(id) : null;
        if (tile?.isConnected) {
          const img = tile.querySelector('img');
          if (img?.getAttribute('src') === url) {
            cancelDecode(img);
            img.removeAttribute('src');
            thumbnailLoading(tile);
          }
          resetTileRecovery(tile);
        }
      }
    }
    for (const id of urlCreatedAt.keys()) if (stale(id)) urlCreatedAt.delete(id);
    for (const id of savedTiles.keys()) if (stale(id)) savedTiles.delete(id);
    for (const [id, entry] of imageLoads) {
      const saved = savedById.get(id);
      if (!saved || saved.createdAt !== entry.createdAt) imageLoads.delete(id);
    }
    for (const [id, task] of artworkTasks) {
      const saved = savedById.get(id);
      if (!saved || saved.createdAt !== task.createdAt) artworkTasks.delete(id);
    }
    for (const [id, attempt] of artworkAttempts) {
      const saved = savedById.get(id);
      if (!saved || saved.createdAt !== attempt.createdAt) artworkAttempts.delete(id);
    }
  }

  return {
    createThumbnail,
    setThumbnailSource,
    thumbnailLoading,
    thumbnailUnavailable,
    resolvedSource,
    observeTile,
    unobserveTile,
    resetTileRecovery,
    getSavedTile,
    acceptReadyImages,
    wantsReadyImage,
    queueArtwork,
    retryArtwork,
    retryThumbnails,
    imageURL,
    decodeImage,
    resetSaved,
    resetShared,
    pruneDeleted
  };
}
