importScripts('js/version.js', 'shell-hashes.js');

// Versioned offline shell isolation and optional Pokémon sprite caching.

// Versioned offline shell

const CACHE_PREFIX = 'chase-shell-';
const CACHE = `${CACHE_PREFIX}${globalThis.CHASE_VERSION}`;
const ROOT = new URL('./', self.location.href);
const INDEX_URL = new URL('index.html', ROOT).href;
const VERSION_URL = new URL('js/version.js', ROOT).href;

// Cache the canonical page URL; Workers Static Assets redirects index.html to ./.
// scripts/shell-manifest.mjs parses this array verbatim to derive public deploy files.
const SHELL = [
  './',
  'style.css',
  'manifest.json',
  'js/startup.js',
  'js/version.js',
  'js/app.js',
  'js/analytics.js',
  'js/backup.js',
  'js/cards.js',
  'js/collection.js',
  'js/db.js',
  'js/explorer.js',
  'js/idb.js',
  'js/navigation.js',
  'js/note-editor.js',
  'js/pokemon.js',
  'js/reorder.js',
  'js/share.js',
  'js/suggestions.js',
  'js/tags.js',
  'js/thumbnails.js',
  'js/transfers.js',
  'js/viewer.js',
  'assets/material-symbols-rounded.woff2',
  'assets/onest-variable.woff2',
  'assets/nidoran-symbols-rounded.woff2',
  'assets/icon-192.png',
  'assets/icon-512.png'
].map(path => new URL(path, ROOT).href);
const SHELL_SET = new Set(SHELL);
// Keep this exclusion list aligned with scripts/prepare-assets.mjs: exclude HTML (edge analytics) and PNGs (edge optimization).
const HASHED_SHELL = SHELL.filter(url => url !== ROOT.href && !url.endsWith('.png'));
const SHELL_HASHES = globalThis.CHASE_SHELL_HASHES && typeof globalThis.CHASE_SHELL_HASHES === 'object'
  ? new Map(Object.entries(globalThis.CHASE_SHELL_HASHES).map(([path, hash]) => [new URL(path, ROOT).href, String(hash)]))
  : null;
let shellCache;

