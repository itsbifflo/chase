import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const version = readFileSync(new URL('../js/version.js', import.meta.url), 'utf8');
const sprite = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/25.png';
function worker(fetch) {
  const handlers = new Map(), stored = new Map();
  const operations = { open: 0, keys: 0, match: 0 };
  const cache = { keys: async () => { operations.keys++; return [...stored.keys()].map(url => new Request(url)); },
    match: async request => { operations.match++; return stored.get(request.url)?.clone(); },
    put: async (request, response) => { stored.set(request.url, response); } };
  const release = {}; runInNewContext(version, release);
  runInNewContext(source, { importScripts: (...paths) => assert.deepEqual(paths, ['js/version.js', 'shell-hashes.js']), CHASE_VERSION: release.CHASE_VERSION, URL, Request, Response, AbortSignal, AbortController, fetch, caches: { open: async name => {
    assert.equal(name, 'chase-pokemon-sprites-v1'); operations.open++; return cache;
  } }, self: { location: { href: 'https://chase.example/sw.js' },
    addEventListener: (type, handler) => handlers.set(type, handler) } });
  const messages = [];
  return { stored, messages, operations, message: data => {
    let work;
    handlers.get('message')({ data, source: { postMessage: value => messages.push(value) },
      waitUntil: value => { work = value; } });
    return work;
  }, fetch: (url, options = {}) => {
    let response;
    handlers.get('fetch')({ request: new Request(url, { mode: 'cors', ...options }),
      respondWith: value => { response = value; } });
    return response;
  } };
}

test('sprite PNGs cache once and remain usable when subsequent network requests would fail', async () => {
  let calls = 0;
  const sw = worker(async request => {
    assert.equal(request.mode, 'cors');
    if (++calls > 1) throw new Error('Offline');
    return new Response('PNG fixture', { headers: { 'Content-Type': 'image/png' } });
  });
  assert.equal(await (await sw.fetch(sprite)).text(), 'PNG fixture');
  assert.equal(await (await sw.fetch(sprite)).text(), 'PNG fixture');
  assert.equal(calls, 1);
  assert.equal(sw.stored.size, 1);
});

test('a completed catalog checks the cache once without per-sprite lookups', async () => {
  const sw = worker(() => { throw new Error('Must not fetch cached sprites'); });
  const ids = Array.from({ length: 1025 }, (_, i) => i + 1);
  for (const id of ids) sw.stored.set(sprite.replace('/25.png', `/${id}.png`), new Response('cached'));
  await sw.message({ type: 'cache-sprites', ids });
  assert.deepEqual(sw.operations, { open: 1, keys: 1, match: 0 });
  assert.equal(sw.messages[0].complete, true);
});

test('canceling one foreground consumer preserves a shared background download', async () => {
  let complete, upstreamSignal;
  const sw = worker(request => {
    upstreamSignal = request.signal;
    return new Promise(resolve => { complete = () => resolve(new Response('PNG', { headers: { 'Content-Type': 'image/png' } })); });
  });
  const controller = new AbortController();
  const foreground = sw.fetch(sprite, { signal: controller.signal });
  const rejected = assert.rejects(foreground, { name: 'AbortError' });
  await new Promise(resolve => setTimeout(resolve, 5));
  const background = sw.message({ type: 'cache-sprites', ids: [25] });
  await new Promise(resolve => setTimeout(resolve, 5));
  controller.abort();
  await rejected;
  assert.equal(upstreamSignal.aborted, false);
  complete();
  await background;
  assert.equal(sw.messages[0].complete, true);
});

test('pausing a background batch preserves a shared foreground download', async () => {
  let complete, upstreamSignal;
  const sw = worker(request => {
    upstreamSignal = request.signal;
    return new Promise(resolve => { complete = () => resolve(new Response('PNG', { headers: { 'Content-Type': 'image/png' } })); });
  });
  const background = sw.message({ type: 'cache-sprites', ids: [25] });
  await new Promise(resolve => setTimeout(resolve, 5));
  const foreground = sw.fetch(sprite);
  await new Promise(resolve => setTimeout(resolve, 5));
  sw.message({ type: 'pause-sprites' });
  await background;
  assert.equal(upstreamSignal.aborted, false);
  assert.equal(sw.messages[0].complete, false);
  complete();
  assert.equal(await (await foreground).text(), 'PNG');
});

