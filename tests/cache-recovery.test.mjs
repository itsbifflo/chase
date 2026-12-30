import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createShareServices } from '../js/share.js';
const tick = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const card = id => ({ id, fresh: true });
const img = text => new Blob([text], { type: 'image/png' });
function fixture() {
  const requests = [], timers = new Map(), fetched = [], downloads = [];
  let next = 0, failure, detailFail = null;
  const context = { Blob, URL, URLSearchParams, navigator: { onLine: true },
    ChaseCards: { valid: value => value?.fresh === true, supported: () => true, validId: () => true,
      detail: async value => {
        fetched.push(value.id);
        if (detailFail) throw detailFail;
        return card(value.id);
      },
      download: async value => { downloads.push(value.id); return img(value.id); } },
    indexedDB: { open() {
      if (failure) throw failure;
      const request = {}; requests.push(request); return request;
    } },
    setTimeout(callback, ms) { assert.equal(this, context); assert.equal(ms, 2000); timers.set(++next, callback); return next; },
    clearTimeout(id) { assert.equal(this, context); timers.delete(id); }
  };
  context.ChaseSharedCache = createShareServices(context.ChaseCards, context).cache;
  return { cache: context.ChaseSharedCache, requests, timers, fetched, downloads, navigator: context.navigator,
    fail: error => { failure = error; },
    failDetail: error => { detailFail = error; },
    expire() { const due = [...timers.values()]; timers.clear(); due.forEach(fn => fn()); }
  };
}
function database() {
  const transactions = [];
  const puts = [];
  let cursorScans = 0;
  const db = { closed: false, transactions, puts, get cursorScans() { return cursorScans; }, close() { this.closed = true; }, transaction() {
    const requests = [];
    const request = result => { const value = { result }; requests.push(value); return value; };
    const store = {
      get: () => request(undefined),
      put(entry) { puts.push(entry); },
      index: () => ({ openCursor: () => { cursorScans++; return request(null); } })
    };
    const tx = { requests, objectStore: () => store, abort() { this.aborted = true; } };
    transactions.push(tx); return tx;
  } };
  return db;
}
async function connect(f, index = 0) {
  const db = database();
  f.requests[index].result = db; f.requests[index].onsuccess();
  await tick(); return db;
}
function complete(tx) { for (const request of tx.requests) request.onsuccess?.(); tx.oncomplete(); }

test('a synchronous cache failure never prevents fetching cards and later opens can recover', async () => {
  const f = fixture(); f.fail(new Error('Storage failed'));
  assert.equal((await f.cache.detail(card('one'))).id, 'one');
  await tick(); f.fail(null);
  const next = f.cache.detail(card('two')); await tick();
  const db = await connect(f); complete(db.transactions[0]);
  assert.equal((await next).id, 'two');
  await tick(); complete(db.transactions[1]);
  assert.deepEqual(f.fetched, ['one', 'two']);
});

for (const reason of ['blocked', 'timed out']) test(`${reason} cache opens fall back and close late connections`, async () => {
  const f = fixture();
  const detail = f.cache.detail(card('one')); await tick();
  if (reason === 'blocked') f.requests[0].onblocked(); else f.expire();
  assert.equal((await detail).id, 'one');
  await tick();
  const current = await connect(f, 1); complete(current.transactions[0]);
  const late = await connect(f, 0);
  assert.equal(late.closed, true);
  const second = f.cache.detail(card('two')); await tick();
  complete(current.transactions[1]);
  assert.equal((await second).id, 'two');
  await tick(); complete(current.transactions[2]);
  assert.equal(f.requests.length, 2, 'A late open must not replace the recovered connection');
  assert.equal(f.timers.size, 0);
});

test('a stalled cache read aborts and falls back to the network', async () => {
  const f = fixture();
  const detail = f.cache.detail(card('one')); await tick();
  const db = await connect(f);
  f.expire();
  assert.equal((await detail).id, 'one');
  assert.equal(db.transactions[0].aborted, true);
  assert.equal(db.closed, true);
  await tick();
  const recovered = await connect(f, 1); complete(recovered.transactions[0]);
  db.onclose(); db.transactions[0].oncomplete();
  assert.equal(f.timers.size, 0);
});