function shellVersion(text) {
  return /^\s*globalThis\.CHASE_VERSION\s*=\s*(['"])([^'"]+)\1\s*;?\s*$/m.exec(text)?.[2] || '';
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function fetchShell(version) {
  if (!SHELL_HASHES || HASHED_SHELL.some(url => !/^[0-9a-f]{64}$/.test(SHELL_HASHES.get(url) || ''))) {
    throw new Error('Missing shell hashes');
  }
  const entries = await Promise.all(SHELL.map(async url => {
    const request = new Request(url, { cache: 'reload' });
    const response = await fetch(request);
    if (response.status !== 200) {
      throw new Error(`Shell download failed: ${response.status}`);
    }
    // Drain each body immediately so HTTP/1.1 sockets never stall waiting for cache.put.
    const body = await response.arrayBuffer();
    const expectedHash = SHELL_HASHES.get(url);
    if (expectedHash && await sha256Hex(body) !== expectedHash) {
      throw new Error(`Shell integrity mismatch: ${url}`);
    }
    const headers = new Headers(response.headers);
    headers.delete('content-encoding');
    headers.delete('content-length');
    const cached = new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
    return [request, cached];
  }));
  const versionEntry = entries.find(([request]) => request.url === VERSION_URL);
  if (!versionEntry || shellVersion(await versionEntry[1].clone().text()) !== version) {
    throw new Error('Shell version mismatch');
  }
  return entries;
}

// Pokémon sprite cache

const SPRITE_CACHE = 'chase-pokemon-sprites-v1';
const SPRITE_ROOT = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/';
const spriteRequests = new Map();
let spriteBatch = null;

// Each caller owns a lease rather than sharing its abort signal across consumers.
// Abort the shared fetch on consumer cancellation only after the last lease releases.
async function loadSprite(request, signal, cache, known, needBody = true) {
  const consumerSignal = signal ? AbortSignal.any([request.signal, signal]) : request.signal;
  consumerSignal.throwIfAborted();
  let cached = null;
  try {
    cache ||= await caches.open(SPRITE_CACHE);
    cached = !known || known.has(request.url) ? await cache.match(request) : null;
  } catch { cache = null; }
  if (cached) return cached;
  let job = spriteRequests.get(request.url);
  if (!job) {
    job = { controller: new AbortController(), consumers: new Set(), settled: false };
    const current = job;
    job.promise = (async () => {
      const response = await fetch(new Request(request, {
        signal: AbortSignal.any([current.controller.signal, AbortSignal.timeout(10000)])
      }));
      let stored = false;
      // Cache only anonymous CORS PNG responses; opaque responses fail these checks and would pad storage.
      if (cache && response.ok && response.headers.get('Content-Type')?.startsWith('image/png')) {
        try { await cache.put(request, response.clone()); stored = true; }
        catch { /* A full optional cache must not hide a usable foreground PNG. */ }
      }
      return { response, stored };
    })().finally(() => {
      current.settled = true;
      if (spriteRequests.get(request.url) === current) spriteRequests.delete(request.url);
    });
    spriteRequests.set(request.url, job);
  }
  return new Promise((resolve, reject) => {
    const lease = {};
    let settled = false;
    job.consumers.add(lease);
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      consumerSignal.removeEventListener('abort', abort);
      job.consumers.delete(lease);
      if (!job.consumers.size && !job.settled) {
        if (spriteRequests.get(request.url) === job) spriteRequests.delete(request.url);
        job.controller.abort();
      }
      if (error) reject(error);
      else {
        if (result.stored) known?.add(request.url);
        const value = needBody ? (job.consumers.size ? result.response.clone() : result.response)
          : { ok: result.response.ok, headers: result.response.headers };
        if (!needBody && !job.consumers.size) void result.response.body?.cancel?.().catch?.(() => {});
        resolve(value);
      }
    };
    const abort = () => finish(consumerSignal.reason);
    consumerSignal.addEventListener('abort', abort, { once: true });
    job.promise.then(result => finish(null, result), error => finish(error));
    if (consumerSignal.aborted) abort();
  });
}

function cacheSprites(ids) {
  if (spriteBatch && !spriteBatch.controller.signal.aborted) {
    for (const id of ids) if (!spriteBatch.queued.has(id)) { spriteBatch.queued.add(id); spriteBatch.queue.push(id); }
    return spriteBatch.promise;
  }
  const batch = {
    controller: new AbortController(),
    queue: [],
    queued: new Set(),
    promise: null
  };
  for (const id of ids) if (!batch.queued.has(id)) { batch.queued.add(id); batch.queue.push(id); }
  batch.promise = (async () => {
    const cache = await caches.open(SPRITE_CACHE);
    const known = new Set((await cache.keys()).map(request => request.url));
    let next = 0;
    const download = async () => {
      while (next < batch.queue.length && !batch.controller.signal.aborted) {
        const url = `${SPRITE_ROOT}${batch.queue[next++]}.png`;
        if (known.has(url)) continue;
        const request = new Request(url, { mode: 'cors', credentials: 'omit', priority: 'low' });
        try {
          const response = await loadSprite(request, batch.controller.signal, cache, known, false);
          if (response.ok && response.headers.get('Content-Type')?.startsWith('image/png') && !known.has(url)) batch.controller.abort();
        } catch {
          // Keep completed PNGs and resume missing files on the next request.
          // Abort the batch on errors or cache-write failures to stop further downloads in this pass.
          batch.controller.abort();
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, batch.queue.length) }, download));
    const cached = batch.queue.filter(id => known.has(`${SPRITE_ROOT}${id}.png`)).length;
    return { cached, total: batch.queue.length, complete: cached === batch.queue.length };
  })().finally(() => {
    if (spriteBatch === batch) spriteBatch = null;
  });
  spriteBatch = batch;
  return batch.promise;
}

// Service worker lifecycle

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const version = String(globalThis.CHASE_VERSION || '');
    if (!version) throw new Error('Shell version mismatch');
    const entries = await fetchShell(version);
    const existed = await caches.has(CACHE);
    const cache = await caches.open(CACHE);
    try {
      await Promise.all(entries.map(([request, response]) => cache.put(request, response)));
    } catch (error) {
      if (!existed) await caches.delete(CACHE).catch(() => {});
      throw error;
    }
    // Wait for existing windows to close rather than calling skipWaiting().
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE).map(key => caches.delete(key)));
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'pause-sprites') {
    const current = spriteBatch;
    spriteBatch = null;
    current?.controller.abort();
    return;
  }
  if (event.data?.type === 'cache-sprites') {
    const ids = event.data.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 10000 || new Set(ids).size !== ids.length ||
        !ids.every(id => Number.isSafeInteger(id) && id > 0 && id <= 10000)) return;
    event.waitUntil(cacheSprites(ids).then(result => {
      event.source?.postMessage({ type: 'sprites-cached', ...result });
    }).catch(() => {}));
  }
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin === 'https://raw.githubusercontent.com' && !url.search &&
      /^\/PokeAPI\/sprites\/master\/sprites\/pokemon\/(?:[1-9]\d{0,3}|10000)\.png$/.test(url.pathname)) {
    event.respondWith(loadSprite(event.request));
    return;
  }
  if (url.origin !== ROOT.origin || !url.pathname.startsWith(ROOT.pathname)) return;

  url.search = '';
  url.hash = '';
  // Serve this release's complete shell, including when another release waits.
  const navigation = event.request.mode === 'navigate' && (url.href === ROOT.href || url.href === INDEX_URL);
  if (navigation || SHELL_SET.has(url.href)) {
    event.respondWith((async () => {
      const cache = await (shellCache ||= caches.open(CACHE).catch(error => { shellCache = null; throw error; }));
      const key = navigation ? ROOT.href : url.href;
      const response = await cache.match(key);
      // Navigations use redirect: manual, which rejects a previously followed
      // redirect. Preserve the cached document and headers without that history.
      if (navigation && response?.redirected) {
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers
        });
      }
      return response || Response.error();
    })());
  }
});
