import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { parseShellPaths } from '../scripts/shell-manifest.mjs';

const source = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const version = readFileSync(new URL('../js/version.js', import.meta.url), 'utf8');
const shellPaths = parseShellPaths(source);
const sha256 = value => createHash('sha256').update(value).digest('hex');

function expectedHashes({ versionBody = version, bodyFor = path => 'Cached https://chase.example/app/' + (path === './' ? '' : path) } = {}) {
  const hashes = {};
  for (const path of shellPaths) {
    if (path === './' || path.endsWith('.png')) continue;
    hashes[path] = sha256(path === 'js/version.js' ? versionBody : bodyFor(path));
  }
  return hashes;
}

function worker({ failInstall = false, failPut = false, importedVersion = version, cachedVersion = version, hashes = null, overrides = {}, active = null } = {}) {
  const handlers = new Map();
  const stores = new Map();
  const requests = [];
  const opened = [];
  const deleted = [];
  let forcedActivation = false;
  let claimedClients = false;
  const cache = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const entries = stores.get(name);
    return {
      match: async request => entries.get(request.url || request)?.clone(),
      put: async (request, response) => {
        const url = request.url || request;
        if (failPut && url.endsWith('/js/app.js')) throw new Error('Storage full');
        entries.set(url, response);
      }
    };
  };
  const resolvedHashes = hashes === undefined ? undefined : (hashes || expectedHashes({ versionBody: importedVersion }));
  const context = createContext({
    URL, Request, Response, Headers, AbortSignal, AbortController, crypto: globalThis.crypto,
    fetch: async request => {
      requests.push(request);
      if (failInstall) throw new Error('Download unavailable');
      const pathname = new URL(request.url).pathname.replace(/^\/app\//, '');
      const body = Object.hasOwn(overrides, pathname) ? overrides[pathname]
        : request.url.endsWith('/js/version.js') ? cachedVersion : 'Cached ' + request.url;
      return new Response(body, {
        headers: {
          'Content-Type': request.url.endsWith('.js') ? 'application/javascript' : 'text/plain',
          'Content-Encoding': 'br',
          'Content-Length': '9999'
        }
      });
    },
    caches: {
      has: async name => stores.has(name),
      open: async name => { opened.push(name); return cache(name); },
      keys: async () => [...stores.keys()],
      delete: async name => { deleted.push(name); return stores.delete(name); }
    },
    self: {
      location: { href: 'https://chase.example/app/sw.js' },
      registration: { active },
      addEventListener: (type, callback) => handlers.set(type, callback),
      skipWaiting: () => { forcedActivation = true; },
      clients: { claim: () => { claimedClients = true; } }
    }
  });
  context.importScripts = (...paths) => {
    for (const path of paths) {
      if (path === 'js/version.js') runInContext(importedVersion, context);
      else if (path === 'shell-hashes.js') {
        if (resolvedHashes !== undefined) context.CHASE_SHELL_HASHES = resolvedHashes;
      } else assert.fail('Unexpected importScripts path: ' + path);
    }
  };
  runInContext(source, context);
  return {
    stores, requests, opened, deleted,
    cacheName: 'chase-shell-' + context.CHASE_VERSION,
    version: context.CHASE_VERSION,
    forced: () => forcedActivation || claimedClients,
    lifecycle: type => {
      let work;
      handlers.get(type)({ waitUntil: value => { work = value; } });
      return work;
    },
    fetch: (url, mode = 'cors', method = 'GET') => {
      let response;
      handlers.get('fetch')({ request: { url, mode, method }, respondWith: value => { response = value; } });
      return response;
    }
  };
}