test('a stalled optional cache write never delays freshly fetched card details', async () => {
  const f = fixture();
  const detail = f.cache.detail(card('one')); await tick();
  const db = await connect(f); complete(db.transactions[0]);
  assert.equal((await detail).id, 'one');
  await tick();
  assert.equal(db.transactions.length, 2);
  f.expire();
  assert.equal(db.transactions[1].aborted, true);
  assert.equal(db.closed, true);
});

test('concurrent cache writes coalesce into one transaction and prune pass while serving pending reads', async () => {
  const f = fixture();
  const writes = ['a', 'b', 'c', 'd'].map(id => f.cache.rememberImage(card(id), img(id)));
  const hit = await f.cache.image(card('c'), 'high');
  assert.equal(await hit.text(), 'c');
  assert.deepEqual(f.downloads, [], 'Pending writes serve reads before IndexedDB commit completes');
  await tick();
  const db = await connect(f);
  assert.equal(db.transactions.length, 1);
  assert.equal(db.puts.length, 4);
  assert.equal(db.cursorScans, 1);
  complete(db.transactions[0]);
  await Promise.all(writes);
  assert.equal(f.timers.size, 0);
});

test('a queued second write batch completes before its returned promise resolves even if the first batch times out', async () => {
  const f = fixture();
  const first = f.cache.rememberImage(card('one'), img('one'));
  await tick();
  const firstDb = await connect(f, 0);
  const second = f.cache.rememberImage(card('two'), img('two'));
  let secondSettled = false;
  second.then(() => { secondSettled = true; });
  f.expire();
  await tick();
  assert.equal(firstDb.transactions[0].aborted, true);
  assert.equal(secondSettled, false, 'Second batch promise must wait for the retry batch to finish');
  const recoveredDb = await connect(f, 1);
  assert.equal(recoveredDb.puts.map(entry => entry.key).join(','), 'en:two:image:high');
  complete(recoveredDb.transactions[0]);
  await Promise.all([first, second]);
  assert.equal(secondSettled, true);
  assert.equal(f.timers.size, 0);
});

test('a write queued immediately after a flush finishes starts a new flush instead of resolving early', async () => {
  const f = fixture();
  const first = f.cache.rememberImage(card('one'), img('one'));
  await tick();
  const db = await connect(f, 0);
  let second;
  let secondSettled = false;
  first.then(() => {
    second = f.cache.rememberImage(card('two'), img('two'));
    second.then(() => { secondSettled = true; });
  });
  complete(db.transactions[0]);
  await tick();
  assert.equal(db.transactions.length, 2, 'Follow-up write immediately after completion opens its own batch');
  assert.equal(secondSettled, false, 'Follow-up write promise must wait until its own transaction completes');
  complete(db.transactions[1]);
  await second;
  assert.equal(secondSettled, true);
  assert.equal(f.timers.size, 0);
});

test('concurrent detail callers keep their own fallback when the network fails without cache', async () => {
  const f = fixture();
  f.fail(new Error('No cache'));
  f.failDetail(new Error('Network down'));
  const stub = { id: 'shared-1', fresh: false };
  const saved = { id: 'shared-1', fresh: true, price: 42 };
  const [first, second] = await Promise.allSettled([
    f.cache.detail(stub),
    f.cache.detail(saved)
  ]);
  assert.equal(first.status, 'rejected');
  assert.equal(second.status, 'fulfilled');
  assert.deepEqual(second.value, saved);
  assert.deepEqual(f.fetched, ['shared-1']);
});

test('low-quality image lookups ignore future-dated high-resolution entries while online', async () => {
  const f = fixture();
  const futureBlob = img('future');
  const originalOpen = f.requests;
  const lowPromise = (async () => {
    const first = f.cache.image(card('clock'), 'low');
    await tick();
    const db = database();
    const originalTx = db.transaction.bind(db);
    let readCount = 0;
    db.transaction = () => {
      const tx = originalTx();
      const origStore = tx.objectStore();
      const origGet = origStore.get;
      origStore.get = key => {
        const req = origGet(key);
        if (++readCount === 1) req.result = { key, value: futureBlob, bytes: futureBlob.size, at: Date.now() + 60000 };
        return req;
      };
      return tx;
    };
    originalOpen[0].result = db;
    originalOpen[0].onsuccess();
    await tick();
    complete(db.transactions[0]);
    await tick();
    complete(db.transactions[1]);
    await tick();
    const result = await first;
    complete(db.transactions[2]);
    return result;
  })();
  assert.equal(await (await lowPromise).text(), 'clock');
  assert.deepEqual(f.downloads, ['clock']);
});
