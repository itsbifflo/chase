import { ChaseCards as defaultCards } from './cards.js';
import { createIndexedDB } from './idb.js';

// Static shared-list links and an optional, independent, bounded device-local card cache.
const MAX_URL = 2000;
const SHARE_HASH = '#share=v1&cards=';
const TTL = 48 * 60 * 60 * 1000;
const METADATA_TTL = 60 * 60 * 1000;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 1500;
const STORAGE_TIMEOUT = 2000;
const encoder = new TextEncoder();

export function createShareServices(ChaseCards = defaultCards, environment = globalThis) {
  const Date = environment.Date || globalThis.Date;
  const { navigator } = environment;
  const language = ChaseCards.LANGUAGE || 'en';

  // Share links

  class ShareError extends Error {}

  function validate(ids) {
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => ChaseCards.validId(id)) || new Set(ids).size !== ids.length) {
      throw new ShareError('This share link is broken.');
    }
    return ids;
  }

  function createSnapshot(origin, ids) {
    validate(ids);
    const prefix = new URL('/' + SHARE_HASH, origin).href;
    let remaining = MAX_URL - prefix.length;
    let count = 0;
    for (const id of ids) {
      remaining -= id.length + (count > 0 ? 1 : 0);
      if (remaining < 0) break;
      count++;
    }
    if (!count) throw new ShareError('This share link is broken.');
    return { url: prefix + ids.slice(0, count).join(','), count };
  }

  function read(value) {
    const url = new URL(value);
    const params = new URLSearchParams(url.hash.slice(1));
    if (!params.has('share')) return null;
    if (url.href.length > MAX_URL || params.get('share') !== 'v1' || params.getAll('share').length !== 1 ||
        params.getAll('cards').length !== 1 || [...params.keys()].some(key => !['share', 'cards'].includes(key))) {
      throw new ShareError('This share link is broken.');
    }
    return validate(params.get('cards').split(','));
  }

  // Shared card cache

  const pending = new Map();
  const pendingWrites = new Map();
  let inflightWrites = null;
  let writeFlush = null;
  const { open, finish } = createIndexedDB({
    name: 'chase-shared-cache',
    version: 1,
    openTimeout: STORAGE_TIMEOUT,
    transactionTimeout: STORAGE_TIMEOUT,
    onUpgrade(db) {
      db.createObjectStore('entries', { keyPath: 'key' }).createIndex('at', 'at');
    },
    errors: {
      timedOut: 'Cache timed out',
      busy: 'Cache is busy',
      unavailable: 'Cache unavailable'
    },
    environment
  });

  async function stored(key) {
    const queued = pendingWrites.get(key) || inflightWrites?.get(key);
    if (queued) return queued;
    try {
      const db = await open();
      const tx = db.transaction('entries');
      const request = tx.objectStore('entries').get(key);
      return await finish(db, tx, () => request.result);
    } catch {
      // Cache failures must not prevent viewing cards.
      return null;
    }
  }

  function flushWrites() {
    if (writeFlush) return writeFlush;
    // Coalesce concurrent or rapid cache writes into one transaction and prune pass.
    writeFlush = (async () => {
      await Promise.resolve();
      try {
        while (pendingWrites.size) {
          const batch = new Map(pendingWrites);
          pendingWrites.clear();
          inflightWrites = batch;
          try {
            const db = await open();
            const tx = db.transaction('entries', 'readwrite');
            const store = tx.objectStore('entries');
            for (const entry of batch.values()) store.put(entry);
            let total = 0;
            let count = 0;
            const request = store.index('at').openCursor(null, 'prev');
            request.onsuccess = () => {
              const cursor = request.result;
              if (!cursor) return;
              count++;
              if (total > MAX_BYTES || count > MAX_ENTRIES) {
                cursor.delete();
              } else {
                total += cursor.value.bytes;
                if (total > MAX_BYTES) cursor.delete();
              }
              cursor.continue();
            };
            await finish(db, tx);
          } catch { /* Cache write failures must not surface or block subsequent batches. */ }
          finally {
            inflightWrites = null;
          }
        }
      } finally {
        writeFlush = null;
      }
    })();
    return writeFlush;
  }

  function save(key, value, at = Date.now()) {
    const bytes = value instanceof Blob ? value.size : encoder.encode(JSON.stringify(value)).byteLength;
    if (bytes > MAX_BYTES) return Promise.resolve();
    pendingWrites.set(key, { key, value, bytes, at });
    return flushWrites();
  }

  async function cached(key, valid, loader, fallback, ttl = TTL, remember = true) {
    if (pending.has(key)) return pending.get(key);
    const operation = (async () => {
      const entry = await stored(key);
      const usable = entry && valid(entry.value);
      if (usable && (navigator.onLine === false || (entry.at <= Date.now() && Date.now() - entry.at < ttl))) return entry.value;
      if (navigator.onLine === false) {
        if (valid(fallback)) return fallback;
        throw new Error('Shared card unavailable offline');
      }
      try {
        const value = await loader();
        if (!valid(value)) throw new Error('Invalid shared card');
        // Write the optional cache entry without delaying the returned value.
        if (remember) save(key, value);
        return value;
      } catch (error) {
        if (usable) return entry.value;
        if (valid(fallback)) return fallback;
        throw error;
      }
    })().finally(() => pending.delete(key));
    pending.set(key, operation);
    return operation;
  }

  // Details and images

  async function detail(card, { strict = false } = {}) {
    const key = `${language}:${card.id}:details`;
    const valid = value => ChaseCards.valid(value) && value.id === card.id;
    if (!pending.has(key)) {
      const operation = (async () => {
        const entry = await stored(key);
        const usable = entry && valid(entry.value);
        if (usable && entry.at <= Date.now() && Date.now() - entry.at < METADATA_TTL) {
          return { card: entry.value, fresh: true };
        }
        try {
          if (navigator.onLine === false) throw new Error('Card unavailable offline');
          const value = await ChaseCards.detail(card);
          if (!valid(value)) throw new Error('Invalid card details');
          save(key, value);
          return { card: value, fresh: true };
        } catch (error) {
          // Stale fallbacks remain usable without recording a new refresh timestamp.
          return { card: usable ? entry.value : null, fresh: false, error };
        }
      })().finally(() => { if (pending.get(key) === operation) pending.delete(key); });
      pending.set(key, operation);
    }
    const result = await pending.get(key);
    if (result.fresh) return result.card;
    // Strict refreshes report failures even when cached metadata is available.
    if (strict) throw result.error;
    if (result.card) return result.card;
    if (valid(card)) return card;
    throw result.error;
  }

  const usableImage = value => value instanceof Blob && value.size > 0 && value.type.startsWith('image/');

  async function image(card, quality = 'high', { remember = true } = {}) {
    if (quality === 'low') {
      const full = await stored(`${language}:${card.id}:image:high`);
      if (full && usableImage(full.value) && (navigator.onLine === false || (full.at <= Date.now() && Date.now() - full.at < TTL))) return full.value;
    }
    return cached(`${language}:${card.id}:image:${quality}`, usableImage, () => ChaseCards.download(card, quality), undefined, TTL, remember);
  }

  const rememberImage = (card, blob) => (usableImage(blob) ? save(`${language}:${card.id}:image:high`, blob) : Promise.resolve());

  const share = { createSnapshot, read, Error: ShareError, MAX_URL };
  const cache = { detail, image, rememberImage, METADATA_TTL, MAX_BYTES };
  return { share, cache };
}

export const { share: ChaseShare, cache: ChaseSharedCache } = createShareServices();