test('the shared readable version names a complete shell without taking over open windows', async () => {
  const sw = worker();
  assert.match(sw.version, /^\d+\.\d+\.\d+$/);
  await sw.lifecycle('install');
  assert.deepEqual(sw.opened, [sw.cacheName]);
  const paths = sw.requests.map(request => new URL(request.url).pathname);
  for (const path of ['/app/', '/app/js/version.js', '/app/js/startup.js', '/app/js/app.js', '/app/js/viewer.js',
    '/app/assets/material-symbols-rounded.woff2', '/app/assets/onest-variable.woff2',
    '/app/assets/nidoran-symbols-rounded.woff2']) assert.ok(paths.includes(path), path);
  assert.ok(!paths.includes('/app/assets/preview.png'), 'Social previews are fetched on demand');
  assert.equal(new Set(paths).size, paths.length);
  assert.ok(sw.requests.every(request => request.cache === 'reload'));
  const cachedApp = sw.stores.get(sw.cacheName).get('https://chase.example/app/js/app.js');
  assert.equal(cachedApp.headers.get('content-type'), 'application/javascript');
  assert.equal(cachedApp.headers.get('content-encoding'), null);
  assert.equal(cachedApp.headers.get('content-length'), null);
  assert.equal(sw.forced(), false);
});

test('a failed candidate download leaves another release and sprite cache intact without creating a candidate cache', async () => {
  const sw = worker({ failInstall: true });
  const previous = new Map([['https://chase.example/app/', new Response('Previous release')]]);
  const sprites = new Map([['sprite', new Response('Saved sprite')]]);
  sw.stores.set('chase-shell-previous', previous);
  sw.stores.set('chase-pokemon-sprites-v1', sprites);
  await assert.rejects(sw.lifecycle('install'), /Download unavailable/);
  assert.equal(await previous.get('https://chase.example/app/').text(), 'Previous release');
  assert.equal(sw.stores.get('chase-pokemon-sprites-v1'), sprites);
  assert.deepEqual(sw.opened, []);
  assert.deepEqual(sw.deleted, []);
  assert.equal(sw.stores.has(sw.cacheName), false);
  assert.equal(sw.forced(), false);
});

test('a cache write failure removes only a newly created candidate cache', async () => {
  const sw = worker({ failPut: true });
  const previous = new Map([['https://chase.example/app/', new Response('Previous release')]]);
  sw.stores.set('chase-shell-previous', previous);
  await assert.rejects(sw.lifecycle('install'), /Storage full/);
  assert.equal(await previous.get('https://chase.example/app/').text(), 'Previous release');
  assert.deepEqual(sw.deleted, [sw.cacheName]);
  assert.equal(sw.stores.has(sw.cacheName), false);
  assert.equal(sw.forced(), false);
});

test('a split-deploy version.js mismatch rejects install without creating the candidate cache', async () => {
  const sw = worker({ cachedVersion: "globalThis.CHASE_VERSION = '0.0.0';\n" });
  const previous = new Map([['https://chase.example/app/', new Response('Previous release')]]);
  const sprites = new Map([['sprite', new Response('Saved sprite')]]);
  sw.stores.set('chase-shell-previous', previous);
  sw.stores.set('chase-pokemon-sprites-v1', sprites);
  await assert.rejects(sw.lifecycle('install'), /Shell (integrity|version) mismatch/);
  assert.equal(await previous.get('https://chase.example/app/').text(), 'Previous release');
  assert.equal(sw.stores.get('chase-pokemon-sprites-v1'), sprites);
  assert.deepEqual(sw.opened, []);
  assert.deepEqual(sw.deleted, []);
  assert.equal(sw.stores.has(sw.cacheName), false);
  assert.equal(sw.forced(), false);
});

test('a split deploy with stale app.js rejects install before touching any cache', async () => {
  const sw = worker({ overrides: { 'js/app.js': '// Stale previous release app.js' } });
  const previous = new Map([['https://chase.example/app/js/app.js', new Response('Previous app.js')]]);
  sw.stores.set('chase-shell-previous', previous);
  await assert.rejects(sw.lifecycle('install'), /Shell integrity mismatch/);
  assert.equal(await previous.get('https://chase.example/app/js/app.js').text(), 'Previous app.js');
  assert.deepEqual(sw.opened, []);
  assert.deepEqual(sw.deleted, []);
  assert.equal(sw.stores.has(sw.cacheName), false);
  assert.equal(sw.forced(), false);
});

