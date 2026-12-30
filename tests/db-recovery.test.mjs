import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDatabase } from '../js/db.js';
function fixture() {
  const requests = [], timers = new Map();
  let timerId = 0, failure;
  const context = { Blob, ChaseCards: { supported: () => true, validId: () => true },
    indexedDB: { open: (name, version) => {
      assert.equal(name, 'chase-cards'); assert.equal(version, 1);
      if (failure) throw failure;
      const request = {}; requests.push(request); return request;
    } },
    setTimeout(callback) { assert.equal(this, context); timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { assert.equal(this, context); timers.delete(id); }
  };
  context.ChaseDB = createDatabase(context.ChaseCards, context);
  return { db: context.ChaseDB, requests, timers,
    fail: value => { failure = value; },
    expire: () => { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(callback => callback()); }
  };
}
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
function connection() {
  const db = { objectStoreNames: ['cards', 'card_images'], closed: false, close() { this.closed = true; }, transaction() {
    const request = { result: [] };
    const tx = { request, objectStore: () => ({ getAll: () => request }), abort() { this.aborted = true; } };
    db.tx = tx; return tx;
  } };
  return db;
}
async function resolveOpen(f, index) {
  const db = connection();
  f.requests[index].result = db; f.requests[index].onsuccess();
  await tick(); return db;
}
function complete(db) { db.tx.request.onsuccess(); db.tx.oncomplete(); }

test('synchronous open failures do not poison subsequent saved-card reads', async () => {
  const f = fixture(); f.fail(new Error('Temporary failure'));
  await assert.rejects(f.db.list(), /Temporary failure/);
  f.fail(null);
  const retry = f.db.list(); await tick();
  const db = await resolveOpen(f, 0); complete(db);
  assert.equal((await retry).length, 0);
  assert.equal(f.timers.size, 0);
});

for (const reason of ['blocked', 'timeout']) test(`${reason} opens release callers and close late connections without replacing the retry`, async () => {
  const f = fixture();
  const first = f.db.list(); const rejected = assert.rejects(first, /busy|timed out/);
  await tick();
  if (reason === 'blocked') f.requests[0].onblocked(); else f.expire();
  await rejected;
  const retry = f.db.list(); await tick();
  const current = await resolveOpen(f, 1); complete(current); await retry;
  const late = await resolveOpen(f, 0);
  assert.equal(late.closed, true);
  const next = f.db.list(); await tick(); complete(current); await next;
  assert.equal(f.requests.length, 2);
  assert.equal(f.timers.size, 0);
});

test('timed-out transactions abort before retry and ignore late completion', async () => {
  const f = fixture();
  const first = f.db.list(); const rejected = assert.rejects(first, /timed out/);
  await tick(); const old = await resolveOpen(f, 0);
  f.expire(); await rejected;
  assert.equal(old.tx.aborted, true); assert.equal(old.closed, true);
  const retry = f.db.list(); await tick(); const current = await resolveOpen(f, 1);
  // A delayed close or completion from the old connection must not evict the new one.
  old.onclose(); old.tx.oncomplete();
  complete(current); await retry;
  const next = f.db.list(); await tick(); complete(current); await next;
  assert.equal(f.requests.length, 2);
  assert.equal(f.timers.size, 0);
});

test('unexpected database closure opens a fresh connection on the next request', async () => {
  const f = fixture(); const first = f.db.list(); await tick();
  const old = await resolveOpen(f, 0); complete(old); await first;
  old.onclose();
  const next = f.db.list(); await tick(); const current = await resolveOpen(f, 1);
  complete(current); await next;
  assert.equal(f.requests.length, 2);
});

test('single-card metadata and image updates use targeted gets without scanning all saved cards', async () => {
  const cards = new Map([['en:a', { id: 'en:a', card: { id: 'a', language: 'en', name: 'Old' }, hasImage: false, starred: true, note: 'Keep', order: 0, createdAt: 10 }]]);
  const images = new Map();
  let getAllCalls = 0;
  const db = {
    objectStoreNames: ['cards', 'card_images'],
    close() {},
    transaction(stores) {
      const requests = [];
      const makeStore = name => ({
        getAll() { getAllCalls++; throw new Error('Unexpected getAll'); },
        get(key) {
          const request = { result: (name === 'cards' ? cards : images).get(key) };
          requests.push(request);
          return request;
        },
        put(value) { (name === 'cards' ? cards : images).set(value.id, value); }
      });
      const tx = {
        objectStore: name => makeStore(name),
        abort() { this.aborted = true; }
      };
      queueMicrotask(() => {
        for (const request of requests) request.onsuccess?.();
        tx.oncomplete?.();
      });
      return tx;
    }
  };
  const context = {
    Blob,
    ChaseCards: {
      supported: card => card?.language === 'en',
      validId: id => typeof id === 'string' && id.length > 0,
      valid: card => card?.language === 'en' && !!card.name,
      key: card => `${card.language}:${card.id}`
    },
    indexedDB: {
      open() {
        const request = { result: db };
        queueMicrotask(() => request.onsuccess?.());
        return request;
      }
    },
    setTimeout, clearTimeout
  };
  const store = createDatabase(context.ChaseCards, context);
  const updated = await store.updateCard({ id: 'a', language: 'en', name: 'Fresh' }, 10);
  assert.equal(updated.value, true);
  assert.equal(updated.item.card.name, 'Fresh');
  assert.equal(updated.item.starred, true);
  assert.equal(updated.item.note, 'Keep');
  const stale = await store.updateCard({ id: 'a', language: 'en', name: 'Stale' }, 99);
  assert.deepEqual(stale, { item: null, value: false });
  assert.equal(cards.get('en:a').card.name, 'Fresh');
  await assert.rejects(store.updateCard({ id: 'a', language: 'en' }, 10), /Invalid card/);

  const blob = new Blob(['png'], { type: 'image/png' });
  const savedImg = await store.saveImage('en:a', blob, 10);
  assert.equal(savedImg.value, true);
  assert.equal(savedImg.item.hasImage, true);
  assert.equal(images.get('en:a').blob, blob);
  const dupImg = await store.saveImage('en:a', blob, 10);
  assert.deepEqual(dupImg, { item: null, value: false });
  await assert.rejects(store.saveImage('en:a', new Blob([]), 10), /Invalid image/);
  assert.equal(getAllCalls, 0);
});

test('restoreBackup with requireEmpty refuses to overwrite a non-empty collection', async () => {
  const cards = new Map([['en:existing', { id: 'en:existing', card: { id: 'existing', language: 'en', name: 'Existing' }, hasImage: false, starred: false, note: '', order: 0, createdAt: 1 }]]);
  const images = new Map();
  let writes = 0;
  const db = {
    objectStoreNames: ['cards', 'card_images'],
    close() {},
    transaction() {
      const requests = [];
      const makeStore = name => ({
        getAll() {
          const request = { result: [...(name === 'cards' ? cards : images).values()] };
          requests.push(request);
          return request;
        },
        getAllKeys() {
          const request = { result: [...images.keys()] };
          requests.push(request);
          return request;
        },
        put(value) { writes++; (name === 'cards' ? cards : images).set(value.id, value); },
        delete(key) { writes++; (name === 'cards' ? cards : images).delete(key); }
      });
      const tx = { objectStore: name => makeStore(name), abort() { this.aborted = true; } };
      queueMicrotask(() => {
        for (const request of requests) request.onsuccess?.();
        tx.oncomplete?.();
      });
      return tx;
    }
  };
  const context = {
    Blob,
    ChaseCards: {
      supported: card => card?.language === 'en',
      validId: id => typeof id === 'string' && id.length > 0,
      valid: card => card?.language === 'en' && !!card.name,
      key: card => `${card.language}:${card.id}`
    },
    indexedDB: {
      open() {
        const request = { result: db };
        queueMicrotask(() => request.onsuccess?.());
        return request;
      }
    },
    setTimeout, clearTimeout
  };
  const store = createDatabase(context.ChaseCards, context);
  const blocked = await store.restoreBackup([], { requireEmpty: true });
  assert.equal(blocked.value, false);
  assert.equal(writes, 0);
  assert.deepEqual([...cards.keys()], ['en:existing']);
});