test('missing, invalid, opaque, and failed sprite responses are never cached', async () => {
  for (const response of [new Response('missing', { status: 404 }), new Response('HTML', { headers: { 'Content-Type': 'text/html' } }),
    { ok: false, type: 'opaque', clone() { return this; } }]) {
    const sw = worker(async () => response);
    await sw.fetch(sprite);
    assert.equal(sw.stored.size, 0);
  }
  const sw = worker(async () => { throw new Error('Offline'); });
  await assert.rejects(sw.fetch(sprite), /Offline/);
  assert.equal(sw.stored.size, 0);
});

test('sprite caching is limited to the fixed source, numbered PNGs, and GET requests', () => {
  const sw = worker(() => { throw new Error('Must not fetch'); });
  for (const url of [sprite + '?anything=1', sprite.replace('/25.png', '/0.png'), sprite.replace('/25.png', '/25.gif'),
    sprite.replace('/25.png', '/99999.png'), sprite.replace('/sprites/pokemon/', '/other/'),
    sprite.replace('raw.githubusercontent.com', 'example.com')]) assert.equal(sw.fetch(url), undefined, url);
  assert.equal(sw.fetch(sprite, { method: 'POST' }), undefined);
});

test('background downloads fill only missing entries with at most four concurrent requests', async () => {
  const calls = [];
  let active = 0, peak = 0;
  const sw = worker(async request => {
    assert.equal(request.mode, 'cors');
    assert.equal(request.credentials, 'omit');
    calls.push(request.url);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    return new Response('PNG fixture', { headers: { 'Content-Type': 'image/png' } });
  });
  sw.stored.set(sprite.replace('/25.png', '/2.png'), new Response('already cached', { headers: { 'Content-Type': 'image/png' } }));
  await Promise.all([sw.message({ type: 'cache-sprites', ids: Array.from({ length: 10 }, (_, i) => i + 1) }), sw.message({ type: 'cache-sprites', ids: Array.from({ length: 10 }, (_, i) => i + 1) })]);
  assert.equal(peak, 4);
  assert.equal(calls.length, 9);
  assert.equal(new Set(calls).size, 9, 'Multiple clients share the background download');
  assert.equal(sw.stored.size, 10);
  assert.ok(sw.messages.every(message => message.complete && message.cached === 10));
  await sw.message({ type: 'cache-sprites', ids: Array.from({ length: 10 }, (_, i) => i + 1) });
  assert.equal(calls.length, 9, 'A completed catalog makes no further sprite requests');
});

test('network interruption retains completed images and a later request resumes missing sprites', async () => {
  let offline = false;
  const calls = [];
  const sw = worker(async request => {
    calls.push(request.url);
    if (offline) throw new Error('Offline');
    if (request.url.endsWith('/1.png')) offline = true;
    return new Response('PNG fixture', { headers: { 'Content-Type': 'image/png' } });
  });
  await sw.message({ type: 'cache-sprites', ids: Array.from({ length: 20 }, (_, i) => i + 1) });
  assert.equal(sw.stored.size, 1);
  assert.ok(calls.length <= 4, 'Offline failure stops the queue promptly');
  assert.equal(sw.messages[0].complete, false);
  offline = false;
  await sw.message({ type: 'cache-sprites', ids: Array.from({ length: 20 }, (_, i) => i + 1) });
  assert.equal(sw.stored.size, 20);
  assert.equal(calls.filter(url => url.endsWith('/1.png')).length, 1);
  assert.equal(sw.messages.at(-1).complete, true);
});

test('a missing PNG does not block other sprites and remains retryable', async () => {
  const calls = [];
  const sw = worker(async request => {
    calls.push(request.url);
    return request.url.endsWith('/2.png') ? new Response('missing', { status: 404 })
      : new Response('PNG fixture', { headers: { 'Content-Type': 'image/png' } });
  });
  await sw.message({ type: 'cache-sprites', ids: [1, 2, 3, 4, 5] });
  assert.equal(sw.stored.size, 4);
  assert.equal(sw.messages[0].complete, false);
  await sw.message({ type: 'cache-sprites', ids: [1, 2, 3, 4, 5] });
  assert.equal(calls.length, 6);
  assert.equal(calls.at(-1), sprite.replace('/25.png', '/2.png'));
});

test('foreground and background requests for the same sprite share one fetch and return readable images', async () => {
  let calls = 0;
  const sw = worker(async () => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 5));
    return new Response('PNG fixture', { headers: { 'Content-Type': 'image/png' } });
  });
  const [, response] = await Promise.all([
    sw.message({ type: 'cache-sprites', ids: [1] }), sw.fetch(sprite.replace('/25.png', '/1.png'))
  ]);
  assert.equal(calls, 1);
  assert.equal(await response.text(), 'PNG fixture');
  assert.equal(sw.messages[0].complete, true);
});