test('a partial deploy importing the active version with a newer shell rejects without touching the active cache', async () => {
  const oldVersion = "globalThis.CHASE_VERSION = '0.0.1';\n";
  const sw = worker({ importedVersion: oldVersion, cachedVersion: version, active: {} });
  const active = new Map([
    ['https://chase.example/app/js/app.js', new Response('Active app.js')],
    ['https://chase.example/app/js/version.js', new Response(oldVersion)]
  ]);
  sw.stores.set('chase-shell-0.0.1', active);
  await assert.rejects(sw.lifecycle('install'), /Shell (integrity|version) mismatch/);
  assert.equal(sw.stores.get('chase-shell-0.0.1'), active);
  assert.equal(await active.get('https://chase.example/app/js/app.js').text(), 'Active app.js');
  assert.deepEqual(sw.opened, []);
  assert.deepEqual(sw.deleted, []);
  assert.equal(sw.forced(), false);
});

test('reinstalling without an active worker refreshes a leftover same-version cache cleanly', async () => {
  const sw = worker({ active: null });
  sw.stores.set(sw.cacheName, new Map([
    ['https://chase.example/app/js/app.js', new Response('Stale app.js')],
    ['https://chase.example/app/js/version.js', new Response(version)]
  ]));
  await sw.lifecycle('install');
  assert.equal(await sw.stores.get(sw.cacheName).get('https://chase.example/app/js/app.js').text(),
    'Cached https://chase.example/app/js/app.js');
  assert.deepEqual(sw.deleted, []);
});

test('activation removes only other shell caches without claiming existing clients', async () => {
  const sw = worker();
  sw.stores.set(sw.cacheName, new Map());
  sw.stores.set('chase-shell-previous', new Map());
  sw.stores.set('chase-pokemon-sprites-v1', new Map());
  sw.stores.set('another-app', new Map());
  await sw.lifecycle('activate');
  assert.deepEqual(sw.deleted, ['chase-shell-previous']);
  assert.ok(sw.stores.has(sw.cacheName));
  assert.ok(sw.stores.has('chase-pokemon-sprites-v1'));
  assert.ok(sw.stores.has('another-app'));
  assert.equal(sw.forced(), false);
});

test('navigation and shell requests use only the active release, with no network fallback', async () => {
  const sw = worker();
  await sw.lifecycle('install');
  assert.equal(await (await sw.fetch('https://chase.example/app/?share=example', 'navigate')).text(),
    'Cached https://chase.example/app/');
  assert.equal(await (await sw.fetch('https://chase.example/app/index.html', 'navigate')).text(),
    'Cached https://chase.example/app/');
  assert.equal(sw.fetch('https://chase.example/app/card-image/123.jpg', 'navigate'), undefined);
  assert.equal(sw.fetch('https://chase.example/app/assets/preview.png', 'navigate'), undefined);
  assert.equal(sw.fetch('https://chase.example/app/robots.txt', 'navigate'), undefined);
  assert.equal(await (await sw.fetch('https://chase.example/app/js/app.js?cache=example')).text(),
    'Cached https://chase.example/app/js/app.js');
  sw.stores.get(sw.cacheName).delete('https://chase.example/app/js/app.js');
  assert.equal((await sw.fetch('https://chase.example/app/js/app.js')).type, 'error');
  assert.equal(sw.fetch('https://chase.example/card-image/123.jpg'), undefined);
  assert.equal(sw.fetch('https://chase.example/app/assets/preview.png'), undefined);
  assert.equal(sw.fetch('https://chase.example/app/other.json'), undefined);
  assert.equal(sw.fetch('https://another.example/app/js/app.js'), undefined);
  assert.equal(sw.fetch('https://chase.example/app/js/app.js', 'cors', 'POST'), undefined);
});
