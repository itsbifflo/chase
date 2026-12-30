import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../worker.mjs';
const req = (path, options) => new Request('https://chase.example'+path, options);
const assets = { ASSETS: { fetch: async () => new Response('asset') } };

test('delegates static assets and rejects arbitrary URLs, query strings and mutation methods', async () => {
  assert.equal(await (await worker.fetch(req('/'), assets)).text(), 'asset');
  for (const path of ['/card-image/https://evil.example', '/card-image/0.jpg', '/card-image/0-low.jpg', '/card-image/664010-high.jpg', '/card-image/664010-2000x2000.jpg', '/card-image/664010-low-low.jpg', '/card-image/664010.jpg?url=https://evil.example', '/card-image/664010-low.jpg?size=1000']) {
    assert.equal((await worker.fetch(req(path), assets)).status, 404);
  }
  for (const path of ['/card-image/664010.jpg', '/card-image/664010-low.jpg']) {
    const response = await worker.fetch(req(path, { method: 'POST' }), assets);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('Allow'), 'GET, HEAD');
  }
});

test('returns cacheable JPEG bytes from the fixed TCGplayer host without forwarding credentials', async () => {
  const original = globalThis.fetch;
  let requested;
  globalThis.fetch = async (...args) => { requested = args; return new Response('image', { headers: { 'Content-Type': 'image/jpeg' } }); };
  try {
    for (const [path, size] of [['/card-image/664010-low.jpg', '400x400'], ['/card-image/664010.jpg', '1000x1000']]) {
      const response = await worker.fetch(req(path, { headers: { Cookie: 'private' } }), assets);
      assert.equal(await response.text(), 'image');
      assert.equal(response.headers.get('Content-Type'), 'image/jpeg');
      assert.equal(response.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
      assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow');
      assert.equal(response.headers.get('Strict-Transport-Security'), 'max-age=31536000');
      assert.match(response.headers.get('Cache-Control'), /max-age=86400/);
      assert.equal(requested[0], `https://tcgplayer-cdn.tcgplayer.com/product/664010_in_${size}.jpg`);
      assert.equal(requested[1].headers, undefined);
      assert.equal(requested[1].redirect, 'manual');
      assert.equal(requested[1].cache, 'no-store');
      assert.equal((await worker.fetch(req(path, { method: 'HEAD' }), assets)).body, null);
    }
  } finally { globalThis.fetch = original; }
});

test('known TCGplayer placeholder JPEGs are unavailable at either size for any product', async () => {
  const original = globalThis.fetch;
  try {
    for (const etag of [
      '"8e77a93f9f621d4cae4ad7033654ae5f"', '"9695b6aef2482fcb8f5c71e1216f1504"',
      '"5f6532253d4be39c2f689e359d940d04"', '"6d3f5d03db1b27540613f5178d437ee9"'
    ]) {
      for (const path of ['/card-image/152868-low.jpg', '/card-image/152868.jpg', '/card-image/664010.jpg']) {
        for (const method of ['GET', 'HEAD']) {
          let canceled = false;
          let requests = 0;
          globalThis.fetch = async () => {
            requests++;
            return new Response(new ReadableStream({ cancel() { canceled = true; } }), {
              headers: { 'Content-Type': 'image/jpeg', ETag: method === 'HEAD' ? `W/${etag}` : etag }
            });
          };
          const response = await worker.fetch(req(path, { method }), assets);
          assert.equal(response.status, 404);
          assert.equal(response.headers.get('Cache-Control'), 'no-store');
          assert.equal(canceled, true);
          assert.equal(requests, 1);
        }
      }
    }
    // A newly published image for the same product must work automatically.
    globalThis.fetch = async () => new Response('real artwork', {
      headers: { 'Content-Type': 'image/jpeg', ETag: '"new-artwork"' }
    });
    const response = await worker.fetch(req('/card-image/152868.jpg'), assets);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'real artwork');
  } finally { globalThis.fetch = original; }
});

test('upstream outages, missing images, and HTML are never cached as successful images', async () => {
  const original = globalThis.fetch;
  try {
    for (const [status, type, expected] of [[206,'image/jpeg',502],[200,'image/jpeg-invalid',502],[302,'text/html',502],[404,'text/html',404],[500,'text/plain',502],[200,'text/html',502]]) {
      globalThis.fetch = async () => new Response('error', { status, headers: { 'Content-Type': type } });
      for (const path of ['/card-image/664010.jpg', '/card-image/664010-low.jpg']) {
        const response = await worker.fetch(req(path), assets);
        assert.equal(response.status, expected);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
      }
    }
    globalThis.fetch = async () => { throw new Error('Timeout'); };
    assert.equal((await worker.fetch(req('/card-image/664010.jpg'), assets)).status, 502);
    assert.equal((await worker.fetch(req('/card-image/664010-low.jpg'), assets)).status, 502);
  } finally { globalThis.fetch = original; }
});

test('the edge cache reuses accepted artwork after an error or placeholder clears', async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const entries = new Map();
  const writes = [];
  const ctx = { waitUntil: write => writes.push(write) };
  globalThis.caches = { default: {
    async match(key) {
      const entry = entries.get(key);
      if (entry) return new Response(entry.body, { headers: entry.headers });
    },
    async put(key, response) {
      entries.set(key, { body: await response.text(), headers: response.headers });
    }
  } };
  let requests = 0;
  const responses = [
    new Response('Unavailable', { status: 503 }),
    new Response('Partial', { status: 206, headers: { 'Content-Type': 'image/jpeg', 'Content-Range': 'bytes 0-6/100' } }),
    new Response('Coming soon', { headers: { 'Content-Type': 'image/jpeg', ETag: '"9695b6aef2482fcb8f5c71e1216f1504"' } }),
    new Response('Artwork', { headers: { 'Content-Type': 'image/jpeg' } })
  ];
  globalThis.fetch = async () => responses[requests++];
  const path = '/card-image/664010.jpg';
  try {
    for (const status of [502, 502, 404]) {
      const response = await worker.fetch(req(path), assets, ctx);
      assert.equal(response.status, status);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.equal(writes.length, 0);
    }
    const recovered = await worker.fetch(req(path), assets, ctx);
    assert.equal(await recovered.text(), 'Artwork');
    await Promise.all(writes);
    assert.equal(writes.length, 1);
    const cached = await worker.fetch(req(path), assets, ctx);
    assert.equal(await cached.text(), 'Artwork');
    assert.equal(cached.headers.get('Cache-Control'), 'public, max-age=86400');
    assert.equal((await worker.fetch(req(path, { method: 'HEAD' }), assets, ctx)).body, null);
    assert.equal(requests, 4);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
  }
});