test('offline notification aborts pending background work', async () => {
  let requests = 0;
  const sw = worker(request => {
    requests++;
    return new Promise((resolve, reject) => request.signal.addEventListener('abort', () => reject(new Error('Offline')), { once: true }));
  });
  const work = sw.message({ type: 'cache-sprites', ids: Array.from({ length: 20 }, (_, i) => i + 1) });
  await new Promise(resolve => setTimeout(resolve, 5));
  sw.message({ type: 'pause-sprites' });
  await work;
  assert.equal(requests, 4);
  assert.equal(sw.messages[0].complete, false);
  assert.equal(sw.stored.size, 0);
});

test('sparse new IDs join a running batch without gaps or duplicate downloads', async () => {
  const calls = [], held = [];
  const sw = worker(request => {
    calls.push(request.url);
    return new Promise(resolve => held.push(() => resolve(new Response('PNG fixture', { headers: { 'Content-Type': 'image/png' } }))));
  });
  const first = sw.message({ type: 'cache-sprites', ids: [1, 25] });
  await new Promise(resolve => setTimeout(resolve, 5));
  const extended = sw.message({ type: 'cache-sprites', ids: [25, 1030, 10000] });
  held.splice(0).forEach(resolve => resolve());
  await new Promise(resolve => setTimeout(resolve, 5));
  held.splice(0).forEach(resolve => resolve());
  await Promise.all([first, extended]);
  assert.deepEqual(calls.map(url => Number(url.match(/(\d+)\.png$/)[1])).sort((a,b)=>a-b), [1, 25, 1030, 10000]);
  assert.ok(sw.messages.every(result => result.complete && result.total === 4));
  const response = await sw.fetch(sprite.replace('/25.png', '/10000.png'));
  assert.equal(await response.text(), 'PNG fixture');
  assert.equal(calls.length, 4, 'The highest valid ID also works offline through the sprite fetch route');
});

test('invalid dynamic catalogs cannot start background downloads', () => {
  const sw = worker(() => { throw new Error('Must not fetch'); });
  for (const ids of [undefined, [], [1, 1], [0], [-1], [1.5], ['25'], [10001], '25', {}]) {
    assert.equal(sw.message({ type: 'cache-sprites', ids }), undefined);
  }
});

test('background sprite downloads skip extra response clones and release the base body', async () => {
  let clones = 0;
  let canceled = 0;
  const sw = worker(async () => ({
    ok: true,
    headers: new Headers({ 'Content-Type': 'image/png' }),
    body: { async cancel() { canceled++; } },
    clone() {
      clones++;
      return { ok: true, headers: this.headers };
    }
  }));
  await sw.message({ type: 'cache-sprites', ids: [1, 2, 3] });
  assert.equal(clones, 3, 'Only cache.put clones the response; background consumers do not clone again');
  assert.equal(canceled, 3, 'The base response body is released once consumers finish');
});

test('a cache-sprites request right after pause-sprites starts a new batch instead of joining the aborted one', async () => {
  let releaseFirst;
  let calls = 0;
  const sw = worker(request => {
    calls++;
    if (calls === 1) {
      return new Promise((_, reject) => {
        releaseFirst = () => reject(new Error('Aborted'));
      });
    }
    return Promise.resolve(new Response('PNG fixture', { headers: { 'Content-Type': 'image/png' } }));
  });
  const paused = sw.message({ type: 'cache-sprites', ids: [1] });
  await new Promise(resolve => setTimeout(resolve, 5));
  sw.message({ type: 'pause-sprites' });
  const resumed = sw.message({ type: 'cache-sprites', ids: [2] });
  releaseFirst();
  await Promise.all([paused, resumed]);
  assert.equal(sw.stored.has(sprite.replace('/25.png', '/2.png')), true);
  assert.equal(sw.messages.some(message => message.complete && message.cached === 1), true);
});

test('sprite cache open or read failures still fall through to the network for foreground requests', async () => {
  const handlers = new Map();
  const release = {};
  runInNewContext(version, release);
  runInNewContext(source, {
    importScripts: () => {},
    CHASE_VERSION: release.CHASE_VERSION,
    URL, Request, Response, AbortSignal, AbortController,
    fetch: async () => new Response('Network PNG', { headers: { 'Content-Type': 'image/png' } }),
    caches: { open: async () => { throw new Error('Cache unavailable'); } },
    self: { location: { href: 'https://chase.example/sw.js' }, addEventListener: (type, handler) => handlers.set(type, handler) }
  });
  let response;
  handlers.get('fetch')({ request: new Request(sprite, { mode: 'cors' }), respondWith: value => { response = value; } });
  assert.equal(await (await response).text(), 'Network PNG');
});
